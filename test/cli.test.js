import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

import { saveCredential, saveKey } from '../src/credentials.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'claycli.js');
const KEY = `hcak_${'d'.repeat(64)}`;
const ACCESS = `hcat_${'a'.repeat(64)}`;
const HTML = '<!doctype html><html><body><h1>Cat</h1></body></html>';

async function startServer() {
  const state = {
    etag: 'E1',
    html: HTML,
    data: { title: 'Old' },
    dataEtag: 'D1',
    requests: [],
    next: null,
    claimError: null,
    sitePagesFailed: [],
    canSendNewsletters: undefined,
    canTrashFiles: undefined,
    canManageDomains: undefined,
    access: 'read-write',
    remoteFiles: [],
    trashError: null,
    emptyDocuments: false,
  };

  function json(response, status, body) {
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(JSON.stringify(body));
  }

  function route(request, response, body) {
    const url = new URL(request.url, 'http://localhost');
    const parts = url.pathname.split('/').filter(Boolean);
    const tail = parts.slice(3);

    if (request.method === 'GET' && tail.length === 1 && tail[0] === 'documents') {
      const account = url.searchParams.get('account');
      const wantedUrl = url.searchParams.get('url');
      const all = [
        {
          id: '1',
          account: 'acct_1',
          path: 'index.html',
          name: 'index.html',
          url: 'https://hyperclay.com/d/1',
          updatedAt: '2024-01-01T00:00:00.000Z',
        },
      ];
      const documents = state.emptyDocuments ? [] : all.filter((doc) =>
        (account === null || doc.account === account) && (wantedUrl === null || doc.url === wantedUrl));
      return json(response, 200, { documents, nextCursor: null });
    }

    if (request.method === 'GET' && tail.length === 2 && tail[0] === 'documents') {
      if (request.headers['if-none-match'] === state.etag) {
        response.writeHead(304, { etag: state.etag });
        return response.end();
      }
      return json(response, 200, { id: tail[1], etag: state.etag, html: state.html, size: state.html.length });
    }

    if (request.method === 'PUT' && tail.length === 2 && tail[0] === 'documents') {
      if (request.headers['if-match'] !== state.etag) {
        return json(response, 412, {
          error: { code: 'conflict', message: 'The document changed.', etag: 'E2' },
        });
      }
      const parsed = JSON.parse(body || '{}');
      state.html = parsed.html;
      state.etag = 'E2';
      return json(response, 200, { etag: state.etag, changed: true, undoVersionId: 'v2' });
    }

    if (request.method === 'POST' && tail.length === 3 && tail[0] === 'documents' && tail[2] === 'subdomain') {
      const parsed = JSON.parse(body || '{}');
      return json(response, 200, {
        subdomain: parsed.subdomain,
        url: `https://${parsed.subdomain}.hyperclay.com`,
        changed: true,
        warnings: [],
      });
    }

    if (request.method === 'DELETE' && tail.length === 3 && tail[0] === 'documents' && tail[2] === 'subdomain') {
      return json(response, 200, {
        subdomain: null,
        previousSubdomain: 'my-tool',
        url: `https://acct_1.hyperclay.com/doc-${tail[1]}.html`,
        changed: true,
        warnings: [],
      });
    }

    if (request.method === 'GET' && tail.length === 1 && tail[0] === 'whoami') {
      return json(response, 200, {
        person: { username: 'acct_1' },
        key: {
          name: 'Agent',
          prefix: 'hcak',
          access: state.access,
          scope: { kind: 'all' },
          expiresAt: null,
          ...(state.canSendNewsletters === undefined ? {} : { canSendNewsletters: state.canSendNewsletters }),
          ...(state.canTrashFiles === undefined ? {} : { canTrashFiles: state.canTrashFiles }),
          ...(state.canManageDomains === undefined ? {} : { canManageDomains: state.canManageDomains }),
        },
        features: ['sites', 'site-data', 'folder-subdomain', 'release-subdomain', 'custom-domains', 'files', 'file-writes', 'share-links', 'public-comments', 'newsletters', 'site-analytics', 'trash', 'visibility'],
      });
    }

    if (request.method === 'GET' && tail.length === 1 && tail[0] === 'sites') {
      return json(response, 200, {
        sites: [{ id: 42, ref: 'hyperclay:42', path: 'demos/maya', url: 'https://maya.hyperclay.com' }],
        nextCursor: null,
      });
    }

    if (tail.length === 3 && tail[0] === 'sites' && tail[2] === 'site-data') {
      if (request.method === 'GET') {
        response.writeHead(200, { 'content-type': 'application/json', etag: 'S1' });
        return response.end(JSON.stringify({ name: 'Maya', nav: [] }));
      }
      if (request.method === 'POST' || request.method === 'PUT') {
        const parsed = JSON.parse(body || '{}');
        state.siteWrite = { method: request.method, body: parsed, ifMatch: request.headers['if-match'] };
        return json(response, 200, {
          etag: 'S2',
          changed: true,
          pages: { updated: 1, failed: state.sitePagesFailed },
        });
      }
    }

    if (request.method === 'PUT' && tail.length === 1 && tail[0] === 'files') {
      response.writeHead(201, { 'content-type': 'application/json', etag: 'F1' });
      return response.end(JSON.stringify({
        id: 77,
        path: url.searchParams.get('path'),
        kind: 'document',
        etag: 'F1',
        size: Buffer.byteLength(body ?? ''),
        changed: true,
        created: true,
        folders: [],
      }));
    }

    if (request.method === 'GET' && tail.length === 1 && tail[0] === 'files') {
      const account = url.searchParams.get('account');
      const wantedPath = url.searchParams.get('path') ?? '';
      if ((account !== null && account !== 'acct_1') || (!wantedPath && state.closedTop)) {
        return json(response, 404, { error: { code: 'not-found', message: 'No such place, or it is outside what this key can reach.' } });
      }
      return json(response, 200, {
        account: 'acct_1',
        path: wantedPath,
        files: state.remoteFiles,
        nextCursor: null,
      });
    }

    if (request.method === 'DELETE' && tail.length === 1 && tail[0] === 'files') {
      if (state.trashError) return json(response, state.trashError.status, { error: state.trashError.error });
      return json(response, 200, { id: 5, kind: 'file', path: url.searchParams.get('path'), trashed: true, restoreBy: '2027-01-14T12:00:00.000Z' });
    }

    if (request.method === 'GET' && tail.length === 1 && tail[0] === 'trash') {
      return json(response, 200, {
        account: 'acct_1',
        path: url.searchParams.get('path') ?? '',
        items: [{ id: 5, kind: 'file', path: 'demos/maya/old.css', deletedAt: '2026-12-15T12:00:00.000Z', restoreBy: '2027-01-14T12:00:00.000Z', recoverable: true }],
        nextCursor: null,
      });
    }

    if (request.method === 'POST' && tail.length === 3 && tail[0] === 'trash' && tail[2] === 'restore') {
      return json(response, 200, { id: Number(tail[1]), kind: 'file', path: 'demos/maya/old.css', etag: 'F1', size: 3, restored: true, warnings: [] });
    }

    if (request.method === 'POST' && tail.length === 3 && tail[0] === 'sites' && tail[2] === 'subdomain') {
      if (state.claimError) return json(response, 409, { error: state.claimError });
      const parsed = JSON.parse(body || '{}');
      return json(response, 200, {
        subdomain: parsed.subdomain,
        url: `https://${parsed.subdomain}.hyperclay.com`,
        changed: true,
        warnings: [],
      });
    }

    if (request.method === 'DELETE' && tail.length === 3 && tail[0] === 'sites' && tail[2] === 'subdomain') {
      return json(response, 200, {
        subdomain: null,
        previousSubdomain: 'maya',
        url: 'https://acct_1.hyperclay.com/demos/maya/',
        changed: true,
        warnings: [],
      });
    }

    if (request.method === 'POST' && tail.length === 3 && tail[0] === 'documents' && tail[2] === 'domains') {
      const parsed = JSON.parse(body || '{}');
      return json(response, 200, {
        domain: { domain: parsed.domain, alsoWww: parsed.alsoWww },
        changed: true,
        warnings: [],
      });
    }

    if (tail.length === 3 && tail[0] === 'documents' && tail[2] === 'share-links') {
      if (request.method === 'GET') {
        return json(response, 200, {
          address: 'https://augustatools.com/job-pages-indexing',
          visibility: 'private',
          links: { view: null, edit: null },
        });
      }
      if (request.method === 'POST') {
        const parsed = JSON.parse(body || '{}');
        return json(response, 200, {
          link: { mode: parsed.mode, url: `https://augustatools.com/job-pages-indexing?token=${parsed.mode}`, createdAt: '2026-12-02T15:04:05.000Z' },
          created: true,
          visibility: 'private',
          warnings: [],
        });
      }
    }

    if (tail.length === 3 && tail[0] === 'documents' && tail[2] === 'comments' && request.method === 'GET') {
      return json(response, 200, {
        comments: [{ id: '9', status: 'pending', body: 'First', email: 'ann@example.com' }],
        nextAfter: '9',
      });
    }

    if (tail.length === 4 && tail[0] === 'documents' && tail[2] === 'comments' && tail[3] === 'moderate') {
      const parsed = JSON.parse(body || '{}');
      return json(response, 200, { op: parsed.op, changed: parsed.ids.length, operationId: parsed.operationId });
    }

    if (tail.length === 5 && tail[0] === 'documents' && tail[2] === 'comments' && tail[4] === 'replies') {
      const parsed = JSON.parse(body || '{}');
      return json(response, 200, { comment: { id: '11', body: parsed.body, author: 'owner' }, operationId: parsed.operationId });
    }

    if (tail.length === 3 && tail[0] === 'documents' && tail[2] === 'data') {
      if (request.method === 'GET') {
        return json(response, 200, { id: tail[1], etag: state.dataEtag, data: state.data });
      }
      if (request.method === 'POST') {
        if (request.headers['if-match'] !== state.dataEtag) {
          return json(response, 412, {
            error: { code: 'conflict', message: 'The data changed.', etag: 'D2' },
          });
        }
        const parsed = JSON.parse(body || '{}');
        state.data = parsed.data;
        state.dataEtag = 'D2';
        return json(response, 200, { etag: state.dataEtag, changed: true, data: state.data });
      }
    }

    if (tail.length === 3 && tail[2] === 'newsletter' && request.method === 'GET') {
      return json(response, 200, { newsletter: { name: 'Notes', confirmed: 2, pending: 1 } });
    }

    if (tail.length === 4 && tail[2] === 'newsletter' && tail[3] === 'issues') {
      if (request.method === 'GET') {
        return json(response, 200, { issues: [{ id: 9, subject: 'Hello', status: 'draft', version: 1 }] });
      }
      if (request.method === 'POST') {
        const parsed = JSON.parse(body || '{}');
        return json(response, 200, { issue: { id: 10, status: 'draft', version: 1, ...parsed }, operationId: parsed.operationId });
      }
    }

    if (tail.length === 5 && tail[2] === 'newsletter' && tail[3] === 'issues') {
      if (request.method === 'GET') {
        return json(response, 200, { issue: { id: Number(tail[4]), subject: 'Hello', version: 1, source: '# Hello' } });
      }
      if (request.method === 'POST') {
        const parsed = JSON.parse(body || '{}');
        return json(response, 200, { issue: { id: Number(tail[4]), status: 'draft', ...parsed }, operationId: parsed.operationId });
      }
    }

    if (tail.length === 6 && tail[2] === 'newsletter' && tail[3] === 'issues' && tail[5] === 'test' && request.method === 'POST') {
      const parsed = JSON.parse(body || '{}');
      return json(response, 200, { sent: true, operationId: parsed.operationId });
    }

    if (tail.length === 4 && tail[2] === 'newsletter' && tail[3] === 'domain' && request.method === 'POST') {
      const parsed = JSON.parse(body || '{}');
      return json(response, 200, {
        domain: { domain: parsed.domain ?? 'mail.example.com', status: 'pending', records: [{ type: 'TXT', name: '@', value: 'v=spf1 include:mail.example.com' }] },
        operationId: parsed.operationId,
      });
    }

    if (tail.length === 3 && tail[2] === 'newsletter' && request.method === 'POST') {
      const parsed = JSON.parse(body || '{}');
      return json(response, 200, { newsletter: { name: parsed.name ?? 'Notes', ...parsed }, operationId: parsed.operationId });
    }

    if (tail.length === 6 && tail[2] === 'newsletter' && tail[3] === 'issues' && request.method === 'POST') {
      const parsed = JSON.parse(body || '{}');
      return json(response, 200, { issue: { id: Number(tail[4]), status: 'queued', ...parsed }, operationId: parsed.operationId });
    }

    if (tail.length === 4 && tail[2] === 'comments' && tail[3] === 'mode' && request.method === 'POST') {
      const parsed = JSON.parse(body || '{}');
      return json(response, 200, { mode: parsed.mode, scope: parsed.scope ?? null, operationId: parsed.operationId });
    }

    if (tail[2] === 'analytics') {
      if (request.method === 'GET') {
        return json(response, 200, {
          scope: { id: Number(tail[1]), type: 'folder', pages: 2 },
          collecting: true,
          report: tail[3],
          range: { from: '2026-11-10T00:00:00.000Z', to: '2026-12-09T00:00:00.000Z', days: 28 },
          data: { rows: [] },
        });
      }
      if (request.method === 'POST') {
        return json(response, 200, { funnel: { steps: [] } });
      }
    }

    return json(response, 404, { error: { code: 'not-found', message: 'No route.' } });
  }

  const server = http.createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      state.requests.push({ method: request.method, url: request.url, headers: request.headers, body });
      const next = state.next;
      state.next = null;
      if (next) {
        response.writeHead(next.status, {
          'content-type': next.contentType ?? 'application/json',
          ...(next.headers ?? {}),
        });
        response.end(next.body ?? '');
        return;
      }
      route(request, response, body);
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    state,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

function runCli(args, { env, input = '' } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args], { cwd: ROOT, env });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(input);
  });
}

