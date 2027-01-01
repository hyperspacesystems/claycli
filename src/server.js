import { DEFAULT_BASE, baseUrl } from './credentials.js';
import { ClayError, asClayError } from './errors.js';

const CHECK_TIMEOUT_MS = 30000;

export const serverName = (base) => new URL(base).host;

// A function that writes a sentence for the server in use. The sentences are written for hyperclay.com;
// on another server its address takes that place, and a sign-in command names the server when only a
// flag chose it.
export function speaker({ base, env = process.env }) {
  if (base === DEFAULT_BASE) return (text) => text;
  const flag = base === baseUrl({ env }) ? '' : ` --hyperclay-url ${base}`;
  return (text) => String(text)
    .replace(/hyperclay\.com/g, () => serverName(base))
    .replace(/claycli login/g, (command) => command + flag);
}

// A result's own advice. Everything else in it is the person's content or the server's answer.
export const sayResult = (result, say) => (typeof result?.hint === 'string' ? { ...result, hint: say(result.hint) } : result);

export function sayError(error, say) {
  const { message, hint, code, status, etag, retryable, details } = error;
  return new ClayError(code, say(message), { hint: hint ? say(hint) : hint, status, etag, retryable, details });
}

// Asks a server for its agent API without a key. A Hyperclay server refuses in its own words, so
// anything else answering there is found before a key is sent to it.
export async function checkServer(base, { fetchImpl = fetch } = {}) {
  let response;
  let body = null;
  try {
    response = await fetchImpl(`${base}/_/agent/v1/whoami`, {
      headers: { Accept: 'application/json' },
      redirect: 'manual',
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
    body = await response.json().catch(() => null);
  } catch (error) {
    throw asClayError(error?.cause ?? error);
  }
  if (response.status === 401 && typeof body?.error?.code === 'string') return;
  if (response.status >= 500 || response.status === 429) {
    throw new ClayError('host-unavailable', `${serverName(base)} answered with ${response.status}. Try again later.`, { status: response.status, retryable: true });
  }
  if (response.status === 404 && typeof body?.error?.code === 'string') {
    throw new ClayError('not-found', `${serverName(base)} does not have agent keys turned on.`, {
      hint: 'The person who runs the server can turn them on.',
    });
  }
  throw new ClayError('not-found', `${serverName(base)} does not answer as a Hyperclay server.`, {
    hint: 'Check the address and try again.',
  });
}
