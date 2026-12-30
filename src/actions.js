import path from 'node:path';

import { appActions } from './apps.js';
import { ClayError } from './errors.js';
import { applyEdits } from './html/edit.js';
import { find } from './html/find.js';
import { outline } from './html/outline.js';
import { range as sliceRange, select as selectMatches } from './html/select.js';
import { PRUNE_LIMIT, PRUNE_MAX, planPrune, planPublish, readLocal, runPublish, visibilityFor, walkFolder } from './publish.js';
import { createSession } from './session.js';

const KEY_PATTERN = /hc(?:ak|at|rt)_[0-9a-f]{64}/;
const TOO_LARGE_HINT =
  'Use outline_document to see its structure, find_in_document to locate text, or read_document with select or range to read part of it.';

const TOO_LARGE_TO_OUTLINE_HINT =
  'Too large to outline here. Use find_in_document with text to locate what you need, read_document with range to read part of it, and edit_document to change exact text.';

const CUT_HINT =
  'The answer was cut to stay within maxChars. Read the rest with range, starting at the end offset shown.';

const PRIVATE_PAGES_HINT =
  'Pages in privatePages open only for people with access to them. An agent cannot make an existing page public; the person makes it public under Share on hyperclay.com. When visibility is left out, a new page starts public in a site whose index.html is already public (unless the account\'s email address is not confirmed) and private otherwise. Pass public (--public) only when the person wants anyone to be able to open a new page, and private (--private) when the person wants a new page kept private in a public site.';

const openFilesHint = (opens) =>
  `The files in openFiles are not pages, and private is a setting only for pages. Anyone with the address of one of these files ${opens} open it, even when every page is private. Tell the person which files they are, and leave out anything nobody else should see.`;
const OPEN_FILES_HINT = openFilesHint('can');
const PERHAPS_OPEN_FILES_HINT = openFilesHint('may be able to');

const WHOLE_READ_FIRST_HINT =
  'Read the whole file with read_document first; save_document replaces all of it.';

// undoOf passes on the version a write replaced, when the host names one, so an
// agent can restore it to undo its own change.
function undoOf(result) {
  return result.undoVersionId === undefined ? {} : { undoVersionId: result.undoVersionId };
}

function readFirstHint(explicitEtag) {
  return explicitEtag
    ? 'Pass --if-match with the etag from a read.'
    : 'Read the file first (read_document, outline_document, find_in_document or read_data), then write.';
}

function refuseParse(size) {
  throw new ClayError('too-large-to-parse', `This file is ${size} characters, too large to search or outline here.`, {
    hint: 'Read it in parts with range (start and length), and change it with edit_document, which finds exact text without parsing.',
  });
}

function shapeRead({ ref, host, etag, html, maxChars, parseLimit = Infinity, input }) {
  if (input.select !== undefined && input.select !== null) {
    if (input.range !== undefined && input.range !== null) {
      throw new ClayError('invalid-read', 'Pass either `select` or `range`, not both.', {
        hint: 'Use `select` for elements by CSS selector, or `range` for a start and length.',
      });
    }
    if (html.length > parseLimit) refuseParse(html.length);
    const { count, matches } = selectMatches(html, input.select, { maxChars });
    const answer = { ref, host, etag, size: html.length, count, matches };
    if (matches.some((match) => match.truncated)) answer.hint = CUT_HINT;
    return answer;
  }
  if (input.range !== undefined && input.range !== null) {
    const start = input.range.start;
    const length = input.range.length;
    const { start: from, end, html: slice, truncated } = sliceRange(html, start, length, { maxChars });
    const answer = { ref, host, etag, size: html.length, start: from, end, html: slice };
    if (truncated) {
      answer.truncated = true;
      answer.hint = CUT_HINT;
    }
    return answer;
  }
  if (html.length <= maxChars) {
    return { ref, host, etag, size: html.length, html };
  }
  const answer = { ref, host, etag, size: html.length, tooLarge: true };
  if (html.length <= parseLimit) answer.outline = outline(html, { depth: 3 }).outline;
  answer.hint = html.length > parseLimit ? TOO_LARGE_TO_OUTLINE_HINT : TOO_LARGE_HINT;
  return answer;
}