async function tempHome() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'claycli-cli-test-'));
}

async function tempFolder(files) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'claycli-publish-test-'));
  for (const [name, contents] of Object.entries(files)) {
    const target = path.join(folder, name);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, contents);
  }
  return folder;
}

async function withServer(fn) {
  const server = await startServer();
  const home = await tempHome();
  try {
    await fn({ base: server.base, state: server.state, home });
  } finally {
    await server.close();
    await fs.rm(home, { recursive: true, force: true });
  }
}

// A saved browser sign-in whose access token is good for an hour, and no agent key anywhere.
async function browserEnv(home, base) {
  await saveCredential(base, {
    kind: 'oauth',
    clientId: 'hcoc_test',
    accessToken: ACCESS,
    refreshToken: `hcrt_${'e'.repeat(64)}`,
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
  }, { HOME: home });
  return { HOME: home, CLAY_CLI_URL: base };
}

function envFor(home, base, extra = {}) {
  return { HOME: home, CLAY_CLI_URL: base, CLAY_CLI_KEY: KEY, ...extra };
}

test('read prints the html and --json adds the etag', async () => {
  await withServer(async ({ base, home }) => {
    const env = envFor(home, base);

    const plain = await runCli(['read', 'hyperclay:1'], { env });
    assert.equal(plain.code, 0, plain.stderr);
    assert.match(plain.stdout, /<h1>Cat<\/h1>/);

    const asJson = await runCli(['read', 'hyperclay:1', '--json'], { env });
    assert.equal(asJson.code, 0, asJson.stderr);
    const parsed = JSON.parse(asJson.stdout);
    assert.equal(parsed.etag, 'E1');
    assert.equal(parsed.html, HTML);
  });
});

test('save without --if-match is refused with read-first', async () => {
  await withServer(async ({ base, home, state }) => {
    const result = await runCli(['save', 'hyperclay:1', '--file', '-', '--json'], {
      env: envFor(home, base),
      input: '<h1>New</h1>',
    });

    assert.equal(result.code, 1);
    assert.equal(JSON.parse(result.stderr).error.code, 'read-first');
    assert.equal(state.requests.length, 0);
  });
});

test('save with a stale --if-match exits 2 and prints the current etag on stdout', async () => {
  await withServer(async ({ base, home }) => {
    const result = await runCli(['save', 'hyperclay:1', '--file', '-', '--if-match', 'E0'], {
      env: envFor(home, base),
      input: '<h1>New</h1>',
    });

    assert.equal(result.code, 2);
    assert.equal(result.stdout.trim(), 'E2');
    assert.match(result.stderr, /changed/i);
  });
});

