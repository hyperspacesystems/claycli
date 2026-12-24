import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createActions } from '../src/actions.js';
import { ClayError } from '../src/errors.js';
import { createSession } from '../src/session.js';
import { resolveTarget } from '../src/target.js';

const ORIGINAL = `<!doctype html>
<html><head><title>Board</title></head>
<body>
<main id="board">
<h1>Board</h1>
<section class="card"><p>First card</p></section>
<section class="card"><p>Second card</p></section>
</main>
</body></html>
`;

const KEY = `hcak_${'a'.repeat(64)}`;

function nextEtag(prefix, current) {
  return `${prefix}${Number(current.slice(1)) + 1}`;
}

function fakeAdapter({ html = ORIGINAL } = {}) {
  const state = {
    html,
    etag: 'E1',
    data: { title: 'Notes' },
    dataEtag: 'D1',
    siteData: { name: 'Maya', nav: [] },
    siteDataEtag: 'S1',
    lastSaveEtag: null,
    uploads: [],
    remoteFiles: [],
    trashed: [],
  };
  const calls = {
    locate: 0,
    list: 0,
    read: 0,
    notModified: 0,
    readData: 0,
    writeData: 0,
    save: 0,
    versions: 0,
    version: 0,
    restore: 0,
    claimSubdomain: 0,
    releaseSubdomain: 0,
    locateSite: 0,
    claimSiteSubdomain: 0,
    releaseSiteSubdomain: 0,
    listSites: 0,
    listFiles: 0,
    addDomain: 0,
    domainStatus: 0,
    shareStatus: 0,
    createShareLink: 0,
    putFile: 0,
    listAllFiles: 0,
    newsletter: 0,
    readSiteData: 0,
    writeSiteData: 0,
    siteView: 0,
    listNewsletterIssues: 0,
    readNewsletterIssue: 0,
    createNewsletterDraft: 0,
    updateNewsletterDraft: 0,
    sendNewsletterTest: 0,
    setupNewsletter: 0,
    setNewsletterDomain: 0,
    sendNewsletterIssue: 0,
    cancelNewsletterIssue: 0,
    resumeNewsletterIssue: 0,
    setCommentMode: 0,
    analytics: 0,
    analyticsFunnels: 0,
    analyticsFunnel: 0,
    trashFile: 0,
    requireTrash: 0,
    requireDomains: 0,
    requireVisibility: 0,
    requireReach: 0,
    listTrash: 0,
    restoreFromTrash: 0,
  };

  const adapter = {
    async locate(target) {
      calls.locate += 1;
      const id = target.id ?? '1';
      return { id, ref: target.ref ?? `hyperclay:${id}` };
    },
    async list({ where, cursor } = {}) {
      calls.list += 1;
      return {
        documents: [
          {
            ref: 'hyperclay:1',
            host: 'hyperclay',
            name: 'index.html',
            url: 'https://hyperclay.com/d/1',
            path: 'index.html',
            updatedAt: '2024-01-01T00:00:00.000Z',
          },
        ],
        nextCursor: null,
        where,
        cursor,
      };
    },
    async read(id, { ifNoneMatch } = {}) {
      calls.read += 1;
      if (ifNoneMatch && ifNoneMatch === state.etag) {
        calls.notModified += 1;
        return { notModified: true, etag: ifNoneMatch };
      }
      return { id, etag: state.etag, html: state.html, size: state.html.length };
    },
    async readData() {
      calls.readData += 1;
      return { data: state.data, etag: state.dataEtag };
    },
    async writeData(id, { data, etag } = {}) {
      calls.writeData += 1;
      if (etag !== state.dataEtag) {
        throw new ClayError('conflict', 'The data changed.', { etag: state.dataEtag });
      }
      state.data = data;
      state.dataEtag = nextEtag('D', state.dataEtag);
      return { data: state.data, etag: state.dataEtag, changed: true, undoVersionId: 'vd' };
    },
    async save(id, { html: next, etag } = {}) {
      calls.save += 1;
      state.lastSaveEtag = etag;
      if (etag !== state.etag) {
        throw new ClayError('conflict', 'The document changed.', {
          etag: state.etag,
          hint: 'Read it again and redo the edit.',
        });
      }
      state.html = next;
      state.etag = nextEtag('E', state.etag);
      return { etag: state.etag, changed: true, undoVersionId: 'v2' };
    },
    async versions() {
      calls.versions += 1;
      return { versions: [{ id: 'v1', createdAt: '2024-01-01T00:00:00.000Z', kind: 'edit' }], nextBefore: null };
    },
    async version(id, versionId) {
      calls.version += 1;
      return { id: versionId, createdAt: '2024-01-01T00:00:00.000Z', etag: 'V9', html: '<h1>Old</h1>' };
    },
    async restore(id, versionId, { etag } = {}) {
      calls.restore += 1;
      if (etag !== state.etag) {
        throw new ClayError('conflict', 'The document changed.', { etag: state.etag });
      }
      state.etag = nextEtag('E', state.etag);
      return { etag: state.etag, changed: true, undoVersionId: 'vr' };
    },
    async claimSubdomain(id, subdomain) {
      calls.claimSubdomain += 1;
      state.subdomain = subdomain;
      return { subdomain, url: `https://${subdomain}.hyperclay.com`, changed: true, warnings: [{ code: 'dns-pending' }] };
    },
    async releaseSubdomain(id) {
      calls.releaseSubdomain += 1;
      const previousSubdomain = state.subdomain ?? 'my-tool';
      state.subdomain = null;
      return { subdomain: null, previousSubdomain, url: `https://acct_1.hyperclay.com/${id}.html`, changed: true, warnings: [] };
    },
    async locateSite({ site }) {
      calls.locateSite += 1;
      if (site !== 'demos/maya') throw new ClayError('not-found', 'No site folder there that this key can reach.');
      return { id: '42', ref: 'hyperclay:42' };
    },
    async claimSiteSubdomain(id, subdomain) {
      calls.claimSiteSubdomain += 1;
      state.siteSubdomain = { id, subdomain };
      return { subdomain, url: `https://${subdomain}.hyperclay.com`, changed: true, warnings: [] };
    },
    async releaseSiteSubdomain(id) {
      calls.releaseSiteSubdomain += 1;
      const previousSubdomain = state.siteSubdomain?.subdomain ?? 'maya';
      state.siteSubdomain = { id, subdomain: null };
      return { subdomain: null, previousSubdomain, url: 'https://acct_1.hyperclay.com/demos/maya/', changed: true, warnings: [] };
    },
    async listSites() {
      calls.listSites += 1;
      return { sites: [{ id: '42', ref: 'hyperclay:42', path: 'demos/maya' }], nextCursor: null };
    },
    async siteView({ site } = {}) {
      calls.siteView += 1;
      if (site !== 'demos/maya') throw new ClayError('not-found', 'No site folder there that this key can reach.');
      return {
        id: '42',
        ref: 'hyperclay:42',
        host: 'hyperclay',
        path: 'demos/maya',
        address: 'https://acct_1.hyperclay.com/demos/maya/',
        pages: 2,
      };
    },
    async readSiteData() {
      calls.readSiteData += 1;
      return { data: state.siteData, etag: state.siteDataEtag };
    },
    async writeSiteData(id, { data, replace = false, etag } = {}) {
      calls.writeSiteData += 1;
      state.siteWrite = { id, data, replace, etag };
      if (etag !== state.siteDataEtag) throw new ClayError('conflict', 'The site data changed.', { etag: state.siteDataEtag });
      state.siteData = data;
      state.siteDataEtag = nextEtag('S', state.siteDataEtag);
      return { etag: state.siteDataEtag, changed: true, pages: { updated: 1, failed: [] } };
    },
    async listFiles({ path }) {
      calls.listFiles += 1;
      return { account: 'ann', path, files: [], nextCursor: null };
    },
    async addDomain(kind, id, { domain, alsoWww }) {
      calls.addDomain += 1;
      state.domain = { kind, id, domain, alsoWww };
      return { domain: { id: 5, domain, status: 'pending', dnsRecords: [] }, changed: true, warnings: [] };
    },
    async domainStatus(kind, id) {
      calls.domainStatus += 1;
      return { domains: [{ id: 5, domain: 'maya.example', status: 'pending' }] };
    },
    async shareStatus(id) {
      calls.shareStatus += 1;
      state.shareStatusId = id;
      return {
        address: 'https://augustatools.com/job-pages-indexing',
        visibility: 'private',
        links: {
          view: null,
          edit: { mode: 'edit', url: 'https://augustatools.com/job-pages-indexing?token=t1', createdAt: '2026-12-02T15:04:05.000Z' },
        },
      };
    },
    async createShareLink(id, mode) {
      calls.createShareLink += 1;
      state.shareLink = { id, mode };
      return {
        link: { mode, url: `https://augustatools.com/job-pages-indexing?token=${mode}`, createdAt: '2026-12-02T15:04:05.000Z' },
        created: true,
        visibility: 'private',
        warnings: [{ code: 'checking', message: 'Checking the address.' }],
      };
    },
    async newsletter(kind, id) {
      calls.newsletter += 1;
      state.newsletterTarget = { kind, id };
      if (state.newsletterError) throw state.newsletterError;
      return { newsletter: { name: 'Notes', confirmed: 2, pending: 1 } };
    },
    async listNewsletterIssues(kind, id) {
      calls.listNewsletterIssues += 1;
      return { issues: [{ id: 9, subject: 'Hello', status: 'draft', version: 1 }] };
    },
    async readNewsletterIssue(kind, id, issueId) {
      calls.readNewsletterIssue += 1;
      state.readIssue = { kind, id, issueId };
      return { issue: { id: Number(issueId), subject: 'Hello', version: 1 } };
    },
    async createNewsletterDraft(kind, id, fields) {
      calls.createNewsletterDraft += 1;
      state.newsletterDraft = fields;
      return { issue: { id: 10, status: 'draft', version: 1, ...fields } };
    },
    async updateNewsletterDraft(kind, id, issueId, fields) {
      calls.updateNewsletterDraft += 1;
      state.newsletterUpdate = { kind, id, issueId, fields };
      return { issue: { id: Number(issueId), status: 'draft', ...fields } };
    },
    async sendNewsletterTest(kind, id, issueId) {
      calls.sendNewsletterTest += 1;
      state.newsletterTest = { kind, id, issueId };
      return { sent: true };
    },
    async setupNewsletter(kind, id, body) {
      calls.setupNewsletter += 1;
      state.newsletterSetup = { kind, id, body };
      return { newsletter: { name: 'Notes', ...body } };
    },
    async setNewsletterDomain(kind, id, body) {
      calls.setNewsletterDomain += 1;
      state.newsletterDomain = { kind, id, body };
      return { domain: { domain: body.domain ?? 'mail.example.com', records: [] } };
    },
    async sendNewsletterIssue(kind, id, issueId, body) {
      calls.sendNewsletterIssue += 1;
      state.newsletterSend = { kind, id, issueId, body };
      return { issue: { id: Number(issueId), status: body.sendAt === undefined ? 'sending' : 'queued' } };
    },
    async cancelNewsletterIssue(kind, id, issueId) {
      calls.cancelNewsletterIssue += 1;
      state.newsletterCancel = { kind, id, issueId };
      return { issue: { id: Number(issueId), status: 'canceled' } };
    },
    async resumeNewsletterIssue(kind, id, issueId) {
      calls.resumeNewsletterIssue += 1;
      state.newsletterResume = { kind, id, issueId };
      return { issue: { id: Number(issueId), status: 'sending' } };
    },
    async listComments() {
      return { comments: state.comments ?? [], nextAfter: state.nextAfter ?? null };
    },
    async setCommentMode(kind, id, body) {
      calls.setCommentMode += 1;
      state.commentMode = { kind, id, body };
      return { mode: body.mode, scope: body.scope ?? null };
    },
    async analytics(kind, id, report, query) {
      calls.analytics += 1;
      state.analyticsQuery = { kind, id, report, query };
      return { range: { days: 7 }, data: { rows: [{ dim: 'campaign', value: 'issue-3', visits: 4 }] } };
    },
    async analyticsFunnels(kind, id, query) {
      calls.analyticsFunnels += 1;
      state.analyticsFunnelsQuery = { kind, id, query };
      return { funnels: [{ id: 1, name: 'Signup' }] };
    },
    async analyticsFunnel(kind, id, body) {
      calls.analyticsFunnel += 1;
      state.analyticsFunnelBody = body;
      return { funnel: { steps: body.steps.length, visitors: 3 } };
    },
    async putFile(filePath, bytes, options = {}) {
      calls.putFile += 1;
      state.uploads.push([filePath, options.create ? 'create' : `replace:${options.etag}`, options.account ?? null]);
      return { path: filePath, etag: 'U1', changed: true, created: options.create };
    },
    async listAllFiles({ path: folderPath } = {}) {
      calls.listAllFiles += 1;
      return state.remoteFiles.filter((entry) => entry.path.startsWith(`${folderPath}/`));
    },
    async requireTrash() {
      calls.requireTrash += 1;
      if (state.trashRefused) throw state.trashRefused;
    },
    async requireVisibility() {
      calls.requireVisibility += 1;
      if (state.visibilityRefused) throw state.visibilityRefused;
    },
    async requireReach({ path: folderPath }) {
      calls.requireReach += 1;
      if (state.reachRefused) throw state.reachRefused;
      state.reached = folderPath;
    },
    async requireDomains() {
      calls.requireDomains += 1;
      if (state.domainsRefused) throw state.domainsRefused;
    },
    async trashFile(filePath, options = {}) {
      calls.trashFile += 1;
      state.trashed.push([filePath, options.etag, options.account ?? null]);
      return { id: '9', kind: 'file', path: filePath, trashed: true, restoreBy: '2027-01-14T12:00:00.000Z' };
    },
    async listTrash({ account, path: folderPath, cursor } = {}) {
      calls.listTrash += 1;
      state.listTrashQuery = { account, path: folderPath, cursor };
      return { account: 'ann', path: folderPath, items: [], nextCursor: null };
    },
    async restoreFromTrash(id) {
      calls.restoreFromTrash += 1;
      return { id: String(id), kind: 'document', path: 'demos/maya/old.html', etag: 'R1', size: 10, restored: true, warnings: [] };
    },
  };

  return { state, calls, adapter };
}

