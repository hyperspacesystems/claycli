import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import test from 'node:test';

import { main } from '../src/cli.js';
import {
  baseUrl,
  credentialsPath,
  readCredential,
  readPrivateJson,
  saveCredential,
  writePrivateJson,
} from '../src/credentials.js';
import {
  browserLogin,
  exchangeCode,
  listenForCode,
  listenLogin,
  pendingPath,
  refreshCredential,
  startLogin,
  waitLogin,
} from '../src/oauth.js';

const ACCESS = `hcat_${'a'.repeat(64)}`;
const REFRESH = `hcrt_${'b'.repeat(64)}`;
const ACCESS_2 = `hcat_${'c'.repeat(64)}`;
const REFRESH_2 = `hcrt_${'d'.repeat(64)}`;

function json(response, status, body) {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}

async function startOAuthServer() {
  const state = { challenge: null, authorize: null, tokens: [], revoked: [] };
  const server = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const text = Buffer.concat(chunks).toString('utf8');
    const url = new URL(request.url, 'http://127.0.0.1');

    if (url.pathname === '/oauth/register' && request.method === 'POST') {
      return json(response, 201, { client_id: 'hcoc_test' });
    }

    if (url.pathname === '/oauth/token' && request.method === 'POST') {
      const form = new URLSearchParams(text);
      state.tokens.push(Object.fromEntries(form));
      if (form.get('grant_type') === 'authorization_code') {
        if (form.get('code') !== 'hcc_ok') return json(response, 400, { error: 'invalid_grant' });
        if (form.get('client_id') !== 'hcoc_test') return json(response, 400, { error: 'invalid_client' });
        if (form.get('redirect_uri') !== state.authorize?.redirect_uri) return json(response, 400, { error: 'invalid_grant' });
        const challenge = createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url');
        if (challenge !== state.challenge) return json(response, 400, { error: 'invalid_grant' });
        return json(response, 200, { access_token: ACCESS, refresh_token: REFRESH, expires_in: 3600 });
      }
      if (form.get('grant_type') === 'refresh_token') {
        if (form.get('refresh_token') !== REFRESH) return json(response, 400, { error: 'invalid_grant' });
        return json(response, 200, { access_token: ACCESS_2, refresh_token: REFRESH_2, expires_in: 3600 });
      }
      return json(response, 400, { error: 'unsupported_grant_type' });
    }

    if (url.pathname === '/oauth/revoke' && request.method === 'POST') {
      state.revoked.push(text);
      return json(response, 200, {});
    }

    return json(response, 404, { error: 'not_found' });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { state, server, base: `http://127.0.0.1:${server.address().port}` };
}

async function setup(t) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'claycli-oauth-'));
  const env = { HOME: home, XDG_CONFIG_HOME: home, CLAY_CLI_NO_BROWSER: '1' };
  const oauth = await startOAuthServer();
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  t.after(() => new Promise((resolve) => oauth.server.close(resolve)));
  return { home, env, base: oauth.base, oauth };
}

// What the person's browser does: read the sign-in URL, then ask the loopback listener for the code.
function browser(oauth, base, { onStatus = () => {} } = {}) {
  return async (url) => {
    const parsed = new URL(url);
    const redirectUri = parsed.searchParams.get('redirect_uri');
    const state = parsed.searchParams.get('state');
    oauth.state.challenge = parsed.searchParams.get('code_challenge');
    oauth.state.authorize = { redirect_uri: redirectUri, state };
    await onStatus(redirectUri);
    await fetch(`${redirectUri}?code=hcc_ok&state=${state}&iss=${new URL(base).origin}`);
  };
}

