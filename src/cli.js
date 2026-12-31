import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import readline from 'node:readline';

import { ClayError, asClayError, exitCode, redact } from './errors.js';
import { DEFAULT_BASE, baseUrl, isAgentKey, readCredential, readSavedCredential, removeKey, saveKey, saveServer } from './credentials.js';
import { browserLogin, listenLogin, openBrowser, pendingPath, revokeCredential, startLogin, waitLogin } from './oauth.js';
import { browserSignIn } from './hosts/hyperclay-mcp.js';
import { whoami } from './hosts/whoami.js';
import { runMcp } from './mcp.js';
import { buildActions } from './runtime.js';
import { checkServer, sayError, sayResult, serverName, speaker } from './server.js';

const require = createRequire(import.meta.url);
const VERSION = require('../package.json').version;

const USAGE = `claycli lets AI agents read and edit your hyperclay.com HTML files.

Usage:
  claycli login [--browser | --start | --wait] [--hyperclay-url <url>]
  claycli logout [--hyperclay-url <url>]
  claycli status [--hyperclay-url <url>] [--json]
  claycli server [<address>]
  claycli mcp [--read-only] [--hosts <a,b>]
  claycli list [where] [--cursor <id>]
  claycli read <document> [--select <css>] [--range <start:length>] [--max-chars <n>]
  claycli read <document> --outline [--depth <n>]
  claycli read <document> (--find <text> | --regex <pattern>) [--limit <n>]
  claycli data <document> [--write <json|-> --if-match <etag>]
  claycli data --site <site> [--write <json|-> --if-match <etag> [--replace-all]] [--account <name>]
  claycli edit <document> (--find <text> --replace <text> [--occurrence <n>] | --edits <file.json>) --if-match <etag>
  claycli save <document> --file <path|-> --if-match <etag>
  claycli create <path> --file <path|-> [--public | --private] [--account <name>]
  claycli versions <document> [--before <id>]
  claycli version <document> <version-id> [--select <css>] [--range <start:length>]
  claycli restore <document> <version-id> --if-match <etag>
  claycli subdomain (<document> | --site <site>) <name> [--account <name>]
  claycli subdomain remove (<document> | --site <site>) [--account <name>]
  claycli sites [<site>] [--account <name>] [--cursor <id>]
  claycli files <path> [--account <name>] [--cursor <id>]
  claycli domain add (<document> | --site <site>) <domain> [--also-www]
  claycli domain status (<document> | --site <site>)
  claycli share status <document>
  claycli share create <document> (view | edit)
  claycli comments list (<document> | --site <site>) [--status <status>] [--thread <name>] [--after <id>]
  claycli comments (approve | reject | restore | delete) <document> <id...>
  claycli comments reply <document> <id> --body <text>
  claycli comments mode (<document> | --site <site>) (auto-clean | pre-moderate-all) [--scope page|site]
  claycli newsletter (status | issues) (<document> | --site <site>)
  claycli newsletter (show | test) (<document> | --site <site>) <issue>
  claycli newsletter draft (<document> | --site <site>) [--subject <text>] [--preheader <text>] [--format markdown|html] [--file <path|->] [--from-page <document>]
  claycli newsletter update (<document> | --site <site>) <issue> --version <n> [--subject <text>] [--preheader <text>] [--format markdown|html] [--file <path|->]
  claycli newsletter setup (<document> | --site <site>) (--create | --save) [--name <text>] [--from-name <text>] [--reply-to <email>] [--postal-address <text>] [--welcome on|off] [--welcome-subject <text>] [--welcome-file <path|->]
  claycli newsletter domain (<document> | --site <site>) (set <domain> [--from <local part>] | verify)
  claycli newsletter send (<document> | --site <site>) <issue> --version <n> (--audience <n> | --at <ISO time>)
  claycli newsletter (cancel | resume) (<document> | --site <site>) <issue>
  claycli analytics (<document> | --site <site>) <report> [--days <n> | --from <YYYY-MM-DD> --to <YYYY-MM-DD>] [--dim <name>] [--page <document>] [--steps <file|->] [--window <minutes>]
  claycli publish <folder> <account folder> [--public | --private] [--subdomain <name>] [--account <name>] [--prune [--prune-max <n>]] [--dry-run]
  claycli trash (list <folder> [--cursor <id>] | file <path> --if-match <etag> | restore <id>) [--account <name>]
  claycli app sell (<document> | --site <site>) --price <dollars> [--name <text>] [--refund-days <0|14|30>] [--contact <email>] [--version <1.0.0>] [--country <US>]
  claycli app status (<document> | --site <site>)
  claycli app stop (<document> | --site <site>) [--give-away]
  claycli app check (<document> | --site <site>) --version <1.1.0> [--notes <text>] [--move <old>=<new>]... [--retire <name>]...
  claycli app ship (<document> | --site <site>) --version <1.1.0> --buyers <n>
  claycli app sales [<document>] [--since <YYYY-MM-DD>] [--before <date>]
  claycli app refund <sale> --amount <dollars>

Commands that take a <document> also take --json, --host <host> and --hyperclay-url <url>.
claycli server acme.com makes every command use your own Hyperclay server from now on, and
claycli server hyperclay.com goes back. --hyperclay-url picks a server for one command.
Your agent key is only read from stdin or the CLAY_CLI_KEY environment variable.
`;

const NOT_SIGNED_IN =
  'Not signed in. Run `npx -y @panphora/claycli login --browser` and sign in to hyperclay.com, or paste an agent key into `npx -y @panphora/claycli login`.';

const KEY_COMMAND_LINE =
  'Do not put the key on the command line: it would be saved in your shell history. Run `claycli login` and paste it.';

const KEY_IN_ARGV = /hc(?:ak|at|rt)_[0-9a-f]{64}/i;

const SCOPES = {
  all: 'everything',
  account: 'one account',
  folder: 'one folder',
};

function scopeLabel(scope) {
  return SCOPES[scope?.kind] || 'unknown scope';
}

function parseArgv(argv) {
  const flags = { json: false, url: null };
  const positionals = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') {
      flags.json = true;
    } else if (arg === '--hyperclay-url') {
      flags.url = argv[i + 1] ?? null;
      i += 1;
    } else if (arg.startsWith('--hyperclay-url=')) {
      flags.url = arg.slice('--hyperclay-url='.length);
    } else if (arg.startsWith('-')) {
      positionals.push(arg);
    } else {
      positionals.push(arg);
    }
  }
  return { flags, positionals };
}