function actionsFor(fake, options = {}) {
  const resolve = async (document, { host } = {}) => {
    if (document === 'hyperclay:1') return { host: 'hyperclay', id: '1', ref: 'hyperclay:1' };
    return resolveTarget(document, {
      hostOverride: host ?? null,
      discovered: { htmlClay: null, hyperclayLocal: null, clay: null },
    });
  };
  return createActions({ adapters: { hyperclay: fake.adapter }, resolve, ...options });
}

test('save_document before any read refuses read-first', async () => {
  const fake = fakeAdapter();
  const actions = actionsFor(fake);

  await assert.rejects(actions.save_document({ document: 'hyperclay:1', html: '<p>Hi</p>' }), (error) => {
    assert.equal(error.code, 'read-first');
    return true;
  });

  assert.equal(fake.calls.save, 0);
});

test('save_document after a read sends the read etag', async () => {
  const fake = fakeAdapter();
  const actions = actionsFor(fake);

  const read = await actions.read_document({ document: 'hyperclay:1' });
  assert.equal(read.etag, 'E1');

  const saved = await actions.save_document({ document: 'hyperclay:1', html: '<h1>New</h1>' });
  assert.equal(saved.etag, 'E2');
  assert.equal(saved.changed, true);
  assert.equal(fake.calls.save, 1);
  assert.equal(fake.state.lastSaveEtag, 'E1');
  assert.equal(fake.state.html, '<h1>New</h1>');
});

test('explicitEtag refuses a save without an etag even after a read', async () => {
  const fake = fakeAdapter();
  const actions = actionsFor(fake, { explicitEtag: true });

  await actions.read_document({ document: 'hyperclay:1' });

  await assert.rejects(actions.save_document({ document: 'hyperclay:1', html: '<p>Hi</p>' }), (error) => {
    assert.equal(error.code, 'read-first');
    assert.match(error.hint, /--if-match/);
    return true;
  });

  assert.equal(fake.calls.save, 0);
});

test('edit_document applies one unique edit and saves it', async () => {
  const fake = fakeAdapter();
  const actions = actionsFor(fake);

  await actions.read_document({ document: 'hyperclay:1' });
  const expected = ORIGINAL.replace('First card', 'Edited card');

  const result = await actions.edit_document({
    document: 'hyperclay:1',
    edits: [{ find: 'First card', replace: 'Edited card' }],
  });

  assert.equal(result.changed, true);
  assert.equal(result.etag, 'E2');
  assert.equal(result.chars, expected.length);
  assert.equal(fake.state.html, expected);
  assert.equal(fake.state.lastSaveEtag, 'E1');
});

