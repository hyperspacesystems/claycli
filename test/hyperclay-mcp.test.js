import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  credentialsPath,
  readCredential,
  readSavedCredential,
  saveCredential,
  saveKey,
  saveRefreshed,
} from '../src/credentials.js';
import { ClayError } from '../src/errors.js';
import { handleHostedRequest } from '../src/hosted.js';
import { buildActions } from '../src/runtime.js';

const KEY = 'hcak_test';
const BASE = 'https://hyperclay.test';
const ACCESS = `hcat_${'a'.repeat(64)}`;
const STALE = `hcat_${'z'.repeat(64)}`;
const REFRESH = `hcrt_${'d'.repeat(64)}`;
const AGENT_KEY = `hcak_${'a'.repeat(64)}`;

function fakeDocument() {
  return {
    id: '7',
    name: 'notes.html',
    path: 'notes.html',
    url: 'https://david.hyperclay.com/notes.html',
    etag: 'E1',
    size: 11,
    hasApiRules: false,
    html: '<h1>Hi from the fake host</h1>',
  };
}

function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

// The agent API as hyperclay.com answers it for the documents the fake knows.
function fakeAgentApi() {
  const documents = { 7: fakeDocument() };
  const state = { requests: [], documents };

  async function fetchImpl(url, options = {}) {
    const target = new URL(String(url));
    const headers = options.headers ?? {};
    state.requests.push({
      url: String(url),
      method: options.method ?? 'GET',
      authorization: headers.Authorization ?? null,
      ifMatch: headers['If-Match'] ?? null,
      body: options.body ?? null,
    });
    const tail = target.pathname.split('/').filter(Boolean).slice(3);

    if (target.pathname === '/_/agent/v1/whoami') {
      return json(200, { person: { username: 'david' }, key: {}, features: ['files', 'file-writes'] });
    }

    if (options.method === 'GET' && tail.length === 1 && tail[0] === 'documents') {
      return json(200, {
        documents: Object.values(state.documents).map((doc) => ({
          id: doc.id, account: 'david', path: doc.path, name: doc.name, url: doc.url, updatedAt: '2024-01-01T00:00:00.000Z',
        })),
        nextCursor: null,
      });
    }

    if (options.method === 'GET' && tail.length === 2 && tail[0] === 'documents') {
      const document = state.documents[tail[1]];
      if (!document) return json(404, { error: { code: 'not-found', message: 'No route.' } });
      if (headers['If-None-Match'] === document.etag) return new Response(null, { status: 304, headers: { etag: document.etag } });
      return json(200, document);
    }

    if (options.method === 'PUT' && tail.length === 2 && tail[0] === 'documents') {
      const document = state.documents[tail[1]];
      if (!document) return json(404, { error: { code: 'not-found', message: 'No route.' } });
      if (headers['If-Match'] !== document.etag) {
        return json(412, { error: { code: 'conflict', message: 'The document changed.', etag: 'E2' } });
      }
      const parsed = JSON.parse(options.body ?? '{}');
      document.html = parsed.html;
      document.etag = 'E2';
      return json(200, { etag: 'E2', changed: true, undoVersionId: 'v2' });
    }

    if (options.method === 'PUT' && tail.length === 1 && tail[0] === 'files') {
      return json(201, {
        id: 77,
        path: target.searchParams.get('path'),
        kind: 'document',
        etag: 'F1',
        size: Buffer.byteLength(options.body ?? ''),
        changed: true,
        created: true,
        folders: [],
        url: 'https://david.hyperclay.com/new.html',
      });
    }

    return json(404, { error: { code: 'not-found', message: 'No route.' } });
  }

  return { state, fetchImpl };
}

