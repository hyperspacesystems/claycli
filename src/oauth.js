import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { configDir, readPrivateJson, readSavedCredential, saveCredential, writePrivateJson } from './credentials.js';
import { ClayError, asClayError } from './errors.js';

export const CLIENT_NAME = 'Clay CLI';
const CALLBACK_PATH = '/callback';
const REGISTERED_REDIRECT = `http://127.0.0.1${CALLBACK_PATH}`;
const TIMEOUT_MS = 30000;
export const LISTEN_MS = 60 * 60 * 1000;
export const WAIT_MS = 110 * 1000;
const START_MS = 15000;
const ENTRY = fileURLToPath(new URL('../bin/claycli.js', import.meta.url));

const SIGN_IN_AGAIN = 'Run `npx -y @panphora/claycli login --browser` to sign in again.';
const START_AGAIN = 'Run `npx -y @panphora/claycli login --start` again.';

const DONE_PAGE = '<!doctype html><meta charset="utf-8"><title>Clay CLI</title><p>You are signed in. Close this tab and go back to your agent.</p>';
const FAILED_PAGE = '<!doctype html><meta charset="utf-8"><title>Clay CLI</title><p>Sign-in did not finish. Go back to your agent and try again.</p>';

const base64url = (bytes) => Buffer.from(bytes).toString('base64url');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function pkce() {
  const verifier = base64url(randomBytes(32));
  return { verifier, challenge: base64url(createHash('sha256').update(verifier).digest()) };
}

export function pendingPath(env = process.env) {
  return path.join(configDir(env), 'pending-login.json');
}

async function post(url, body, { form = false, fetchImpl = fetch } = {}) {
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json', Accept: 'application/json' },
      body: form ? new URLSearchParams(body).toString() : JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    throw asClayError(error?.cause ?? error);
  }
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  return { status: response.status, data };
}

export async function registerClient(base, fetchImpl = fetch) {
  const { status, data } = await post(`${base}/oauth/register`, { client_name: CLIENT_NAME, redirect_uris: [REGISTERED_REDIRECT] }, { fetchImpl });
  if (status === 404) {
    throw new ClayError('not-found', 'This host does not offer browser sign-in.', {
      hint: 'Sign in with an agent key instead: run `claycli login` and paste one.',
    });
  }
  if ((status !== 200 && status !== 201) || typeof data?.client_id !== 'string') {
    throw new ClayError('internal', `Browser sign-in could not start: the host answered ${status}.`);
  }
  return data.client_id;
}

export function authorizeUrl(base, { clientId, redirectUri, challenge, state }) {
  const url = new URL(`${base}/oauth/authorize`);
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
    resource: `${base}/mcp`,
  }).toString();
  return url.href;
}

function tokenFailure(status, data) {
  if (data?.error === 'invalid_grant') return new ClayError('key-expired', 'Your browser sign-in has ended.', { hint: SIGN_IN_AGAIN });
  return new ClayError('unauthorized', `Sign-in failed: the host answered ${status}${data?.error ? ' (' + data.error + ')' : ''}.`, { hint: SIGN_IN_AGAIN });
}

function credentialFrom(data, clientId, now = Date.now()) {
  if (typeof data?.access_token !== 'string' || typeof data?.refresh_token !== 'string') {
    throw new ClayError('internal', 'The host answered the sign-in without tokens.');
  }
  return {
    kind: 'oauth',
    clientId,
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: new Date(now + Number(data.expires_in || 3600) * 1000).toISOString(),
  };
}

export async function exchangeCode(base, { clientId, code, verifier, redirectUri }, fetchImpl = fetch) {
  const { status, data } = await post(`${base}/oauth/token`, {
    grant_type: 'authorization_code', code, code_verifier: verifier, client_id: clientId, redirect_uri: redirectUri, resource: `${base}/mcp`,
  }, { form: true, fetchImpl });
  if (status !== 200) throw tokenFailure(status, data);
  return credentialFrom(data, clientId);
}