test('edit_document refuses a conflict before saving when the document moved on', async () => {
  const fake = fakeAdapter();
  const actions = actionsFor(fake);

  await actions.read_data({ document: 'hyperclay:1' });
  fake.state.etag = 'E9';

  await assert.rejects(
    actions.edit_document({ document: 'hyperclay:1', edits: [{ find: 'First card', replace: 'Edited' }] }),
    (error) => {
      assert.equal(error.code, 'conflict');
      assert.equal(error.etag, 'E9');
      return true;
    },
  );

  assert.equal(fake.calls.save, 0);
});

test('three selects on one version transfer the html once', async () => {
  const fake = fakeAdapter();
  const actions = actionsFor(fake);

  const first = await actions.read_document({ document: 'hyperclay:1', select: 'main' });
  const second = await actions.read_document({ document: 'hyperclay:1', select: 'section.card' });
  const third = await actions.read_document({ document: 'hyperclay:1', select: 'h1' });

  assert.equal(first.count, 1);
  assert.equal(second.count, 2);
  assert.equal(third.count, 1);
  assert.equal(third.matches[0].html, '<h1>Board</h1>');
  assert.equal(fake.calls.read, 3);
  assert.equal(fake.calls.notModified, 2);
});

test('a document larger than maxChars comes back as an outline', async () => {
  const big = `<html><body><main id="board"><p>${'x'.repeat(300)}</p></main></body></html>`;
  const fake = fakeAdapter({ html: big });
  const actions = actionsFor(fake);

  const result = await actions.read_document({ document: 'hyperclay:1', maxChars: 50 });

  assert.equal(result.tooLarge, true);
  assert.equal(result.size, big.length);
  assert.ok(Array.isArray(result.outline));
  assert.ok(result.outline.length > 0);
  assert.match(result.hint, /outline_document/);
  assert.equal('html' in result, false);
});

test('read-only mode refuses every write and calls nothing', async () => {
  const fake = fakeAdapter();
  const actions = actionsFor(fake, { readOnly: true });
  const document = 'hyperclay:1';

  const writes = [
    () => actions.write_data({ document, data: { title: 'x' } }),
    () => actions.edit_document({ document, edits: [{ find: 'First card', replace: 'x' }] }),
    () => actions.save_document({ document, html: '<p>x</p>' }),
    () => actions.restore_version({ document, version: 'v1' }),
    () => actions.claim_subdomain({ document, subdomain: 'my-tool' }),
    () => actions.claim_subdomain({ site: 'demos/maya', subdomain: 'x' }),
    () => actions.release_subdomain({ document }),
    () => actions.release_subdomain({ site: 'demos/maya' }),
    () => actions.add_domain({ site: 'demos/maya', domain: 'a.example' }),
    () => actions.share_status({ document: 'hyperclay:1' }),
    () => actions.create_share_link({ document: 'hyperclay:1', mode: 'view' }),
    () => actions.publish_site({ folder: '.', to: 'x' }),
    () => actions.trash_file({ path: 'demos/maya/old.html', etag: 'P1' }),
    () => actions.restore_from_trash({ id: '9' }),
  ];

  for (const write of writes) {
    await assert.rejects(write(), (error) => {
      assert.equal(error.code, 'read-only-mode');
      assert.equal(error.message, 'This server was started read-only.');
      return true;
    });
  }

  for (const [name, count] of Object.entries(fake.calls)) {
    assert.equal(count, 0, `${name} was called`);
  }
});

test('create_newsletter_draft sends only draft fields', async () => {
  const fake = fakeAdapter();
  const actions = actionsFor(fake);

  const result = await actions.create_newsletter_draft({
    site: 'demos/maya',
    subject: 'Hello',
    preheader: 'A look inside',
    format: 'markdown',
    source: '# Hello',
    slug: 'hello',
    status: 'sent',
    audience: 5,
  });

  assert.equal(fake.calls.createNewsletterDraft, 1);
  assert.deepEqual(fake.state.newsletterDraft, {
    subject: 'Hello',
    preheader: 'A look inside',
    format: 'markdown',
    source: '# Hello',
    slug: 'hello',
  });
  assert.equal(result.ref, 'hyperclay:42');
  assert.equal(result.host, 'hyperclay');
  assert.equal(result.issue.id, 10);
  assert.equal(result.issue.status, 'draft');
});

test('fromPage resolves to the page id', async () => {
  const fake = fakeAdapter();
  const actions = actionsFor(fake);

  await actions.create_newsletter_draft({ document: 'hyperclay:1', fromPage: 'hyperclay:5', subject: 'Hello' });

  assert.deepEqual(fake.state.newsletterDraft, { subject: 'Hello', fromPageNodeId: 5 });
});

test('update_newsletter_draft needs a version', async () => {
  const fake = fakeAdapter();
  const actions = actionsFor(fake);

  await assert.rejects(actions.update_newsletter_draft({ document: 'hyperclay:1', issueId: '9', subject: 'Hello' }), (error) => {
    assert.equal(error.code, 'invalid-argument');
    assert.match(error.message, /version/);
    return true;
  });

  assert.equal(fake.calls.updateNewsletterDraft, 0);

  const updated = await actions.update_newsletter_draft({ document: 'hyperclay:1', issueId: '9', subject: 'Hello', version: 3, fromPage: 'hyperclay:5' });
  assert.equal(updated.issue.subject, 'Hello');
  assert.deepEqual(fake.state.newsletterUpdate, {
    kind: 'documents',
    id: '1',
    issueId: '9',
    fields: { subject: 'Hello', version: 3 },
  });
});

test('read-only refuses the newsletter and comment writes', async () => {
  const fake = fakeAdapter();
  const actions = actionsFor(fake, { readOnly: true });
  const document = 'hyperclay:1';

  const writes = [
    () => actions.create_newsletter_draft({ document, subject: 'Hello' }),
    () => actions.update_newsletter_draft({ document, issueId: '9', subject: 'Hello', version: 2 }),
    () => actions.send_newsletter_test({ document, issueId: '9' }),
    () => actions.setup_newsletter({ document, op: 'create' }),
    () => actions.set_newsletter_domain({ document, op: 'set', domain: 'mail.example.com' }),
    () => actions.send_newsletter_issue({ document, issueId: '9', version: 2, audience: 3 }),
    () => actions.cancel_newsletter_issue({ document, issueId: '9' }),
    () => actions.resume_newsletter_issue({ document, issueId: '9' }),
    () => actions.set_comment_mode({ document, mode: 'auto-clean' }),
  ];

  for (const write of writes) {
    await assert.rejects(write(), (error) => {
      assert.equal(error.code, 'read-only-mode');
      return true;
    });
  }

  assert.equal(fake.calls.createNewsletterDraft, 0);
  assert.equal(fake.calls.updateNewsletterDraft, 0);
  assert.equal(fake.calls.sendNewsletterTest, 0);
  assert.equal(fake.calls.setupNewsletter, 0);
  assert.equal(fake.calls.setNewsletterDomain, 0);
  assert.equal(fake.calls.sendNewsletterIssue, 0);
  assert.equal(fake.calls.cancelNewsletterIssue, 0);
  assert.equal(fake.calls.resumeNewsletterIssue, 0);
  assert.equal(fake.calls.setCommentMode, 0);

  const status = await actions.newsletter_status({ document });
  assert.equal(status.newsletter.name, 'Notes');
  const issues = await actions.list_newsletter_issues({ document });
  assert.equal(issues.issues[0].subject, 'Hello');
  const read = await actions.read_newsletter_issue({ document, issueId: 9 });
  assert.equal(read.issue.id, 9);
});

test('setup_newsletter sends only the settings it was given', async () => {
  const fake = fakeAdapter();
  const actions = actionsFor(fake);

  await assert.rejects(actions.setup_newsletter({ document: 'hyperclay:1', op: 'delete' }), (error) => {
    assert.equal(error.code, 'invalid-argument');
    assert.equal(error.message, 'Say create or save.');
    return true;
  });
  assert.equal(fake.calls.setupNewsletter, 0);

  const created = await actions.setup_newsletter({
    site: 'demos/maya',
    op: 'create',
    name: 'Notes',
    fromName: 'Ann',
    replyTo: 'ann@example.com',
    postalAddress: '1 Main Street',
    welcomeEnabled: true,
    welcomeSubject: 'Welcome',
    welcomeSource: 'Thanks for subscribing.',
    audience: 5,
  });

  assert.equal(created.ref, 'hyperclay:42');
  assert.equal(created.host, 'hyperclay');
  assert.equal(created.newsletter.name, 'Notes');
  assert.deepEqual(fake.state.newsletterSetup, {
    kind: 'sites',
    id: '42',
    body: {
      op: 'create',
      name: 'Notes',
      fromName: 'Ann',
      replyTo: 'ann@example.com',
      postalAddress: '1 Main Street',
      welcomeEnabled: true,
      welcomeSubject: 'Welcome',
      welcomeSource: 'Thanks for subscribing.',
    },
  });
});