// Bug: the hint speaks of a list that the plain output leaves out.
test('an edit that matches several places prints what stands before each', async () => {
  await withServer(async ({ base, home }) => {
    const folder = await tempFolder({ 'edits.json': JSON.stringify([{ find: '<', replace: '<' }]) });
    const result = await runCli(['edit', 'hyperclay:1', '--edits', path.join(folder, 'edits.json'), '--if-match', 'E1'], { env: envFor(home, base) });
    assert.equal(result.code, 1);
    assert.match(result.stderr, /^before match 1: "/m);
    assert.match(result.stderr, /^before match 2: ".*\S.*"$/m);
  });
});

test('create makes a new page from the file it is given', async () => {
  await withServer(async ({ base, state, home }) => {
    const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'claycli-create-test-'));
    const file = path.join(folder, 'plan.html');
    await fs.writeFile(file, HTML);
    try {
      const result = await runCli(['create', 'notes/plan.html', '--file', file, '--json'], { env: envFor(home, base) });

      assert.equal(result.code, 0, result.stderr);
      const put = state.requests.filter((entry) => entry.method === 'PUT').at(-1);
      assert.ok(put, 'no PUT was sent');
      assert.equal(new URL(put.url, 'http://localhost').searchParams.get('path'), 'notes/plan.html');
      assert.equal(put.body, HTML);
      const parsed = JSON.parse(result.stdout);
      assert.equal(parsed.ref, 'hyperclay:77');
      assert.equal(parsed.path, 'notes/plan.html');
      assert.equal(parsed.etag, 'F1');
    } finally {
      await fs.rm(folder, { recursive: true, force: true });
    }
  });
});

test('edit with --if-match changes the document', async () => {
  await withServer(async ({ base, home, state }) => {
    const result = await runCli(['edit', 'hyperclay:1', '--find', 'Cat', '--replace', 'Dog', '--if-match', 'E1'], {
      env: envFor(home, base),
    });

    assert.equal(result.code, 0, result.stderr);
    assert.match(state.html, /Dog/);
    assert.equal(state.etag, 'E2');
  });
});

test('read without a key exits 4', async () => {
  await withServer(async ({ base, home }) => {
    const result = await runCli(['read', 'hyperclay:1'], { env: envFor(home, base, { CLAY_CLI_KEY: '' }) });

    assert.equal(result.code, 4);
    assert.match(result.stderr, /Not signed in/);
  });
});

test('a host error with a key in its details and hint prints no full key with --json', async () => {
  await withServer(async ({ base, home, state }) => {
    state.next = {
      status: 422,
      body: JSON.stringify({
        error: {
          code: 'invalid-content',
          message: 'The host refused this document.',
          hint: `The rejected key was ${KEY}.`,
          rejectedValue: KEY,
          [KEY]: 'field name',
        },
      }),
    };

    const result = await runCli(['read', 'hyperclay:1', '--json'], { env: envFor(home, base) });

    assert.equal(result.code, 1);
    assert.ok(!result.stdout.includes(KEY));
    assert.ok(!result.stderr.includes(KEY));
    assert.ok(result.stderr.includes(KEY.slice(0, 13)));
    const parsed = JSON.parse(result.stderr);
    assert.equal(parsed.error.details.rejectedValue, `${KEY.slice(0, 13)}\u2026`);
    assert.equal(parsed.error.details[`${KEY.slice(0, 13)}\u2026`], 'field name');
  });
});

test('a save answered by an HTML 502 exits 5 as outcome-unknown', async () => {
  await withServer(async ({ base, home, state }) => {
    state.next = {
      status: 502,
      contentType: 'text/html',
      body: '<!doctype html><h1>Bad gateway</h1>',
    };

    const result = await runCli(['save', 'hyperclay:1', '--file', '-', '--if-match', 'E1'], {
      env: envFor(home, base),
      input: '<h1>New</h1>',
    });

    assert.equal(result.code, 5);
    assert.match(result.stderr, /may or may not have been saved/);
  });
});

test('mcp starts without a key and answers each call with the login hint', async () => {
  await withServer(async ({ base, home }) => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [BIN, 'mcp'],
      cwd: ROOT,
      env: { HOME: home, CLAY_CLI_URL: base },
      stderr: 'pipe',
    });
    const client = new Client({ name: 'claycli-cli-test', version: '1.0.0' });

    try {
      await client.connect(transport);
      const { tools } = await client.listTools();
      assert.equal(tools.length, 47);

      const read = await client.callTool({ name: 'read_document', arguments: { document: 'hyperclay:1' } });
      assert.equal(read.isError, true);
      assert.equal(read.structuredContent.error.code, 'key-missing');
      assert.match(read.structuredContent.error.hint, /login/);
      assert.match(read.structuredContent.error.hint, /--browser/);
    } finally {
      await client.close();
    }
  });
});

test('--help and --version exit 0, and a conflict with --json prints an etag object', async () => {
  await withServer(async ({ base, home }) => {
    const help = await runCli(['--help'], { env: envFor(home, base) });
    assert.equal(help.code, 0);
    assert.match(help.stdout, /Usage:/);

    const { version } = JSON.parse(await fs.readFile(path.join(ROOT, 'package.json'), 'utf8'));
    const printed = await runCli(['--version'], { env: envFor(home, base) });
    assert.equal(printed.code, 0);
    assert.equal(printed.stdout.trim(), version);

    const conflict = await runCli(['save', 'hyperclay:1', '--file', '-', '--if-match', 'E0', '--json'], {
      env: envFor(home, base),
      input: '<h1>New</h1>',
    });
    assert.equal(conflict.code, 2);
    const parsed = JSON.parse(conflict.stdout);
    assert.equal(parsed.error.code, 'conflict');
    assert.equal(parsed.error.etag, 'E2');
  });
});

test('subdomain claims a name for the document and prints its URL', async () => {
  await withServer(async ({ base, state, home }) => {
    const result = await runCli(['subdomain', 'hyperclay:123', 'my-tool', '--json'], { env: envFor(home, base) });

    assert.equal(result.code, 0, result.stderr);
    const post = state.requests.filter((entry) => entry.method === 'POST' && entry.url.includes('/subdomain')).at(-1);
    assert.ok(post, 'no subdomain claim was sent');
    assert.equal(new URL(post.url, 'http://localhost').pathname, '/_/agent/v1/documents/123/subdomain');
    assert.equal(post.body, JSON.stringify({ subdomain: 'my-tool' }));
    const parsed = JSON.parse(result.stdout);
    assert.equal(parsed.subdomain, 'my-tool');
    assert.equal(parsed.url, 'https://my-tool.hyperclay.com');
    assert.equal(parsed.changed, true);
  });
});

test('subdomain without a name exits 1 with the usage line', async () => {
  await withServer(async ({ base, state, home }) => {
    const result = await runCli(['subdomain', 'hyperclay:123'], { env: envFor(home, base) });

    assert.equal(result.code, 1);
    assert.match(result.stderr, /Usage: claycli subdomain \(<document> \| --site <site>\) <name> \[--account <name>\]/);
    assert.equal(state.requests.length, 0);
  });
});

test('subdomain --site claims the site folder and prints its URL', async () => {
  await withServer(async ({ base, state, home }) => {
    const result = await runCli(['subdomain', '--site', 'demos/maya', 'maya', '--json'], { env: envFor(home, base) });

    assert.equal(result.code, 0, result.stderr);
    const post = state.requests.filter((entry) => entry.method === 'POST').at(-1);
    assert.equal(new URL(post.url, 'http://localhost').pathname, '/_/agent/v1/sites/42/subdomain');
    assert.equal(post.body, JSON.stringify({ subdomain: 'maya' }));
    assert.equal(JSON.parse(result.stdout).url, 'https://maya.hyperclay.com');
  });
});

test('subdomain --site with a local folder exits 1 and sends no POST', async () => {
  await withServer(async ({ base, state, home }) => {
    const result = await runCli(['subdomain', '--site', './maya', 'maya', '--json'], { env: envFor(home, base) });

    assert.equal(result.code, 1);
    assert.equal(JSON.parse(result.stderr).error.code, 'invalid-argument');
    assert.equal(state.requests.filter((entry) => entry.method === 'POST').length, 0);
  });
});