// A stand-in for hyperclay.com: it checks the access token on /mcp, then runs the real hosted handler.
// The token endpoint rotates both tokens and ends the sign-in when a used refresh token comes back.
async function startMcpServer({ accessToken = ACCESS, allow = () => true } = {}) {
  const api = fakeAgentApi();
  const state = { calls: 0, tokenCalls: 0, authorizations: [], bodies: [], accessToken, refreshToken: REFRESH, ended: false };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', async () => {
      const text = Buffer.concat(chunks).toString('utf8');
      const url = new URL(req.url, 'http://127.0.0.1');

      if (url.pathname === '/oauth/token') {
        state.tokenCalls += 1;
        const form = new URLSearchParams(text);
        if (form.get('grant_type') !== 'refresh_token' || form.get('refresh_token') !== state.refreshToken) {
          state.ended = true;
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'invalid_grant' }));
          return;
        }
        const n = String(state.tokenCalls).padStart(4, '0');
        state.accessToken = `hcat_${'b'.repeat(60)}${n}`;
        state.refreshToken = `hcrt_${'e'.repeat(60)}${n}`;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ access_token: state.accessToken, refresh_token: state.refreshToken, expires_in: 3600 }));
        return;
      }

      if (url.pathname !== '/mcp') {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 'not-found', message: 'No route.' } }));
        return;
      }

      state.calls += 1;
      state.authorizations.push(req.headers.authorization ?? null);
      if (state.ended || req.headers.authorization !== `Bearer ${state.accessToken}`) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 'unauthorized', message: 'expired' } }));
        return;
      }

      const body = text ? JSON.parse(text) : undefined;
      if (body?.params) state.bodies.push({ name: body.params.name, args: body.params.arguments });
      try {
        await handleHostedRequest({ req, res, body, base: BASE, getKey: () => KEY, allow, fetchImpl: api.fetchImpl });
      } catch (error) {
        if (!res.headersSent) {
          res.writeHead(500, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: String(error) }));
        }
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, api, state, base: `http://127.0.0.1:${server.address().port}` };
}

function browserSignIn(overrides = {}) {
  return {
    kind: 'oauth',
    clientId: 'hcoc_test',
    accessToken: ACCESS,
    refreshToken: REFRESH,
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    ...overrides,
  };
}

async function setup(t, { credential, save = true, explicitEtag = true, allow, fetchImpl = fetch } = {}) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'claycli-mcp-'));
  const env = { HOME: home, XDG_CONFIG_HOME: home };
  const mcp = await startMcpServer({ allow });
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  t.after(() => new Promise((resolve) => mcp.server.close(resolve)));
  if (save) await saveCredential(mcp.base, credential ?? browserSignIn(), env);
  const build = (options = {}) =>
    buildActions({ env, cwd: home, explicitEtag, hosts: ['hyperclay'], hyperclayUrl: mcp.base, fetchImpl, ...options });
  const actions = await build();
  return { home, env, mcp, actions, build };
}

test('a read reaches /mcp with the browser sign-in and the hosted server uses the loopback key', async (t) => {
  const { mcp, actions } = await setup(t);

  const result = await actions.read_document({ document: 'hyperclay:7' });
  assert.match(result.html, /Hi from the fake host/);

  const seen = mcp.api.state.requests.find((entry) => entry.url === `${BASE}/_/agent/v1/documents/7`);
  assert.ok(seen, 'the hosted server did not read the document');
  assert.equal(seen.authorization, `Bearer ${KEY}`);
  for (const request of mcp.api.state.requests) {
    assert.notEqual(request.authorization, `Bearer ${ACCESS}`);
  }
  assert.equal(mcp.state.authorizations[0], `Bearer ${ACCESS}`);
});

test('a write with a stale etag keeps the conflict code and the right etag succeeds', async (t) => {
  const { mcp, actions } = await setup(t);

  await assert.rejects(actions.save_document({ document: 'hyperclay:7', html: '<p>a</p>', etag: 'STALE' }), (error) => {
    assert.ok(error instanceof ClayError);
    assert.equal(error.code, 'conflict');
    assert.notEqual(error.code, 'internal');
    return true;
  });

  const saved = await actions.save_document({ document: 'hyperclay:7', html: '<p>b</p>', etag: 'E1' });
  assert.equal(saved.etag, 'E2');

  const put = mcp.api.state.requests.filter((entry) => entry.method === 'PUT' && entry.url.endsWith('/documents/7')).at(-1);
  assert.equal(put.ifMatch, 'E1');
});