test('set_newsletter_domain needs a domain to set and passes fromLocalPart', async () => {
  const fake = fakeAdapter();
  const actions = actionsFor(fake);

  await assert.rejects(actions.set_newsletter_domain({ document: 'hyperclay:1', op: 'set' }), (error) => {
    assert.equal(error.code, 'invalid-argument');
    return true;
  });
  await assert.rejects(actions.set_newsletter_domain({ document: 'hyperclay:1', op: 'remove', domain: 'a.example' }), (error) => {
    assert.equal(error.code, 'invalid-argument');
    return true;
  });
  assert.equal(fake.calls.setNewsletterDomain, 0);

  const set = await actions.set_newsletter_domain({ document: 'hyperclay:1', op: 'set', domain: 'mail.example.com', fromLocalPart: 'news' });
  assert.equal(set.domain.domain, 'mail.example.com');
  assert.deepEqual(fake.state.newsletterDomain, {
    kind: 'documents',
    id: '1',
    body: { op: 'set', domain: 'mail.example.com', fromLocalPart: 'news' },
  });

  await actions.set_newsletter_domain({ site: 'demos/maya', op: 'verify' });
  assert.deepEqual(fake.state.newsletterDomain, { kind: 'sites', id: '42', body: { op: 'verify' } });
});

test('send_newsletter_issue needs an audience to send now', async () => {
  const fake = fakeAdapter();
  const actions = actionsFor(fake);

  await assert.rejects(actions.send_newsletter_issue({ document: 'hyperclay:1', issueId: 9, version: 3 }), (error) => {
    assert.equal(error.code, 'invalid-argument');
    assert.match(error.message, /audience/);
    return true;
  });
  assert.equal(fake.calls.sendNewsletterIssue, 0);

  await assert.rejects(actions.send_newsletter_issue({ document: 'hyperclay:1', issueId: 9, audience: 12 }), (error) => {
    assert.equal(error.code, 'invalid-argument');
    assert.match(error.message, /version/);
    return true;
  });
  assert.equal(fake.calls.sendNewsletterIssue, 0);

  const sent = await actions.send_newsletter_issue({ document: 'hyperclay:1', issueId: 9, version: 3, audience: 12 });
  assert.equal(sent.issue.status, 'sending');
  assert.deepEqual(fake.state.newsletterSend, {
    kind: 'documents',
    id: '1',
    issueId: '9',
    body: { version: 3, audience: 12 },
  });

  const scheduled = await actions.send_newsletter_issue({ site: 'demos/maya', issueId: 9, version: 3, sendAt: '2026-12-20T10:00:00Z' });
  assert.equal(scheduled.issue.status, 'queued');
  assert.deepEqual(fake.state.newsletterSend, {
    kind: 'sites',
    id: '42',
    issueId: '9',
    body: { version: 3, sendAt: '2026-12-20T10:00:00Z' },
  });
});

test('send_newsletter_issue refuses sendAt together with audience, and a blank sendAt', async () => {
  const fake = fakeAdapter();
  const actions = actionsFor(fake);

  await assert.rejects(
    actions.send_newsletter_issue({
      document: 'hyperclay:1',
      issueId: 9,
      version: 3,
      sendAt: '2026-12-20T10:00:00Z',
      audience: 12,
    }),
    (error) => {
      assert.equal(error.code, 'invalid-argument');
      return true;
    },
  );
  assert.equal(fake.calls.sendNewsletterIssue, 0);

  await assert.rejects(
    actions.send_newsletter_issue({ document: 'hyperclay:1', issueId: 9, version: 3, sendAt: '' }),
    (error) => {
      assert.equal(error.code, 'invalid-argument');
      assert.match(error.message, /sendAt/);
      return true;
    },
  );
  assert.equal(fake.calls.sendNewsletterIssue, 0);
});

test('cancel_newsletter_issue and resume_newsletter_issue pass the issue id', async () => {
  const fake = fakeAdapter();
  const actions = actionsFor(fake);

  const canceled = await actions.cancel_newsletter_issue({ site: 'demos/maya', issueId: 9 });
  assert.equal(canceled.issue.status, 'canceled');
  assert.deepEqual(fake.state.newsletterCancel, { kind: 'sites', id: '42', issueId: '9' });

  const resumed = await actions.resume_newsletter_issue({ document: 'hyperclay:1', issueId: 9 });
  assert.equal(resumed.issue.status, 'sending');
  assert.deepEqual(fake.state.newsletterResume, { kind: 'documents', id: '1', issueId: '9' });

  await assert.rejects(actions.cancel_newsletter_issue({ document: 'hyperclay:1' }), (error) => error.code === 'invalid-argument');
  await assert.rejects(actions.resume_newsletter_issue({ document: 'hyperclay:1' }), (error) => error.code === 'invalid-argument');
  assert.equal(fake.calls.cancelNewsletterIssue, 1);
  assert.equal(fake.calls.resumeNewsletterIssue, 1);
});

test('set_comment_mode sends the mode, and a scope only for a document', async () => {
  const fake = fakeAdapter();
  const actions = actionsFor(fake);

  await assert.rejects(actions.set_comment_mode({ document: 'hyperclay:1', mode: 'auto' }), (error) => {
    assert.equal(error.code, 'invalid-argument');
    return true;
  });
  await assert.rejects(actions.set_comment_mode({ document: 'hyperclay:1', mode: 'auto-clean', scope: 'thread' }), (error) => {
    assert.equal(error.code, 'invalid-argument');
    return true;
  });
  assert.equal(fake.calls.setCommentMode, 0);

  const page = await actions.set_comment_mode({ document: 'hyperclay:1', mode: 'pre-moderate-all', scope: 'page' });
  assert.equal(page.mode, 'pre-moderate-all');
  assert.equal(page.scope, 'page');
  assert.deepEqual(fake.state.commentMode, { kind: 'documents', id: '1', body: { mode: 'pre-moderate-all', scope: 'page' } });

  await actions.set_comment_mode({ site: 'demos/maya', mode: 'auto-clean', scope: 'site' });
  assert.deepEqual(fake.state.commentMode, { kind: 'sites', id: '42', body: { mode: 'auto-clean' } });
});

test('query_analytics reads a report with its range and breakdown', async () => {
  const fake = fakeAdapter();
  const actions = actionsFor(fake);

  const result = await actions.query_analytics({ document: 'hyperclay:1', report: 'sources', dim: 'campaign', days: 7 });

  assert.equal(fake.calls.analytics, 1);
  assert.equal(fake.state.analyticsQuery.kind, 'documents');
  assert.equal(fake.state.analyticsQuery.id, '1');
  assert.equal(fake.state.analyticsQuery.report, 'sources');
  assert.equal(fake.state.analyticsQuery.query.days, 7);
  assert.equal(fake.state.analyticsQuery.query.dim, 'campaign');
  assert.equal(result.report, 'sources');
  assert.equal(result.ref, 'hyperclay:1');
  assert.equal(result.host, 'hyperclay');
  assert.deepEqual(result.data.rows, [{ dim: 'campaign', value: 'issue-3', visits: 4 }]);
});

test('query_analytics posts a funnel with page steps turned into ids', async () => {
  const fake = fakeAdapter();
  const actions = actionsFor(fake);

  const result = await actions.query_analytics({
    site: 'demos/maya',
    report: 'funnel',
    days: 14,
    steps: [{ kind: 'page', page: 'hyperclay:12' }, { kind: 'goal', name: 'Subscribe' }],
    windowMinutes: 30,
  });

  assert.equal(fake.calls.analyticsFunnel, 1);
  assert.equal(fake.state.analyticsFunnelBody.days, 14);
  assert.equal(fake.state.analyticsFunnelBody.windowMinutes, 30);
  assert.deepEqual(fake.state.analyticsFunnelBody.steps, [{ kind: 'page', pageNodeId: 12 }, { kind: 'goal', name: 'Subscribe' }]);
  assert.equal(result.report, 'funnel');
  assert.equal(result.ref, 'hyperclay:42');

  await assert.rejects(
    actions.query_analytics({
      site: 'demos/maya',
      report: 'funnel',
      steps: [{ kind: 'page', page: 'demos/x' }, { kind: 'goal', name: 'Subscribe' }],
    }),
    (error) => {
      assert.equal(error.code, 'not-found');
      return true;
    },
  );
  assert.equal(fake.calls.analyticsFunnel, 1);
});

