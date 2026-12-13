import { readSavedCredential, saveRefreshed } from '../credentials.js';
import { ClayError, asClayError } from '../errors.js';
import { refreshCredential } from '../oauth.js';
import { TOOLS } from '../tools.js';
import { OUTCOME_UNKNOWN_HINT, OUTCOME_UNKNOWN_MESSAGE, SENT_BEFORE_FAILURE } from './hyperclay.js';

const CALL_TIMEOUT_MS = 120000;
const REFRESH_EARLY_MS = 60000;
const READ_TOOLS = new Set(TOOLS.filter((tool) => tool.read).map((tool) => tool.name));
const ETAG_TOOLS = new Set(TOOLS.filter((tool) => Object.hasOwn(tool.inputSchema, 'etag')).map((tool) => tool.name));
const SIGN_IN_AGAIN = 'Run `npx -y @panphora/claycli login --browser` to sign in again.';

// The call the CLI sends to hyperclay's /mcp with the saved browser sign-in. The sign-in is read
// from the file on every call, so a token another claycli process refreshed is used as it is,
// instead of refreshed again: hyperclay ends the whole sign-in when a used refresh token returns.
export function hostedMcpCaller({ base, env = process.env, fetchImpl = fetch, refresh = refreshCredential }) {
  let renewing = null;

  async function saved() {
    const credential = await readSavedCredential(base, env);
    if (credential?.kind !== 'oauth') throw new ClayError('key-expired', 'Your browser sign-in has ended.', { hint: SIGN_IN_AGAIN });
    return credential;
  }

  function renew(stale) {
    renewing ??= (async () => {
      const latest = await saved();
      if (latest.refreshToken !== stale.refreshToken) return latest;
      const next = await refresh(base, latest, fetchImpl);
      await saveRefreshed(base, next, latest.refreshToken, env);
      return next;
    })().finally(() => {
      renewing = null;
    });
    return renewing;
  }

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
    let credential = await saved();
    if (Date.parse(credential.expiresAt) - REFRESH_EARLY_MS <= Date.now()) credential = await renew(credential);
    let response = await post(credential, name, args);
    if (response.status === 401) {
      credential = await renew(credential);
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
    hint: 'Sending newsletters needs an agent key. Other changes need edit access: connect again in the browser and choose edit access, or sign in with an agent key that has it (claycli login).',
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
// every call), a call that reaches hyperclay.com goes to /mcp; everything else runs here.
export function forwardHyperclay(actions, { call, resolve, isBrowserSignIn, readOnly = false, explicitEtag = false }) {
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
      if (readOnly && !READ_TOOLS.has(name)) throw new ClayError('read-only-mode', 'This server was started read-only.');
      if (name === 'publish_site') {
        throw new ClayError('host-unavailable', 'Publishing a folder needs an agent key for now.', {
          hint: 'Make an agent key in the dashboard (Account, then Agent keys), then run `claycli login` and paste it.',
        });
      }
      const args = { ...input, ...target };
      delete args.host;
      if (!explicitEtag && ETAG_TOOLS.has(name) && args.etag === undefined && etags.has(args.document)) args.etag = etags.get(args.document);
      const result = await call(name, args);
      if (given(args.document) && typeof result?.etag === 'string') etags.set(args.document, result.etag);
      return result;
    };
  }
  return forwarded;
}
