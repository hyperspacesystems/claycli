import { randomUUID } from 'node:crypto';

import { ClayError, asClayError, redact } from '../errors.js';

const KEY_HINT =
  'Not signed in. Run `npx -y @panphora/claycli login --browser` and sign in to hyperclay.com, or paste an agent key into `npx -y @panphora/claycli login`.';

const TRASH_IN_DASHBOARD = 'A person can still move it to the Trash in the dashboard.';

export const HINTS = {
  conflict: 'The file changed after you read it. Read it again and redo the change.',
  'precondition-required': 'Read the file first, then send its etag.',
  'read-first': 'Read the file first, then send its etag.',
  unauthorized: KEY_HINT,
  'key-revoked': KEY_HINT,
  'key-expired': KEY_HINT,
  'invalid-subdomain': 'Use letters, numbers and single dashes, and avoid reserved words.',
  'name-in-use': 'Choose another name.',
  'subdomain-already-set': 'Change a subdomain in the dashboard.',
  'subdomain-limit-reached': 'Your subdomain limit grows each month.',
  'not-a-site-folder': 'A site folder holds its own site.json file. Add one to the folder, then try again.',
  'not-supported': 'This hyperclay.com server is older than this version of claycli. Use the dashboard for this for now.',
  'wildcard-not-allowed': 'Add a wildcard domain in the dashboard.',
  'domain-already-added': 'This domain is on another of your HTML files or sites. Remove it there in the dashboard first.',
  'domain-in-use': 'Another account uses this domain, or a name that overlaps it.',
  'already-exists': 'Something is already at that path. List the folder and replace it with its etag.',
  'secret-in-content': 'Remove the agent key from the file, then try again.',
  managed: 'This place belongs to a collection or to one HTML file. Write somewhere else.',
  'path-conflict': 'A file and a folder cannot share one name. Rename one of them.',
  'recovery-unavailable': 'Nothing was written. Send the same change again in a moment.',
  'operation-reused': 'Send each new change with a new operation id.',
  'save-already-applied': 'This change was already saved. Read the file again to see what it holds.',
  'trash-not-allowed': 'Make an agent key with "Can move files to Trash" in the dashboard under Agent keys (existing keys cannot be edited), then run `claycli login` and paste it.',
  'sell-not-allowed': 'Make an agent key with "Can sell apps" in the dashboard under Agent keys (existing keys cannot be edited), then run `claycli login` and paste it.',
  'not-in-a-site': TRASH_IN_DASHBOARD,
  'site-json': TRASH_IN_DASHBOARD,
  'site-home': TRASH_IN_DASHBOARD,
  'has-address': TRASH_IN_DASHBOARD,
  'has-newsletter': TRASH_IN_DASHBOARD,
  'is-folder': TRASH_IN_DASHBOARD,
  'not-in-trash': 'List the Trash again to see what can be restored.',
  'parent-missing': 'Restore the folder it was in from the Trash in the dashboard first, then restore this file.',
  'name-taken': 'Move or rename what is at that path now, then restore this file again.',
};

export const OUTCOME_UNKNOWN_MESSAGE = 'The change may or may not have been saved.';
export const OUTCOME_UNKNOWN_HINT = 'Read the file again before trying anything else.';

function isTimeout(error) {
  return error?.name === 'TimeoutError' || error?.cause?.name === 'TimeoutError';
}

function notSent(error) {
  const code = error?.code;
  return code === 'ECONNREFUSED' || code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'ENETUNREACH';
}

// True when a request that failed may still have reached the host: it timed out, or it failed
// some other way than a connection that never opened.
export function SENT_BEFORE_FAILURE(error) {
  if (isTimeout(error)) return true;
  return !notSent(error?.cause ?? error);
}