test('query_analytics keeps a saved funnel page step pageNodeId', async () => {
  const fake = fakeAdapter();
  const actions = actionsFor(fake);

  await actions.query_analytics({
    site: 'demos/maya',
    report: 'funnel',
    steps: [{ kind: 'page', pageNodeId: 12 }, { kind: 'scroll', min: 0.5 }],
  });

  assert.deepEqual(fake.state.analyticsFunnelBody.steps, [{ kind: 'page', pageNodeId: 12 }, { kind: 'scroll', min: 0.5 }]);
});

test('query_analytics resolves a page URL to its node id', async () => {
  const fake = fakeAdapter();
  fake.adapter.locate = async () => ({ id: '77', ref: 'hyperclay:77' });
  const actions = actionsFor(fake);

  await actions.query_analytics({ site: 'demos/maya', report: 'pages', page: 'https://maya.hyperclay.com/pricing.html' });

  assert.equal(fake.state.analyticsQuery.query.page, 77);
});

test('query_analytics refuses malformed funnel steps as invalid arguments', async () => {
  const fake = fakeAdapter();
  const actions = actionsFor(fake);

  for (const steps of [{}, [null], [{ kind: 'page', page: 'hyperclay:12' }]]) {
    await assert.rejects(
      actions.query_analytics({ site: 'demos/maya', report: 'funnel', steps }),
      (error) => {
        assert.equal(error.code, 'invalid-argument');
        return true;
      },
    );
  }
  assert.equal(fake.calls.analyticsFunnel, 0);
});

test('query_analytics is allowed in read-only mode', async () => {
  const fake = fakeAdapter();
  const actions = actionsFor(fake, { readOnly: true });

  const result = await actions.query_analytics({ site: 'demos/maya', report: 'funnels' });

  assert.equal(fake.calls.analyticsFunnels, 1);
  assert.equal(result.report, 'funnels');
  assert.equal(result.funnels.length, 1);
});

test('claim_subdomain returns the subdomain, url, changed and warnings', async () => {
  const fake = fakeAdapter();
  const actions = actionsFor(fake);

  const result = await actions.claim_subdomain({ document: 'hyperclay:1', subdomain: 'my-tool' });

  assert.deepEqual(result, {
    ref: 'hyperclay:1',
    host: 'hyperclay',
    subdomain: 'my-tool',
    url: 'https://my-tool.hyperclay.com',
    changed: true,
    warnings: [{ code: 'dns-pending' }],
  });
  assert.equal(fake.calls.claimSubdomain, 1);
  assert.equal(fake.state.subdomain, 'my-tool');
  assert.equal(fake.state.etag, 'E1');
  assert.equal(result.etag, undefined);
});

test('claim_subdomain claims a site folder by its path', async () => {
  const fake = fakeAdapter();
  const actions = actionsFor(fake);

  const result = await actions.claim_subdomain({ site: 'demos/maya', subdomain: 'maya' });

  assert.deepEqual(result, {
    ref: 'hyperclay:42', host: 'hyperclay', subdomain: 'maya', url: 'https://maya.hyperclay.com', changed: true, warnings: [],
  });
  assert.deepEqual(fake.state.siteSubdomain, { id: '42', subdomain: 'maya' });
  assert.equal(fake.calls.claimSubdomain, 0);
});

test('claim_subdomain and add_domain need exactly one of document and site', async () => {
  const fake = fakeAdapter();
  const actions = actionsFor(fake);
  for (const input of [{ subdomain: 'x' }, { document: 'hyperclay:1', site: 'demos/maya', subdomain: 'x' }]) {
    await assert.rejects(actions.claim_subdomain(input), (error) => error.code === 'invalid-argument');
  }
  for (const input of [{}, { document: 'hyperclay:1', site: 'demos/maya' }]) {
    await assert.rejects(actions.release_subdomain(input), (error) => error.code === 'invalid-argument');
  }
  await assert.rejects(actions.add_domain({ domain: 'a.example' }), (error) => error.code === 'invalid-argument');
  assert.equal(fake.calls.claimSiteSubdomain + fake.calls.claimSubdomain + fake.calls.releaseSiteSubdomain + fake.calls.releaseSubdomain + fake.calls.addDomain, 0);
});

test('release_subdomain releases a document and a site folder, and refuses local hosts with host-unavailable', async () => {
  const fake = fakeAdapter();
  const actions = actionsFor(fake);

  const docResult = await actions.release_subdomain({ document: 'hyperclay:1' });
  assert.deepEqual(docResult, {
    ref: 'hyperclay:1',
    host: 'hyperclay',
    subdomain: null,
    previousSubdomain: 'my-tool',
    url: 'https://acct_1.hyperclay.com/1.html',
    changed: true,
    warnings: [],
  });
  assert.equal(fake.calls.releaseSubdomain, 1);

  const siteResult = await actions.release_subdomain({ site: 'demos/maya' });
  assert.deepEqual(siteResult, {
    ref: 'hyperclay:42',
    host: 'hyperclay',
    subdomain: null,
    previousSubdomain: 'maya',
    url: 'https://acct_1.hyperclay.com/demos/maya/',
    changed: true,
    warnings: [],
  });
  assert.equal(fake.calls.releaseSiteSubdomain, 1);

  const localActions = createActions({
    adapters: { htmlclay: { async locate(target) { return { id: 'p_1', ref: target.ref ?? '/tmp/a.html' }; } } },
    resolve: async () => ({ host: 'htmlclay', id: 'p_1', ref: '/tmp/a.html' }),
  });
  await assert.rejects(localActions.release_subdomain({ document: '/tmp/a.html' }), (error) => error.code === 'host-unavailable');
  await assert.rejects(localActions.claim_subdomain({ document: '/tmp/a.html', subdomain: 'a' }), (error) => error.code === 'host-unavailable');
});

test('add_domain adds a domain to a site folder and to a document', async () => {
  const fake = fakeAdapter();
  const actions = actionsFor(fake);

  const viaSite = await actions.add_domain({ site: 'demos/maya', domain: 'maya.example', alsoWww: true });

  assert.deepEqual(viaSite, {
    ref: 'hyperclay:42',
    host: 'hyperclay',
    domain: { id: 5, domain: 'maya.example', status: 'pending', dnsRecords: [] },
    changed: true,
    warnings: [],
  });
  assert.deepEqual(fake.state.domain, { kind: 'sites', id: '42', domain: 'maya.example', alsoWww: true });

  await actions.add_domain({ document: 'hyperclay:1', domain: 'a.example' });

  assert.deepEqual(fake.state.domain, { kind: 'documents', id: '1', domain: 'a.example', alsoWww: false });
  assert.equal(fake.calls.addDomain, 2);
});

test('domain_status answers the domains for a site folder', async () => {
  const fake = fakeAdapter();
  const actions = actionsFor(fake);

  const result = await actions.domain_status({ site: 'demos/maya' });

  assert.deepEqual(result, { ref: 'hyperclay:42', host: 'hyperclay', domains: [{ id: 5, domain: 'maya.example', status: 'pending' }] });
  assert.equal(fake.calls.domainStatus, 1);
});

test('create_share_link needs a view or edit mode before any request', async () => {
  const fake = fakeAdapter();
  const actions = actionsFor(fake);

  await assert.rejects(actions.create_share_link({ document: 'hyperclay:1' }), (error) => {
    assert.equal(error.code, 'invalid-argument');
    return true;
  });
  await assert.rejects(actions.create_share_link({ document: 'hyperclay:1', mode: 'admin' }), (error) => {
    assert.equal(error.code, 'invalid-argument');
    return true;
  });

  assert.equal(fake.calls.createShareLink, 0);
  assert.equal(fake.calls.locate, 0);
});

test('create_share_link answers the link it got and whether it was new', async () => {
  const fake = fakeAdapter();
  const actions = actionsFor(fake);

  const result = await actions.create_share_link({ document: 'hyperclay:1', mode: 'edit' });

  assert.deepEqual(result, {
    ref: 'hyperclay:1',
    host: 'hyperclay',
    mode: 'edit',
    url: 'https://augustatools.com/job-pages-indexing?token=edit',
    created: true,
    visibility: 'private',
    warnings: [{ code: 'checking', message: 'Checking the address.' }],
  });
  assert.deepEqual(fake.state.shareLink, { id: '1', mode: 'edit' });
  assert.equal(fake.calls.createShareLink, 1);
});

