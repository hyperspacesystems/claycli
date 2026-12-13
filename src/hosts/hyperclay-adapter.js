import { ClayError } from '../errors.js';
import { parseSiteTarget } from '../site-target.js';

const PLAIN_USERNAME = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

function stringId(value) {
  return value === undefined || value === null ? null : String(value);
}

function sameUrl(left, right) {
  const normalize = (url) => String(url ?? '').replace(/\/$/, '').replace(/\.html$/, '');
  return normalize(left) === normalize(right);
}

// A pasted share link carries its token in the query; a search needs only the address.
function withoutQuery(value) {
  try {
    const url = new URL(value);
    return `${url.origin}${url.pathname}`;
  } catch {
    return value;
  }
}

export function hyperclayAdapter(client) {
  const byUrl = new Map();

  async function locate(target) {
    if (target.url) {
      let found = byUrl.get(target.url);
      if (!found) {
        const listed = await client.list({ url: target.url });
        // The server answers only the file an address names, by any address that serves it, so a
        // single answer is the match even when the pasted address is neither `url` nor `publicUrl`.
        const documents = listed?.documents ?? [];
        const match = documents.length === 1
          ? documents[0]
          : documents.find((doc) => sameUrl(doc.url, target.url) || sameUrl(doc.publicUrl, target.url));
        if (!match) {
          throw new ClayError('not-found', 'No HTML file at that URL that this key can reach.');
        }
        found = { id: match.id, ref: `hyperclay:${match.id}` };
        byUrl.set(target.url, found);
      }
      return { id: found.id, ref: found.ref };
    }
    return { id: target.id, ref: target.ref };
  }

  async function list({ where, cursor } = {}) {
    const query = { cursor };
    if (where !== undefined && where !== null && where !== '') {
      if (/hc(?:ak|at|rt)_/.test(String(where))) {
        throw new ClayError('invalid-argument', 'Do not put an agent key in a file search.');
      }
      if (PLAIN_USERNAME.test(where)) query.account = where;
      else query.url = withoutQuery(where);
    }
    const result = await client.list(query);
    const documents = (result?.documents ?? []).map((doc) => ({
      ref: `hyperclay:${doc.id}`,
      host: 'hyperclay',
      name: doc.name,
      url: doc.url,
      path: doc.path,
      updatedAt: doc.updatedAt,
    }));
    return { documents, nextCursor: stringId(result?.nextCursor) };
  }

  const sites = new Map();

  async function requireFeature(name) {
    const offered = await client.features();
    if (!offered.includes(name)) {
      throw new ClayError('not-supported', 'hyperclay.com does not offer this yet.', {
        hint: 'This hyperclay.com server is older than this version of claycli. Use the dashboard for this for now.',
      });
    }
  }

  async function locateSite({ site, account } = {}) {
    const target = parseSiteTarget(site);
    if (target.id) return { id: target.id, ref: `hyperclay:${target.id}` };
    const cacheKey = JSON.stringify([account ?? null, target.path ?? null, target.url ?? null]);
    let found = sites.get(cacheKey);
    if (!found) {
      await requireFeature('sites');
      const listed = await client.listSites({ account, path: target.path, url: target.url });
      const match = listed?.sites?.[0];
      if (!match) {
        throw new ClayError('not-found', 'No site folder there that this key can reach.', {
          hint: 'A site folder holds its own site.json. See them with list_sites.',
        });
      }
      found = { id: String(match.id), ref: `hyperclay:${match.id}` };
      sites.set(cacheKey, found);
    }
    return found;
  }

  async function listSites({ account, cursor } = {}) {
    await requireFeature('sites');
    const result = await client.listSites({ account, cursor });
    return {
      sites: (result?.sites ?? []).map((site) => ({ ...site, id: String(site.id), host: 'hyperclay' })),
      nextCursor: stringId(result?.nextCursor),
    };
  }

  async function listFiles({ account, path, cursor } = {}) {
    await requireFeature('files');
    const result = await client.listFiles({ account, path, cursor });
    return {
      account: result?.account ?? null,
      path: result?.path ?? '',
      files: (result?.files ?? []).map((file) => ({ ...file, id: String(file.id) })),
      nextCursor: stringId(result?.nextCursor),
    };
  }

  return {
    locate,
    list,
    locateSite,
    listSites,
    listFiles,
    async putFile(filePath, bytes, options) {
      await requireFeature('file-writes');
      return client.putFile(filePath, bytes, options);
    },
    // Every entry under a folder, across pages. A folder that does not exist (or is outside the
    // key) lists as empty; the first write then answers why.
    async listAllFiles({ account, path } = {}) {
      await requireFeature('files');
      const files = [];
      let cursor;
      do {
        let page;
        try {
          page = await client.listFiles({ account, path, cursor });
        } catch (error) {
          if (error?.code === 'not-found' && files.length === 0) return [];
          throw error;
        }
        files.push(...(page?.files ?? []));
        cursor = page?.nextCursor ?? undefined;
      } while (cursor !== undefined && cursor !== null);
      return files;
    },
    async claimSiteSubdomain(id, subdomain) {
      await requireFeature('folder-subdomain');
      return client.claimSiteSubdomain(id, subdomain);
    },
    async addDomain(kind, id, input) {
      await requireFeature('custom-domains');
      return client.addDomain(kind, id, input);
    },
    async domainStatus(kind, id) {
      await requireFeature('custom-domains');
      return client.domainStatus(kind, id);
    },
    async shareStatus(id) {
      await requireFeature('share-links');
      return client.shareStatus(id);
    },
    async createShareLink(id, mode) {
      await requireFeature('share-links');
      return client.createShareLink(id, mode);
    },
    async listComments(kind, id, query) {
      await requireFeature('public-comments');
      return client.listComments(kind, id, query);
    },
    async moderateComments(id, input) {
      await requireFeature('public-comments');
      return client.moderateComments(id, input);
    },
    async replyToComment(id, commentId, body) {
      await requireFeature('public-comments');
      return client.replyToComment(id, commentId, body);
    },
    async setCommentMode(kind, id, body) {
      await requireFeature('public-comments');
      return client.setCommentMode(kind, id, body);
    },
    async newsletter(kind, id) {
      await requireFeature('newsletters');
      return client.newsletter(kind, id);
    },
    async listNewsletterIssues(kind, id) {
      await requireFeature('newsletters');
      return client.listNewsletterIssues(kind, id);
    },
    async readNewsletterIssue(kind, id, issueId) {
      await requireFeature('newsletters');
      return client.readNewsletterIssue(kind, id, issueId);
    },
    async createNewsletterDraft(kind, id, fields) {
      await requireFeature('newsletters');
      return client.createNewsletterDraft(kind, id, fields);
    },
    async updateNewsletterDraft(kind, id, issueId, fields) {
      await requireFeature('newsletters');
      return client.updateNewsletterDraft(kind, id, issueId, fields);
    },
    async sendNewsletterTest(kind, id, issueId) {
      await requireFeature('newsletters');
      return client.sendNewsletterTest(kind, id, issueId);
    },
    async setupNewsletter(kind, id, body) {
      await requireFeature('newsletters');
      return client.setupNewsletter(kind, id, body);
    },
    async setNewsletterDomain(kind, id, body) {
      await requireFeature('newsletters');
      return client.setNewsletterDomain(kind, id, body);
    },
    async sendNewsletterIssue(kind, id, issueId, body) {
      await requireFeature('newsletters');
      return client.sendNewsletterIssue(kind, id, issueId, body);
    },
    async cancelNewsletterIssue(kind, id, issueId) {
      await requireFeature('newsletters');
      return client.cancelNewsletterIssue(kind, id, issueId);
    },
    async resumeNewsletterIssue(kind, id, issueId) {
      await requireFeature('newsletters');
      return client.resumeNewsletterIssue(kind, id, issueId);
    },
    async analytics(kind, id, report, query) {
      await requireFeature('site-analytics');
      return client.analytics(kind, id, report, query);
    },
    async analyticsFunnels(kind, id, query) {
      await requireFeature('site-analytics');
      return client.analyticsFunnels(kind, id, query);
    },
    async analyticsFunnel(kind, id, body) {
      await requireFeature('site-analytics');
      return client.analyticsFunnel(kind, id, body);
    },
    read(id, { ifNoneMatch } = {}) {
      return client.read(id, { ifNoneMatch });
    },
    readData(id) {
      return client.readData(id);
    },
    writeData(id, { data, etag, operationId } = {}) {
      return client.writeData(id, { data, etag, operationId });
    },
    save(id, { html, etag, operationId } = {}) {
      return client.save(id, { html, etag, operationId });
    },
    async versions(id, { before } = {}) {
      const result = await client.versions(id, { before });
      return {
        ...result,
        versions: (result?.versions ?? []).map((version) => ({ ...version, id: stringId(version?.id) })),
        nextBefore: stringId(result?.nextBefore),
      };
    },
    version(id, versionId) {
      return client.version(id, versionId);
    },
    restore(id, versionId, { etag, operationId } = {}) {
      return client.restore(id, versionId, { etag, operationId });
    },
    claimSubdomain(id, subdomain) {
      return client.claimSubdomain(id, subdomain);
    },
  };
}
