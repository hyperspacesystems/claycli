import { readSavedCredential, saveRefreshed } from '../credentials.js';
import { ClayError, asClayError } from '../errors.js';
import { refreshCredential } from '../oauth.js';
import { TOOLS } from '../tools.js';
import { OUTCOME_UNKNOWN_HINT, OUTCOME_UNKNOWN_MESSAGE, SENT_BEFORE_FAILURE } from './hyperclay.js';

const CALL_TIMEOUT_MS = 120000;
const WHOAMI_TIMEOUT_MS = 30000;
const REFRESH_EARLY_MS = 60000;
const READ_TOOLS = new Set(TOOLS.filter((tool) => tool.read).map((tool) => tool.name));
const ETAG_TOOLS = new Set(TOOLS.filter((tool) => Object.hasOwn(tool.inputSchema, 'etag')).map((tool) => tool.name));
const SIGN_IN_AGAIN = 'Run `npx -y @panphora/claycli login --browser` to sign in again.';

// The saved browser sign-in, shared by everything one claycli process sends with it: the agent API
// and the /mcp fallback. It is read from the file every time, so a token another claycli process
// refreshed is used as it is instead of refreshed again: hyperclay ends the whole sign-in when a
// used refresh token returns.
export function browserSignIn({ base, env = process.env, fetchImpl = fetch, refresh = refreshCredential }) {
  let renewing = null;
  let asked = null;

  async function saved() {
    const credential = await readSavedCredential(base, env);
    if (credential?.kind !== 'oauth') throw new ClayError('key-expired', 'Your browser sign-in has ended.', { hint: SIGN_IN_AGAIN });
    return credential;
  }

  // A new access token, fetched once however many calls found `stale` refused at the same time. When
  // the file already holds another token, another call or process refreshed it, and that is the answer.
  function renew(stale) {
    renewing ??= (async () => {
      const latest = await saved();
      if (latest.accessToken !== stale) return latest;
      const next = await refresh(base, latest, fetchImpl);
      await saveRefreshed(base, next, latest.refreshToken, env);
      return next;
    })().finally(() => {
      renewing = null;
    });
    return renewing;
  }

  // The sign-in with an access token that is not about to expire.
  async function fresh() {
    const credential = await saved();
    if (Date.parse(credential.expiresAt) - REFRESH_EARLY_MS > Date.now()) return credential;
    return renew(credential.accessToken);
  }

  async function whoamiWith(token) {
    try {
      return await fetchImpl(`${base}/_/agent/v1/whoami`, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(WHOAMI_TIMEOUT_MS),
      });
    } catch (error) {
      throw asClayError(error?.cause ?? error);
    }
  }

  async function askAgentApi() {
    let credential = await fresh();
    let response = await whoamiWith(credential.accessToken);
    if (response.status === 401 && /invalid_token/.test(response.headers.get('www-authenticate') ?? '')) {
      await response.arrayBuffer().catch(() => null);
      credential = await renew(credential.accessToken);
      response = await whoamiWith(credential.accessToken);
    }
    if (response.ok) {
      try {
        return await response.json();
      } catch {
        throw new ClayError('host-unavailable', 'hyperclay.com answered in a form claycli does not read.', { retryable: true });
      }
    }
    await response.arrayBuffer().catch(() => null);
    if ([401, 403, 404].includes(response.status)) return null;
    throw new ClayError('host-unavailable', `hyperclay.com answered ${response.status}.`, { status: response.status, retryable: true });
  }

  // Whether this server's agent API takes the sign-in, asked once per process with GET /whoami: its
  // answer when it does, and null when it answers 401 without invalid_token, 403 or 404, as a
  // hyperclay.com from before browser sign-ins reached the agent API does. A failure is not kept.
  function agentApi() {
    asked ??= askAgentApi().catch((error) => {
      asked = null;
      throw error;
    });
    return asked;
  }

  return { saved, fresh, renew, agentApi };
}

// The call the CLI sends to hyperclay's /mcp with the saved browser sign-in, for a server whose
// agent API does not take it yet.
export function hostedMcpCaller({ base, env = process.env, fetchImpl = fetch, refresh = refreshCredential, signIn = browserSignIn({ base, env, fetchImpl, refresh }) }) {
  async function post(credential, name, args) {
    try {
      return await fetchImpl(`${base}/mcp`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${credential.accessToken}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
        redirect: 'error',
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      });
    } catch (error) {
      throw failedSend(name, error);
    }
  }

  return async function call(name, args) {
    let credential = await signIn.fresh();
    let response = await post(credential, name, args);
    if (response.status === 401) {
      credential = await signIn.renew(credential.accessToken);
      response = await post(credential, name, args);
    }
    return answer(name, response);
  };
}

function unknownOutcome() {
  return new ClayError('outcome-unknown', OUTCOME_UNKNOWN_MESSAGE, { hint: OUTCOME_UNKNOWN_HINT });
}

// A read can always be retried. A write that may have reached hyperclay.com is reported as
// outcome-unknown, so nobody re-runs it blindly.
function failedSend(name, error) {
  if (READ_TOOLS.has(name)) return asClayError(error?.cause ?? error);
  return SENT_BEFORE_FAILURE(error) ? unknownOutcome() : asClayError(error?.cause ?? error);
}