test('subdomain remove releases a document subdomain and a site folder subdomain in either word order', async () => {
  await withServer(async ({ base, state, home }) => {
    const docRemoved = await runCli(['subdomain', 'remove', 'hyperclay:123', '--json'], { env: envFor(home, base) });
    assert.equal(docRemoved.code, 0, docRemoved.stderr);
    const docDelete = state.requests.filter((entry) => entry.method === 'DELETE').at(-1);
    assert.equal(new URL(docDelete.url, 'http://localhost').pathname, '/_/agent/v1/documents/123/subdomain');
    assert.deepEqual(JSON.parse(docRemoved.stdout), {
      ref: 'hyperclay:123',
      host: 'hyperclay',
      subdomain: null,
      previousSubdomain: 'my-tool',
      url: 'https://acct_1.hyperclay.com/doc-123.html',
      changed: true,
      warnings: [],
    });

    const siteRemovedFirst = await runCli(['subdomain', 'remove', '--site', 'demos/maya', '--json'], { env: envFor(home, base) });
    assert.equal(siteRemovedFirst.code, 0, siteRemovedFirst.stderr);
    const siteDeleteFirst = state.requests.filter((entry) => entry.method === 'DELETE').at(-1);
    assert.equal(new URL(siteDeleteFirst.url, 'http://localhost').pathname, '/_/agent/v1/sites/42/subdomain');
    assert.equal(JSON.parse(siteRemovedFirst.stdout).previousSubdomain, 'maya');

    const siteRemovedFlagFirst = await runCli(['subdomain', '--site', 'demos/maya', 'remove', '--json'], { env: envFor(home, base) });
    assert.equal(siteRemovedFlagFirst.code, 0, siteRemovedFlagFirst.stderr);
    const siteDeleteSecond = state.requests.filter((entry) => entry.method === 'DELETE').at(-1);
    assert.equal(new URL(siteDeleteSecond.url, 'http://localhost').pathname, '/_/agent/v1/sites/42/subdomain');
    assert.equal(state.requests.filter((entry) => entry.method === 'POST').length, 0);

    const missingTarget = await runCli(['subdomain', 'remove'], { env: envFor(home, base) });
    assert.equal(missingTarget.code, 1);
    assert.match(missingTarget.stderr, /claycli subdomain remove/);

    const extraWord = await runCli(['subdomain', 'remove', '--site', 'demos/maya', 'extra'], { env: envFor(home, base) });
    assert.equal(extraWord.code, 1);
  });
});

test('domain add posts the domain and --also-www to the document', async () => {
  await withServer(async ({ base, state, home }) => {
    const result = await runCli(['domain', 'add', 'hyperclay:123', 'app.example', '--also-www', '--json'], {
      env: envFor(home, base),
    });

    assert.equal(result.code, 0, result.stderr);
    const post = state.requests.filter((entry) => entry.method === 'POST').at(-1);
    assert.equal(new URL(post.url, 'http://localhost').pathname, '/_/agent/v1/documents/123/domains');
    assert.equal(post.body, JSON.stringify({ domain: 'app.example', alsoWww: true }));
  });
});

test('domain frob prints the domain usage and exits 1', async () => {
  await withServer(async ({ base, state, home }) => {
    const result = await runCli(['domain', 'frob'], { env: envFor(home, base) });

    assert.equal(result.code, 1);
    assert.match(result.stderr, /Usage: claycli domain \(add \(<document> \| --site <site>\) <domain> \[--also-www\] \| status \(<document> \| --site <site>\)\)/);
    assert.equal(state.requests.length, 0);
  });
});

test('share status reads the share-links route of the document', async () => {
  await withServer(async ({ base, state, home }) => {
    const result = await runCli(['share', 'status', 'hyperclay:123', '--json'], { env: envFor(home, base) });

    assert.equal(result.code, 0, result.stderr);
    const read = state.requests.filter((entry) => entry.method === 'GET' && entry.url.includes('/share-links')).at(-1);
    assert.ok(read, 'no share-links read was sent');
    assert.equal(new URL(read.url, 'http://localhost').pathname, '/_/agent/v1/documents/123/share-links');
    const parsed = JSON.parse(result.stdout);
    assert.equal(parsed.address, 'https://augustatools.com/job-pages-indexing');
    assert.equal(parsed.visibility, 'private');
    assert.deepEqual(parsed.links, { view: null, edit: null });
  });
});

test('share create posts the mode and prints the link', async () => {
  await withServer(async ({ base, state, home }) => {
    const result = await runCli(['share', 'create', 'hyperclay:123', 'edit', '--json'], { env: envFor(home, base) });

    assert.equal(result.code, 0, result.stderr);
    const post = state.requests.filter((entry) => entry.method === 'POST' && entry.url.includes('/share-links')).at(-1);
    assert.ok(post, 'no share link was asked for');
    assert.equal(new URL(post.url, 'http://localhost').pathname, '/_/agent/v1/documents/123/share-links');
    assert.equal(post.body, JSON.stringify({ mode: 'edit' }));
    const parsed = JSON.parse(result.stdout);
    assert.equal(parsed.mode, 'edit');
    assert.equal(parsed.url, 'https://augustatools.com/job-pages-indexing?token=edit');
    assert.equal(parsed.created, true);
  });
});

test('share create without a mode or with an unknown one prints the usage and sends nothing', async () => {
  await withServer(async ({ base, state, home }) => {
    for (const args of [['share', 'create', 'hyperclay:123'], ['share', 'create', 'hyperclay:123', 'admin'], ['share']]) {
      const result = await runCli(args, { env: envFor(home, base) });

      assert.equal(result.code, 1, args.join(' '));
      assert.match(result.stderr, /Usage: claycli share \(status <document> \| create <document> \(view \| edit\)\)/);
    }
    assert.equal(state.requests.filter((entry) => entry.url.includes('/share-links')).length, 0);
  });
});

test('comments list sends the status, thread, after and limit filters to the comments route', async () => {
  await withServer(async ({ base, state, home }) => {
    const result = await runCli(
      ['comments', 'list', 'hyperclay:123', '--status', 'pending', '--thread', 'notes', '--after', '7', '--limit', '5', '--json'],
      { env: envFor(home, base) },
    );

    assert.equal(result.code, 0, result.stderr);
    const read = state.requests.filter((entry) => entry.method === 'GET' && entry.url.includes('/comments')).at(-1);
    assert.ok(read, 'no comments read was sent');
    const url = new URL(read.url, 'http://localhost');
    assert.equal(url.pathname, '/_/agent/v1/documents/123/comments');
    assert.equal(url.searchParams.get('status'), 'pending');
    assert.equal(url.searchParams.get('thread'), 'notes');
    assert.equal(url.searchParams.get('after'), '7');
    assert.equal(url.searchParams.get('limit'), '5');
    assert.equal(JSON.parse(result.stdout).comments[0].email, 'ann@example.com');
  });
});

test('comments approve sends op and every id', async () => {
  await withServer(async ({ base, state, home }) => {
    const result = await runCli(['comments', 'approve', 'hyperclay:123', '9', '10', '--json'], { env: envFor(home, base) });

    assert.equal(result.code, 0, result.stderr);
    const post = state.requests.filter((entry) => entry.method === 'POST' && entry.url.includes('/comments/moderate')).at(-1);
    assert.ok(post, 'no moderate post was sent');
    const body = JSON.parse(post.body);
    assert.equal(body.op, 'approve');
    assert.deepEqual(body.ids, ['9', '10']);
    assert.equal(post.headers['if-match'], undefined);

    const parsed = JSON.parse(result.stdout);
    assert.equal(parsed.op, 'approve');
    assert.equal(parsed.changed, 2);
  });
});

test('comments reply keeps the comment id after the document, and without --body prints usage', async () => {
  await withServer(async ({ base, state, home }) => {
    const replied = await runCli(['comments', 'reply', 'hyperclay:123', '9', '--body', 'Thanks', '--json'], { env: envFor(home, base) });

    assert.equal(replied.code, 0, replied.stderr);
    const post = state.requests.filter((entry) => entry.method === 'POST' && entry.url.includes('/replies')).at(-1);
    assert.ok(post, 'no reply post was sent');
    assert.equal(new URL(post.url, 'http://localhost').pathname, '/_/agent/v1/documents/123/comments/9/replies');
    assert.equal(JSON.parse(post.body).body, 'Thanks');
    assert.equal(JSON.parse(replied.stdout).comment.id, '11');

    const missing = await runCli(['comments', 'reply', 'hyperclay:123', '9'], { env: envFor(home, base) });

    assert.equal(missing.code, 1);
    assert.match(missing.stderr, /Usage: claycli comments/);
    assert.equal(state.requests.filter((entry) => entry.method === 'POST').length, 1);
  });
});

test('newsletter draft --site reads the source from --file -', async () => {
  await withServer(async ({ base, state, home }) => {
    const result = await runCli(
      ['newsletter', 'draft', '--site', 'demos/maya', '--subject', 'Hello', '--preheader', 'A look inside', '--file', '-', '--json'],
      { env: envFor(home, base), input: '# Hello' },
    );

    assert.equal(result.code, 0, result.stderr);
    const post = state.requests.filter((entry) => entry.method === 'POST' && entry.url.includes('/newsletter/issues')).at(-1);
    assert.ok(post, 'no newsletter draft post was sent');
    assert.equal(new URL(post.url, 'http://localhost').pathname, '/_/agent/v1/sites/42/newsletter/issues');
    const parsed = JSON.parse(post.body);
    assert.equal(parsed.subject, 'Hello');
    assert.equal(parsed.preheader, 'A look inside');
    assert.equal(parsed.source, '# Hello');
    assert.equal(JSON.parse(result.stdout).issue.source, '# Hello');
  });
});