export async function refreshCredential(base, credential, fetchImpl = fetch) {
  const { status, data } = await post(`${base}/oauth/token`, {
    grant_type: 'refresh_token', refresh_token: credential.refreshToken, client_id: credential.clientId,
  }, { form: true, fetchImpl });
  if (status !== 200) throw tokenFailure(status, data);
  return credentialFrom(data, credential.clientId);
}

export async function revokeCredential(base, credential, fetchImpl = fetch) {
  try {
    await post(`${base}/oauth/revoke`, { token: credential.refreshToken }, { form: true, fetchImpl });
  } catch {
    return false;
  }
  return true;
}

export function openBrowser(url, { env = process.env, platform = process.platform, spawnImpl = spawn } = {}) {
  if (env.CLAY_CLI_NO_BROWSER) return false;
  const [command, args] = platform === 'darwin' ? ['open', [url]]
    : platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
      : ['xdg-open', [url]];
  try {
    const child = spawnImpl(command, args, { stdio: 'ignore', detached: true });
    child.on('error', () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

// Answers the browser's return to 127.0.0.1. Only a callback carrying this sign-in's state (and,
// when sent, this host as iss) settles it; anything else is answered and ignored.
export function listenForCode({ state, issuer, timeoutMs = LISTEN_MS }) {
  return new Promise((resolveListen, rejectListen) => {
    let settled = false;
    let settle;
    const code = new Promise((resolve, reject) => {
      settle = { resolve, reject };
    });
    code.catch(() => {});
    const server = http.createServer((req, res) => {
      let url;
      try {
        url = new URL(req.url, 'http://127.0.0.1');
      } catch {
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' }).end(FAILED_PAGE);
        return;
      }
      const params = url.searchParams;
      if (url.pathname !== CALLBACK_PATH || params.get('state') !== state || (params.has('iss') && params.get('iss') !== issuer)) {
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' }).end(FAILED_PAGE);
        return;
      }
      if (params.get('error')) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(FAILED_PAGE);
        const cancelled = params.get('error') === 'access_denied';
        finish(() => settle.reject(new ClayError('unauthorized', cancelled ? 'Sign-in was cancelled in the browser.' : `Sign-in failed: ${params.get('error')}.`, { hint: SIGN_IN_AGAIN })));
        return;
      }
      const value = params.get('code');
      if (!value) {
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' }).end(FAILED_PAGE);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' }).end(DONE_PAGE);
      finish(() => settle.resolve(value));
    });
    const timer = setTimeout(() => finish(() => settle.reject(new ClayError('key-expired', 'Sign-in waited too long.', { hint: SIGN_IN_AGAIN }))), timeoutMs);
    timer.unref?.();
    function finish(done) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      server.close();
      server.closeIdleConnections?.();
      done();
    }
    server.on('error', rejectListen);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolveListen({ redirectUri: `http://127.0.0.1:${port}${CALLBACK_PATH}`, code, close: () => finish(() => settle.reject(new ClayError('unauthorized', 'Sign-in stopped.')))});
    });
  });
}

// The whole sign-in in this process: register, listen, open the browser, exchange, save.
export async function browserLogin(base, { env = process.env, fetchImpl = fetch, open = openBrowser, onUrl = () => {}, timeoutMs = LISTEN_MS } = {}) {
  const clientId = await registerClient(base, fetchImpl);
  const { verifier, challenge } = pkce();
  const state = base64url(randomBytes(16));
  const listener = await listenForCode({ state, issuer: new URL(base).origin, timeoutMs });
  try {
    const url = authorizeUrl(base, { clientId, redirectUri: listener.redirectUri, challenge, state });
    await onUrl(url);
    open(url, { env });
    const code = await listener.code;
    const credential = await exchangeCode(base, { clientId, code, verifier, redirectUri: listener.redirectUri }, fetchImpl);
    const previous = await readSavedCredential(base, env).catch(() => null);
    await saveCredential(base, credential, env);
    if (previous?.kind === 'oauth') await revokeCredential(base, previous, fetchImpl);
    return credential;
  } finally {
    listener.close();
  }
}