async function readAll(stream) {
  const chunks = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  return Buffer.concat(chunks).toString('utf8');
}

function readSecret(stdin, stderr) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: stdin, output: stderr, terminal: true });
    rl._writeToOutput = () => {};
    rl.on('SIGINT', () => {
      stderr.write('\n');
      process.exit(130);
    });
    stderr.write('Paste your agent key: ');
    let answer = '';
    let answered = false;
    rl.on('line', (line) => {
      if (answered) return;
      answered = true;
      answer = line;
      rl.close();
    });
    rl.on('close', () => {
      stderr.write('\n');
      resolve(answer);
    });
  });
}

async function readPastedKey({ stdin, stderr }) {
  if (stdin.isTTY) return readSecret(stdin, stderr);
  return readAll(stdin);
}

function expiresLabel(expiresAt) {
  if (!expiresAt) return 'never';
  const date = new Date(expiresAt);
  if (Number.isNaN(date.getTime())) return String(expiresAt);
  return date.toISOString().slice(0, 10);
}

const onServer = (base) => (base === DEFAULT_BASE ? '' : ` on ${serverName(base)}`);

async function serverCommand(argv, { stdout, env }) {
  const usage = COMMAND_USAGE.server;
  const { flags, positionals } = parseCommandArgv(argv, usage);
  if (positionals.length > 1) throw usageFailure(usage);
  const answer = (base, line) => {
    stdout.write(flags.json ? `${JSON.stringify({ server: base }, null, 2)}\n` : `${line}\n`);
    return 0;
  };
  if (positionals.length === 0) {
    const base = baseUrl({ env });
    return answer(base, base);
  }
  const base = baseUrl({ flag: positionals[0], env });
  if (base !== DEFAULT_BASE) await checkServer(base);
  await saveServer(base, env);
  const used = baseUrl({ env });
  const lines = [`claycli uses ${serverName(base)} from now on.`];
  if (used !== base) lines.push(`CLAY_CLI_URL is set to ${used}, and it wins until you remove it.`);
  else if (!(await readCredential(base, env))) lines.push('Sign in to it with `claycli login` or `claycli login --browser`.');
  return answer(base, lines.join('\n'));
}

async function login(argv, { stdin, stdout, stderr, env }) {
  const mode = ['--browser', '--start', '--wait', '--listen'].find((flag) => argv.includes(flag));
  const nonceAt = argv.indexOf('--nonce');
  const nonce = nonceAt === -1 ? null : argv[nonceAt + 1] ?? null;
  const dropped = new Set(nonceAt === -1 ? [] : [nonceAt, nonceAt + 1]);
  const { flags, positionals } = parseArgv(argv.filter((arg, index) => arg !== mode && !dropped.has(index)));
  if (mode) {
    if (positionals.length) throw new ClayError('invalid-argument', 'Usage: claycli login [--browser | --start | --wait] [--hyperclay-url <url>]');
    const base = baseUrl({ flag: flags.url, env });
    if (mode === '--listen') {
      await listenLogin(base, { env, nonce });
      return 0;
    }
    if (mode !== '--wait' && base !== DEFAULT_BASE) await checkServer(base);
    if (mode === '--start') {
      const url = await startLogin(base, { env });
      if (flags.json) stdout.write(`${JSON.stringify({ status: 'waiting', url }, null, 2)}\n`);
      else stdout.write(`Opened ${url}\nIf no browser window opened, open that address yourself. Then run: ${speaker({ base, env })('npx -y @panphora/claycli login --wait')}\n`);
      return 0;
    }
    if (mode === '--wait') {
      const status = await waitLogin(base, { env });
      if (flags.json) stdout.write(`${JSON.stringify({ status }, null, 2)}\n`);
      else stdout.write(status === 'signed-in' ? 'signed in\n' : 'waiting\n');
      return 0;
    }
    await browserLogin(base, {
      env,
      open: openBrowser,
      onUrl: (url) => stdout.write(`Opening ${url}\nIf no browser window opens, open that address yourself.\n`),
    });
    if (flags.json) stdout.write(`${JSON.stringify({ status: 'signed-in' }, null, 2)}\n`);
    else stdout.write('signed in\n');
    return 0;
  }
  if (positionals.length) {
    throw new ClayError('invalid-argument', KEY_COMMAND_LINE);
  }
  const base = baseUrl({ flag: flags.url, env });
  const key = (await readPastedKey({ stdin, stderr })).trim();
  if (!isAgentKey(key)) {
    throw new ClayError('invalid-key', 'That is not an agent key. Copy it from the dashboard: it starts with hcak_.');
  }
  if (base !== DEFAULT_BASE) await checkServer(base);
  const info = await whoami(base, key);
  await saveKey(base, key, env);
  const name = info?.key?.name || 'unnamed key';
  if (flags.json) {
    stdout.write(`${JSON.stringify({ person: info?.person, key: info?.key }, null, 2)}\n`);
    return 0;
  }
  stdout.write(
    `Signed in as ${info?.person?.username}${onServer(base)} through "${name}" (${info?.key?.access}, ${scopeLabel(info?.key?.scope)})\n`,
  );
  return 0;
}

async function logout(argv, { stdout, env }) {
  const { flags } = parseArgv(argv);
  const base = baseUrl({ flag: flags.url, env });
  const credential = await readSavedCredential(base, env).catch(() => null);
  if (credential?.kind === 'oauth') await revokeCredential(base, credential);
  await fs.rm(pendingPath(env), { force: true });
  const removed = await removeKey(base, env);
  if (flags.json) {
    stdout.write(`${JSON.stringify({ removed }, null, 2)}\n`);
    return 0;
  }
  stdout.write(removed ? 'Signed out.\n' : 'You were not signed in.\n');
  return 0;
}