test('a rejected access token is refreshed once, saved and retried', async (t) => {
  const { env, mcp, actions } = await setup(t, { credential: browserSignIn({ accessToken: STALE }) });

  const result = await actions.read_document({ document: 'hyperclay:7' });
  assert.match(result.html, /Hi from the fake host/);

  assert.equal(mcp.state.tokenCalls, 1);
  assert.equal(mcp.state.ended, false);
  assert.deepEqual(mcp.state.authorizations, [`Bearer ${STALE}`, `Bearer ${mcp.state.accessToken}`]);
  assert.equal((await readCredential(mcp.base, env)).accessToken, mcp.state.accessToken);
});

test('publish_site is refused with a browser sign-in', async (t) => {
  const { actions } = await setup(t);
  await assert.rejects(actions.publish_site({ folder: '.', to: 'demos/maya' }), (error) => {
    assert.equal(error.code, 'host-unavailable');
    assert.equal(error.message, 'Publishing a folder needs an agent key for now.');
    return true;
  });
});

test('a read-only server refuses a write before any request reaches /mcp', async (t) => {
  const { home, env, mcp } = await setup(t);
  const actions = await buildActions({ env, cwd: home, explicitEtag: true, hosts: ['hyperclay'], hyperclayUrl: mcp.base, fetchImpl: fetch, readOnly: true });
  mcp.state.calls = 0;

  await assert.rejects(actions.save_document({ document: 'hyperclay:7', html: '<p>a</p>', etag: 'E1' }), (error) => {
    assert.equal(error.code, 'read-only-mode');
    return true;
  });
  assert.equal(mcp.state.calls, 0);
});

test('create_document forwards path and html and returns the address', async (t) => {
  const { mcp, actions } = await setup(t);

  const created = await actions.create_document({ path: 'new.html', html: '<p>new</p>' });

  assert.equal(created.ref, 'hyperclay:77');
  assert.equal(created.id, 77);
  assert.equal(created.url, 'https://david.hyperclay.com/new.html');

  const put = mcp.api.state.requests.find((entry) => entry.method === 'PUT' && entry.url.includes('/_/agent/v1/files'));
  assert.ok(put, 'no file write reached the agent API');
  assert.match(put.url, /path=new\.html/);
  assert.equal(String(put.body), '<p>new</p>');
});

test('two processes share one refreshed sign-in instead of using the refresh token twice', async (t) => {
  const { mcp, build } = await setup(t, { credential: browserSignIn({ accessToken: STALE }) });

  let open;
  const gate = new Promise((resolve) => {
    open = resolve;
  });
  let reached;
  const reachedMcp = new Promise((resolve) => {
    reached = resolve;
  });
  const heldFetch = async (url, options) => {
    if (String(url).endsWith('/mcp')) {
      reached();
      await gate;
    }
    return fetch(url, options);
  };
  const held = await build({ fetchImpl: heldFetch });
  const other = await build();

  const waiting = held.read_document({ document: 'hyperclay:7' });
  await reachedMcp;
  assert.match((await other.read_document({ document: 'hyperclay:7' })).html, /Hi from the fake host/);
  open();
  assert.match((await waiting).html, /Hi from the fake host/);

  assert.equal(mcp.state.tokenCalls, 1);
  assert.equal(mcp.state.ended, false);
});