test('share_status answers the address, visibility and the live links', async () => {
  const fake = fakeAdapter();
  const actions = actionsFor(fake);

  const result = await actions.share_status({ document: 'hyperclay:1' });

  assert.deepEqual(result, {
    ref: 'hyperclay:1',
    host: 'hyperclay',
    address: 'https://augustatools.com/job-pages-indexing',
    visibility: 'private',
    links: {
      view: null,
      edit: { mode: 'edit', url: 'https://augustatools.com/job-pages-indexing?token=t1', createdAt: '2026-12-02T15:04:05.000Z' },
    },
  });
  assert.equal(fake.calls.shareStatus, 1);
  assert.equal(fake.state.shareStatusId, '1');
});

test('share links are refused on a local file with host-unavailable', async () => {
  const fake = fakeAdapter();
  const actions = actionsFor(fake, {
    adapters: {
      hyperclay: fake.adapter,
      local: { async locate() { return { id: 'local', ref: 'local:notes.html' }; } },
    },
    resolve: async () => ({ host: 'local', ref: 'local:notes.html' }),
  });

  await assert.rejects(actions.share_status({ document: '/tmp/notes.html' }), (error) => {
    assert.equal(error.code, 'host-unavailable');
    return true;
  });
  await assert.rejects(actions.create_share_link({ document: '/tmp/notes.html', mode: 'view' }), (error) => {
    assert.equal(error.code, 'host-unavailable');
    return true;
  });

  assert.equal(fake.calls.shareStatus + fake.calls.createShareLink, 0);
});

test('list_sites and list_files answer what the adapter returns', async () => {
  const fake = fakeAdapter();
  const actions = actionsFor(fake);

  assert.deepEqual(await actions.list_sites(), {
    sites: [{ id: '42', ref: 'hyperclay:42', path: 'demos/maya' }],
    nextCursor: null,
  });
  assert.deepEqual(await actions.list_files({ path: 'demos/maya' }), {
    account: 'ann', path: 'demos/maya', files: [], nextCursor: null,
  });
  assert.equal(fake.calls.listSites, 1);
  assert.equal(fake.calls.listFiles, 1);
});

test('publish_site plans a local folder, then publishes it', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-actions-publish-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, 'index.html'), '<html></html>');

  const fake = fakeAdapter();
  const actions = actionsFor(fake, { cwd: root });

  const dry = await actions.publish_site({ folder: '.', to: 'demos/maya', dryRun: true });

  assert.deepEqual(dry, {
    host: 'hyperclay',
    to: 'demos/maya',
    dryRun: true,
    create: ['index.html', 'site.json'],
    replace: [],
    unchanged: [],
    remoteOnly: [],
    skipped: [],
    refused: [],
  });
  assert.equal(fake.calls.putFile, 0);
  assert.equal(fake.calls.listAllFiles, 1);

  const real = await actions.publish_site({ folder: '.', to: 'demos/maya' });

  assert.deepEqual(real, {
    host: 'hyperclay',
    to: 'demos/maya',
    url: 'https://acct_1.hyperclay.com/demos/maya/',
    dryRun: false,
    created: ['index.html', 'site.json'],
    replaced: [],
    unchanged: [],
    failed: [],
    pending: [],
    remoteOnly: [],
    skipped: [],
    refused: [],
    subdomain: null,
  });
  assert.equal(fake.calls.putFile, 2);
  assert.deepEqual(fake.state.uploads.map((upload) => upload[0]), ['demos/maya/index.html', 'demos/maya/site.json']);
});

test('a private publish names the files that are not pages, in the dry run and in the real one', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-actions-publish-open-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, 'index.html'), '<html></html>');
  await fs.writeFile(path.join(root, 'prices.csv'), 'a,b');
  await fs.writeFile(path.join(root, 'site.json'), '{}');

  const fake = fakeAdapter();
  const actions = actionsFor(fake, { cwd: root });
  const asked = { folder: '.', to: 'demos/maya', visibility: 'private' };

  for (const dryRun of [true, false]) {
    const answer = await actions.publish_site({ ...asked, dryRun });
    assert.deepEqual(answer.openFiles, ['prices.csv', 'site.json']);
    assert.match(answer.hint, /openFiles.*may be able to open it/);
  }

  const open = await actions.publish_site({ ...asked, visibility: 'public', dryRun: true });
  assert.equal('openFiles' in open, false);
});

test('a private publish leaves out the files that the server says are private, and is sure about the rest', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-actions-publish-says-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  for (const [name, text] of [['index.html', '<html></html>'], ['prices.csv', 'a,b'], ['notes.txt', 'x']]) await fs.writeFile(path.join(root, name), text);

  const publishWith = async (said) => {
    const fake = fakeAdapter();
    fake.adapter.listAllFiles = async () => (fake.calls.putFile
      ? Object.entries(said).map(([name, visibility]) => ({ path: `demos/maya/${name}`, kind: 'file', etag: 'U1', visibility }))
      : []);
    return actionsFor(fake, { cwd: root }).publish_site({ folder: '.', to: 'demos/maya', visibility: 'private' });
  };

  const some = await publishWith({ 'prices.csv': 'private', 'notes.txt': 'public' });
  assert.deepEqual(some.openFiles, ['notes.txt']);
  assert.match(some.hint, /can open it/);
  const none = await publishWith({ 'prices.csv': 'private', 'notes.txt': 'private' });
  assert.equal('openFiles' in none, false);
  assert.doesNotMatch(none.hint ?? '', /openFiles/);
  assert.match((await publishWith({ 'prices.csv': 'public' })).hint, /may be able to open it/);
});

test('the dry run refuses what the real run refuses: a piece of a page, and a place outside the key', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-actions-publish-dry-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, 'index.html'), '<html></html>');
  await fs.writeFile(path.join(root, 'piece.html'), '<p>Only a piece</p>');

  const fake = fakeAdapter();
  const actions = actionsFor(fake, { cwd: root });

  const dry = await actions.publish_site({ folder: '.', to: 'demos/maya', dryRun: true });
  assert.deepEqual(dry.create, ['index.html', 'site.json']);
  assert.deepEqual(dry.refused.map((entry) => [entry.path, entry.reason]), [['piece.html', 'not-whole-html']]);
  assert.equal(fake.state.reached, 'demos/maya');

  fake.state.reachRefused = new ClayError('not-found', 'No such place, or it is outside what this key can reach.');
  for (const dryRun of [true, false]) {
    await assert.rejects(actions.publish_site({ folder: '.', to: 'demos/maya', dryRun }), { code: 'not-found' });
  }
  assert.equal(fake.calls.putFile, 0);
});

test('publish_site passes refused files on so the address is not claimed', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-actions-publish-refused-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, 'index.html'), '<html></html>');
  await fs.writeFile(path.join(root, 'About.html'), '<html></html>');

  const fake = fakeAdapter();
  const actions = actionsFor(fake, { cwd: root });

  const result = await actions.publish_site({ folder: '.', to: 'demos/maya', subdomain: 'maya' });

  assert.deepEqual(result.refused.map((entry) => [entry.path, entry.reason]), [['About.html', 'page-name']]);
  assert.deepEqual(result.created, ['index.html', 'site.json']);
  assert.equal(result.subdomain.claimed, false);
  assert.equal(fake.calls.claimSiteSubdomain, 0);
});

test('publish_site with prune refuses a folder that is not a site yet, and a pruneMax out of range, before sending anything', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-actions-prune-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, 'index.html'), '<html></html>');
  const fake = fakeAdapter();
  fake.state.remoteFiles = [
    { path: 'demos/maya/index.html', kind: 'document', etag: 'P1' },
    { path: 'demos/maya/notes.html', kind: 'document', etag: 'P2' },
  ];
  const actions = actionsFor(fake, { cwd: root });

  await assert.rejects(actions.publish_site({ folder: '.', to: 'demos/maya', prune: true }), (error) => {
    assert.equal(error.code, 'prune-needs-site');
    assert.match(error.hint, /without prune/);
    return true;
  });
  for (const input of [{ prune: true, pruneMax: 101 }, { prune: true, pruneMax: 0 }, { pruneMax: 5 }]) {
    await assert.rejects(actions.publish_site({ folder: '.', to: 'demos/maya', ...input }), { code: 'invalid-argument' });
  }
  assert.equal(fake.calls.putFile, 0);
  assert.equal(fake.calls.trashFile, 0);
});