async function status(argv, { stdout, env }) {
  const { flags } = parseArgv(argv);
  const base = baseUrl({ flag: flags.url, env });
  const credential = await readCredential(base, env);
  if (!credential) {
    throw new ClayError('key-missing', NOT_SIGNED_IN);
  }
  // A browser sign-in is read from /whoami like a key, with its access token. A server whose agent
  // API does not take browser sign-ins yet can only say that one is saved.
  const browser = credential.kind === 'oauth';
  const info = browser ? await browserSignIn({ base, env }).agentApi() : await whoami(base, credential.key);
  if (!info) {
    if (flags.json) stdout.write(`${JSON.stringify({ signedIn: true, through: 'browser', base }, null, 2)}\n`);
    else stdout.write(`Signed in to ${base} through the browser.\n`);
    return 0;
  }
  if (flags.json) {
    stdout.write(`${JSON.stringify({ signedIn: true, base, person: info.person, key: info.key, ...(browser ? { through: 'browser' } : {}) }, null, 2)}\n`);
    return 0;
  }
  const k = info.key || {};
  stdout.write(`Signed in as ${info.person?.username}${onServer(base)}\n`);
  if (browser) stdout.write(`Browser sign-in: "${k.name}" (${k.access}, ${scopeLabel(k.scope)})\n`);
  else stdout.write(`Key: "${k.name}" (${k.prefix}\u2026, ${k.access}, ${scopeLabel(k.scope)})\n`);
  stdout.write(`Expires: ${expiresLabel(k.expiresAt)}\n`);
  if (typeof k.canManageDomains === 'boolean') stdout.write(`Can manage domains: ${k.canManageDomains ? 'yes' : 'no'}\n`);
  if (typeof k.canSendNewsletters === 'boolean') stdout.write(`Can send newsletters: ${k.canSendNewsletters ? 'yes' : 'no'}\n`);
  if (typeof k.canTrashFiles === 'boolean') stdout.write(`Can move files to Trash: ${k.canTrashFiles ? 'yes' : 'no'}\n`);
  if (typeof k.canSellApps === 'boolean') stdout.write(`Can sell apps: ${k.canSellApps ? 'yes' : 'no'}\n`);
  return 0;
}

const COMMAND_USAGE = {
  list: 'Usage: claycli list [where] [--cursor <id>]',
  read: 'Usage: claycli read <document> [--select <css>] [--range <start:length>] [--max-chars <n>] [--outline [--depth <n>]] [--find <text> | --regex <pattern> [--limit <n>]]',
  data: 'Usage: claycli data <document> [--write <json|-> --if-match <etag>]\n       claycli data --site <site> [--write <json|-> --if-match <etag> [--replace-all]] [--account <name>]',
  edit: 'Usage: claycli edit <document> (--find <text> --replace <text> [--occurrence <n>] | --edits <file.json>) --if-match <etag>',
  save: 'Usage: claycli save <document> --file <path|-> --if-match <etag>',
  create: 'Usage: claycli create <path> --file <path|-> [--public | --private] [--account <name>]',
  versions: 'Usage: claycli versions <document> [--before <id>]',
  version: 'Usage: claycli version <document> <version-id> [--select <css>] [--range <start:length>]',
  restore: 'Usage: claycli restore <document> <version-id> --if-match <etag>',
  subdomain: 'Usage: claycli subdomain (<document> | --site <site>) <name> [--account <name>]\n       claycli subdomain remove (<document> | --site <site>) [--account <name>]',
  sites: 'Usage: claycli sites [<site>] [--account <name>] [--cursor <id>]',
  files: 'Usage: claycli files <path> [--account <name>] [--cursor <id>]',
  domain: 'Usage: claycli domain (add (<document> | --site <site>) <domain> [--also-www] | status (<document> | --site <site>))',
  share: 'Usage: claycli share (status <document> | create <document> (view | edit))',
  comments: 'Usage: claycli comments (list (<document> | --site <site>) [--status <status>] [--thread <name>] [--after <id>] [--limit <n>] | (approve | reject | restore | delete) <document> <id...> | reply <document> <id> --body <text> | mode (<document> | --site <site>) (auto-clean | pre-moderate-all) [--scope page|site])',
  newsletter: 'Usage: claycli newsletter ((status | issues) (<document> | --site <site>) | (show | test) (<document> | --site <site>) <issue> | draft (<document> | --site <site>) [--subject <text>] [--preheader <text>] [--format markdown|html] [--file <path|->] [--from-page <document>] | update (<document> | --site <site>) <issue> --version <n> [--subject <text>] [--preheader <text>] [--format markdown|html] [--file <path|->] | setup (<document> | --site <site>) (--create | --save) [--name <text>] [--from-name <text>] [--reply-to <email>] [--postal-address <text>] [--welcome on|off] [--welcome-subject <text>] [--welcome-file <path|->] | domain (<document> | --site <site>) (set <domain> [--from <local part>] | verify) | send (<document> | --site <site>) <issue> --version <n> (--audience <n> | --at <ISO time>) | (cancel | resume) (<document> | --site <site>) <issue>)',
  analytics: 'Usage: claycli analytics (<document> | --site <site>) (summary | timeseries | pages | sources | scroll | sections | goals | funnel | funnels | frustration | errors | vitals | crawlers) [--days <n> | --from <YYYY-MM-DD> --to <YYYY-MM-DD>] [--dim <name>] [--page <document>] [--steps <file|->] [--window <minutes>]',
  publish: 'Usage: claycli publish <folder> <account folder> [--public | --private] [--subdomain <name>] [--account <name>] [--prune [--prune-max <n>]] [--dry-run]',
  trash: 'Usage: claycli trash (list <folder> [--cursor <id>] | file <path> --if-match <etag> | restore <id>) [--account <name>]',
  app: 'Usage: claycli app (sell (<document> | --site <site>) --price <dollars> [--name <text>] [--refund-days <0|14|30>] [--contact <email>] [--version <1.0.0>] [--country <US>] | status (<document> | --site <site>) | stop (<document> | --site <site>) [--give-away] | check (<document> | --site <site>) --version <1.1.0> [--notes <text>] [--move <old>=<new>]... [--retire <name>]... | ship (<document> | --site <site>) --version <1.1.0> --buyers <n> | sales [<document>] [--since <YYYY-MM-DD>] [--before <date>] | refund <sale> --amount <dollars>)',
  mcp: 'Usage: claycli mcp [--read-only] [--hosts <a,b>]',
  server: 'Usage: claycli server [<address>] [--json]',
};