test('two calls at once refresh once and leave a readable credentials file', async (t) => {
  const { env, mcp, actions } = await setup(t, {
    credential: browserSignIn({ expiresAt: new Date(Date.now() - 1000).toISOString() }),
  });

  const results = await Promise.all([
    actions.read_document({ document: 'hyperclay:7' }),
    actions.read_document({ document: 'hyperclay:7' }),
  ]);
  for (const result of results) assert.match(result.html, /Hi from the fake host/);

  assert.equal(mcp.state.tokenCalls, 1);
  assert.equal(mcp.state.ended, false);
  const stored = JSON.parse(await fs.readFile(credentialsPath(env), 'utf8'));
  assert.equal(stored.hosts[mcp.base].refreshToken, mcp.state.refreshToken);
  assert.equal(stored.hosts[mcp.base].accessToken, mcp.state.accessToken);
});

test('a refresh from a token that is no longer saved does not write over a key pasted meanwhile', async (t) => {
  const { env, mcp } = await setup(t);

  await saveKey(mcp.base, AGENT_KEY, env);

  const saved = await saveRefreshed(mcp.base, browserSignIn({ accessToken: STALE, refreshToken: `hcrt_${'f'.repeat(64)}` }), REFRESH, env);
  assert.equal(saved, false);
  const credential = await readSavedCredential(mcp.base, env);
  assert.equal(credential.kind, 'key');
  assert.equal(credential.key, AGENT_KEY);
});

test('a server started before the browser sign-in sees it without a restart', async (t) => {
  const { env, mcp, actions } = await setup(t, { save: false });

  await assert.rejects(actions.read_document({ document: 'hyperclay:7' }), (error) => {
    assert.equal(error.code, 'key-missing');
    return true;
  });

  await saveCredential(mcp.base, browserSignIn(), env);
  assert.match((await actions.read_document({ document: 'hyperclay:7' })).html, /Hi from the fake host/);
});

test('without explicit etags a write forwards the etag from the read before it', async (t) => {
  const { mcp, actions } = await setup(t, { explicitEtag: false });

  const read = await actions.read_document({ document: 'hyperclay:7' });
  assert.equal(read.etag, 'E1');

  await actions.edit_document({ document: 'hyperclay:7', edits: [{ find: 'Hi from the fake host', replace: 'Hello' }] });

  const edit = mcp.state.bodies.find((entry) => entry.name === 'edit_document');
  assert.ok(edit, 'edit_document never reached /mcp');
  assert.equal(edit.args.etag, 'E1');
});

test('a tool the browser sign-in may not use is access-denied, not a missing tool', async (t) => {
  const { actions } = await setup(t, { allow: (name) => name !== 'save_document' });

  await assert.rejects(actions.save_document({ document: 'hyperclay:7', html: '<p>a</p>', etag: 'E1' }), (error) => {
    assert.equal(error.code, 'access-denied');
    assert.equal(error.message, 'Your browser sign-in cannot use save_document.');
    return true;
  });
});

test('a write that fails after sending is outcome-unknown, and a read is not', async (t) => {
  const reset = () => {
    const error = new Error('socket reset');
    error.code = 'ECONNRESET';
    return error;
  };
  const fetchImpl = async (url, options) => {
    if (String(url).endsWith('/mcp')) throw reset();
    return fetch(url, options);
  };
  const { actions } = await setup(t, { fetchImpl });

  await assert.rejects(actions.save_document({ document: 'hyperclay:7', html: '<p>a</p>', etag: 'E1' }), (error) => {
    assert.equal(error.code, 'outcome-unknown');
    return true;
  });

  await assert.rejects(actions.read_document({ document: 'hyperclay:7' }), (error) => {
    assert.equal(error.code, 'host-unavailable');
    return true;
  });
});

test('an http address is forwarded as its https address', async (t) => {
  const { mcp, actions } = await setup(t);

  await actions.read_document({ document: 'http://david.hyperclay.com/notes.html' });

  const read = mcp.state.bodies.find((entry) => entry.name === 'read_document');
  assert.ok(read, 'read_document never reached /mcp');
  assert.equal(read.args.document, 'https://david.hyperclay.com/notes.html');
});
