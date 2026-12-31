import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { ClayError } from './errors.js';

export const DEFAULT_BASE = 'https://hyperclay.com';

const KEY_PATTERN = /^hcak_[0-9a-f]{64}$/;

// The tool was named clay-agent through 0.7.0. Keys saved and variables set under that name keep working.
const FOLDER = 'claycli';
const OLD_FOLDER = 'clay-agent';
const ENV_PREFIXES = ['CLAY_CLI_', 'CLAY_AGENT_'];

export function isAgentKey(key) {
  return KEY_PATTERN.test(String(key ?? ''));
}

function oauthEntry(entry) {
  if (entry?.kind !== 'oauth') return null;
  const { clientId, accessToken, refreshToken, expiresAt } = entry;
  if (![clientId, accessToken, refreshToken, expiresAt].every((value) => typeof value === 'string' && value)) return null;
  return { kind: 'oauth', clientId, accessToken, refreshToken, expiresAt };
}

export function homeDir(env = process.env) {
  return env.HOME || env.USERPROFILE || os.homedir();
}

function configRoot(env) {
  if (process.platform === 'win32') {
    return env.APPDATA || path.join(homeDir(env), 'AppData', 'Roaming');
  }
  return env.XDG_CONFIG_HOME || path.join(homeDir(env), '.config');
}

export function configDir(env = process.env) {
  return path.join(configRoot(env), FOLDER);
}

export function credentialsPath(env = process.env) {
  return path.join(configDir(env), 'credentials.json');
}

function credentialsPaths(env) {
  return [credentialsPath(env), path.join(configRoot(env), OLD_FOLDER, 'credentials.json')];
}

function fromEnv(env, suffix) {
  for (const prefix of ENV_PREFIXES) {
    const name = prefix + suffix;
    const value = String(env[name] ?? '').trim();
    if (value) return { name, value };
  }
  return null;
}

function httpsOnly() {
  return new ClayError('invalid-argument', 'The hyperclay URL must use https.', {
    hint: 'Use https://hyperclay.com, or http only for localhost.',
  });
}

function notAnAddress() {
  return new ClayError('invalid-argument', 'That is not a server address.', {
    hint: 'Give a name such as acme.com, or a whole address such as https://acme.com.',
  });
}

function isLoopbackHost(hostname) {
  const host = String(hostname ?? '').toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1' || host.endsWith('.localhost');
}

// The origin of an address a person typed or pasted: a bare name gets https, and a path or query is dropped.
function originOf(typed) {
  const text = String(typed).trim();
  let url;
  try {
    url = new URL(text.includes('://') ? text : `https://${text}`);
  } catch {
    throw notAnAddress();
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw httpsOnly();
  if (url.protocol === 'http:' && !isLoopbackHost(url.hostname)) throw httpsOnly();
  if (url.username || url.password) throw notAnAddress();
  return url.origin;
}

export function serverPath(env = process.env) {
  return path.join(configDir(env), 'server.json');
}

// The server `claycli server <address>` saved, or null. A file that cannot be read is an error: falling
// back to hyperclay.com would send the person's work to the wrong server.
export function savedServer(env = process.env) {
  const file = serverPath(env);
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw unreadableServer(file);
  }
  try {
    const { server } = JSON.parse(text);
    if (typeof server === 'string') return originOf(server);
  } catch {
    // Said below.
  }
  throw unreadableServer(file);
}

function unreadableServer(file) {
  return new ClayError('invalid-argument', `claycli could not read ${file}.`, {
    hint: 'Delete that file, then run `claycli server <address>` again.',
  });
}

export async function saveServer(base, env = process.env) {
  if (base === DEFAULT_BASE) await fs.rm(serverPath(env), { force: true });
  else await writePrivateJson(serverPath(env), { v: 1, server: base });
}

function envBase(env) {
  const variable = fromEnv(env, 'URL');
  return variable ? originOf(variable.value) : null;
}