const FLAG_NAMES = {
  '--host': 'host',
  '--hyperclay-url': 'hyperclayUrl',
  '--cursor': 'cursor',
  '--select': 'select',
  '--range': 'range',
  '--max-chars': 'maxChars',
  '--depth': 'depth',
  '--find': 'find',
  '--regex': 'regex',
  '--limit': 'limit',
  '--write': 'write',
  '--if-match': 'ifMatch',
  '--replace': 'replace',
  '--occurrence': 'occurrence',
  '--edits': 'edits',
  '--file': 'file',
  '--before': 'before',
  '--hosts': 'hosts',
  '--site': 'site',
  '--account': 'account',
  '--subdomain': 'subdomain',
  '--status': 'status',
  '--thread': 'thread',
  '--after': 'after',
  '--body': 'body',
  '--subject': 'subject',
  '--preheader': 'preheader',
  '--format': 'format',
  '--from-page': 'fromPage',
  '--version': 'version',
  '--days': 'days',
  '--from': 'from',
  '--to': 'to',
  '--dim': 'dim',
  '--page': 'page',
  '--steps': 'steps',
  '--window': 'window',
  '--name': 'name',
  '--from-name': 'fromName',
  '--reply-to': 'replyTo',
  '--postal-address': 'postalAddress',
  '--welcome': 'welcome',
  '--welcome-subject': 'welcomeSubject',
  '--welcome-file': 'welcomeFile',
  '--audience': 'audience',
  '--at': 'at',
  '--scope': 'scope',
  '--prune-max': 'pruneMax',
  '--price': 'price',
  '--refund-days': 'refundDays',
  '--contact': 'contact',
  '--country': 'country',
  '--notes': 'notes',
  '--buyers': 'buyers',
  '--since': 'since',
  '--amount': 'amount',
};

const REPEATED_FLAGS = {
  '--move': 'moves',
  '--retire': 'retired',
};

const BOOLEAN_FLAGS = {
  '--json': 'json',
  '--outline': 'outline',
  '--read-only': 'readOnly',
  '--also-www': 'alsoWww',
  '--dry-run': 'dryRun',
  '--create': 'create',
  '--save': 'save',
  '--replace-all': 'replaceAll',
  '--prune': 'prune',
  '--public': 'public',
  '--private': 'private',
  '--give-away': 'giveAway',
};

function usageFailure(usage) {
  return new ClayError('invalid-argument', usage, { details: { usage } });
}

function parseCommandArgv(argv, usage) {
  const flags = {};
  const positionals = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const equals = arg.startsWith('--') ? arg.indexOf('=') : -1;
    const name = equals === -1 ? arg : arg.slice(0, equals);
    const inline = equals === -1 ? undefined : arg.slice(equals + 1);
    if (name in BOOLEAN_FLAGS) {
      flags[BOOLEAN_FLAGS[name]] = true;
      continue;
    }
    if (name in FLAG_NAMES || name in REPEATED_FLAGS) {
      let value = inline;
      if (value === undefined) {
        value = argv[i + 1];
        if (value === undefined) throw usageFailure(usage);
        i += 1;
      }
      if (name in REPEATED_FLAGS) (flags[REPEATED_FLAGS[name]] ??= []).push(value);
      else flags[FLAG_NAMES[name]] = value;
      continue;
    }
    if (arg.startsWith('-') && arg !== '-') throw usageFailure(usage);
    positionals.push(arg);
  }
  return { flags, positionals };
}

function requirePositionals(positionals, count, usage) {
  if (positionals.length < count) throw usageFailure(usage);
}

// Neither flag leaves the choice to hyperclay.com, which matches a new page to the site it goes into.
function askedVisibility(flags, usage) {
  if (flags.public && flags.private) throw usageFailure(usage);
  return flags.public ? { visibility: 'public' } : flags.private ? { visibility: 'private' } : {};
}

function parseWholeNumber(value, usage) {
  if (!/^\d+$/.test(String(value ?? ''))) throw usageFailure(usage);
  return Number(value);
}

function parseRangeArgument(value, usage) {
  const match = /^(\d+):(\d+)$/.exec(String(value ?? ''));
  if (!match) throw usageFailure(usage);
  return { start: Number(match[1]), length: Number(match[2]) };
}

function documentInput(positionals, flags) {
  const input = { document: positionals[0] };
  if (flags.host !== undefined) input.host = flags.host;
  return input;
}

// A command's target: a document as its first word, or a site folder with --site. Answers the input
// and the words after the target.
function nodeInput(positionals, flags, usage, wordsAfter) {
  if (flags.site !== undefined) {
    requirePositionals(positionals, wordsAfter, usage);
    const input = { site: flags.site };
    if (flags.account !== undefined) input.account = flags.account;
    if (flags.host !== undefined) input.host = flags.host;
    return { input, words: positionals };
  }
  requirePositionals(positionals, wordsAfter + 1, usage);
  return { input: documentInput(positionals, flags), words: positionals.slice(1) };
}

async function buildForDocument(context, flags) {
  const hosts = flags.hosts === undefined ? undefined : String(flags.hosts).split(',');
  return buildActions({
    env: context.env,
    cwd: context.cwd,
    explicitEtag: true,
    hosts,
    hyperclayUrl: flags.hyperclayUrl ?? null,
  });
}