test('newsletter update without --version prints usage', async () => {
  await withServer(async ({ base, state, home }) => {
    const result = await runCli(['newsletter', 'update', 'hyperclay:123', '9', '--subject', 'Hello'], { env: envFor(home, base) });

    assert.equal(result.code, 1);
    assert.match(result.stderr, /Usage: claycli newsletter/);
    assert.equal(state.requests.filter((entry) => entry.method === 'POST').length, 0);
  });
});

test('newsletter show keeps the issue id after the site', async () => {
  await withServer(async ({ base, state, home }) => {
    const result = await runCli(['newsletter', 'show', '--site', 'demos/maya', '9', '--json'], { env: envFor(home, base) });

    assert.equal(result.code, 0, result.stderr);
    const read = state.requests.filter((entry) => entry.method === 'GET' && entry.url.includes('/newsletter/issues')).at(-1);
    assert.ok(read, 'no newsletter issue read was sent');
    assert.equal(new URL(read.url, 'http://localhost').pathname, '/_/agent/v1/sites/42/newsletter/issues/9');
    assert.equal(JSON.parse(result.stdout).issue.id, 9);

    const byDocument = await runCli(['newsletter', 'show', 'hyperclay:123', '9', '--json'], { env: envFor(home, base) });

    assert.equal(byDocument.code, 0, byDocument.stderr);
    const fromPage = state.requests.filter((entry) => entry.method === 'GET' && entry.url.includes('/newsletter/issues')).at(-1);
    assert.equal(new URL(fromPage.url, 'http://localhost').pathname, '/_/agent/v1/documents/123/newsletter/issues/9');
    assert.equal(JSON.parse(byDocument.stdout).issue.id, 9);

    const missing = await runCli(['newsletter', 'show', 'hyperclay:123', '--json'], { env: envFor(home, base) });
    assert.equal(missing.code, 1);
  });
});

function lastPost(state, pathname) {
  return state.requests
    .filter((entry) => entry.method === 'POST' && new URL(entry.url, 'http://localhost').pathname === pathname)
    .at(-1);
}

test('newsletter setup maps every setting flag and the welcome file', async () => {
  await withServer(async ({ base, state, home }) => {
    const result = await runCli(
      [
        'newsletter', 'setup', '--site', 'demos/maya', '--create',
        '--name', 'Notes', '--from-name', 'Ann', '--reply-to', 'ann@example.com',
        '--postal-address', '1 Main Street', '--welcome', 'on',
        '--welcome-subject', 'Welcome', '--welcome-file', '-', '--json',
      ],
      { env: envFor(home, base), input: 'Thanks for subscribing.' },
    );

    assert.equal(result.code, 0, result.stderr);
    const post = lastPost(state, '/_/agent/v1/sites/42/newsletter');
    assert.ok(post, 'no newsletter setup post was sent');
    const body = JSON.parse(post.body);
    assert.equal(body.op, 'create');
    assert.equal(body.name, 'Notes');
    assert.equal(body.fromName, 'Ann');
    assert.equal(body.replyTo, 'ann@example.com');
    assert.equal(body.postalAddress, '1 Main Street');
    assert.equal(body.welcomeEnabled, true);
    assert.equal(body.welcomeSubject, 'Welcome');
    assert.equal(body.welcomeSource, 'Thanks for subscribing.');
    assert.equal(JSON.parse(result.stdout).newsletter.name, 'Notes');

    const saved = await runCli(['newsletter', 'setup', 'hyperclay:123', '--save', '--welcome', 'off', '--json'], { env: envFor(home, base) });

    assert.equal(saved.code, 0, saved.stderr);
    const savedBody = JSON.parse(lastPost(state, '/_/agent/v1/documents/123/newsletter').body);
    assert.equal(savedBody.op, 'save');
    assert.equal(savedBody.welcomeEnabled, false);

    const both = await runCli(['newsletter', 'setup', 'hyperclay:123', '--create', '--save'], { env: envFor(home, base) });

    assert.equal(both.code, 1);
    assert.match(both.stderr, /Usage: claycli newsletter/);
  });
});

test('newsletter send maps --version, --audience and --at, and refuses without an audience or a time', async () => {
  await withServer(async ({ base, state, home }) => {
    const now = await runCli(['newsletter', 'send', 'hyperclay:123', '9', '--version', '3', '--audience', '12', '--json'], { env: envFor(home, base) });

    assert.equal(now.code, 0, now.stderr);
    const sent = lastPost(state, '/_/agent/v1/documents/123/newsletter/issues/9/send');
    assert.ok(sent, 'no newsletter send post was sent');
    const sentBody = JSON.parse(sent.body);
    assert.equal(sentBody.version, 3);
    assert.equal(sentBody.audience, 12);
    assert.equal(sentBody.sendAt, undefined);

    const scheduled = await runCli(
      ['newsletter', 'send', '--site', 'demos/maya', '9', '--version', '3', '--at', '2026-12-20T10:00:00Z', '--json'],
      { env: envFor(home, base) },
    );

    assert.equal(scheduled.code, 0, scheduled.stderr);
    const later = lastPost(state, '/_/agent/v1/sites/42/newsletter/issues/9/send');
    assert.ok(later, 'no scheduled newsletter send post was sent');
    const laterBody = JSON.parse(later.body);
    assert.equal(laterBody.version, 3);
    assert.equal(laterBody.sendAt, '2026-12-20T10:00:00Z');
    assert.equal(laterBody.audience, undefined);

    const missing = await runCli(['newsletter', 'send', 'hyperclay:123', '9', '--version', '3'], { env: envFor(home, base) });

    assert.equal(missing.code, 1);
    assert.match(missing.stderr, /Usage: claycli newsletter/);
    assert.equal(state.requests.filter((entry) => entry.url.includes('/send')).length, 2);
  });
});

test('newsletter domain set passes the domain and --from, and verify sends no domain', async () => {
  await withServer(async ({ base, state, home }) => {
    const set = await runCli(['newsletter', 'domain', 'hyperclay:123', 'set', 'mail.example.com', '--from', 'news', '--json'], { env: envFor(home, base) });

    assert.equal(set.code, 0, set.stderr);
    const posted = lastPost(state, '/_/agent/v1/documents/123/newsletter/domain');
    assert.ok(posted, 'no newsletter domain post was sent');
    const body = JSON.parse(posted.body);
    assert.equal(body.op, 'set');
    assert.equal(body.domain, 'mail.example.com');
    assert.equal(body.fromLocalPart, 'news');
    assert.equal(JSON.parse(set.stdout).domain.records.length, 1);

    const verify = await runCli(['newsletter', 'domain', '--site', 'demos/maya', 'verify', '--json'], { env: envFor(home, base) });

    assert.equal(verify.code, 0, verify.stderr);
    const checked = JSON.parse(lastPost(state, '/_/agent/v1/sites/42/newsletter/domain').body);
    assert.equal(checked.op, 'verify');
    assert.equal(checked.domain, undefined);

    const missing = await runCli(['newsletter', 'domain', 'hyperclay:123', 'set'], { env: envFor(home, base) });

    assert.equal(missing.code, 1);
    assert.match(missing.stderr, /Usage: claycli newsletter/);
  });
});

test('newsletter send refuses a blank --at and sends nothing', async () => {
  await withServer(async ({ base, state, home }) => {
    const blank = await runCli(
      ['newsletter', 'send', 'hyperclay:123', '9', '--version', '3', '--at', ''],
      { env: envFor(home, base) },
    );

    assert.equal(blank.code, 1);
    assert.match(blank.stderr, /Usage: claycli newsletter/);

    const withAudience = await runCli(
      ['newsletter', 'send', 'hyperclay:123', '9', '--version', '3', '--audience', '120', '--at', ''],
      { env: envFor(home, base) },
    );

    assert.equal(withAudience.code, 1);
    assert.match(withAudience.stderr, /Usage: claycli newsletter/);
    assert.equal(state.requests.filter((entry) => entry.url.includes('/send')).length, 0);
  });
});

test('newsletter send refuses --audience together with --at', async () => {
  await withServer(async ({ base, state, home }) => {
    const both = await runCli(
      ['newsletter', 'send', 'hyperclay:123', '9', '--version', '3', '--audience', '120', '--at', '2026-12-20T10:00:00Z'],
      { env: envFor(home, base) },
    );

    assert.equal(both.code, 1);
    assert.match(both.stderr, /Usage: claycli newsletter/);
    assert.equal(state.requests.filter((entry) => entry.url.includes('/send')).length, 0);
  });
});

