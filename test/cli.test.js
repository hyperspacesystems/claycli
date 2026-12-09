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

import { saveKey } from '../src/credentials.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'claycli.js');
const KEY = `hcak_${'d'.repeat(64)}`;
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
      return json(response, 200, {
        documents: [
          {
            id: '1',
            account: 'acct_1',
            path: 'index.html',
            name: 'index.html',
            url: 'https://hyperclay.com/d/1',
            updatedAt: '2024-01-01T00:00:00.000Z',
          },
        ],
        nextCursor: null,
      });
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

    if (request.method === 'GET' && tail.length === 1 && tail[0] === 'whoami') {
      return json(response, 200, {
        features: ['sites', 'folder-subdomain', 'custom-domains', 'files', 'file-writes', 'share-links', 'public-comments', 'newsletters', 'site-analytics'],
      });
    }

    if (request.method === 'GET' && tail.length === 1 && tail[0] === 'sites') {
      return json(response, 200, {
        sites: [{ id: 42, ref: 'hyperclay:42', path: 'demos/maya', url: 'https://maya.hyperclay.com' }],
        nextCursor: null,
      });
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
      return json(response, 200, {
        account: 'acct_1',
        path: url.searchParams.get('path') ?? '',
        files: [],
        nextCursor: null,
      });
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
      assert.equal(tools.length, 30);

      const read = await client.callTool({ name: 'read_document', arguments: { document: 'hyperclay:1' } });
      assert.equal(read.isError, true);
      assert.equal(read.structuredContent.error.code, 'key-missing');
      assert.match(read.structuredContent.error.hint, /login/);
      assert.match(read.structuredContent.error.hint, /Agent keys/);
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