function printResult(answer, flags, context) {
  const result = sayResult(answer, context.say);
  if (flags.json) {
    context.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }
  const hasHtml = result && typeof result === 'object' && Object.hasOwn(result, 'html');
  if (hasHtml && !Object.hasOwn(result, 'matches')) {
    const html = String(result.html);
    context.stdout.write(html);
    if (!html.endsWith('\n')) context.stdout.write('\n');
    return;
  }
  context.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

async function readInput(source, context) {
  if (source === '-') return readAll(context.stdin);
  return fs.readFile(source, 'utf8');
}

async function readJsonArgument(value, context) {
  if (value === '-') return readAll(context.stdin);
  return String(value);
}

async function listCommand(argv, context) {
  const usage = COMMAND_USAGE.list;
  const { flags, positionals } = parseCommandArgv(argv, usage);
  if (positionals.length > 1) throw usageFailure(usage);
  const actions = await buildForDocument(context, flags);
  const input = {};
  if (positionals[0] !== undefined) input.where = positionals[0];
  if (flags.host !== undefined) input.host = flags.host;
  if (flags.cursor !== undefined) input.cursor = flags.cursor;
  printResult(await actions.list_documents(input), flags, context);
  return 0;
}

async function readCommand(argv, context) {
  const usage = COMMAND_USAGE.read;
  const { flags, positionals } = parseCommandArgv(argv, usage);
  requirePositionals(positionals, 1, usage);
  const actions = await buildForDocument(context, flags);
  const input = documentInput(positionals, flags);

  if (flags.outline) {
    if (flags.depth !== undefined) input.depth = parseWholeNumber(flags.depth, usage);
    if (flags.select !== undefined) input.select = flags.select;
    printResult(await actions.outline_document(input), flags, context);
    return 0;
  }

  if (flags.find !== undefined || flags.regex !== undefined) {
    if (flags.find !== undefined) input.text = flags.find;
    if (flags.regex !== undefined) input.regex = flags.regex;
    if (flags.limit !== undefined) input.limit = parseWholeNumber(flags.limit, usage);
    printResult(await actions.find_in_document(input), flags, context);
    return 0;
  }

  if (flags.select !== undefined) input.select = flags.select;
  if (flags.range !== undefined) input.range = parseRangeArgument(flags.range, usage);
  if (flags.maxChars !== undefined) input.maxChars = parseWholeNumber(flags.maxChars, usage);
  printResult(await actions.read_document(input), flags, context);
  return 0;
}

async function dataCommand(argv, context) {
  const usage = COMMAND_USAGE.data;
  const { flags, positionals } = parseCommandArgv(argv, usage);
  const { input } = nodeInput(positionals, flags, usage, 0);
  if (flags.replaceAll && (flags.write === undefined || input.site === undefined)) throw usageFailure(usage);
  const actions = await buildForDocument(context, flags);

  if (flags.write === undefined) {
    printResult(await actions.read_data(input), flags, context);
    return 0;
  }

  const text = await readJsonArgument(flags.write, context);
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new ClayError('invalid-json', 'That is not JSON.', { hint: 'Pass a JSON object, or - to read it from stdin.' });
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new ClayError('invalid-json', 'The data must be a JSON object.', {
      hint: 'Pass an object such as {"title":"Notes"}.',
    });
  }
  input.data = data;
  if (flags.replaceAll) input.replace = true;
  if (flags.ifMatch !== undefined) input.etag = flags.ifMatch;
  const result = await actions.write_data(input);
  printResult(result, flags, context);
  return result.pages?.failed?.length ? 1 : 0;
}

async function editCommand(argv, context) {
  const usage = COMMAND_USAGE.edit;
  const { flags, positionals } = parseCommandArgv(argv, usage);
  requirePositionals(positionals, 1, usage);
  const actions = await buildForDocument(context, flags);
  const input = documentInput(positionals, flags);

  if (flags.edits !== undefined) {
    const text = await readInput(flags.edits, context);
    try {
      input.edits = JSON.parse(text);
    } catch {
      throw new ClayError('invalid-json', 'That edits file is not JSON.', {
        hint: 'Pass an array of {"find","replace"} objects.',
      });
    }
  } else {
    if (flags.find === undefined || flags.replace === undefined) throw usageFailure(usage);
    const edit = { find: flags.find, replace: flags.replace };
    if (flags.occurrence !== undefined) edit.occurrence = parseWholeNumber(flags.occurrence, usage);
    input.edits = [edit];
  }

  if (flags.ifMatch !== undefined) input.etag = flags.ifMatch;
  printResult(await actions.edit_document(input), flags, context);
  return 0;
}

async function saveCommand(argv, context) {
  const usage = COMMAND_USAGE.save;
  const { flags, positionals } = parseCommandArgv(argv, usage);
  requirePositionals(positionals, 1, usage);
  if (flags.file === undefined) throw usageFailure(usage);
  const actions = await buildForDocument(context, flags);
  const input = documentInput(positionals, flags);
  input.html = await readInput(flags.file, context);
  if (flags.ifMatch !== undefined) input.etag = flags.ifMatch;
  printResult(await actions.save_document(input), flags, context);
  return 0;
}

async function createCommand(argv, context) {
  const usage = COMMAND_USAGE.create;
  const { flags, positionals } = parseCommandArgv(argv, usage);
  requirePositionals(positionals, 1, usage);
  if (flags.file === undefined) throw usageFailure(usage);
  const actions = await buildForDocument(context, flags);
  const input = { path: positionals[0], ...askedVisibility(flags, usage), html: await readInput(flags.file, context) };
  if (flags.account !== undefined) input.account = flags.account;
  printResult(await actions.create_document(input), flags, context);
  return 0;
}

async function versionsCommand(argv, context) {
  const usage = COMMAND_USAGE.versions;
  const { flags, positionals } = parseCommandArgv(argv, usage);
  requirePositionals(positionals, 1, usage);
  const actions = await buildForDocument(context, flags);
  const input = documentInput(positionals, flags);
  if (flags.before !== undefined) input.before = flags.before;
  printResult(await actions.list_versions(input), flags, context);
  return 0;
}

async function versionCommand(argv, context) {
  const usage = COMMAND_USAGE.version;
  const { flags, positionals } = parseCommandArgv(argv, usage);
  requirePositionals(positionals, 2, usage);
  const actions = await buildForDocument(context, flags);
  const input = documentInput(positionals, flags);
  input.version = positionals[1];
  if (flags.select !== undefined) input.select = flags.select;
  if (flags.range !== undefined) input.range = parseRangeArgument(flags.range, usage);
  if (flags.maxChars !== undefined) input.maxChars = parseWholeNumber(flags.maxChars, usage);
  printResult(await actions.read_version(input), flags, context);
  return 0;
}

async function restoreCommand(argv, context) {
  const usage = COMMAND_USAGE.restore;
  const { flags, positionals } = parseCommandArgv(argv, usage);
  requirePositionals(positionals, 2, usage);
  const actions = await buildForDocument(context, flags);
  const input = documentInput(positionals, flags);
  input.version = positionals[1];
  if (flags.ifMatch !== undefined) input.etag = flags.ifMatch;
  printResult(await actions.restore_version(input), flags, context);
  return 0;
}