test('publish_site with prune is refused before anything is sent when the sign-in cannot move files to the Trash', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-actions-prune-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, 'index.html'), '<html></html>');
  const fake = fakeAdapter();
  fake.state.remoteFiles = [
    { path: 'demos/maya/site.json', kind: 'file', etag: 'S1' },
    { path: 'demos/maya/old.html', kind: 'document', etag: 'P2' },
  ];
  fake.state.trashRefused = new ClayError('trash-not-allowed', 'This sign-in cannot move files to the Trash, so nothing can be pruned.');
  const actions = actionsFor(fake, { cwd: root });

  for (const dryRun of [true, false]) {
    await assert.rejects(actions.publish_site({ folder: '.', to: 'demos/maya', prune: true, dryRun }), { code: 'trash-not-allowed' });
  }
  assert.equal(fake.calls.putFile, 0);
  assert.equal(fake.calls.trashFile, 0);

  const plain = await actions.publish_site({ folder: '.', to: 'demos/maya' });
  assert.equal(plain.dryRun, false);
  assert.equal(fake.calls.requireTrash, 2);
});

test('publish_site with subdomain is refused before anything is sent when the sign-in cannot manage domains', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-actions-domains-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, 'index.html'), '<html></html>');
  const fake = fakeAdapter();
  fake.state.domainsRefused = new ClayError('domains-not-allowed', 'This sign-in cannot manage domains, so the subdomain cannot be claimed.');
  const actions = actionsFor(fake, { cwd: root });

  for (const dryRun of [true, false]) {
    await assert.rejects(actions.publish_site({ folder: '.', to: 'demos/maya', subdomain: 'maya', dryRun }), { code: 'domains-not-allowed' });
  }
  assert.equal(fake.calls.putFile, 0);
  assert.equal(fake.calls.claimSiteSubdomain, 0);

  const plain = await actions.publish_site({ folder: '.', to: 'demos/maya' });
  assert.equal(plain.dryRun, false);
  assert.equal(fake.calls.requireDomains, 2);
});

test('publish_site sends nothing to a server that would make its new pages public', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-actions-visibility-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, 'index.html'), '<html></html>');
  await fs.writeFile(path.join(root, 'style.css'), 'p{}');
  const fake = fakeAdapter();
  fake.state.visibilityRefused = new ClayError('not-supported', 'hyperclay.com does not offer this yet.');
  const actions = actionsFor(fake, { cwd: root });

  await assert.rejects(actions.publish_site({ folder: '.', to: 'demos/maya' }), { code: 'not-supported' });
  assert.equal(fake.calls.putFile, 0);
});

test('publish_site with prune shows what it would move in a dry run, then moves remote-only files with their etags after the upload', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-actions-prune-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, 'index.html'), '<html></html>');
  const fake = fakeAdapter();
  fake.state.remoteFiles = [
    { path: 'demos/maya/index.html', kind: 'document', etag: 'P1' },
    { path: 'demos/maya/site.json', kind: 'file', etag: 'S1' },
    { path: 'demos/maya/old.html', kind: 'document', etag: 'P2' },
    { path: 'demos/maya/blog/site.json', kind: 'file', etag: 'S2' },
    { path: 'demos/maya/blog/post.html', kind: 'document', etag: 'P3' },
  ];
  const actions = actionsFor(fake, { cwd: root });

  const dry = await actions.publish_site({ folder: '.', to: 'demos/maya', account: 'ann', prune: true, dryRun: true });
  assert.deepEqual(dry.remoteOnly, ['blog/post.html', 'blog/site.json', 'old.html']);
  assert.deepEqual(dry.trash, ['old.html']);
  assert.deepEqual(dry.prune, { count: 1, max: 25 });
  assert.equal(fake.calls.trashFile, 0);

  const capped = await actions.publish_site({ folder: '.', to: 'demos/maya', prune: true, pruneMax: 1, dryRun: true });
  assert.deepEqual(capped.prune, { count: 1, max: 1 });

  const real = await actions.publish_site({ folder: '.', to: 'demos/maya', account: 'ann', prune: true });
  assert.deepEqual(real.trashed, ['old.html']);
  assert.deepEqual(real.trashFailed, []);
  assert.deepEqual(real.prune, { count: 1, max: 25 });
  assert.deepEqual(fake.state.trashed, [['demos/maya/old.html', 'P2', 'ann']]);
  assert.deepEqual(fake.state.uploads.map((upload) => upload[0]), ['demos/maya/index.html']);
});

test('trash_file, list_trash and restore_from_trash reach the adapter, and a restored page is named hyperclay:<id>', async () => {
  const fake = fakeAdapter();
  const actions = actionsFor(fake);

  assert.deepEqual(await actions.trash_file({ path: 'demos/maya/old.css', etag: 'C1', account: 'ann' }), {
    host: 'hyperclay', id: '9', kind: 'file', path: 'demos/maya/old.css', trashed: true, restoreBy: '2027-01-14T12:00:00.000Z',
  });
  assert.deepEqual(fake.state.trashed, [['demos/maya/old.css', 'C1', 'ann']]);

  await actions.list_trash({ path: 'demos/maya', cursor: '40' });
  assert.deepEqual(fake.state.listTrashQuery, { account: undefined, path: 'demos/maya', cursor: '40' });

  const restored = await actions.restore_from_trash({ id: '12' });
  assert.equal(restored.ref, 'hyperclay:12');
  assert.equal(restored.path, 'demos/maya/old.html');
  assert.equal(restored.restored, true);
});

test('save_document refuses html that contains an agent key', async () => {
  const fake = fakeAdapter();
  const actions = actionsFor(fake);

  await assert.rejects(
    actions.save_document({ document: 'hyperclay:1', html: `<p>${KEY}</p>` }),
    (error) => {
      assert.equal(error.code, 'secret-in-content');
      return true;
    },
  );

  assert.equal(fake.calls.save, 0);
});

test('read_data then write_data without an etag uses the data read etag', async () => {
  const fake = fakeAdapter();
  const actions = actionsFor(fake);

  const read = await actions.read_data({ document: 'hyperclay:1' });
  assert.equal(read.etag, 'D1');
  assert.deepEqual(read.data, { title: 'Notes' });

  const written = await actions.write_data({ document: 'hyperclay:1', data: { title: 'Updated' } });

  assert.equal(written.etag, 'D2');
  assert.equal(written.changed, true);
  assert.deepEqual(written.data, { title: 'Updated' });
  assert.equal(fake.calls.writeData, 1);
});

test('read_data then write_data with site remembers the etag under the site data key', async () => {
  const fake = fakeAdapter();
  const actions = actionsFor(fake);

  const read = await actions.read_data({ site: 'demos/maya' });
  assert.equal(read.ref, 'hyperclay:42');
  assert.equal(read.host, 'hyperclay');
  assert.equal(read.etag, 'S1');
  assert.deepEqual(read.data, { name: 'Maya', nav: [] });
  assert.equal(fake.calls.readSiteData, 1);

  const written = await actions.write_data({ site: 'demos/maya', data: { name: 'New' } });
  assert.equal(fake.calls.writeSiteData, 1);
  assert.equal(fake.state.siteWrite.id, '42');
  assert.equal(fake.state.siteWrite.etag, 'S1');
  assert.equal(fake.state.siteWrite.replace, false);
  assert.equal(written.etag, 'S2');
  assert.equal(written.changed, true);
  assert.deepEqual(written.pages, { updated: 1, failed: [] });
});

test('write_data with site refuses an agent key before any write', async () => {
  const fake = fakeAdapter();
  const actions = actionsFor(fake);

  await assert.rejects(
    actions.write_data({ site: 'demos/maya', data: { name: `setup ${KEY}` } }),
    (error) => {
      assert.equal(error.code, 'secret-in-content');
      return true;
    },
  );
  assert.equal(fake.calls.writeSiteData, 0);
});

test('write_data with replace and a document throws invalid-argument', async () => {
  const fake = fakeAdapter();
  const actions = actionsFor(fake);

  await assert.rejects(
    actions.write_data({ document: 'hyperclay:1', data: { title: 'New' }, replace: true }),
    (error) => {
      assert.equal(error.code, 'invalid-argument');
      return true;
    },
  );
  assert.equal(fake.calls.writeData, 0);
});

test('write_data with replace false and a document still writes the page', async () => {
  const fake = fakeAdapter();
  const actions = actionsFor(fake);

  await actions.read_data({ document: 'hyperclay:1' });
  await actions.write_data({ document: 'hyperclay:1', data: { title: 'Updated' }, replace: false });

  assert.equal(fake.calls.writeData, 1);
});