export function hyperclayClient({
  base,
  getKey,
  fetchImpl = fetch,
  timeoutMs = 30000,
  label = 'hyperclay.com',
  requireKey = true,
  // Called with a bearer the host answered 401; answers a newer one to send the request once more, or
  // null. A browser sign-in's access token is refreshed this way (runtime.js); an agent key never is.
  renewKey = null,
  hints = HINTS,
  noLane = 'This host does not have agent keys turned on.',
} = {}) {
  const root = `${String(base ?? '').replace(/\/+$/, '')}/_/agent/v1`;

  function requireEtag(method, etag) {
    if (!etag) {
      throw new ClayError('read-first', `${method} needs the etag from a read.`, {
        hint: hints['read-first'],
      });
    }
    return etag;
  }

  function lostOutcome() {
    return new ClayError('outcome-unknown', OUTCOME_UNKNOWN_MESSAGE, {
      hint: OUTCOME_UNKNOWN_HINT,
    });
  }

  function tookTooLong() {
    return new ClayError('host-unavailable', 'The host did not answer in time.', {
      hint: 'Check your connection, then try again.',
      retryable: true,
    });
  }

  async function request(pathname, { method = 'GET', query = null, body, raw, headers: extra = {}, etag, ifNoneMatch, noEtag = false, withEtag = false } = {}) {
    const key = getKey ? await getKey() : null;
    if (!key && requireKey) {
      throw new ClayError('key-missing', 'Not signed in to hyperclay.com.', { hint: KEY_HINT });
    }

    const write = method !== 'GET';
    const url = new URL(`${root}${pathname}`);

    if (query) {
      for (const [name, value] of Object.entries(query)) {
        if (value === undefined || value === null) continue;
        url.searchParams.set(name, String(value));
      }
    }

    async function send(bearer) {
      const headers = { Accept: 'application/json' };
      if (bearer) headers.Authorization = `Bearer ${bearer}`;
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      if (raw !== undefined) headers['Content-Type'] = 'application/octet-stream';
      if (etag) headers['If-Match'] = etag;
      if (ifNoneMatch) headers['If-None-Match'] = ifNoneMatch;
      Object.assign(headers, extra);
      try {
        return await fetchImpl(url, {
          method,
          headers,
          body: raw !== undefined ? raw : body === undefined ? undefined : JSON.stringify(body),
          redirect: 'error',
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        if (isTimeout(error)) {
          if (write) throw lostOutcome();
          throw tookTooLong();
        }
        const cause = error?.cause ?? error;
        if (write && SENT_BEFORE_FAILURE(error)) throw lostOutcome();
        throw asClayError(cause);
      }
    }

    let response = await send(key);
    // A 401 is answered before the host does anything, so sending the same request again with a
    // newer bearer cannot apply a write twice.
    if (response.status === 401 && key && renewKey) {
      const next = await renewKey(key);
      if (next && next !== key) {
        await response.arrayBuffer().catch(() => null);
        response = await send(next);
      }
    }

    let text;
    try {
      text = await response.text();
    } catch (error) {
      if (write) throw lostOutcome();
      if (isTimeout(error)) throw tookTooLong();
      throw asClayError(error?.cause ?? error);
    }

    let parsed = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
    }

    const detail = parsed?.error;

    if (response.status === 304) {
      return { notModified: true, etag: ifNoneMatch ?? null };
    }

    if (response.ok) {
      if (parsed === null) {
        if (write) throw lostOutcome();
        throw new ClayError('host-error', redact(`${label} answered ${response.status}.`), {
          status: response.status,
        });
      }
      if (withEtag) return { data: parsed, etag: response.headers.get('etag') ?? null };
      if (write && !noEtag && typeof parsed.etag !== 'string') throw lostOutcome();
      return parsed;
    }

    if (detail?.code) {
      const details = {};
      for (const [name, value] of Object.entries(detail)) {
        if (name === 'code' || name === 'message' || name === 'etag') continue;
        details[name] = value;
      }
      const retryable = response.status === 429 || response.status === 503;
      if (retryable) {
        const retryAfter = response.headers.get('retry-after');
        const seconds = Number(retryAfter);
        if (retryAfter !== null && Number.isFinite(seconds)) details.retryAfter = seconds;
      }
      throw new ClayError(detail.code, redact(detail.message || `${label} refused this request.`), {
        hint: hints[detail.code] ?? null,
        status: response.status,
        etag: detail.etag ?? null,
        retryable,
        details: Object.keys(details).length ? details : null,
      });
    }

    if (write && response.status >= 500) throw lostOutcome();

    if (response.status === 404) {
      throw new ClayError('not-found', noLane, {
        status: response.status,
      });
    }

    throw new ClayError('host-error', redact(`${label} answered ${response.status}.`), {
      status: response.status,
    });
  }

  // The key's view and the server's features, asked once per process.
  let known = null;
  async function whoami() {
    known ??= request('/whoami');
    try {
      return await known;
    } catch (error) {
      known = null;
      throw error;
    }
  }

  async function features() {
    const answer = await whoami();
    return Array.isArray(answer?.features) ? answer.features : [];
  }

  async function etagFreeWrite(pathname, body, check) {
    const answer = await request(pathname, { method: 'POST', body, noEtag: true });
    if (!check(answer)) throw lostOutcome();
    return answer;
  }

  return {
    list({ account, url, cursor, limit } = {}) {
      return request('/documents', { query: { account, url, cursor, limit } });
    },

    read(id, { ifNoneMatch } = {}) {
      return request(`/documents/${encodeURIComponent(id)}`, { ifNoneMatch });
    },

    readData(id) {
      return request(`/documents/${encodeURIComponent(id)}/data`);
    },

    versions(id, { before } = {}) {
      return request(`/documents/${encodeURIComponent(id)}/versions`, { query: { before } });
    },

    version(id, versionId) {
      return request(`/documents/${encodeURIComponent(id)}/versions/${encodeURIComponent(versionId)}`);
    },

    async save(id, { html, etag, operationId = randomUUID() } = {}) {
      const match = requireEtag('Saving', etag);
      return request(`/documents/${encodeURIComponent(id)}`, {
        method: 'PUT',
        etag: match,
        body: { html, operationId },
      });
    },

    async writeData(id, { data, etag, operationId = randomUUID() } = {}) {
      const match = requireEtag('Writing data', etag);
      return request(`/documents/${encodeURIComponent(id)}/data`, {
        method: 'POST',
        etag: match,
        body: { data, operationId },
      });
    },

    async restore(id, versionId, { etag, operationId = randomUUID() } = {}) {
      const match = requireEtag('Restoring', etag);
      return request(
        `/documents/${encodeURIComponent(id)}/versions/${encodeURIComponent(versionId)}/restore`,
        { method: 'POST', etag: match, body: { operationId } },
      );
    },

    claimSubdomain(id, subdomain) {
      return etagFreeWrite(`/documents/${encodeURIComponent(id)}/subdomain`, { subdomain },
        (answer) => typeof answer?.subdomain === 'string');
    },

    async releaseSubdomain(id) {
      const answer = await request(`/documents/${encodeURIComponent(id)}/subdomain`, { method: 'DELETE', noEtag: true });
      if (answer?.subdomain !== null || typeof answer?.changed !== 'boolean') throw lostOutcome();
      return answer;
    },

    features,
    whoami,

    listSites({ account, path, url, cursor } = {}) {
      return request('/sites', { query: { account, path, url, cursor } });
    },

    readSiteData(id) {
      return request(`/sites/${encodeURIComponent(id)}/site-data`, { withEtag: true });
    },

    async writeSiteData(id, { data, replace = false, etag } = {}) {
      const match = requireEtag('Writing site data', etag);
      return request(`/sites/${encodeURIComponent(id)}/site-data`, {
        method: replace ? 'PUT' : 'POST',
        etag: match,
        body: data,
      });
    },

    claimSiteSubdomain(id, subdomain) {
      return etagFreeWrite(`/sites/${encodeURIComponent(id)}/subdomain`, { subdomain },
        (answer) => typeof answer?.subdomain === 'string');
    },

    async releaseSiteSubdomain(id) {
      const answer = await request(`/sites/${encodeURIComponent(id)}/subdomain`, { method: 'DELETE', noEtag: true });
      if (answer?.subdomain !== null || typeof answer?.changed !== 'boolean') throw lostOutcome();
      return answer;
    },

    listFiles({ account, path, cursor } = {}) {
      return request('/files', { query: { account, path, cursor } });
    },

    async putFile(filePath, bytes, { account, create = false, etag, visibility } = {}) {
      if (!create) requireEtag('Replacing a file', etag);
      return request('/files', {
        method: 'PUT',
        query: { account, path: filePath, visibility },
        raw: bytes,
        headers: { 'X-Operation-Id': randomUUID() },
        etag: create ? undefined : etag,
        ifNoneMatch: create ? '*' : undefined,
      });
    },

    // DELETE /files moves one file to the Trash; it never deletes for good. The answer must say it
    // was trashed, or the outcome is unknown.
    async trashFile(filePath, { account, etag } = {}) {
      const match = requireEtag('Moving a file to the Trash', etag);
      const answer = await request('/files', { method: 'DELETE', query: { account, path: filePath }, etag: match, noEtag: true });
      if (answer?.trashed !== true) throw lostOutcome();
      return answer;
    },

    listTrash({ account, path, cursor } = {}) {
      return request('/trash', { query: { account, path, cursor } });
    },

    restoreFromTrash(id) {
      return etagFreeWrite(`/trash/${encodeURIComponent(id)}/restore`, {}, (answer) => answer?.restored === true);
    },

    addDomain(kind, id, { domain, alsoWww = false } = {}) {
      return etagFreeWrite(`/${kind}/${encodeURIComponent(id)}/domains`, { domain, alsoWww },
        (answer) => typeof answer?.domain?.domain === 'string');
    },

    domainStatus(kind, id) {
      return request(`/${kind}/${encodeURIComponent(id)}/domains`);
    },

    shareStatus(id) {
      return request(`/documents/${encodeURIComponent(id)}/share-links`);
    },

    createShareLink(id, mode) {
      return etagFreeWrite(`/documents/${encodeURIComponent(id)}/share-links`, { mode },
        (answer) => typeof answer?.link?.url === 'string');
    },

    listComments(kind, id, { status, thread, after, limit } = {}) {
      return request(`/${kind}/${encodeURIComponent(id)}/comments`, { query: { status, thread, after, limit } });
    },

    moderateComments(id, { op, ids }) {
      return etagFreeWrite(`/documents/${encodeURIComponent(id)}/comments/moderate`, { op, ids, operationId: randomUUID() },
        (answer) => typeof answer?.changed === 'number');
    },

    replyToComment(id, commentId, body) {
      return etagFreeWrite(`/documents/${encodeURIComponent(id)}/comments/${encodeURIComponent(commentId)}/replies`,
        { body, operationId: randomUUID() }, (answer) => typeof answer?.comment?.id === 'string');
    },

    setCommentMode(kind, id, body) {
      return etagFreeWrite(`/${kind}/${encodeURIComponent(id)}/comments/mode`, { ...body, operationId: randomUUID() },
        (answer) => typeof answer?.mode === 'string');
    },

    offer(kind, id) {
      return request(`/${kind}/${encodeURIComponent(id)}/offer`);
    },

    async setOffer(kind, id, body) {
      const answer = await request(`/${kind}/${encodeURIComponent(id)}/offer`, { method: 'PUT', body, noEtag: true });
      if (typeof answer?.state !== 'string') throw lostOutcome();
      return answer;
    },

    checkRelease(kind, id, body) {
      return etagFreeWrite(`/${kind}/${encodeURIComponent(id)}/releases`, body, (answer) => typeof answer?.safe === 'boolean');
    },

    shipRelease(kind, id, version, body) {
      return etagFreeWrite(`/${kind}/${encodeURIComponent(id)}/releases/${encodeURIComponent(version)}/ship`, body,
        (answer) => typeof answer?.version === 'string');
    },

    sales({ app, since, before } = {}) {
      return request('/sales', { query: { app, since, before } });
    },

    refundSale(id, body) {
      return etagFreeWrite(`/sales/${encodeURIComponent(id)}/refund`, body, (answer) => typeof answer?.state === 'string');
    },

    newsletter(kind, id) {
      return request(`/${kind}/${encodeURIComponent(id)}/newsletter`);
    },

    listNewsletterIssues(kind, id) {
      return request(`/${kind}/${encodeURIComponent(id)}/newsletter/issues`);
    },

    readNewsletterIssue(kind, id, issueId) {
      return request(`/${kind}/${encodeURIComponent(id)}/newsletter/issues/${encodeURIComponent(issueId)}`);
    },

    createNewsletterDraft(kind, id, fields) {
      return etagFreeWrite(`/${kind}/${encodeURIComponent(id)}/newsletter/issues`, { ...fields, operationId: randomUUID() },
        (answer) => typeof answer?.issue?.id === 'number');
    },

    updateNewsletterDraft(kind, id, issueId, fields) {
      return etagFreeWrite(`/${kind}/${encodeURIComponent(id)}/newsletter/issues/${encodeURIComponent(issueId)}`,
        { ...fields, operationId: randomUUID() }, (answer) => typeof answer?.issue?.id === 'number');
    },

    sendNewsletterTest(kind, id, issueId) {
      return etagFreeWrite(`/${kind}/${encodeURIComponent(id)}/newsletter/issues/${encodeURIComponent(issueId)}/test`,
        { operationId: randomUUID() }, (answer) => answer?.sent === true);
    },

    setupNewsletter(kind, id, body) {
      return etagFreeWrite(`/${kind}/${encodeURIComponent(id)}/newsletter`, { ...body, operationId: randomUUID() },
        (answer) => typeof answer?.newsletter === 'object' && answer.newsletter !== null);
    },

    setNewsletterDomain(kind, id, body) {
      return etagFreeWrite(`/${kind}/${encodeURIComponent(id)}/newsletter/domain`, { ...body, operationId: randomUUID() },
        (answer) => typeof answer?.domain?.domain === 'string');
    },

    sendNewsletterIssue(kind, id, issueId, body) {
      return etagFreeWrite(`/${kind}/${encodeURIComponent(id)}/newsletter/issues/${encodeURIComponent(issueId)}/send`,
        { ...body, operationId: randomUUID() }, (answer) => typeof answer?.issue?.id === 'number');
    },

    cancelNewsletterIssue(kind, id, issueId) {
      return etagFreeWrite(`/${kind}/${encodeURIComponent(id)}/newsletter/issues/${encodeURIComponent(issueId)}/cancel`,
        { operationId: randomUUID() }, (answer) => typeof answer?.issue?.id === 'number');
    },

    resumeNewsletterIssue(kind, id, issueId) {
      return etagFreeWrite(`/${kind}/${encodeURIComponent(id)}/newsletter/issues/${encodeURIComponent(issueId)}/resume`,
        { operationId: randomUUID() }, (answer) => typeof answer?.issue?.id === 'number');
    },

    analytics(kind, id, report, query = {}) {
      return request(`/${kind}/${encodeURIComponent(id)}/analytics/${encodeURIComponent(report)}`, { query });
    },

    analyticsFunnels(kind, id, query = {}) {
      return request(`/${kind}/${encodeURIComponent(id)}/analytics/funnels`, { query });
    },

    analyticsFunnel(kind, id, body) {
      return request(`/${kind}/${encodeURIComponent(id)}/analytics/funnel`, { method: 'POST', body, noEtag: true });
    },
  };
}