test('newsletter domain refuses a word after set and --from on verify', async () => {
  await withServer(async ({ base, state, home }) => {
    const extra = await runCli(
      ['newsletter', 'domain', 'hyperclay:123', 'set', 'mail.example.com', 'hello'],
      { env: envFor(home, base) },
    );

    assert.equal(extra.code, 1);
    assert.match(extra.stderr, /Usage: claycli newsletter/);

    const from = await runCli(
      ['newsletter', 'domain', 'hyperclay:123', 'verify', '--from', 'hi'],
      { env: envFor(home, base) },
    );

    assert.equal(from.code, 1);
    assert.match(from.stderr, /Usage: claycli newsletter/);
    assert.equal(state.requests.filter((entry) => entry.url.includes('/newsletter/domain')).length, 0);
  });
});

test('newsletter cancel and resume keep the issue id after the site', async () => {
  await withServer(async ({ base, state, home }) => {
    const canceled = await runCli(['newsletter', 'cancel', '--site', 'demos/maya', '9', '--json'], { env: envFor(home, base) });

    assert.equal(canceled.code, 0, canceled.stderr);
    assert.ok(lastPost(state, '/_/agent/v1/sites/42/newsletter/issues/9/cancel'), 'no cancel post was sent');

    const resumed = await runCli(['newsletter', 'resume', 'hyperclay:123', '9', '--json'], { env: envFor(home, base) });

    assert.equal(resumed.code, 0, resumed.stderr);
    assert.ok(lastPost(state, '/_/agent/v1/documents/123/newsletter/issues/9/resume'), 'no resume post was sent');

    const missing = await runCli(['newsletter', 'cancel', 'hyperclay:123'], { env: envFor(home, base) });

    assert.equal(missing.code, 1);
    assert.match(missing.stderr, /Usage: claycli newsletter/);
  });
});

test('comments mode sends the mode, and --scope only for a document', async () => {
  await withServer(async ({ base, state, home }) => {
    const page = await runCli(['comments', 'mode', 'hyperclay:123', 'auto-clean', '--scope', 'site', '--json'], { env: envFor(home, base) });

    assert.equal(page.code, 0, page.stderr);
    const posted = lastPost(state, '/_/agent/v1/documents/123/comments/mode');
    assert.ok(posted, 'no comment mode post was sent');
    const body = JSON.parse(posted.body);
    assert.equal(body.mode, 'auto-clean');
    assert.equal(body.scope, 'site');

    const site = await runCli(['comments', 'mode', '--site', 'demos/maya', 'pre-moderate-all', '--scope', 'site', '--json'], { env: envFor(home, base) });

    assert.equal(site.code, 0, site.stderr);
    const siteBody = JSON.parse(lastPost(state, '/_/agent/v1/sites/42/comments/mode').body);
    assert.equal(siteBody.mode, 'pre-moderate-all');
    assert.equal(siteBody.scope, undefined);

    const bad = await runCli(['comments', 'mode', 'hyperclay:123', 'sometimes'], { env: envFor(home, base) });

    assert.equal(bad.code, 1);
    assert.match(bad.stderr, /Usage: claycli comments/);
  });
});

test('analytics sources --site sends the breakdown and range', async () => {
  await withServer(async ({ base, state, home }) => {
    const result = await runCli(
      ['analytics', '--site', 'demos/maya', 'sources', '--dim', 'campaign', '--days', '7', '--json'],
      { env: envFor(home, base) },
    );

    assert.equal(result.code, 0, result.stderr);
    const read = state.requests.filter((entry) => entry.method === 'GET' && entry.url.includes('/analytics/')).at(-1);
    assert.ok(read, 'no analytics read was sent');
    const url = new URL(read.url, 'http://localhost');
    assert.equal(url.pathname, '/_/agent/v1/sites/42/analytics/sources');
    assert.equal(url.search, '?days=7&dim=campaign');
    const parsed = JSON.parse(result.stdout);
    assert.equal(parsed.report, 'sources');
    assert.equal(parsed.collecting, true);
    assert.equal(parsed.scope.pages, 2);

    const unknown = await runCli(['analytics', '--site', 'demos/maya', 'visitors'], { env: envFor(home, base) });
    assert.equal(unknown.code, 1);
    assert.match(unknown.stderr, /Usage: claycli analytics/);
  });
});

test('analytics funnel refuses --steps that are not an array', async () => {
  await withServer(async ({ base, state, home }) => {
    const result = await runCli(['analytics', '--site', 'demos/maya', 'funnel', '--steps', '-'], {
      env: envFor(home, base),
      input: '{"kind":"page"}',
    });

    assert.equal(result.code, 1);
    assert.match(result.stderr, /Usage: claycli analytics/);
    assert.equal(state.requests.length, 0);
  });
});

test('files sends the folder path to the files endpoint', async () => {
  await withServer(async ({ base, state, home }) => {
    const result = await runCli(['files', 'demos/maya', '--json'], { env: envFor(home, base) });

    assert.equal(result.code, 0, result.stderr);
    const get = state.requests.filter((entry) => entry.method === 'GET').at(-1);
    assert.ok(get.url.endsWith('/files?path=demos%2Fmaya'), get.url);
  });
});

test('data --site --write --replace-all sends PUT to the site data route and a document target is a usage error', async () => {
  await withServer(async ({ base, home, state }) => {
    const env = envFor(home, base);

    const result = await runCli(
      ['data', '--site', 'demos/maya', '--write', '{"name":"A"}', '--if-match', 'e1', '--replace-all', '--json'],
      { env },
    );
    assert.equal(result.code, 0, result.stderr);
    assert.equal(state.siteWrite.method, 'PUT');
    assert.equal(state.siteWrite.ifMatch, 'e1');
    assert.deepEqual(state.siteWrite.body, { name: 'A' });
    const put = state.requests.filter((entry) => entry.method === 'PUT').at(-1);
    assert.equal(new URL(put.url, 'http://localhost').pathname, '/_/agent/v1/sites/42/site-data');

    const refused = await runCli(
      ['data', 'hyperclay:1', '--write', '{}', '--if-match', 'D1', '--replace-all'],
      { env },
    );
    assert.equal(refused.code, 1);
    assert.match(refused.stderr, /Usage: claycli data <document>[\s\S]*claycli data --site <site>/);
  });
});

test('data --site --write exits 1 when pages.failed is non-empty and 0 when it is empty', async () => {
  await withServer(async ({ base, home, state }) => {
    const env = envFor(home, base);

    state.sitePagesFailed = [{ path: 'index.html', code: 'failed' }];
    const failed = await runCli(['data', '--site', 'demos/maya', '--write', '{}', '--if-match', 'e1', '--json'], { env });
    assert.equal(failed.code, 1, failed.stderr);

    state.sitePagesFailed = [];
    const ok = await runCli(['data', '--site', 'demos/maya', '--write', '{}', '--if-match', 'e1', '--json'], { env });
    assert.equal(ok.code, 0, ok.stderr);
  });
});

test('status with a browser sign-in reads its access, scope and expiry from whoami, and on an older server says only that it is saved', async () => {
  await withServer(async ({ base, home, state }) => {
    const env = await browserEnv(home, base);
    state.canSendNewsletters = false;

    const current = await runCli(['status'], { env });
    const currentJson = await runCli(['status', '--json'], { env });
    state.next = { status: 401, body: JSON.stringify({ error: { code: 'unauthorized', message: 'Send an agent key.' } }) };
    const older = await runCli(['status'], { env });

    assert.equal(current.code, 0, current.stderr);
    assert.match(current.stdout, /^Signed in as acct_1 on 127\.0\.0\.1:\d+$/m);
    assert.match(current.stdout, /^Browser sign-in: "Agent" \(read-write, everything\)$/m);
    assert.match(current.stdout, /^Expires: /m);
    assert.match(current.stdout, /^Can send newsletters: no$/m);
    assert.equal(state.requests.find((entry) => entry.url.endsWith('/whoami')).headers.authorization, `Bearer ${ACCESS}`);
    assert.equal(older.code, 0, older.stderr);
    assert.equal(older.stdout, `Signed in to ${base} through the browser.\n`);
    // A script that read signedIn and base before the server took browser sign-ins still reads them.
    assert.deepEqual(
      (({ signedIn, base: at, through }) => ({ signedIn, base: at, through }))(JSON.parse(currentJson.stdout)),
      { signedIn: true, base, through: 'browser' },
    );
  });
});