export function baseUrl({ flag, env = process.env } = {}) {
  if (flag) return originOf(flag);
  return envBase(env) ?? savedServer(env) ?? DEFAULT_BASE;
}

function unreadable(file) {
  return new ClayError('key-missing', `claycli could not read ${file}.`, {
    hint: 'Fix or delete that file, then run `claycli login` again.',
  });
}

export async function readPrivateJson(file) {
  let text;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw unreadable(file);
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw unreadable(file);
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw unreadable(file);
  return data;
}

export async function writePrivateJson(file, data) {
  const dir = path.dirname(file);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  await fs.chmod(dir, 0o700);
  const temp = path.join(dir, `.credentials-${process.pid}-${randomBytes(6).toString('hex')}.json`);
  await fs.writeFile(temp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  await fs.chmod(temp, 0o600);
  await fs.rename(temp, file);
}

function checkedKey(key, source) {
  if (!isAgentKey(key)) {
    throw new ClayError('invalid-key', `${source} is not a valid agent key.`, {
      hint: 'Copy the key again from the dashboard; it is hcak_ followed by 64 lowercase letters and digits on one line.',
    });
  }
  return key;
}

// What this host is signed in with: an agent key (from CLAY_CLI_KEY or a saved entry) or a browser sign-in.
export async function readCredential(base, env = process.env) {
  // The key in the environment belongs to the server in the environment, or to hyperclay.com. It is never
  // sent to a saved server, which was chosen without it.
  if (base === (envBase(env) ?? DEFAULT_BASE)) {
    const variable = fromEnv(env, 'KEY');
    if (variable) return { kind: 'key', key: checkedKey(variable.value, variable.name) };
  }
  return readSavedCredential(base, env);
}

// What the saved files say this host is signed in with, ignoring CLAY_CLI_KEY.
export async function readSavedCredential(base, env = process.env) {
  for (const file of credentialsPaths(env)) {
    const entry = (await readPrivateJson(file))?.hosts?.[base];
    if (typeof entry?.key === 'string' && entry.key) return { kind: 'key', key: checkedKey(entry.key.trim(), 'The saved key') };
    const oauth = oauthEntry(entry);
    if (oauth) return oauth;
  }
  return null;
}

// Saves a refreshed browser sign-in only while the file still holds the sign-in it was refreshed
// from, so a sign-in or key that another claycli process saved meanwhile is not written over.
export async function saveRefreshed(base, entry, fromRefreshToken, env = process.env) {
  const file = credentialsPath(env);
  const existing = await readPrivateJson(file);
  if (existing?.hosts?.[base]?.refreshToken !== fromRefreshToken) return false;
  await writePrivateJson(file, { v: 1, hosts: { ...existing.hosts, [base]: entry } });
  return true;
}

export async function readKey(base, env = process.env) {
  const credential = await readCredential(base, env);
  return credential?.kind === 'key' ? credential.key : null;
}

export async function saveKey(base, key, env = process.env) {
  if (!isAgentKey(key)) {
    throw new ClayError('invalid-key', 'That is not an agent key. Copy it from the dashboard: it starts with hcak_.');
  }
  await saveCredential(base, { key }, env);
}

export async function saveCredential(base, entry, env = process.env) {
  const file = credentialsPath(env);
  const existing = await readPrivateJson(file);
  await writePrivateJson(file, { v: 1, hosts: { ...(existing?.hosts || {}), [base]: entry } });
}

// Sign-out clears the key from every file it can read before it reports one it could not.
export async function removeKey(base, env = process.env) {
  let removed = false;
  let failure = null;
  for (const file of credentialsPaths(env)) {
    try {
      const existing = await readPrivateJson(file);
      if (!existing?.hosts || !(base in existing.hosts)) continue;
      delete existing.hosts[base];
      await writePrivateJson(file, { v: 1, hosts: existing.hosts });
      removed = true;
    } catch (error) {
      failure ??= error;
    }
  }
  if (failure) throw failure;
  return removed;
}