function notAllowed(name) {
  return new ClayError('access-denied', `Your browser sign-in cannot use ${name}.`, {
    hint: 'Managing domains, sending newsletters, and moving files to the Trash need an agent key with the matching permission or Full access. Other changes need edit access: connect again in the browser and choose edit access, or sign in with an agent key that has it (claycli login).',
  });
}

async function answer(name, response) {
  const write = !READ_TOOLS.has(name);
  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (response.status === 401) throw new ClayError('key-expired', 'Your browser sign-in has ended.', { hint: SIGN_IN_AGAIN, status: 401 });
  if (response.status >= 500 || (response.ok && (!body || (!body.result && !body.error)))) {
    if (write) throw unknownOutcome();
    throw new ClayError('host-unavailable', `hyperclay.com answered ${response.status}.`, { status: response.status, retryable: true });
  }
  const failure = body?.error;
  if (!response.ok || failure) {
    if (typeof failure?.code === 'string') {
      throw new ClayError(failure.code, failure.message || `hyperclay.com answered ${response.status}.`, { status: response.status, hint: failure.hint ?? null, retryable: response.status === 429 });
    }
    const message = String(failure?.message ?? '');
    if (message.includes(`Tool ${name} not found`)) throw notAllowed(name);
    throw new ClayError('invalid-argument', message || `hyperclay.com answered ${response.status}.`, { status: response.status });
  }
  const result = body.result;
  if (result.isError) {
    const error = result.structuredContent?.error;
    if (error) {
      throw new ClayError(error.code || 'internal', error.message || 'hyperclay.com refused the call.', {
        hint: error.hint ?? null, status: error.status ?? null, etag: error.etag ?? null, retryable: error.retryable === true, details: error.details ?? null,
      });
    }
    const text = String(result.content?.[0]?.text ?? '');
    if (text.includes(`Tool ${name} not found`)) throw notAllowed(name);
    throw new ClayError('invalid-argument', text || 'hyperclay.com refused the call.');
  }
  if (result.structuredContent !== undefined) return result.structuredContent;
  try {
    return JSON.parse(result.content?.[0]?.text ?? 'null');
  } catch {
    if (write) throw unknownOutcome();
    throw new ClayError('internal', 'hyperclay.com answered in a form claycli does not read.');
  }
}

const httpsAddress = (url) => (typeof url === 'string' ? url.replace(/^http:\/\//i, 'https://') : url);

// Wraps the local actions. While the saved sign-in for hyperclay.com is a browser sign-in (read on
// every call) and the server's agent API does not take it (asked only once a call reaches
// hyperclay.com, so a local file never waits on the network), that call goes to /mcp; everything
// else runs here. Delete this, hostedMcpCaller and their tests once hyperclay.com takes browser
// sign-ins on the agent API (plans/clay-agent/2026-12-15-multi-page-sites, milestone 3).
export function forwardHyperclay(actions, { call, resolve, isBrowserSignIn, agentApiTakesSignIn = async () => false, readOnly = false, explicitEtag = false }) {
  const given = (value) => value !== undefined && value !== null && value !== '';
  const etags = new Map();

  async function hyperclayDocument(input) {
    if (given(input.document)) {
      const target = await resolve(input.document, { host: input.host });
      if (target.host !== 'hyperclay') return null;
      return { document: target.ref ?? httpsAddress(target.url) };
    }
    return (input.host ?? 'hyperclay') === 'hyperclay' ? {} : null;
  }

  const forwarded = {};
  for (const name of Object.keys(actions)) {
    forwarded[name] = async (input = {}) => {
      if (!(await isBrowserSignIn())) return actions[name](input);
      const target = await hyperclayDocument(input);
      if (!target) return actions[name](input);
      if (await agentApiTakesSignIn()) return actions[name](input);
      if (readOnly && !READ_TOOLS.has(name)) throw new ClayError('read-only-mode', 'This server was started read-only.');
      if (name === 'publish_site') {
        throw new ClayError('host-unavailable', 'Publishing a folder needs an agent key for now.', {
          hint: 'Make an agent key in the dashboard (Account, then Agent keys), then run `claycli login` and paste it.',
        });
      }
      // A browser sign-in is an app connection, and app connections never move files to the Trash.
      if (name === 'trash_file') {
        throw new ClayError('trash-not-allowed', 'Moving files to the Trash needs an agent key made with "Can move files to Trash".', {
          hint: 'Make one in the dashboard (Account, then Agent keys), then run `claycli login` and paste it.',
        });
      }
      const args = { ...input, ...target };
      delete args.host;
      // A page's etag is remembered by its document, a site's shared values by the site, so a write
      // without an etag sends the one its own read answered.
      const memo = given(args.document) ? args.document : given(args.site) ? `site-data:${args.account ?? ''}:${args.site}` : null;
      if (!explicitEtag && ETAG_TOOLS.has(name) && args.etag === undefined && memo && etags.has(memo)) args.etag = etags.get(memo);
      const result = await call(name, args);
      if (memo && typeof result?.etag === 'string') etags.set(memo, result.etag);
      return result;
    };
  }
  return forwarded;
}