test('status prints whether the key can manage domains, send newsletters, and move files to the Trash', async () => {
  await withServer(async ({ base, home, state }) => {
    state.canManageDomains = true;
    state.canSendNewsletters = true;
    state.canTrashFiles = false;
    const result = await runCli(['status'], { env: envFor(home, base) });
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /^Can manage domains: yes$/m);
    assert.match(result.stdout, /^Can send newsletters: yes$/m);
    assert.match(result.stdout, /^Can move files to Trash: no$/m);
  });
});

test('trash file sends DELETE with the path and If-Match, list and restore reach the Trash, and file without --if-match sends nothing', async () => {
  await withServer(async ({ base, state, home }) => {
    const env = envFor(home, base);

    const refused = await runCli(['trash', 'file', 'demos/maya/old.css'], { env });
    assert.equal(refused.code, 1);
    assert.match(refused.stderr, /Usage: claycli trash/);
    assert.equal(state.requests.length, 0);

    const moved = await runCli(['trash', 'file', 'demos/maya/old.css', '--if-match', 'F1', '--account', 'acct_1', '--json'], { env });
    assert.equal(moved.code, 0, moved.stderr);
    assert.equal(JSON.parse(moved.stdout).trashed, true);
    const sent = state.requests.find((entry) => entry.method === 'DELETE');
    const url = new URL(sent.url, 'http://localhost');
    assert.equal(url.searchParams.get('path'), 'demos/maya/old.css');
    assert.equal(url.searchParams.get('account'), 'acct_1');
    assert.equal(sent.headers['if-match'], 'F1');

    const listed = await runCli(['trash', 'list', 'demos/maya', '--json'], { env });
    assert.equal(listed.code, 0, listed.stderr);
    assert.deepEqual(JSON.parse(listed.stdout).items.map((item) => [item.id, item.path]), [['5', 'demos/maya/old.css']]);

    const restored = await runCli(['trash', 'restore', '5', '--json'], { env });
    assert.equal(restored.code, 0, restored.stderr);
    assert.equal(JSON.parse(restored.stdout).restored, true);
    assert.ok(state.requests.some((entry) => entry.method === 'POST' && entry.url.endsWith('/trash/5/restore')));
  });
});

test('data --write sends the JSON argument itself, never a path', async () => {
  await withServer(async ({ base, state, home }) => {
    const env = envFor(home, base);
    const result = await runCli(
      ['data', 'hyperclay:1', '--write', '{"title":"Notes"}', '--if-match', 'D1'],
      { env },
    );
    assert.equal(result.code, 0, result.stderr);
    const post = state.requests.filter((entry) => entry.method === 'POST' && entry.url.includes('/data')).at(-1);
    assert.ok(post, 'no data write was sent');
    assert.deepEqual(JSON.parse(post.body).data, { title: 'Notes' });
    assert.deepEqual(state.data, { title: 'Notes' });
  });
});

test('list refuses extra words, and an unknown where is not-found instead of an empty list', async () => {
  await withServer(async ({ base, home, state }) => {
    const env = envFor(home, base);

    const extra = await runCli(['list', 'one', 'two'], { env });
    assert.notEqual(extra.code, 0);
    assert.match(extra.stderr, /Usage: claycli list/);
    assert.equal(state.requests.length, 0);

    const unknown = await runCli(['list', 'unknownword'], { env });
    assert.notEqual(unknown.code, 0);
    assert.match(unknown.stderr, /unknownword/);

    const all = await runCli(['list', '--json'], { env });
    assert.equal(all.code, 0, all.stderr);
    assert.equal(JSON.parse(all.stdout).documents.length, 1);

    const account = await runCli(['list', 'acct_1', '--json'], { env });
    assert.equal(account.code, 0, account.stderr);
    assert.equal(JSON.parse(account.stdout).documents.length, 1);

    state.emptyDocuments = true;
    const emptyAccount = await runCli(['list', 'acct_1', '--json'], { env });
    assert.equal(emptyAccount.code, 0, emptyAccount.stderr);
    assert.deepEqual(JSON.parse(emptyAccount.stdout).documents, []);

    state.closedTop = true;
    const folderScopedEmpty = await runCli(['list', 'acct_1', '--json'], { env });
    assert.equal(folderScopedEmpty.code, 0, folderScopedEmpty.stderr);
    assert.deepEqual(JSON.parse(folderScopedEmpty.stdout).documents, []);

    const emptyAll = await runCli(['list', '--json'], { env });
    assert.equal(emptyAll.code, 0, emptyAll.stderr);
    assert.deepEqual(JSON.parse(emptyAll.stdout).documents, []);
  });
});

test('a key in any argument is refused before any request and never echoed', async () => {
  await withServer(async ({ base, home, state }) => {
    const result = await runCli(['list', KEY], { env: envFor(home, base) });

    assert.equal(result.code, 1);
    assert.match(result.stderr, /Do not put the key on the command line/);
    assert.ok(!result.stdout.includes(KEY.slice('hcak_'.length)));
    assert.ok(!result.stderr.includes(KEY.slice('hcak_'.length)));
    assert.ok(!/hcak_[0-9a-f]{64}/.test(result.stdout + result.stderr));
    assert.equal(state.requests.length, 0);
  });
});

test('the mcp server reads the key on each call, so a later login works without a restart', async () => {
  await withServer(async ({ base, home, state }) => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [BIN, 'mcp'],
      cwd: ROOT,
      env: { HOME: home, CLAY_CLI_URL: base },
      stderr: 'pipe',
    });
    const client = new Client({ name: 'claycli-cli-test', version: '1.0.0' });

    try {
      await client.connect(transport);

      const before = await client.callTool({ name: 'list_documents', arguments: {} });
      assert.equal(before.isError, true);
      assert.equal(before.structuredContent.error.code, 'key-missing');
      assert.equal(state.requests.length, 0);

      await saveKey(base, KEY, { HOME: home });

      const after = await client.callTool({ name: 'list_documents', arguments: {} });
      assert.equal(after.isError, undefined);
      assert.equal(after.structuredContent.documents.length, 1);
      const listed = state.requests.filter((entry) => entry.url.includes('/documents')).at(-1);
      assert.equal(listed.headers.authorization, `Bearer ${KEY}`);
    } finally {
      await client.close();
    }
  });
});

test('mcp refuses --host, positionals and unknown hosts with a usage message', async () => {
  await withServer(async ({ base, home }) => {
    const env = envFor(home, base);

    const hinted = await runCli(['mcp', '--host', 'local'], { env });
    assert.equal(hinted.code, 1);
    assert.match(hinted.stderr, /Usage: claycli mcp/);
    assert.match(hinted.stderr, /Use --hosts/);

    for (const args of [['mcp', 'read-only'], ['mcp', '--hosts', 'foo'], ['mcp', '--hosts', '']]) {
      const result = await runCli(args, { env });
      assert.equal(result.code, 1, args.join(' '));
      assert.match(result.stderr, /Usage: claycli mcp/, args.join(' '));
    }
  });
});

test('publish --dry-run lists what it would create and sends no PUT', async () => {
  await withServer(async ({ base, state, home }) => {
    const folder = await tempFolder({ 'index.html': HTML });
    try {
      const result = await runCli(['publish', folder, 'demos/maya', '--dry-run', '--json'], { env: envFor(home, base) });

      assert.equal(result.code, 0, result.stderr);
      assert.equal(state.requests.filter((entry) => entry.method === 'PUT').length, 0);
      const parsed = JSON.parse(result.stdout);
      assert.deepEqual(parsed.create, ['index.html', 'site.json']);
    } finally {
      await fs.rm(folder, { recursive: true, force: true });
    }
  });
});

test('publish sends two PUTs in order and exits 0', async () => {
  await withServer(async ({ base, state, home }) => {
    const folder = await tempFolder({ 'index.html': HTML });
    try {
      const result = await runCli(['publish', folder, 'demos/maya', '--json'], { env: envFor(home, base) });

      assert.equal(result.code, 0, result.stderr);
      const puts = state.requests.filter((entry) => entry.method === 'PUT');
      const paths = puts.map((entry) => new URL(entry.url, 'http://localhost').searchParams.get('path'));
      assert.deepEqual(paths, ['demos/maya/index.html', 'demos/maya/site.json']);
    } finally {
      await fs.rm(folder, { recursive: true, force: true });
    }
  });
});

