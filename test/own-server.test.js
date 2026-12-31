import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Readable, Writable } from 'node:stream';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

import { main } from '../src/cli.js';
import { baseUrl, readKey, saveKey, saveServer, serverPath } from '../src/credentials.js';
import { createMcpServer } from '../src/mcp.js';
import { ClayError } from '../src/errors.js';
import { speaker } from '../src/server.js';
import { resolveTarget } from '../src/target.js';

const KEY = `hcak_${'a'.repeat(64)}`;
const HYPERCLAY_KEY = `hcak_${'b'.repeat(64)}`;

function collector() {
  const chunks = [];
  const stream = new Writable({ write: (chunk, _encoding, done) => { chunks.push(String(chunk)); done(); } });
  stream.text = () => chunks.join('');
  return stream;
}

async function run(argv, env, input = '') {
  const stdout = collector();
  const stderr = collector();
  const code = await main(argv, { stdin: Readable.from(input ? [input] : []), stdout, stderr, env });
  return { code, stdout: stdout.text(), stderr: stderr.text() };
}

async function serve(t, handler) {
  const seen = [];
  const server = http.createServer((request, response) => {
    seen.push({ url: request.url, authorization: request.headers.authorization ?? null });
    handler(request, response);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return { base: `http://127.0.0.1:${server.address().port}`, seen };
}

function hyperclay(request, response) {
  response.setHeader('content-type', 'application/json');
  const signedIn = request.headers.authorization === `Bearer ${KEY}`;
  response.statusCode = signedIn ? 200 : 401;
  response.end(JSON.stringify(signedIn
    ? { person: { username: 'sam' }, key: { name: 'laptop', prefix: KEY.slice(0, 13), access: 'write', scope: { kind: 'all' }, expiresAt: null } }
    : { error: { code: 'unauthorized', message: 'Sign in to hyperclay.com first.' } }));
}

async function tempHome(t) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'claycli-server-'));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  return home;
}

test('claycli server saves one server for every command, and hyperclay.com goes back', async (t) => {
  const { base, seen } = await serve(t, hyperclay);
  const env = { HOME: await tempHome(t) };

  assert.equal((await run(['server'], env)).stdout, 'https://hyperclay.com\n');
  const chosen = await run(['server', `${base}/dashboard?x=1`], env);
  assert.equal(chosen.code, 0, chosen.stderr);
  assert.equal((await run(['server'], env)).stdout, `${base}\n`);

  const login = await run(['login'], env, `${KEY}\n`);
  assert.equal(login.code, 0, login.stderr);
  assert.match((await run(['status'], env)).stdout, new RegExp(`Signed in as sam on ${new URL(base).host}`));
  assert.equal(seen[0].authorization, null, 'the first question to a new server carries no key');

  await run(['server', 'hyperclay.com'], env);
  assert.equal(baseUrl({ env }), 'https://hyperclay.com');
  await assert.rejects(fs.access(serverPath(env)));
  assert.equal(await readKey(base, env), KEY, 'going back keeps the sign-in');
});

test('an address where no Hyperclay server answers is refused, and no key is sent to it', async (t) => {
  const page = await serve(t, (_request, response) => response.end('<!doctype html><p>Welcome</p>'));
  const elsewhere = await serve(t, hyperclay);
  const off = await serve(t, (_request, response) => response.writeHead(404, { 'content-type': 'application/json' }).end('{"error":{"code":"not-found","message":"Not found."}}'));
  const moved = await serve(t, (_request, response) => response.writeHead(302, { location: `${elsewhere.base}/_/agent/v1/whoami` }).end());
  const env = { HOME: await tempHome(t) };

  for (const { base, seen } of [page, moved]) {
    const chosen = await run(['server', base], env);
    assert.equal(chosen.code, 1);
    assert.match(chosen.stderr, /127\.0\.0\.1:\d+ does not answer as a Hyperclay server\./);
    const login = await run(['login', '--hyperclay-url', base], env, `${KEY}\n`);
    assert.match(login.stderr, /does not answer as a Hyperclay server/);
    const started = await run(['login', '--start', '--hyperclay-url', base], env);
    assert.match(started.stderr, /does not answer as a Hyperclay server/);
    assert.ok(seen.length === 3 && seen.every((request) => request.authorization === null));
  }
  assert.match((await run(['server', off.base], env)).stderr, /does not have agent keys turned on\./);
  assert.equal(elsewhere.seen.length, 0, 'the redirect is not followed');
  assert.equal(baseUrl({ env }), 'https://hyperclay.com');
});

test('a key in the environment is never sent to a saved server', async (t) => {
  const { base, seen } = await serve(t, hyperclay);
  const env = { HOME: await tempHome(t), CLAY_CLI_KEY: HYPERCLAY_KEY };
  await saveServer(base, env);

  const status = await run(['status'], env);
  assert.equal(status.code, 4);
  assert.match(status.stderr, /sign in to 127\.0\.0\.1:/);
  assert.equal(seen.length, 0);
  assert.equal(await readKey(base, { ...env, CLAY_CLI_URL: base }), HYPERCLAY_KEY);
});