// One raw request over a socket, so a path the URL parser rejects reaches the listener as it is.
function rawStatus(redirectUri, path) {
  const url = new URL(redirectUri);
  return new Promise((resolve, reject) => {
    const socket = net.connect(Number(url.port), '127.0.0.1', () => {
      socket.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n`);
    });
    let data = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => {
      data += chunk;
    });
    socket.on('error', reject);
    socket.on('close', () => resolve(Number(data.split(' ')[1])));
  });
}

function collector() {
  const chunks = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(Buffer.from(chunk));
      callback();
    },
  });
  stream.text = () => Buffer.concat(chunks).toString('utf8');
  return stream;
}

async function runCli(argv, env) {
  const stdout = collector();
  const stderr = collector();
  const code = await main(argv, { stdin: Readable.from([]), stdout, stderr, env });
  return { code, stdout: stdout.text(), stderr: stderr.text() };
}

test('browserLogin saves an oauth credential that readCredential returns', async (t) => {
  const { home, env, base, oauth } = await setup(t);

  const credential = await browserLogin(base, { env, fetchImpl: fetch, open: browser(oauth, base) });

  assert.equal(credential.kind, 'oauth');
  assert.equal(credential.accessToken, ACCESS);
  assert.equal(credential.refreshToken, REFRESH);
  assert.equal(credential.clientId, 'hcoc_test');

  const saved = await readCredential(base, env);
  assert.deepEqual(saved, credential);

  const file = credentialsPath(env);
  const stored = JSON.parse(await fs.readFile(file, 'utf8'));
  assert.equal(stored.hosts[base].kind, 'oauth');
  assert.equal(stored.hosts[base].accessToken, ACCESS);
  assert.equal(stored.hosts[base].refreshToken, REFRESH);

  if (process.platform !== 'win32') {
    const mode = (await fs.stat(file)).mode & 0o777;
    assert.equal(mode, 0o600);
  }
  assert.ok(home);
});

test('a callback with the wrong state is refused and the right one still signs in', async (t) => {
  const { env, base, oauth } = await setup(t);
  let wrongStatus = null;
  let openError = null;

  const open = async (url) => {
    try {
      const parsed = new URL(url);
      const redirectUri = parsed.searchParams.get('redirect_uri');
      const state = parsed.searchParams.get('state');
      oauth.state.challenge = parsed.searchParams.get('code_challenge');
      oauth.state.authorize = { redirect_uri: redirectUri, state };
      wrongStatus = (await fetch(`${redirectUri}?code=hcc_ok&state=not-this-one&iss=${new URL(base).origin}`)).status;
      await fetch(`${redirectUri}?code=hcc_ok&state=${state}&iss=${new URL(base).origin}`);
    } catch (error) {
      openError = error;
    }
  };

  const credential = await browserLogin(base, { env, open });
  assert.equal(openError, null);
  assert.equal(wrongStatus, 400);
  assert.equal(credential.accessToken, ACCESS);
});

test('a cancelled sign-in rejects with unauthorized', async (t) => {
  await setup(t);
  const listener = await listenForCode({ state: 'state-1', issuer: 'http://127.0.0.1' });
  await fetch(`${listener.redirectUri}?error=access_denied&state=state-1&iss=http://127.0.0.1`);
  await assert.rejects(listener.code, (error) => {
    assert.equal(error.code, 'unauthorized');
    assert.equal(error.message, 'Sign-in was cancelled in the browser.');
    return true;
  });
});

test('listenForCode gives up after its timeout', async () => {
  const listener = await listenForCode({ state: 'state-2', issuer: 'http://127.0.0.1', timeoutMs: 50 });
  await assert.rejects(listener.code, (error) => {
    assert.equal(error.code, 'key-expired');
    return true;
  });
});

test('waitLogin reports a stopped helper, a signed-in child and a still-waiting one', async (t) => {
  const { env, base } = await setup(t);
  const file = pendingPath(env);

  await writePrivateJson(file, { v: 1, pid: 999999, base, status: 'waiting', url: 'http://127.0.0.1/callback' });
  await assert.rejects(waitLogin(base, { env, isAlive: () => false }), (error) => {
    assert.equal(error.code, 'unauthorized');
    assert.equal(error.message, 'The sign-in helper stopped before you signed in.');
    return true;
  });
  assert.equal(await readPrivateJson(file).catch(() => null), null);

  await saveCredential(base, { kind: 'oauth', clientId: 'hcoc_test', accessToken: ACCESS, refreshToken: REFRESH, expiresAt: new Date(Date.now() + 3600_000).toISOString() }, env);
  await writePrivateJson(file, { v: 1, pid: 999999, base, status: 'signed-in' });
  assert.equal(await waitLogin(base, { env, isAlive: () => false }), 'signed-in');
  assert.equal(await readPrivateJson(file).catch(() => null), null);

  await writePrivateJson(file, { v: 1, pid: process.pid, base, status: 'waiting', url: 'http://127.0.0.1/callback' });
  assert.equal(await waitLogin(base, { env, waitMs: 50, isAlive: () => true }), 'waiting');
});

test('listenLogin writes waiting then signed-in to a private pending file', async (t) => {
  const { env, base, oauth } = await setup(t);
  const file = pendingPath(env);
  const seen = [];

  await writePrivateJson(file, { v: 1, base, nonce: 'nonce-1', status: 'starting' });

  const open = browser(oauth, base, {
    onStatus: async () => {
      const pending = await readPrivateJson(file);
      if (process.platform !== 'win32') {
        seen.push({ ...pending, mode: (await fs.stat(file)).mode & 0o777 });
      } else {
        seen.push(pending);
      }
    },
  });

  await listenLogin(base, { env, open, nonce: 'nonce-1' });

  assert.equal(seen[0].status, 'waiting');
  assert.match(seen[0].url, /oauth\/authorize/);
  if (process.platform !== 'win32') assert.equal(seen[0].mode, 0o600);

  const done = await readPrivateJson(file);
  assert.equal(done.status, 'signed-in');
  if (process.platform !== 'win32') {
    const mode = (await fs.stat(file)).mode & 0o777;
    assert.equal(mode, 0o600);
  }
  assert.equal((await readCredential(base, env)).accessToken, ACCESS);
});

test('refreshCredential returns new tokens and an already rotated token is key-expired', async (t) => {
  const { env, base, oauth } = await setup(t);
  const credential = await browserLogin(base, { env, open: browser(oauth, base) });

  const next = await refreshCredential(base, credential);
  assert.equal(next.accessToken, ACCESS_2);
  assert.equal(next.refreshToken, REFRESH_2);
  assert.equal(next.kind, 'oauth');

  await assert.rejects(refreshCredential(base, next), (error) => {
    assert.equal(error.code, 'key-expired');
    return true;
  });
});

test('login refuses an argument and status without a credential exits 4', async (t) => {
  const { env } = await setup(t);

  const refused = await runCli(['login', 'oops'], env);
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /Do not put the key on the command line/);

  const status = await runCli(['status'], env);
  assert.equal(status.code, 4);
  assert.match(status.stderr, /Not signed in\. Run `npx -y @panphora\/claycli login --browser`/);
  assert.equal(baseUrl({ env }), 'https://hyperclay.com');
});

test('exchangeCode rejects a code the host does not accept', async (t) => {
  const { base, oauth } = await setup(t);
  oauth.state.challenge = null;
  await assert.rejects(exchangeCode(base, { clientId: 'hcoc_test', code: 'wrong', verifier: 'v', redirectUri: 'http://127.0.0.1:1/callback' }), (error) => {
    assert.equal(error.code, 'key-expired');
    return true;
  });
});

test('a malformed request path is answered 400 and the listener still signs in', async (t) => {
  const { base } = await setup(t);
  const listener = await listenForCode({ state: 'state-raw', issuer: new URL(base).origin });

  assert.equal(await rawStatus(listener.redirectUri, '//[::1'), 400);

  await fetch(`${listener.redirectUri}?code=hcc_ok&state=state-raw&iss=${new URL(base).origin}`);
  assert.equal(await listener.code, 'hcc_ok');
});

test('login --start leaves a helper that finishes the sign-in', async (t) => {
  const { env, base, oauth } = await setup(t);
  let helper = null;
  t.after(() => {
    if (!helper) return;
    try {
      process.kill(helper, 'SIGKILL');
    } catch {
      helper = null;
    }
  });

  const url = await startLogin(base, { env });
  const pending = await readPrivateJson(pendingPath(env));
  helper = pending?.pid ?? null;
  assert.equal(pending.status, 'waiting');
  assert.equal(pending.url, url);

  const parsed = new URL(url);
  const redirectUri = parsed.searchParams.get('redirect_uri');
  const state = parsed.searchParams.get('state');
  oauth.state.challenge = parsed.searchParams.get('code_challenge');
  oauth.state.authorize = { redirect_uri: redirectUri, state };
  const answer = await fetch(`${redirectUri}?code=hcc_ok&state=${state}&iss=${new URL(base).origin}`);
  assert.equal(answer.status, 200);

  assert.equal(await waitLogin(base, { env }), 'signed-in');
  assert.equal((await readCredential(base, env)).accessToken, ACCESS);
}, { timeout: 20000 });

test('a helper whose sign-in was replaced does not write the pending file', async (t) => {
  const { env, base, oauth } = await setup(t);
  const file = pendingPath(env);
  await writePrivateJson(file, { v: 1, pid: process.pid, nonce: 'newer', base, status: 'waiting', url: 'http://127.0.0.1/newer' });

  await listenLogin(base, { env, nonce: 'older', open: browser(oauth, base) });

  const pending = await readPrivateJson(file);
  assert.equal(pending.nonce, 'newer');
  assert.equal(pending.status, 'waiting');
  assert.equal(pending.url, 'http://127.0.0.1/newer');
});

test('a pending signed-in file with nothing saved is not signed in', async (t) => {
  const { env, base } = await setup(t);
  const file = pendingPath(env);
  await writePrivateJson(file, { v: 1, pid: process.pid, base, status: 'signed-in' });

  await assert.rejects(waitLogin(base, { env }), (error) => {
    assert.equal(error.message, 'No browser sign-in is waiting.');
    return true;
  });
  assert.equal(await readPrivateJson(file).catch(() => null), null);
});

test('ten writes at once leave one readable credentials file', async (t) => {
  const { env } = await setup(t);
  const file = credentialsPath(env);

  await Promise.all(
    Array.from({ length: 10 }, (_, index) => writePrivateJson(file, { v: 1, hosts: { [`https://hyperclay.test/${index}`]: { key: `hcak_${'a'.repeat(64)}` } } })),
  );

  const stored = JSON.parse(await fs.readFile(file, 'utf8'));
  assert.equal(typeof stored, 'object');
});