async function subdomainCommand(argv, context) {
  const usage = COMMAND_USAGE.subdomain;
  const { flags, positionals } = parseCommandArgv(argv, usage);
  if (positionals[0] === 'remove') {
    const { input, words } = nodeInput(positionals.slice(1), flags, usage, 0);
    if (words.length !== 0) throw usageFailure(usage);
    const actions = await buildForDocument(context, flags);
    printResult(await actions.release_subdomain(input), flags, context);
    return 0;
  }
  const { input, words } = nodeInput(positionals, flags, usage, 1);
  const actions = await buildForDocument(context, flags);
  input.subdomain = words[0];
  printResult(await actions.claim_subdomain(input), flags, context);
  return 0;
}

async function sitesCommand(argv, context) {
  const usage = COMMAND_USAGE.sites;
  const { flags, positionals } = parseCommandArgv(argv, usage);
  if (positionals.length > 1 || (positionals.length === 1 && flags.cursor !== undefined)) throw usageFailure(usage);
  const actions = await buildForDocument(context, flags);
  const input = {};
  if (positionals.length === 1) input.site = positionals[0];
  if (flags.account !== undefined) input.account = flags.account;
  if (flags.cursor !== undefined) input.cursor = flags.cursor;
  printResult(await actions.list_sites(input), flags, context);
  return 0;
}

async function filesCommand(argv, context) {
  const usage = COMMAND_USAGE.files;
  const { flags, positionals } = parseCommandArgv(argv, usage);
  requirePositionals(positionals, 1, usage);
  const actions = await buildForDocument(context, flags);
  const input = { path: positionals[0] };
  if (flags.account !== undefined) input.account = flags.account;
  if (flags.cursor !== undefined) input.cursor = flags.cursor;
  printResult(await actions.list_files(input), flags, context);
  return 0;
}

async function domainCommand(argv, context) {
  const usage = COMMAND_USAGE.domain;
  const [verb, ...rest] = argv;
  const { flags, positionals } = parseCommandArgv(rest, usage);
  if (verb === 'add') {
    const { input, words } = nodeInput(positionals, flags, usage, 1);
    const actions = await buildForDocument(context, flags);
    input.domain = words[0];
    if (flags.alsoWww) input.alsoWww = true;
    printResult(await actions.add_domain(input), flags, context);
    return 0;
  }
  if (verb === 'status') {
    const { input } = nodeInput(positionals, flags, usage, 0);
    const actions = await buildForDocument(context, flags);
    printResult(await actions.domain_status(input), flags, context);
    return 0;
  }
  throw usageFailure(usage);
}

async function shareCommand(argv, context) {
  const usage = COMMAND_USAGE.share;
  const [verb, ...rest] = argv;
  const { flags, positionals } = parseCommandArgv(rest, usage);
  if (verb === 'status') {
    requirePositionals(positionals, 1, usage);
    const actions = await buildForDocument(context, flags);
    printResult(await actions.share_status(documentInput(positionals, flags)), flags, context);
    return 0;
  }
  if (verb === 'create') {
    requirePositionals(positionals, 2, usage);
    const mode = positionals[1];
    if (mode !== 'view' && mode !== 'edit') throw usageFailure(usage);
    const actions = await buildForDocument(context, flags);
    printResult(await actions.create_share_link({ ...documentInput(positionals, flags), mode }), flags, context);
    return 0;
  }
  throw usageFailure(usage);
}

async function commentsCommand(argv, context) {
  const usage = COMMAND_USAGE.comments;
  const [verb, ...rest] = argv;
  const { flags, positionals } = parseCommandArgv(rest, usage);
  if (verb === 'list') {
    const { input } = nodeInput(positionals, flags, usage, 0);
    for (const name of ['status', 'thread', 'after']) if (flags[name] !== undefined) input[name] = flags[name];
    if (flags.limit !== undefined) input.limit = parseWholeNumber(flags.limit, usage);
    const actions = await buildForDocument(context, flags);
    printResult(await actions.list_comments(input), flags, context);
    return 0;
  }
  if (['approve', 'reject', 'restore', 'delete'].includes(verb)) {
    requirePositionals(positionals, 2, usage);
    const actions = await buildForDocument(context, flags);
    printResult(await actions.moderate_comments({ ...documentInput(positionals, flags), op: verb, ids: positionals.slice(1) }), flags, context);
    return 0;
  }
  if (verb === 'reply') {
    requirePositionals(positionals, 2, usage);
    if (typeof flags.body !== 'string' || !flags.body.trim()) throw usageFailure(usage);
    const actions = await buildForDocument(context, flags);
    printResult(await actions.reply_to_comment({ ...documentInput(positionals, flags), commentId: positionals[1], body: flags.body }), flags, context);
    return 0;
  }
  if (verb === 'mode') {
    const { input, words } = nodeInput(positionals, flags, usage, 1);
    if (words.length !== 1) throw usageFailure(usage);
    if (words[0] !== 'auto-clean' && words[0] !== 'pre-moderate-all') throw usageFailure(usage);
    input.mode = words[0];
    if (flags.scope !== undefined) {
      if (flags.scope !== 'page' && flags.scope !== 'site') throw usageFailure(usage);
      input.scope = flags.scope;
    }
    const actions = await buildForDocument(context, flags);
    printResult(await actions.set_comment_mode(input), flags, context);
    return 0;
  }
  throw usageFailure(usage);
}

const NEWSLETTER_WORDS = { status: 0, issues: 0, show: 1, test: 1, draft: 0, update: 1, setup: 0, domain: 1, send: 1, cancel: 1, resume: 1 };

const NEWSLETTER_ISSUE_WORDS = new Set(['show', 'test', 'send', 'cancel', 'resume']);