test('a flag wins over the variable, the variable over the saved server, and a broken file stops', async (t) => {
  const env = { HOME: await tempHome(t) };
  await saveServer('https://saved.com', env);
  assert.equal(baseUrl({ env }), 'https://saved.com');
  assert.equal(baseUrl({ env: { ...env, CLAY_CLI_URL: 'https://variable.com' } }), 'https://variable.com');
  assert.equal(baseUrl({ flag: 'flag.com', env: { ...env, CLAY_CLI_URL: 'https://variable.com' } }), 'https://flag.com');
  for (const broken of ['{', '{}', '{"server":7}']) {
    await fs.writeFile(serverPath(env), broken);
    assert.throws(() => baseUrl({ env }), /could not read/, broken);
  }
});

test('an address is cut to its origin, and one with a name in it is refused', () => {
  const env = { HOME: '/nonexistent' };
  assert.equal(baseUrl({ flag: ' Acme.com/sync-keys?a=1#b ', env }), 'https://acme.com');
  for (const flag of ['https://sam:secret@acme.com', 'not an address']) {
    assert.throws(() => baseUrl({ flag, env }), (error) => error.code === 'invalid-argument');
  }
});

test('errors, hints and MCP descriptions name the server in use', async (t) => {
  const env = { HOME: await tempHome(t) };
  const say = speaker({ base: 'https://acme.com', env });
  assert.equal(say('Sign in to hyperclay.com with `claycli login`.'), 'Sign in to acme.com with `claycli login --hyperclay-url https://acme.com`.');
  await saveServer('https://acme.com', env);
  assert.equal(speaker({ base: 'https://acme.com', env })('Run `claycli login`.'), 'Run `claycli login`.');
  assert.equal(speaker({ base: 'https://hyperclay.com', env })('hyperclay.com'), 'hyperclay.com');

  const actions = { read_document: async () => { throw new ClayError('key-missing', 'Not signed in to hyperclay.com.', { hint: 'See hyperclay.com.' }); },
    read_data: async () => ({ data: { link: 'hyperclay.com' }, hint: 'Share on hyperclay.com.' }) };
  const server = createMcpServer({ actions, say });
  const client = new Client({ name: 'test', version: '1' });
  const [ours, theirs] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(ours), client.connect(theirs)]);
  t.after(() => client.close());
  const { tools } = await client.listTools();
  assert.doesNotMatch(client.getInstructions() + JSON.stringify(tools), /hyperclay\.com/);
  assert.match(JSON.stringify(tools), /acme\.com/);
  const refused = await client.callTool({ name: 'read_document', arguments: { document: 'hyperclay:1' } });
  assert.deepEqual(refused.structuredContent.error, { code: 'key-missing', message: 'Not signed in to acme.com.', hint: 'See acme.com.' });
  const read = await client.callTool({ name: 'read_data', arguments: { document: 'hyperclay:1' } });
  assert.deepEqual(read.structuredContent, { data: { link: 'hyperclay.com' }, hint: 'Share on acme.com.' }, 'the person\'s own content is never changed');
});

test('an address on a server that runs on this computer goes to that server', async () => {
  const options = { env: { HOME: '/nonexistent' }, discovered: { htmlClay: null, hyperclayLocal: null }, hyperclayBase: 'http://localhost:8845' };
  assert.deepEqual(await resolveTarget('http://localhost:8845/_/open/7', options), { host: 'hyperclay', id: '7', ref: 'hyperclay:7' });
  assert.deepEqual(await resolveTarget('http://maya.localhost:8845/notes', options), { host: 'hyperclay', url: 'http://maya.localhost:8845/notes' });
  await assert.rejects(resolveTarget('http://localhost:8846/notes', options), /Nothing is serving port 8846/);
});

test('an open link of another server is refused, because its number is another file here', async (t) => {
  const { base, seen } = await serve(t, hyperclay);
  const env = { HOME: await tempHome(t) };
  await saveServer(base, env);
  await saveKey(base, KEY, env);
  const read = await run(['read', 'https://hyperclay.com/_/open/7'], env);
  assert.equal(read.code, 1, read.stdout);
  assert.match(read.stderr, new RegExp(`file on another server\\. claycli uses ${new URL(base).host}\\.`));
  assert.equal(seen.some((request) => request.url.includes('documents')), false);

  const options = { env, discovered: { htmlClay: null, hyperclayLocal: null } };
  await assert.rejects(resolveTarget('https://acme.com/_/open/7', { ...options, hyperclayBase: 'https://hyperclay.com' }), /another server/);
  for (const address of ['https://hyperclay.com/_/open/7', 'http://www.hyperclay.com/_/open/7']) {
    assert.equal((await resolveTarget(address, { ...options, hyperclayBase: 'https://hyperclay.com' })).id, '7');
  }
});