export function createActions({ adapters, resolve, session = createSession(), readOnly = false, explicitEtag = false, cwd = process.cwd(), parseLimit = Infinity, editScanLimit = false, regexWorkers = Infinity }) {
  function refuseReadOnly() {
    if (readOnly) throw new ClayError('read-only-mode', 'This server was started read-only.');
  }

  function adapterFor(host) {
    const adapter = adapters[host];
    if (!adapter) {
      throw new ClayError('host-unavailable', `No adapter is available for ${host}.`, {
        hint: 'This build talks to hyperclay.com; other hosts are not connected yet.',
      });
    }
    return adapter;
  }

  async function targetFor(input) {
    const target = await resolve(input.document, { host: input.host });
    const adapter = adapterFor(target.host);
    const { id, ref } = await adapter.locate(target);
    return { host: target.host, adapter, id, ref };
  }

  async function shareTargetFor(input) {
    const target = await targetFor(input);
    if (!target.adapter.createShareLink) throw new ClayError('host-unavailable', 'Share links live on hyperclay.com only.');
    return target;
  }

  function requireComments(adapter) {
    if (!adapter.listComments) throw new ClayError('host-unavailable', 'Public comments live on hyperclay.com only.');
  }

  function requireNewsletters(adapter) {
    if (!adapter.newsletter) throw new ClayError('host-unavailable', 'Site newsletters live on hyperclay.com only.');
  }

  // Only the fields a draft has. Anything else (a status, an audience) is never sent: agents write
  // drafts, and only a person in the dashboard sends an issue.
  async function draftFields(input) {
    const fields = {};
    for (const name of ['subject', 'preheader', 'format', 'source', 'slug']) if (input[name] !== undefined) fields[name] = input[name];
    if (given(input.fromPage)) fields.fromPageNodeId = Number((await targetFor({ document: input.fromPage, host: input.host })).id);
    return fields;
  }

  // An HTML file named for an analytics query: hyperclay:<id>, the bare id, or any document
  // reference resolve and locate can turn into a page node id. Undefined when absent.
  async function resolveAnalyticsPage(value, host, account) {
    if (value === undefined || value === null || value === '') return undefined;
    if (typeof value === 'number') return value;
    const direct = /^(?:hyperclay:)?(\d+)$/.exec(String(value));
    if (direct) return Number(direct[1]);
    const resolved = await targetFor({ document: String(value), host, account });
    const id = Number(resolved.id);
    if (resolved.host !== 'hyperclay' || !Number.isInteger(id) || id <= 0) {
      throw new ClayError('invalid-argument', `That is not an HTML file in your hyperclay.com account: ${value}.`, {
        hint: 'Name it as hyperclay:<id>, from list_files or list_documents.',
      });
    }
    return id;
  }

  function given(value) {
    return value !== undefined && value !== null && value !== '';
  }

  // A document, or a site folder: a folder in a hyperclay.com account that holds its own site.json.
  async function nodeFor(input) {
    if (given(input.document) === given(input.site)) {
      throw new ClayError('invalid-argument', 'Pass either `document` or `site`, not both.', {
        hint: 'Use `site` for a folder such as demos/maya, and `document` for one page.',
      });
    }
    if (given(input.document)) return { ...(await targetFor(input)), kind: 'documents' };
    const host = input.host ?? 'hyperclay';
    const adapter = adapterFor(host);
    if (!adapter.locateSite) {
      throw new ClayError('host-unavailable', 'Sites live on hyperclay.com only.');
    }
    const { id, ref } = await adapter.locateSite({ site: input.site, account: input.account });
    return { host, adapter, id, ref, kind: 'sites' };
  }

  function hyperclayAdapterFor(input, method) {
    const host = input.host ?? 'hyperclay';
    const adapter = adapterFor(host);
    if (!adapter[method]) throw new ClayError('host-unavailable', 'This lives on hyperclay.com only.');
    return { host, adapter };
  }

  async function load(input) {
    const { host, adapter, id, ref } = await targetFor(input);
    const stored = session.latest(ref);
    const ifNoneMatch = stored && stored.html !== undefined ? stored.etag : undefined;
    const result = await adapter.read(id, { ifNoneMatch });
    if (result.notModified) {
      return { ref, host, id, etag: stored.etag, html: stored.html, size: stored.html.length };
    }
    session.remember(ref, { etag: result.etag, html: result.html });
    return {
      ref,
      host,
      id,
      etag: result.etag,
      html: result.html,
      size: result.size ?? result.html.length,
    };
  }

  function etagFor(input, ref, { whole = false } = {}) {
    if (input.etag) return input.etag;
    if (explicitEtag) {
      throw new ClayError('read-first', 'This write needs the etag from a read.', {
        hint: readFirstHint(true),
      });
    }
    const known = whole ? session.wholeEtag(ref) : session.seenEtag(ref);
    if (!known) {
      throw new ClayError('read-first', 'This write needs the etag from a read.', {
        hint: whole ? WHOLE_READ_FIRST_HINT : readFirstHint(false),
      });
    }
    return known;
  }

  function afterWrite(ref, etag) {
    session.remember(ref, { etag });
    session.markSeen(ref, etag);
  }

  function refuseSecret(html) {
    if (typeof html === 'string' && KEY_PATTERN.test(html)) {
      throw new ClayError('secret-in-content', 'The file would contain an agent key. Remove it before saving.');
    }
  }

  return {
    list_documents(input = {}) {
      const host = input.host ?? 'hyperclay';
      return adapterFor(host).list({ where: input.where, cursor: input.cursor });
    },

    async read_document(input = {}) {
      const maxChars = input.maxChars ?? 40000;
      const loaded = await load(input);
      const shaped = shapeRead({
        ref: loaded.ref,
        host: loaded.host,
        etag: loaded.etag,
        html: loaded.html,
        maxChars,
        parseLimit,
        input,
      });
      session.markSeen(loaded.ref, loaded.etag);
      if (!input.select && !input.range && !shaped.tooLarge) {
        session.markWhole(loaded.ref, loaded.etag);
      }
      return shaped;
    },

    async outline_document(input = {}) {
      const loaded = await load(input);
      if (loaded.html.length > parseLimit) refuseParse(loaded.html.length);
      const result = outline(loaded.html, { depth: input.depth ?? 4, select: input.select ?? null });
      session.markSeen(loaded.ref, loaded.etag);
      const answer = {
        ref: loaded.ref,
        host: loaded.host,
        etag: loaded.etag,
        size: result.size,
        hasApiRules: result.hasApiRules,
        dataKeys: result.dataKeys,
        depth: result.depth,
        truncated: result.truncated,
        outline: result.outline,
      };
      if (result.truncated) answer.hint = result.hint;
      return answer;
    },

    async find_in_document(input = {}) {
      const loaded = await load(input);
      const hasRegex = input.regex !== undefined && input.regex !== null;
      if (loaded.html.length > parseLimit && hasRegex) refuseParse(loaded.html.length);
      const { count, matches, elementPaths } = await find(loaded.html, {
        text: input.text,
        regex: input.regex,
        limit: input.limit ?? 20,
        parseLimit,
        workerLimit: regexWorkers,
      });
      session.markSeen(loaded.ref, loaded.etag);
      const answer = { ref: loaded.ref, host: loaded.host, etag: loaded.etag, count, matches };
      if (elementPaths === false) answer.elementPaths = false;
      return answer;
    },

    async read_data(input = {}) {
      if (given(input.site)) {
        const { host, adapter, id, ref } = await nodeFor(input);
        const result = await adapter.readSiteData(id);
        const key = `site-data:${ref}`;
        session.remember(key, { etag: result.etag });
        session.markSeen(key, result.etag);
        return { ref, host, etag: result.etag, data: result.data };
      }
      const { host, adapter, id, ref } = await targetFor(input);
      const result = await adapter.readData(id);
      const stored = session.latest(ref);
      const keep =
        stored && stored.etag === result.etag && stored.html !== undefined ? { html: stored.html } : {};
      session.remember(ref, { etag: result.etag, ...keep });
      session.markSeen(ref, result.etag);
      return { ref, host, etag: result.etag, data: result.data };
    },

    async write_data(input = {}) {
      refuseReadOnly();
      if (given(input.site)) {
        const { host, adapter, id, ref } = await nodeFor(input);
        refuseSecret(JSON.stringify(input.data));
        const key = `site-data:${ref}`;
        const etag = etagFor(input, key);
        const result = await adapter.writeSiteData(id, { data: input.data, replace: input.replace === true, etag });
        afterWrite(key, result.etag);
        return { ref, host, etag: result.etag, changed: result.changed, pages: result.pages ?? null };
      }
      if (input.replace === true) {
        throw new ClayError('invalid-argument', 'replace works with a site only.', {
          hint: 'Pass site to replace a site\'s shared values, or leave replace out for a page.',
        });
      }
      const { host, adapter, id, ref } = await targetFor(input);
      refuseSecret(JSON.stringify(input.data));
      const etag = etagFor(input, ref);
      const result = await adapter.writeData(id, { data: input.data, etag });
      afterWrite(ref, result.etag);
      return {
        ref,
        host,
        etag: result.etag,
        changed: result.changed,
        data: result.data ?? input.data,
        ...undoOf(result),
      };
    },

    async edit_document(input = {}) {
      refuseReadOnly();
      const { host, adapter, id, ref } = await targetFor(input);
      const etag = etagFor(input, ref);
      let base = session.htmlFor(ref, etag);
      if (base === null) {
        const loaded = await load(input);
        if (loaded.etag !== etag) {
          throw new ClayError('conflict', 'The file changed after you read it.', {
            etag: loaded.etag,
            hint: 'Read it again and redo the edit.',
          });
        }
        base = loaded.html;
      }
      const { html } = applyEdits(base, input.edits, { scanLimit: editScanLimit });
      refuseSecret(html);
      const result = await adapter.save(id, { html, etag });
      afterWrite(ref, result.etag);
      if (session.wholeEtag(ref) === etag) session.markWhole(ref, result.etag);
      else session.clearWhole(ref);
      return {
        ref,
        host,
        etag: result.etag,
        changed: result.changed,
        chars: html.length,
        undoVersionId: result.undoVersionId,
      };
    },

    async save_document(input = {}) {
      refuseReadOnly();
      const { host, adapter, id, ref } = await targetFor(input);
      refuseSecret(input.html);
      const etag = etagFor(input, ref, { whole: true });
      const result = await adapter.save(id, { html: input.html, etag });
      afterWrite(ref, result.etag);
      session.markWhole(ref, result.etag);
      return {
        ref,
        host,
        etag: result.etag,
        changed: result.changed,
        undoVersionId: result.undoVersionId,
      };
    },

    async list_versions(input = {}) {
      const { host, adapter, id, ref } = await targetFor(input);
      const result = await adapter.versions(id, { before: input.before });
      return { ref, host, versions: result.versions, nextBefore: result.nextBefore };
    },

    async read_version(input = {}) {
      const { host, adapter, id, ref } = await targetFor(input);
      const version = await adapter.version(id, input.version);
      const maxChars = input.maxChars ?? 40000;
      const shaped = shapeRead({
        ref,
        host,
        etag: version.etag,
        html: version.html,
        maxChars,
        parseLimit,
        input: { select: input.select, range: input.range },
      });
      const { ref: shapedRef, host: shapedHost, etag: shapedEtag, ...rest } = shaped;
      const result = { ref: shapedRef, host: shapedHost };
      if (shapedEtag !== undefined) result.etag = shapedEtag;
      result.version = input.version;
      return Object.assign(result, rest);
    },

    async restore_version(input = {}) {
      refuseReadOnly();
      const { host, adapter, id, ref } = await targetFor(input);
      const etag = etagFor(input, ref);
      const result = await adapter.restore(id, input.version, { etag });
      afterWrite(ref, result.etag);
      return { ref, host, etag: result.etag, ...undoOf(result) };
    },

    async claim_subdomain(input = {}) {
      refuseReadOnly();
      const { host, adapter, id, ref, kind } = await nodeFor(input);
      if (kind === 'documents' && !adapter.claimSubdomain) {
        throw new ClayError('host-unavailable', 'Subdomains live on hyperclay.com only.');
      }
      const result = kind === 'sites'
        ? await adapter.claimSiteSubdomain(id, input.subdomain)
        : await adapter.claimSubdomain(id, input.subdomain);
      return { ref, host, subdomain: result.subdomain, url: result.url, changed: result.changed, warnings: result.warnings ?? [] };
    },

    async release_subdomain(input = {}) {
      refuseReadOnly();
      const { host, adapter, id, ref, kind } = await nodeFor(input);
      if (kind === 'documents' && !adapter.releaseSubdomain) {
        throw new ClayError('host-unavailable', 'Subdomains live on hyperclay.com only.');
      }
      const result = kind === 'sites'
        ? await adapter.releaseSiteSubdomain(id)
        : await adapter.releaseSubdomain(id);
      return {
        ref,
        host,
        subdomain: null,
        previousSubdomain: result.previousSubdomain ?? null,
        url: result.url,
        changed: result.changed,
        warnings: result.warnings ?? [],
      };
    },

    async list_sites(input = {}) {
      const { adapter } = hyperclayAdapterFor(input, 'listSites');
      if (!given(input.site)) return adapter.listSites({ account: input.account, cursor: input.cursor });
      const site = await adapter.siteView({ site: input.site, account: input.account });
      const part = async (run) => {
        try {
          return await run();
        } catch (error) {
          if (!(error instanceof ClayError)) throw error;
          return { error: { code: error.code, message: error.message } };
        }
      };
      const [domains, newsletter, comments, visits] = await Promise.all([
        part(async () => (await adapter.domainStatus('sites', site.id)).domains ?? []),
        part(async () => {
          requireNewsletters(adapter);
          return (await adapter.newsletter('sites', site.id)).newsletter ?? null;
        }),
        part(async () => {
          requireComments(adapter);
          const listed = await adapter.listComments('sites', site.id, { status: 'pending', limit: 200 });
          return { pending: (listed.comments ?? []).length, more: listed.nextAfter != null };
        }),
        part(async () => {
          if (!adapter.analytics) throw new ClayError('host-unavailable', 'Site analytics live on hyperclay.com only.');
          return (await adapter.analytics('sites', site.id, 'summary', { days: 7 })).data ?? null;
        }),
      ]);
      return { ...site, domains, newsletter, comments, visits };
    },

    async list_files(input = {}) {
      const { adapter } = hyperclayAdapterFor(input, 'listFiles');
      return adapter.listFiles({ account: input.account, path: input.path ?? '', cursor: input.cursor });
    },

    async trash_file(input = {}) {
      refuseReadOnly();
      const { host, adapter } = hyperclayAdapterFor(input, 'trashFile');
      return { host, ...(await adapter.trashFile(String(input.path ?? ''), { account: input.account, etag: input.etag })) };
    },

    async list_trash(input = {}) {
      const { adapter } = hyperclayAdapterFor(input, 'listTrash');
      return adapter.listTrash({ account: input.account, path: input.path ?? '', cursor: input.cursor });
    },

    async restore_from_trash(input = {}) {
      refuseReadOnly();
      const { host, adapter } = hyperclayAdapterFor(input, 'restoreFromTrash');
      const result = await adapter.restoreFromTrash(input.id);
      return { host, ...(result.kind === 'document' ? { ref: `hyperclay:${result.id}` } : {}), ...result };
    },

    async add_domain(input = {}) {
      refuseReadOnly();
      const { host, adapter, id, ref, kind } = await nodeFor(input);
      const result = await adapter.addDomain(kind, id, { domain: input.domain, alsoWww: input.alsoWww === true });
      return { ref, host, domain: result.domain, changed: result.changed, warnings: result.warnings ?? [] };
    },

    async domain_status(input = {}) {
      const { host, adapter, id, ref, kind } = await nodeFor(input);
      const result = await adapter.domainStatus(kind, id);
      return { ref, host, domains: result.domains ?? [] };
    },

    async share_status(input = {}) {
      refuseReadOnly();
      const { host, adapter, id, ref } = await shareTargetFor(input);
      const result = await adapter.shareStatus(id);
      return { ref, host, address: result.address ?? null, visibility: result.visibility ?? null, links: { view: result.links?.view ?? null, edit: result.links?.edit ?? null } };
    },

    async create_share_link(input = {}) {
      refuseReadOnly();
      if (input.mode !== 'view' && input.mode !== 'edit') {
        throw new ClayError('invalid-argument', 'Say which link: view or edit.');
      }
      const { host, adapter, id, ref } = await shareTargetFor(input);
      const result = await adapter.createShareLink(id, input.mode);
      return { ref, host, mode: result.link.mode, url: result.link.url, created: result.created === true, visibility: result.visibility ?? null, warnings: result.warnings ?? [] };
    },

    async list_comments(input = {}) {
      const { host, adapter, id, ref, kind } = await nodeFor(input);
      requireComments(adapter);
      const result = await adapter.listComments(kind, id, { status: input.status, thread: input.thread, after: input.after, limit: input.limit });
      return { ref, host, comments: result.comments ?? [], nextAfter: result.nextAfter ?? null };
    },

    async moderate_comments(input = {}) {
      refuseReadOnly();
      if (!['approve', 'reject', 'restore', 'delete'].includes(input.op)) {
        throw new ClayError('invalid-argument', 'Say what to do: approve, reject, restore or delete.');
      }
      const ids = (input.ids ?? []).map(String);
      if (ids.length === 0 || ids.length > 100) throw new ClayError('invalid-argument', 'Give between 1 and 100 comment ids.');
      const { host, adapter, id, ref } = await targetFor(input);
      requireComments(adapter);
      const result = await adapter.moderateComments(id, { op: input.op, ids });
      return { ref, host, op: input.op, changed: result.changed };
    },

    async reply_to_comment(input = {}) {
      refuseReadOnly();
      if (typeof input.body !== 'string' || !input.body.trim()) throw new ClayError('invalid-argument', 'Write the reply text.');
      const { host, adapter, id, ref } = await targetFor(input);
      requireComments(adapter);
      const result = await adapter.replyToComment(id, String(input.commentId), input.body);
      return { ref, host, comment: result.comment };
    },

    ...appActions({ nodeFor, targetFor, hyperclayAdapterFor, refuseReadOnly }),

    async newsletter_status(input = {}) {
      const { host, adapter, id, ref, kind } = await nodeFor(input);
      requireNewsletters(adapter);
      const result = await adapter.newsletter(kind, id);
      return { ref, host, newsletter: result.newsletter ?? null };
    },

    async list_newsletter_issues(input = {}) {
      const { host, adapter, id, ref, kind } = await nodeFor(input);
      requireNewsletters(adapter);
      const result = await adapter.listNewsletterIssues(kind, id);
      return { ref, host, issues: result.issues ?? [] };
    },

    async read_newsletter_issue(input = {}) {
      const { host, adapter, id, ref, kind } = await nodeFor(input);
      requireNewsletters(adapter);
      const result = await adapter.readNewsletterIssue(kind, id, String(input.issueId));
      return { ref, host, issue: result.issue };
    },

    async create_newsletter_draft(input = {}) {
      refuseReadOnly();
      const { host, adapter, id, ref, kind } = await nodeFor(input);
      requireNewsletters(adapter);
      const result = await adapter.createNewsletterDraft(kind, id, await draftFields(input));
      return { ref, host, issue: result.issue };
    },

    async update_newsletter_draft(input = {}) {
      refuseReadOnly();
      if (!Number.isSafeInteger(input.version)) {
        throw new ClayError('invalid-argument', 'Pass the draft\'s current `version`, as read_newsletter_issue returned it.');
      }
      const { host, adapter, id, ref, kind } = await nodeFor(input);
      requireNewsletters(adapter);
      const fields = await draftFields({ ...input, fromPage: undefined });
      const result = await adapter.updateNewsletterDraft(kind, id, String(input.issueId), { ...fields, version: input.version });
      return { ref, host, issue: result.issue };
    },

    async send_newsletter_test(input = {}) {
      refuseReadOnly();
      const { host, adapter, id, ref, kind } = await nodeFor(input);
      requireNewsletters(adapter);
      await adapter.sendNewsletterTest(kind, id, String(input.issueId));
      return { ref, host, sent: true };
    },

    async setup_newsletter(input = {}) {
      refuseReadOnly();
      if (input.op !== 'create' && input.op !== 'save') {
        throw new ClayError('invalid-argument', 'Say create or save.');
      }
      const fields = {};
      for (const name of ['name', 'fromName', 'replyTo', 'postalAddress', 'welcomeEnabled', 'welcomeSubject', 'welcomeSource']) {
        if (input[name] !== undefined) fields[name] = input[name];
      }
      const { host, adapter, id, ref, kind } = await nodeFor(input);
      requireNewsletters(adapter);
      const result = await adapter.setupNewsletter(kind, id, { op: input.op, ...fields });
      return { ref, host, newsletter: result.newsletter };
    },

    async set_newsletter_domain(input = {}) {
      refuseReadOnly();
      if (input.op !== 'set' && input.op !== 'verify') {
        throw new ClayError('invalid-argument', 'Say set or verify.');
      }
      if (input.op === 'set' && !given(input.domain)) {
        throw new ClayError('invalid-argument', 'Pass the domain to set, such as mail.example.com.');
      }
      const body = { op: input.op };
      if (given(input.domain)) body.domain = input.domain;
      if (given(input.fromLocalPart)) body.fromLocalPart = input.fromLocalPart;
      const { host, adapter, id, ref, kind } = await nodeFor(input);
      requireNewsletters(adapter);
      const result = await adapter.setNewsletterDomain(kind, id, body);
      return { ref, host, domain: result.domain };
    },

    async send_newsletter_issue(input = {}) {
      refuseReadOnly();
      if (!Number.isSafeInteger(input.version)) {
        throw new ClayError('invalid-argument', 'Pass the issue\'s current `version`, as read_newsletter_issue returned it.');
      }
      const body = { version: input.version };
      if (input.sendAt !== undefined && input.sendAt !== null) {
        if (typeof input.sendAt !== 'string' || !input.sendAt.trim()) {
          throw new ClayError('invalid-argument', 'Pass sendAt as an ISO 8601 time, or leave it out to send now.');
        }
        if (input.audience !== undefined && input.audience !== null) {
          throw new ClayError('invalid-argument', 'Pass sendAt to schedule or audience to send now, not both.');
        }
        body.sendAt = input.sendAt;
      } else {
        if (!Number.isSafeInteger(input.audience)) {
          throw new ClayError('invalid-argument', 'Pass `audience`: the confirmed subscriber count newsletter_status returned.');
        }
        body.audience = input.audience;
      }
      if (!given(input.issueId)) throw new ClayError('invalid-argument', 'Pass the issue id to send.');
      const { host, adapter, id, ref, kind } = await nodeFor(input);
      requireNewsletters(adapter);
      const result = await adapter.sendNewsletterIssue(kind, id, String(input.issueId), body);
      return { ref, host, issue: result.issue };
    },

    async cancel_newsletter_issue(input = {}) {
      refuseReadOnly();
      if (!given(input.issueId)) throw new ClayError('invalid-argument', 'Pass the issue id to cancel.');
      const { host, adapter, id, ref, kind } = await nodeFor(input);
      requireNewsletters(adapter);
      const result = await adapter.cancelNewsletterIssue(kind, id, String(input.issueId));
      return { ref, host, issue: result.issue };
    },

    async resume_newsletter_issue(input = {}) {
      refuseReadOnly();
      if (!given(input.issueId)) throw new ClayError('invalid-argument', 'Pass the issue id to resume.');
      const { host, adapter, id, ref, kind } = await nodeFor(input);
      requireNewsletters(adapter);
      const result = await adapter.resumeNewsletterIssue(kind, id, String(input.issueId));
      return { ref, host, issue: result.issue };
    },

    async set_comment_mode(input = {}) {
      refuseReadOnly();
      if (input.mode !== 'auto-clean' && input.mode !== 'pre-moderate-all') {
        throw new ClayError('invalid-argument', 'Say auto-clean or pre-moderate-all.');
      }
      if (input.scope !== undefined && input.scope !== 'page' && input.scope !== 'site') {
        throw new ClayError('invalid-argument', 'Say page or site for the scope.');
      }
      const { host, adapter, id, ref, kind } = await nodeFor(input);
      requireComments(adapter);
      const body = { mode: input.mode };
      if (kind === 'documents' && input.scope !== undefined) body.scope = input.scope;
      const result = await adapter.setCommentMode(kind, id, body);
      return { ref, host, mode: result.mode, scope: result.scope ?? null };
    },
    async query_analytics(input = {}) {
      const { host, adapter, id, ref, kind } = await nodeFor(input);
      if (!adapter.analytics) throw new ClayError('host-unavailable', 'Site analytics live on hyperclay.com only.');
      const query = { days: input.days, from: input.from, to: input.to, dim: input.dim, page: await resolveAnalyticsPage(input.page, input.host, input.account) };
      if (input.report === 'funnel') {
        if (!Array.isArray(input.steps) || input.steps.length < 2 || input.steps.length > 5 || !input.steps.every((step) => step && typeof step === 'object' && !Array.isArray(step))) {
          throw new ClayError('invalid-argument', 'A funnel needs 2 to 5 step objects.');
        }
        const steps = [];
        for (const step of input.steps) {
          if (step.kind !== 'page') {
            steps.push({ ...step });
            continue;
          }
          const pageNodeId = await resolveAnalyticsPage(step.page ?? step.pageNodeId, input.host, input.account);
          if (pageNodeId === undefined) {
            throw new ClayError('invalid-argument', 'A page step needs page or pageNodeId.', {
              hint: 'Name the HTML file as hyperclay:<id>, or pass the pageNodeId a saved funnel already has.',
            });
          }
          steps.push({ kind: 'page', pageNodeId });
        }
        const result = await adapter.analyticsFunnel(kind, id, { days: query.days, from: query.from, to: query.to, steps, windowMinutes: input.windowMinutes });
        return { ref, host, report: 'funnel', ...result };
      }
      const result = input.report === 'funnels'
        ? await adapter.analyticsFunnels(kind, id, query)
        : await adapter.analytics(kind, id, input.report, query);
      return { ref, host, report: input.report, ...result };
    },
    async create_document(input) {
      refuseReadOnly();
      const filePath = String(input.path ?? '').trim();
      if (!/\.(html|htmlclay)$/.test(filePath)) {
        throw new ClayError('invalid-argument', 'A new HTML file needs a path ending in .html, such as notes/plan.html.');
      }
      const { host, adapter } = hyperclayAdapterFor(input, 'putFile');
      const written = await adapter.putFile(filePath, Buffer.from(String(input.html ?? ''), 'utf8'), {
        create: true, account: input.account, ...(input.visibility ? { visibility: input.visibility } : {}),
      });
      return { host, ref: `hyperclay:${written.id}`, id: written.id, path: written.path, ...(written.url ? { url: written.url } : {}), ...(written.visibility ? { visibility: written.visibility } : {}), etag: written.etag, size: written.size, folders: written.folders ?? [] };
    },

    async publish_site(input = {}) {
      refuseReadOnly();
      const { host, adapter } = hyperclayAdapterFor(input, 'putFile');
      const to = String(input.to ?? '').replace(/^\/+|\/+$/g, '');
      if (!to || to.split('/').some((segment) => !segment || segment === '.' || segment === '..')) {
        throw new ClayError('invalid-argument', 'Name the folder in your account to publish to, such as demos/maya.');
      }
      const prune = input.prune === true;
      const pruneMax = input.pruneMax ?? PRUNE_MAX;
      if (input.pruneMax !== undefined && !prune) {
        throw new ClayError('invalid-argument', 'pruneMax goes with prune.');
      }
      if (!Number.isInteger(pruneMax) || pruneMax < 1 || pruneMax > PRUNE_LIMIT) {
        throw new ClayError('invalid-argument', `pruneMax is a whole number from 1 to ${PRUNE_LIMIT}.`);
      }
      if (prune) await adapter.requireTrash();
      if (input.subdomain) await adapter.requireDomains();
      const root = path.resolve(cwd, String(input.folder ?? ''));
      const { files, skipped } = await walkFolder(root);
      const { local, refused: refusedLocally } = await readLocal(files, to);
      const remoteFiles = await adapter.listAllFiles({ account: input.account, path: to });
      // A prune empties what the local folder lacks, so it runs only on a folder that is already a
      // site: a first publish into a plain folder full of other things must never clear it.
      if (prune && !remoteFiles.some((entry) => entry.path === `${to}/site.json` && entry.kind === 'file')) {
        throw new ClayError('prune-needs-site', `${to} is not a site on hyperclay.com yet, so nothing there can be pruned.`, {
          hint: 'Publish once without prune, check the folder with list_files, then publish again with prune.',
        });
      }
      if (!remoteFiles.length) await adapter.requireReach({ account: input.account, path: to });
      const plan = planPublish({ local, remote: remoteFiles, to });
      const refused = [...refusedLocally, ...plan.refused];
      const doomed = prune ? planPrune({ local, remote: remoteFiles, to, skipped, refused }) : [];
      const pruneView = () => (doomed.length > pruneMax
        ? { refused: 'too-many', count: doomed.length, max: pruneMax }
        : { count: doomed.length, max: pruneMax });
      const summary = {
        host,
        to,
        dryRun: input.dryRun === true,
        create: plan.steps.filter((step) => step.action === 'create').map((step) => step.path),
        replace: plan.steps.filter((step) => step.action === 'replace').map((step) => step.path),
        unchanged: plan.steps.filter((step) => step.action === 'unchanged').map((step) => step.path),
        remoteOnly: plan.remoteOnly,
        skipped,
        refused,
        ...(prune ? { trash: doomed.map((entry) => entry.path), prune: pruneView() } : {}),
      };
      if (input.visibility !== undefined || plan.steps.some((step) => step.action === 'create' && step.kind === 'document')) {
        await adapter.requireVisibility();
      }
      const filePaths = plan.steps.filter((step) => step.kind === 'file' && step.local).map((step) => step.path);
      if (input.dryRun === true) {
        if (visibilityFor(plan, input.visibility) !== 'private') return summary;
        return { ...summary, ...(filePaths.length ? { openFiles: filePaths, hint: PERHAPS_OPEN_FILES_HINT } : {}) };
      }
      const result = await runPublish({
        plan,
        to,
        subdomain: input.subdomain ?? null,
        refused,
        prune: prune ? { files: doomed, max: pruneMax } : null,
        visibility: input.visibility,
        remote: {
          putFile: (filePath, bytes, options) => adapter.putFile(filePath, bytes, { ...options, account: input.account }),
          listAllFiles: (folderPath) => adapter.listAllFiles({ account: input.account, path: folderPath }),
          trashFile: (filePath, etag) => adapter.trashFile(filePath, { account: input.account, etag }),
          claimSubdomain: async (sitePath, name) => {
            const { id } = await adapter.locateSite({ site: sitePath, account: input.account });
            return adapter.claimSiteSubdomain(id, name);
          },
        },
      });
      const missing = new Set([...result.failed.map((entry) => entry.path), ...result.pending]);
      const landed = result.privatePages.length || input.visibility === 'private' ? filePaths.filter((filePath) => !missing.has(filePath)) : [];
      // Whether a file is as private as the pages that show it is up to the server, and only the listing says it.
      const says = new Map();
      try {
        if (landed.length) for (const entry of await adapter.listAllFiles({ account: input.account, path: to })) says.set(entry.path, entry.visibility);
      } catch (error) {
        if (!(error instanceof ClayError)) throw error;
      }
      const saidOf = (filePath) => says.get(`${to}/${filePath}`);
      const openFiles = landed.filter((filePath) => saidOf(filePath) !== 'private');
      const openHint = openFiles.every((filePath) => saidOf(filePath) === 'public') ? OPEN_FILES_HINT : PERHAPS_OPEN_FILES_HINT;
      const hints = [...(result.privatePages.length ? [PRIVATE_PAGES_HINT] : []), ...(openFiles.length ? [openHint] : [])];
      let url = null;
      try {
        const view = await adapter.siteView({ site: to, account: input.account });
        url = view.address ?? view.url ?? null;
      } catch (error) {
        if (!(error instanceof ClayError)) throw error;
      }
      return {
        host,
        to,
        url,
        dryRun: false,
        created: result.created,
        replaced: result.replaced,
        unchanged: result.unchanged,
        failed: result.failed,
        pending: result.pending,
        remoteOnly: plan.remoteOnly,
        skipped,
        refused,
        subdomain: result.subdomain,
        ...(result.privatePages.length ? { privatePages: result.privatePages } : {}),
        ...(openFiles.length ? { openFiles } : {}),
        ...(hints.length ? { hint: hints.join(' ') } : {}),
        ...(prune ? { trashed: result.trashed, trashFailed: result.trashFailed, prune: result.prune } : {}),
      };
    },
  };
}
