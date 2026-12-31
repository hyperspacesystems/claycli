import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { Writable } from 'node:stream';

import { main } from '../src/cli.js';
import { hostedTools, TOOLS } from '../src/tools.js';

const KEY = `hcak_${'e'.repeat(64)}`;

const ANSWERS = {
  'GET /documents/7/offer': { state: 'free', steps: [], problems: [] },
  'PUT /documents/7/offer': (body) => ({ state: body.state === 'on' && body.price === 950 ? 'on' : 'off', steps: [], problems: [] }),
  'POST /documents/7/releases': (body) => ({ version: body.version, safe: body.version !== '2.0.0', buyers: 3, versions: [], problems: [] }),
  'POST /documents/7/releases/1.1.0/ship': (body) => ({ version: '1.1.0', buyers: body.buyers }),
  'GET /sales': { sales: [{ id: 'sale-1', total: 900 }] },
  'POST /sales/sale-1/refund': (body) => ({ sale: 'sale-1', state: 'returned', amount: body.amount }),
};

async function withServer(run, { features = ['app-sales'] } = {}) {
  const seen = [];
  const server = http.createServer((request, response) => {
    let text = '';
    request.on('data', (chunk) => { text += chunk; });
    request.on('end', () => {
      const url = new URL(request.url, 'http://localhost');
      const name = `${request.method} ${url.pathname.replace('/_/agent/v1', '')}`;
      const body = text ? JSON.parse(text) : null;
      if (name !== 'GET /whoami') seen.push({ name, query: Object.fromEntries(url.searchParams), body });
      const found = name === 'GET /whoami' ? { person: { username: 'nell' }, key: { access: 'edit' }, features } : ANSWERS[name];
      response.writeHead(found ? 200 : 404, { 'content-type': 'application/json' });
      response.end(JSON.stringify(found ? (typeof found === 'function' ? found(body) : found) : { error: { code: 'not-found', message: 'No such address.' } }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const cli = async (...argv) => {
    const out = { stdout: '', stderr: '' };
    const into = (name) => new Writable({ write(chunk, _, done) { out[name] += chunk; done(); } });
    const env = { HOME: '/nonexistent', CLAY_CLI_KEY: KEY, CLAY_CLI_URL: `http://127.0.0.1:${server.address().port}` };
    return { code: await main(['app', ...argv], { stdin: process.stdin, stdout: into('stdout'), stderr: into('stderr'), env }), ...out };
  };
  try {
    await run({ cli, seen });
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

test('app sell sends dollars as cents, and exits 1 while the app is not on sale yet', () => withServer(async ({ cli, seen }) => {
  assert.equal((await cli('sell', 'hyperclay:7', '--price', '9.50', '--name', 'Rates', '--refund-days', '30', '--contact', 'help@rates.example', '--country', 'US')).code, 0);
  assert.deepEqual(seen.at(-1), { name: 'PUT /documents/7/offer', query: {}, body: { state: 'on', price: 950, name: 'Rates', refund_days: 30, contact: 'help@rates.example', country: 'US' } });
  assert.equal((await cli('sell', 'hyperclay:7', '--price', '9')).code, 1);
  assert.equal(seen.at(-1).body.price, 900);
}));

test('app sell, check, ship and refund send nothing without the value they need', () => withServer(async ({ cli, seen }) => {
  for (const argv of [['sell', 'hyperclay:7'], ['sell', 'hyperclay:7', '--price', '$9'], ['sell', 'hyperclay:7', '--price', '9.505'], ['sell', 'hyperclay:7', '--price', '9', '--refund-days', 'none'], ['check', 'hyperclay:7'], ['ship', 'hyperclay:7', '--version', '1.1.0'], ['refund', 'sale-1'], ['refund', '--amount', '9'], ['check', 'hyperclay:7', '--version', '1.1.0', '--move', 'api.old']]) {
    const { code, stderr } = await cli(...argv);
    assert.equal(code, 1, argv.join(' '));
    assert.match(stderr, /Usage: claycli app/, argv.join(' '));
  }
  assert.deepEqual(seen, []);
}));

test('app check sends every move and every retired name, and exits 1 when the version is not safe', () => withServer(async ({ cli, seen }) => {
  const { code, stdout } = await cli('check', 'hyperclay:7', '--version', '1.1.0', '--notes', 'New look', '--move', 'api.a=api.b', '--move', 'api.c=api.d', '--retire', 'api.old', '--json');
  assert.equal(code, 0);
  assert.equal(JSON.parse(stdout).buyers, 3);
  assert.deepEqual(seen.at(-1).body, { version: '1.1.0', notes: 'New look', moves: { 'api.a': 'api.b', 'api.c': 'api.d' }, retired: ['api.old'] });
  assert.equal((await cli('check', 'hyperclay:7', '--version', '2.0.0')).code, 1);
}));

test('app ship, stop, status, sales and refund each reach their own address', () => withServer(async ({ cli, seen }) => {
  for (const argv of [['ship', 'hyperclay:7', '--version', '1.1.0', '--buyers', '3'], ['stop', 'hyperclay:7'], ['stop', 'hyperclay:7', '--give-away'], ['status', 'hyperclay:7'], ['sales', 'hyperclay:7', '--since', '2026-12-01', '--before', '2026-12-09T10:00:00.000Z'], ['refund', 'sale-1', '--amount', '9']]) {
    assert.equal((await cli(...argv)).code, 0, argv.join(' '));
  }
  assert.deepEqual(seen, [
    { name: 'POST /documents/7/releases/1.1.0/ship', query: {}, body: { buyers: 3 } },
    { name: 'PUT /documents/7/offer', query: {}, body: { state: 'off' } },
    { name: 'PUT /documents/7/offer', query: {}, body: { state: 'free' } },
    { name: 'GET /documents/7/offer', query: {}, body: null },
    { name: 'GET /sales', query: { app: '7', since: '2026-12-01', before: '2026-12-09T10:00:00.000Z' }, body: null },
    { name: 'POST /sales/sale-1/refund', query: {}, body: { amount: 900 } },
  ]);
}));

test('a server that sells no apps hears nothing but the question what it offers', () => withServer(async ({ cli, seen }) => {
  const { code, stderr } = await cli('sell', 'hyperclay:7', '--price', '9');
  assert.equal(code, 1);
  assert.match(stderr, /does not offer this yet/);
  assert.deepEqual(seen, []);
}, { features: ['sites'] }));

test('the seven tools are in the server of this package, and not in what a hosted server takes from it', () => {
  const names = ['app_status', 'sell_app', 'stop_selling_app', 'check_app_release', 'ship_app_release', 'list_app_sales', 'refund_app_sale'];
  assert.deepEqual(TOOLS.map((tool) => tool.name).filter((name) => names.includes(name)), names);
  assert.deepEqual(hostedTools().filter((tool) => names.includes(tool.name)), []);
});