// Writes the pending file only while it still belongs to this helper, so a newer sign-in's file
// is never written over. Returns false when a newer sign-in owns the file.
async function writePending(env, nonce, data) {
  const file = pendingPath(env);
  const existing = await readPrivateJson(file).catch(() => null);
  if (existing?.nonce !== nonce) return false;
  await writePrivateJson(file, { v: 1, pid: process.pid, nonce, ...data });
  return true;
}

// The detached child that `login --start` leaves running. It reports through the pending file only.
export async function listenLogin(base, { env = process.env, fetchImpl = fetch, open = openBrowser, nonce } = {}) {
  try {
    await browserLogin(base, {
      env,
      fetchImpl,
      open,
      onUrl: async (url) => {
        if (await writePending(env, nonce, { base, status: 'waiting', url })) return;
        throw new ClayError('unauthorized', 'A newer sign-in replaced this one.');
      },
    });
    await writePending(env, nonce, { base, status: 'signed-in' });
  } catch (error) {
    await writePending(env, nonce, { base, status: 'failed', error: asClayError(error).toJSON().error });
  }
}

export async function startLogin(base, { env = process.env, spawnImpl = spawn, execPath = process.execPath, startMs = START_MS } = {}) {
  const file = pendingPath(env);
  const nonce = base64url(randomBytes(12));
  await writePrivateJson(file, { v: 1, base, nonce, status: 'starting' });
  const child = spawnImpl(execPath, [ENTRY, 'login', '--listen', '--nonce', nonce, '--hyperclay-url', base], { env, stdio: 'ignore', detached: true, windowsHide: true });
  child.on?.('error', () => {});
  child.unref?.();
  const deadline = Date.now() + startMs;
  for (;;) {
    const pending = await readPrivateJson(file).catch(() => null);
    const mine = pending?.nonce === nonce ? pending : null;
    if (mine?.base === base && mine.status === 'waiting' && mine.url) return mine.url;
    if (mine?.status === 'failed') throw new ClayError(mine.error?.code || 'internal', mine.error?.message || 'Browser sign-in could not start.', { hint: mine.error?.hint ?? null });
    if (Date.now() >= deadline) throw new ClayError('internal', 'Browser sign-in could not start.', { hint: START_AGAIN });
    await sleep(100);
  }
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

// 'signed-in' once the child saved the credential, 'waiting' after waitMs. Safe to run again.
export async function waitLogin(base, { env = process.env, waitMs = WAIT_MS, pollMs = 500, isAlive = alive } = {}) {
  const file = pendingPath(env);
  const deadline = Date.now() + waitMs;
  for (;;) {
    const pending = await readPrivateJson(file).catch(() => null);
    if (!pending || pending.base !== base) {
      throw new ClayError('key-missing', 'No browser sign-in is waiting.', { hint: 'Run `npx -y @panphora/claycli login --start` first.' });
    }
    if (pending.status === 'signed-in') {
      const saved = await readSavedCredential(base, env).catch(() => null);
      await fs.rm(file, { force: true });
      if (saved?.kind !== 'oauth') {
        throw new ClayError('key-missing', 'No browser sign-in is waiting.', { hint: 'Run `npx -y @panphora/claycli login --start` first.' });
      }
      return 'signed-in';
    }
    if (pending.status === 'failed') {
      await fs.rm(file, { force: true });
      throw new ClayError(pending.error?.code || 'unauthorized', pending.error?.message || 'Sign-in failed.', { hint: pending.error?.hint ?? START_AGAIN });
    }
    if (!isAlive(pending.pid)) {
      await fs.rm(file, { force: true });
      throw new ClayError('unauthorized', 'The sign-in helper stopped before you signed in.', { hint: START_AGAIN });
    }
    if (Date.now() >= deadline) return 'waiting';
    await sleep(pollMs);
  }
}