test('create and publish ask for the visibility their flag names, and nothing asks without a flag', async () => {
  await withServer(async ({ base, state, home }) => {
    const folder = await tempFolder({ 'index.html': HTML });
    const asked = () => state.requests.filter((entry) => entry.method === 'PUT').splice(0)
      .map((entry) => new URL(entry.url, 'http://localhost').searchParams)
      .map((query) => [query.get('path'), query.get('visibility')]);
    try {
      const env = envFor(home, base);
      const file = path.join(folder, 'index.html');
      for (const args of [
        ['create', 'notes/a.html', '--file', file],
        ['create', 'notes/b.html', '--file', file, '--public'],
        ['create', 'notes/c.html', '--file', file, '--private'],
        ['publish', folder, 'demos/maya', '--public'],
      ]) {
        const result = await runCli([...args, '--json'], { env });
        assert.equal(result.code, 0, result.stderr);
      }
      assert.deepEqual(asked(), [
        ['notes/a.html', null],
        ['notes/b.html', 'public'],
        ['notes/c.html', 'private'],
        ['demos/maya/index.html', 'public'],
        ['demos/maya/site.json', null],
      ]);
      for (const args of [
        ['create', 'notes/d.html', '--file', file, '--public', '--private'],
        ['publish', folder, 'demos/maya', '--private', '--public'],
      ]) {
        const refused = await runCli([...args, '--json'], { env });
        assert.notEqual(refused.code, 0);
      }
      assert.equal(asked().length, 5);
    } finally {
      await fs.rm(folder, { recursive: true, force: true });
    }
  });
});

test('publish with a browser sign-in sends every file, _redirects included, to the agent API with the access token', async () => {
  await withServer(async ({ base, state, home }) => {
    const folder = await tempFolder({ 'index.html': HTML, _redirects: '/old /\n' });
    try {
      const result = await runCli(['publish', folder, 'demos/maya', '--json'], { env: await browserEnv(home, base) });

      assert.equal(result.code, 0, result.stderr);
      const puts = state.requests.filter((entry) => entry.method === 'PUT');
      const paths = puts.map((entry) => new URL(entry.url, 'http://localhost').searchParams.get('path'));
      assert.deepEqual([...paths].sort(), ['demos/maya/_redirects', 'demos/maya/index.html', 'demos/maya/site.json']);
      for (const put of puts) assert.equal(put.headers.authorization, `Bearer ${ACCESS}`);
    } finally {
      await fs.rm(folder, { recursive: true, force: true });
    }
  });
});

test('publish --prune moves remote-only files to the Trash with their etags, and exits 1 when a move fails or there are more than --prune-max', async () => {
  await withServer(async ({ base, state, home }) => {
    const env = envFor(home, base);
    state.canTrashFiles = true;
    state.remoteFiles = [
      { id: 1, path: 'demos/maya/index.html', kind: 'document', etag: 'P1' },
      { id: 2, path: 'demos/maya/site.json', kind: 'file', etag: 'S1' },
      { id: 3, path: 'demos/maya/old.html', kind: 'document', etag: 'P2' },
      { id: 4, path: 'demos/maya/old.css', kind: 'file', etag: 'C1' },
    ];
    const folder = await tempFolder({ 'index.html': HTML });
    const deletes = () => state.requests.filter((entry) => entry.method === 'DELETE')
      .map((entry) => [new URL(entry.url, 'http://localhost').searchParams.get('path'), entry.headers['if-match']]);
    try {
      const usage = await runCli(['publish', folder, 'demos/maya', '--prune-max', '5'], { env });
      assert.equal(usage.code, 1);
      assert.match(usage.stderr, /Usage: claycli publish/);

      const pruned = await runCli(['publish', folder, 'demos/maya', '--prune', '--json'], { env });
      assert.equal(pruned.code, 0, pruned.stderr);
      assert.deepEqual(JSON.parse(pruned.stdout).trashed, ['old.css', 'old.html']);
      assert.deepEqual(deletes(), [['demos/maya/old.css', 'C1'], ['demos/maya/old.html', 'P2']]);

      state.requests.length = 0;
      const capped = await runCli(['publish', folder, 'demos/maya', '--prune', '--prune-max', '1', '--json'], { env });
      assert.equal(capped.code, 1);
      assert.deepEqual(JSON.parse(capped.stdout).prune, { refused: 'too-many', count: 2, max: 1 });
      assert.deepEqual(deletes(), []);

      state.trashError = { status: 409, error: { code: 'has-address', message: 'This page has its own address.' } };
      const failed = await runCli(['publish', folder, 'demos/maya', '--prune', '--json'], { env });
      assert.equal(failed.code, 1);
      assert.deepEqual(JSON.parse(failed.stdout).trashFailed.map((entry) => entry.code), ['has-address', 'has-address']);
    } finally {
      await fs.rm(folder, { recursive: true, force: true });
    }
  });
});

test('publish --prune with a key that cannot move files to the Trash is refused before anything is sent', async () => {
  await withServer(async ({ base, state, home }) => {
    const env = envFor(home, base);
    state.canTrashFiles = false;
    state.remoteFiles = [
      { id: 2, path: 'demos/maya/site.json', kind: 'file', etag: 'S1' },
      { id: 3, path: 'demos/maya/old.html', kind: 'document', etag: 'P2' },
    ];
    const folder = await tempFolder({ 'index.html': HTML });
    try {
      const result = await runCli(['publish', folder, 'demos/maya', '--prune', '--json'], { env });
      assert.notEqual(result.code, 0);
      assert.match(result.stdout + result.stderr, /trash-not-allowed/);
      assert.deepEqual(state.requests.filter((entry) => entry.method === 'PUT' || entry.method === 'DELETE'), []);
    } finally {
      await fs.rm(folder, { recursive: true, force: true });
    }
  });
});

test('publish --prune with a Full access key runs without needing canTrashFiles set separately', async () => {
  await withServer(async ({ base, state, home }) => {
    const env = envFor(home, base);
    state.access = 'full';
    state.canTrashFiles = false;
    state.remoteFiles = [
      { id: 1, path: 'demos/maya/index.html', kind: 'document', etag: 'P1' },
      { id: 2, path: 'demos/maya/site.json', kind: 'file', etag: 'S1' },
      { id: 3, path: 'demos/maya/old.html', kind: 'document', etag: 'P2' },
    ];
    const folder = await tempFolder({ 'index.html': HTML });
    try {
      const result = await runCli(['publish', folder, 'demos/maya', '--prune', '--json'], { env });
      assert.equal(result.code, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout).trashed, ['old.html']);
    } finally {
      await fs.rm(folder, { recursive: true, force: true });
    }
  });
});

test('publish --subdomain with a key that cannot manage domains is refused before anything is sent', async () => {
  await withServer(async ({ base, state, home }) => {
    const env = envFor(home, base);
    state.canManageDomains = false;
    const folder = await tempFolder({ 'index.html': HTML });
    try {
      const result = await runCli(['publish', folder, 'demos/maya', '--subdomain', 'maya', '--json'], { env });
      assert.notEqual(result.code, 0);
      assert.match(result.stdout + result.stderr, /domains-not-allowed/);
      assert.deepEqual(state.requests.filter((entry) => entry.method === 'PUT' || entry.method === 'POST'), []);
    } finally {
      await fs.rm(folder, { recursive: true, force: true });
    }
  });
});

test('publish --subdomain with a Full access key runs without needing canManageDomains set separately', async () => {
  await withServer(async ({ base, state, home }) => {
    const env = envFor(home, base);
    state.access = 'full';
    state.canManageDomains = false;
    const folder = await tempFolder({ 'index.html': HTML });
    try {
      const result = await runCli(['publish', folder, 'demos/maya', '--subdomain', 'maya', '--json'], { env });
      assert.equal(result.code, 0, result.stderr);
      const parsed = JSON.parse(result.stdout);
      assert.equal(parsed.subdomain.claimed, true);
      assert.equal(parsed.subdomain.subdomain, 'maya');
    } finally {
      await fs.rm(folder, { recursive: true, force: true });
    }
  });
});

test('publish whose address claim is refused keeps the report and exits 1', async () => {
  await withServer(async ({ base, state, home }) => {
    state.claimError = { code: 'name-in-use', message: 'That name is taken.' };
    const folder = await tempFolder({ 'index.html': HTML });
    try {
      const result = await runCli(['publish', folder, 'demos/maya', '--subdomain', 'maya', '--json'], { env: envFor(home, base) });

      assert.equal(result.code, 1);
      const parsed = JSON.parse(result.stdout);
      assert.deepEqual(parsed.created, ['index.html', 'site.json']);
      assert.deepEqual(parsed.failed, []);
      assert.equal(parsed.subdomain.claimed, false);
      assert.equal(parsed.subdomain.code, 'name-in-use');
      assert.equal(parsed.subdomain.message, 'That name is taken.');
    } finally {
      await fs.rm(folder, { recursive: true, force: true });
    }
  });
});