test('list_sites with site answers the full view and keeps parts that answer', async () => {
  const fake = fakeAdapter();
  fake.state.comments = [{ id: '9', status: 'pending' }];
  fake.state.nextAfter = '9';
  fake.state.newsletterError = new ClayError('forbidden', 'Newsletters are not on for this key.', { status: 403 });
  const actions = actionsFor(fake);

  const result = await actions.list_sites({ site: 'demos/maya' });

  assert.equal(result.id, '42');
  assert.equal(result.host, 'hyperclay');
  assert.equal(result.address, 'https://acct_1.hyperclay.com/demos/maya/');
  assert.equal(result.pages, 2);
  assert.deepEqual(result.domains, [{ id: 5, domain: 'maya.example', status: 'pending' }]);
  assert.deepEqual(result.newsletter, { error: { code: 'forbidden', message: 'Newsletters are not on for this key.' } });
  assert.deepEqual(result.comments, { pending: 1, more: true });
  assert.deepEqual(result.visits, { rows: [{ dim: 'campaign', value: 'issue-3', visits: 4 }] });
  assert.equal(fake.calls.siteView, 1);
});

test('write_data and restore_version answer the version they replaced', async () => {
  const fake = fakeAdapter();
  const actions = actionsFor(fake);

  await actions.read_data({ document: 'hyperclay:1' });
  const written = await actions.write_data({ document: 'hyperclay:1', data: { title: 'Updated' } });
  assert.equal(written.undoVersionId, 'vd');

  const read = await actions.read_document({ document: 'hyperclay:1' });
  const restored = await actions.restore_version({ document: 'hyperclay:1', version: 'v1', etag: read.etag });
  assert.equal(restored.undoVersionId, 'vr');
});

test('edit_document refuses a find that occurs twice', async () => {
  const fake = fakeAdapter();
  const actions = actionsFor(fake);

  await actions.read_document({ document: 'hyperclay:1' });

  await assert.rejects(
    actions.edit_document({
      document: 'hyperclay:1',
      edits: [{ find: '<section class="card">', replace: '<section>' }],
    }),
    (error) => {
      assert.equal(error.code, 'edit-not-unique');
      return true;
    },
  );

  assert.equal(fake.calls.save, 0);
});

test('read_version returns the version html and does not touch the session etag', async () => {
  const fake = fakeAdapter();
  const actions = actionsFor(fake);

  await actions.read_document({ document: 'hyperclay:1' });

  const version = await actions.read_version({ document: 'hyperclay:1', version: 'v1' });
  assert.equal(version.version, 'v1');
  assert.equal(version.html, '<h1>Old</h1>');

  const saved = await actions.save_document({ document: 'hyperclay:1', html: '<p>From the read</p>' });
  assert.equal(saved.etag, 'E2');
  assert.equal(fake.state.lastSaveEtag, 'E1');
});

test('session keeps only the most recently read html under maxBytes', () => {
  const session = createSession({ maxBytes: 100 });
  const first = 'a'.repeat(60);
  const second = 'b'.repeat(60);
  const third = 'c'.repeat(60);

  session.remember('hyperclay:1', { etag: 'E1', html: first });
  session.remember('hyperclay:2', { etag: 'E2', html: second });
  session.remember('hyperclay:3', { etag: 'E3', html: third });

  assert.equal(session.htmlFor('hyperclay:1', 'E1'), null);
  assert.equal(session.htmlFor('hyperclay:2', 'E2'), null);
  assert.equal(session.htmlFor('hyperclay:3', 'E3'), third);
  assert.deepEqual(session.latest('hyperclay:3'), { etag: 'E3', html: third });
  assert.equal(session.latest('hyperclay:1'), null);
});

test('a read_data etag never authorizes a write over a change the agent did not see', async () => {
  const fake = fakeAdapter();
  fake.state.dataEtag = 'E1';
  const actions = actionsFor(fake);

  await actions.read_data({ document: 'hyperclay:1' });

  const changed = ORIGINAL.replace('First card', 'DAVID ADDED THIS');
  fake.state.etag = 'E2';
  fake.state.html = changed;

  await assert.rejects(
    actions.edit_document({ document: 'hyperclay:1', edits: [{ find: 'Second card', replace: 'TWO' }] }),
    (error) => {
      assert.equal(error.code, 'conflict');
      assert.equal(error.etag, 'E2');
      return true;
    },
  );

  await assert.rejects(
    actions.save_document({ document: 'hyperclay:1', html: '<html><body><p>TWO</p></body></html>' }),
    (error) => {
      assert.equal(error.code, 'read-first');
      assert.match(error.hint, /whole file/);
      return true;
    },
  );

  assert.equal(fake.calls.save, 0);
  assert.equal(fake.state.html, changed);
});

test('a partial read after a change does not authorize a whole save', async () => {
  const fake = fakeAdapter();
  const actions = actionsFor(fake);

  const read = await actions.read_document({ document: 'hyperclay:1' });
  assert.equal(read.etag, 'E1');

  const changed = ORIGINAL.replace('First card', 'DAVID ADDED THIS');
  fake.state.etag = 'E2';
  fake.state.html = changed;

  const found = await actions.find_in_document({ document: 'hyperclay:1', text: 'DAVID ADDED THIS' });
  assert.equal(found.etag, 'E2');
  assert.equal(found.count, 1);

  await assert.rejects(
    actions.save_document({ document: 'hyperclay:1', html: '<html><body><p>TWO</p></body></html>' }),
    (error) => {
      assert.equal(error.code, 'conflict');
      assert.equal(error.etag, 'E2');
      return true;
    },
  );

  assert.equal(fake.state.lastSaveEtag, 'E1');
  assert.equal(fake.state.html, changed);
});

test('a failed read_document does not authorize an edit', async () => {
  const fake = fakeAdapter();
  const actions = actionsFor(fake);

  await assert.rejects(
    actions.read_document({ document: 'hyperclay:1', select: '>>>bad' }),
    (error) => {
      assert.equal(error.code, 'invalid-selector');
      return true;
    },
  );

  await assert.rejects(
    actions.edit_document({ document: 'hyperclay:1', edits: [{ find: 'First card', replace: 'X' }] }),
    (error) => {
      assert.equal(error.code, 'read-first');
      return true;
    },
  );

  assert.equal(fake.calls.save, 0);
});

test('after a save the next read downloads fresh instead of answering 304', async () => {
  const fake = fakeAdapter();
  const actions = actionsFor(fake);

  await actions.read_document({ document: 'hyperclay:1' });
  const saved = await actions.save_document({ document: 'hyperclay:1', html: '<html><body><p>New</p></body></html>' });
  assert.equal(saved.etag, 'E2');

  const read = await actions.read_document({ document: 'hyperclay:1' });
  assert.equal(read.etag, 'E2');
  assert.equal(read.html, '<html><body><p>New</p></body></html>');
  assert.equal(fake.calls.read, 2);
  assert.equal(fake.calls.notModified, 0);
});

test('write_data refuses an agent key in a nested value or a property name', async () => {
  const fake = fakeAdapter();
  const actions = actionsFor(fake);

  await assert.rejects(
    actions.write_data({ document: 'hyperclay:1', data: { note: { text: `setup ${KEY}` } } }),
    (error) => {
      assert.equal(error.code, 'secret-in-content');
      return true;
    },
  );

  await assert.rejects(
    actions.write_data({ document: 'hyperclay:1', data: { [KEY]: 'value' } }),
    (error) => {
      assert.equal(error.code, 'secret-in-content');
      return true;
    },
  );

  assert.equal(fake.calls.writeData, 0);
});

test('a range longer than maxChars comes back cut, with the hint', async () => {
  const body = `${'<p>alpha beta gamma delta epsilon</p>'.repeat(3000)}`;
  const html = `<!doctype html><html><body><main>${body}</main></body></html>`;
  assert.ok(html.length > 100_000, `page was ${html.length} characters`);
  const fake = fakeAdapter({ html });
  const actions = actionsFor(fake);

  const result = await actions.read_document({
    document: 'hyperclay:1',
    range: { start: 0, length: 10_000_000 },
    maxChars: 40000,
  });
  assert.equal(result.html.length, 40000);
  assert.equal(result.start, 0);
  assert.equal(result.end, 40000);
  assert.equal(result.truncated, true);
  assert.equal(
    result.hint,
    'The answer was cut to stay within maxChars. Read the rest with range, starting at the end offset shown.',
  );
});

test('a catastrophic regex times out in the worker and the session still answers', async () => {
  const fake = fakeAdapter({ html: `<p>${'a'.repeat(40)}!</p>` });
  const actions = actionsFor(fake);

  const started = performance.now();
  await assert.rejects(
    actions.find_in_document({ document: 'hyperclay:1', regex: '(a+)+$' }),
    (error) => {
      assert.equal(error.code, 'find-timeout');
      return true;
    },
  );
  const elapsed = performance.now() - started;
  assert.ok(elapsed < 3000, `the timeout took ${elapsed}ms`);

  const found = await actions.find_in_document({ document: 'hyperclay:1', text: 'aaaa!' });
  assert.equal(found.count, 1);
  assert.equal(found.matches.length, 1);
});