async function newsletterCommand(argv, context) {
  const usage = COMMAND_USAGE.newsletter;
  const [verb, ...rest] = argv;
  const wordsAfter = NEWSLETTER_WORDS[verb];
  if (wordsAfter === undefined) throw usageFailure(usage);
  const { flags, positionals } = parseCommandArgv(rest, usage);
  const { input, words } = nodeInput(positionals, flags, usage, wordsAfter);
  if (verb === 'domain') {
    const [op, domain] = words;
    if (op !== 'set' && op !== 'verify') throw usageFailure(usage);
    if (op === 'verify' && (words.length !== 1 || flags.from !== undefined)) throw usageFailure(usage);
    if (op === 'set' && words.length !== 2) throw usageFailure(usage);
    input.op = op;
    if (domain !== undefined) input.domain = domain;
    if (flags.from !== undefined) input.fromLocalPart = flags.from;
  } else {
    if (words.length !== wordsAfter) throw usageFailure(usage);
    if (NEWSLETTER_ISSUE_WORDS.has(verb)) input.issueId = words[0];
  }
  if (verb === 'draft' || verb === 'update') {
    for (const name of ['subject', 'preheader', 'format']) if (flags[name] !== undefined) input[name] = flags[name];
    if (flags.file !== undefined) input.source = await readInput(flags.file, context);
  }
  if (verb === 'draft' && flags.fromPage !== undefined) input.fromPage = flags.fromPage;
  if (verb === 'update') input.version = parseWholeNumber(flags.version, usage);
  if (verb === 'setup') {
    if (flags.create === true && flags.save === true) throw usageFailure(usage);
    if (flags.create !== true && flags.save !== true) throw usageFailure(usage);
    input.op = flags.create === true ? 'create' : 'save';
    for (const name of ['name', 'fromName', 'replyTo', 'postalAddress', 'welcomeSubject']) {
      if (flags[name] !== undefined) input[name] = flags[name];
    }
    if (flags.welcome !== undefined) {
      if (flags.welcome !== 'on' && flags.welcome !== 'off') throw usageFailure(usage);
      input.welcomeEnabled = flags.welcome === 'on';
    }
    if (flags.welcomeFile !== undefined) input.welcomeSource = await readInput(flags.welcomeFile, context);
  }
  if (verb === 'send') {
    if (flags.version === undefined || (flags.audience === undefined) === (flags.at === undefined)) throw usageFailure(usage);
    input.version = parseWholeNumber(flags.version, usage);
    if (flags.audience !== undefined) input.audience = parseWholeNumber(flags.audience, usage);
    if (flags.at !== undefined) {
      if (typeof flags.at !== 'string' || !flags.at.trim()) throw usageFailure(usage);
      input.sendAt = flags.at;
    }
  }
  const actions = await buildForDocument(context, flags);
  const run = {
    status: () => actions.newsletter_status(input),
    issues: () => actions.list_newsletter_issues(input),
    show: () => actions.read_newsletter_issue(input),
    test: () => actions.send_newsletter_test(input),
    draft: () => actions.create_newsletter_draft(input),
    update: () => actions.update_newsletter_draft(input),
    setup: () => actions.setup_newsletter(input),
    domain: () => actions.set_newsletter_domain(input),
    send: () => actions.send_newsletter_issue(input),
    cancel: () => actions.cancel_newsletter_issue(input),
    resume: () => actions.resume_newsletter_issue(input),
  }[verb];
  printResult(await run(), flags, context);
  return 0;
}

const ANALYTICS_REPORTS = ['summary', 'timeseries', 'pages', 'sources', 'scroll', 'sections', 'goals', 'funnel', 'funnels', 'frustration', 'errors', 'vitals', 'crawlers'];

async function analyticsCommand(argv, context) {
  const usage = COMMAND_USAGE.analytics;
  const { flags, positionals } = parseCommandArgv(argv, usage);
  const { input, words } = nodeInput(positionals, flags, usage, 1);
  if (words.length !== 1 || !ANALYTICS_REPORTS.includes(words[0])) throw usageFailure(usage);
  input.report = words[0];
  if (flags.days !== undefined) input.days = parseWholeNumber(flags.days, usage);
  for (const name of ['from', 'to', 'dim', 'page']) if (flags[name] !== undefined) input[name] = flags[name];
  if (input.report === 'funnel') {
    if (flags.steps === undefined) throw usageFailure(usage);
    try {
      input.steps = JSON.parse(await readInput(flags.steps, context));
    } catch {
      throw usageFailure(usage);
    }
    if (!Array.isArray(input.steps)) throw usageFailure(usage);
    if (flags.window !== undefined) input.windowMinutes = parseWholeNumber(flags.window, usage);
  }
  const actions = await buildForDocument(context, flags);
  printResult(await actions.query_analytics(input), flags, context);
  return 0;
}

async function publishCommand(argv, context) {
  const usage = COMMAND_USAGE.publish;
  const { flags, positionals } = parseCommandArgv(argv, usage);
  requirePositionals(positionals, 2, usage);
  const actions = await buildForDocument(context, flags);
  const input = { folder: positionals[0], to: positionals[1], ...askedVisibility(flags, usage), dryRun: flags.dryRun === true };
  if (flags.subdomain !== undefined) input.subdomain = flags.subdomain;
  if (flags.account !== undefined) input.account = flags.account;
  if (flags.pruneMax !== undefined && flags.prune !== true) throw usageFailure(usage);
  if (flags.prune === true) input.prune = true;
  if (flags.pruneMax !== undefined) input.pruneMax = parseWholeNumber(flags.pruneMax, usage);
  const result = await actions.publish_site(input);
  printResult(result, flags, context);
  const incomplete = result.failed?.length || result.pending?.length || result.refused?.length || (input.subdomain !== undefined && !result.subdomain?.claimed);
  return incomplete || result.trashFailed?.length || result.prune?.refused ? 1 : 0;
}

async function trashCommand(argv, context) {
  const usage = COMMAND_USAGE.trash;
  const [verb, ...rest] = argv;
  const { flags, positionals } = parseCommandArgv(rest, usage);
  if (positionals.length !== 1) throw usageFailure(usage);
  const input = {};
  if (flags.account !== undefined) input.account = flags.account;
  let run;
  if (verb === 'list') {
    input.path = positionals[0];
    if (flags.cursor !== undefined) input.cursor = flags.cursor;
    run = (actions) => actions.list_trash(input);
  } else if (verb === 'file') {
    if (flags.ifMatch === undefined) throw usageFailure(usage);
    input.path = positionals[0];
    input.etag = flags.ifMatch;
    run = (actions) => actions.trash_file(input);
  } else if (verb === 'restore') {
    run = (actions) => actions.restore_from_trash({ id: positionals[0] });
  } else {
    throw usageFailure(usage);
  }
  const actions = await buildForDocument(context, flags);
  printResult(await run(actions), flags, context);
  return 0;
}

function parseDollars(value, usage) {
  const match = /^(\d{1,4})(?:\.(\d{1,2}))?$/.exec(String(value ?? ''));
  if (!match) throw usageFailure(usage);
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
}

function parseMoves(moves, usage) {
  return Object.fromEntries(moves.map((move) => {
    const at = move.indexOf('=');
    if (at < 1 || at === move.length - 1) throw usageFailure(usage);
    return [move.slice(0, at), move.slice(at + 1)];
  }));
}

// Money is dollars here and cents in the API. An app that is not on sale yet, or a version that is not safe, exits 1.
async function appCommand(argv, context) {
  const usage = COMMAND_USAGE.app;
  const [verb, ...rest] = argv;
  const { flags, positionals } = parseCommandArgv(rest, usage);
  let run;
  if (verb === 'sales') {
    if (positionals.length > 1) throw usageFailure(usage);
    run = (actions) => actions.list_app_sales({ document: positionals[0], since: flags.since, before: flags.before });
  } else if (verb === 'refund') {
    if (positionals.length !== 1) throw usageFailure(usage);
    const amount = parseDollars(flags.amount, usage);
    run = (actions) => actions.refund_app_sale({ sale: positionals[0], amount });
  } else {
    const { input, words } = nodeInput(positionals, flags, usage, 0);
    if (words.length !== 0) throw usageFailure(usage);
    if (verb === 'sell') {
      input.price = parseDollars(flags.price, usage);
      for (const name of ['name', 'contact', 'version', 'country']) if (flags[name] !== undefined) input[name] = flags[name];
      if (flags.refundDays !== undefined) input.refund_days = parseWholeNumber(flags.refundDays, usage);
      run = (actions) => actions.sell_app(input);
    } else if (verb === 'check' || verb === 'ship') {
      if (flags.version === undefined) throw usageFailure(usage);
      input.version = flags.version;
      if (verb === 'ship') input.buyers = parseWholeNumber(flags.buyers, usage);
      else Object.assign(input, { notes: flags.notes, retired: flags.retired, ...(flags.moves ? { moves: parseMoves(flags.moves, usage) } : {}) });
      run = verb === 'ship' ? (actions) => actions.ship_app_release(input) : (actions) => actions.check_app_release(input);
    } else if (verb === 'status') {
      run = (actions) => actions.app_status(input);
    } else if (verb === 'stop') {
      run = (actions) => actions.stop_selling_app({ ...input, ...(flags.giveAway ? { give_away: true } : {}) });
    } else {
      throw usageFailure(usage);
    }
  }
  const actions = await buildForDocument(context, flags);
  const result = await run(actions);
  printResult(result, flags, context);
  return (verb === 'sell' && result.state !== 'on') || (verb === 'check' && !result.safe) ? 1 : 0;
}

async function mcpCommand(argv, context) {
  await runMcp({
    env: context.env,
    cwd: context.cwd,
    argv,
  });
  return 0;
}

async function dispatch(argv, context) {
  const [command, ...rest] = argv;
  if (command === '--help' || command === '-h') {
    context.stdout.write(USAGE);
    return 0;
  }
  if (command === '--version' || command === '-V') {
    context.stdout.write(`${VERSION}\n`);
    return 0;
  }
  if (!command) {
    context.stderr.write(USAGE);
    return 1;
  }
  if (command === 'login') return login(rest, context);
  if (command === 'logout') return logout(rest, context);
  if (command === 'status') return status(rest, context);
  if (command === 'server') return serverCommand(rest, context);
  if (command === 'mcp') return mcpCommand(rest, context);
  if (command === 'list') return listCommand(rest, context);
  if (command === 'read') return readCommand(rest, context);
  if (command === 'data') return dataCommand(rest, context);
  if (command === 'edit') return editCommand(rest, context);
  if (command === 'save') return saveCommand(rest, context);
  if (command === 'create') return createCommand(rest, context);
  if (command === 'versions') return versionsCommand(rest, context);
  if (command === 'version') return versionCommand(rest, context);
  if (command === 'restore') return restoreCommand(rest, context);
  if (command === 'subdomain') return subdomainCommand(rest, context);
  if (command === 'sites') return sitesCommand(rest, context);
  if (command === 'files') return filesCommand(rest, context);
  if (command === 'domain') return domainCommand(rest, context);
  if (command === 'share') return shareCommand(rest, context);
  if (command === 'comments') return commentsCommand(rest, context);
  if (command === 'newsletter') return newsletterCommand(rest, context);
  if (command === 'analytics') return analyticsCommand(rest, context);
  if (command === 'publish') return publishCommand(rest, context);
  if (command === 'trash') return trashCommand(rest, context);
  if (command === 'app') return appCommand(rest, context);
  context.stderr.write(USAGE);
  return 1;
}

// How this command's errors are worded: for the server it used. An address nobody can read is
// itself the error, and that one is worded as written.
function sayFor(argv, env) {
  try {
    return speaker({ base: baseUrl({ flag: parseArgv(argv).flags.url, env }), env });
  } catch {
    return (text) => text;
  }
}

export async function main(argv, { stdin, stdout, stderr, env, cwd }) {
  const context = { stdin, stdout, stderr, env, cwd: cwd ?? process.cwd(), say: sayFor(argv, env) };
  const json = argv.includes('--json');
  try {
    if (argv.some((arg) => KEY_IN_ARGV.test(String(arg)))) {
      throw new ClayError('invalid-argument', KEY_COMMAND_LINE);
    }
    return await dispatch(argv, context);
  } catch (error) {
    const clay = sayError(asClayError(error), context.say);
    if (clay.details?.usage) {
      if (json) {
        stdout.write(`${JSON.stringify({ error: { code: 'usage', message: clay.details.usage } }, null, 2)}\n`);
        return 1;
      }
      stderr.write(`${clay.details.usage}\n`);
      if (clay.hint) stderr.write(`${clay.hint}\n`);
      return 1;
    }
    if (clay.code === 'conflict' && clay.etag) {
      if (json) stdout.write(`${JSON.stringify(clay.toJSON(), null, 2)}\n`);
      else stdout.write(`${clay.etag}\n`);
    }
    if (json) {
      stderr.write(`${JSON.stringify(clay.toJSON(), null, 2)}\n`);
    } else {
      stderr.write(`${redact(clay.message)}\n`);
      if (clay.hint) stderr.write(`${redact(clay.hint)}\n`);
      for (const [at, text] of (clay.details?.before ?? []).entries()) stderr.write(`before match ${at + 1}: ${redact(JSON.stringify(text))}\n`);
    }
    return exitCode(clay.code);
  }
}
