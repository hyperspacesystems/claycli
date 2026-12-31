import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { ClayError } from './errors.js';
import { isPageName } from './page-name.js';

export const MAX_FILES = 2000;
export const MAX_FOLDER_DEPTH = 5;
// How many remote-only files one publish moves to the Trash: 25 unless the person asks for more,
// never more than the server's hourly 100 per key.
export const PRUNE_MAX = 25;
export const PRUNE_LIMIT = 100;
const TOOLING = new Set(['node_modules', 'bower_components', 'CVS']);
const KEY = /hc(?:ak|at|rt)_[0-9a-f]{64}/;
const FOLDER = /^[a-z0-9_-]+$/;
const HTML_LIKE = /\.(htm|shtml|xht|xhtml)$/i;
const HTML_ROOT = /<html[\s>]/i;
const NOT_WHOLE = 'A page must be a whole HTML document with an <html> element.';
const STORE = 'site.json';
const REDIRECTS = '_redirects';

export const etagOf = (bytes) => createHash('sha256').update(bytes).digest('hex').slice(0, 16);
// hyperclay.com takes a page's ending in small letters only, and keeps NOTES.HTML as a plain file.
export const isPage = (filePath) => /\.[a-z]+$/.test(filePath) && isPageName(filePath);

// Every regular file under `root`, by its path relative to `root` with "/" separators. Hidden
// entries, symlinks, tooling folders and anything that is not a regular file are skipped and named.
export async function walkFolder(root) {
  const top = await fs.stat(root).catch(() => null);
  if (!top || !top.isDirectory()) throw new ClayError('not-found', 'That local folder does not exist.');
  const files = [];
  const skipped = [];
  async function visit(dir, rel) {
    const entries = (await fs.readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const relPath = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.name.startsWith('.')) { skipped.push({ path: relPath, reason: 'hidden' }); continue; }
      if (entry.isSymbolicLink()) { skipped.push({ path: relPath, reason: 'symlink' }); continue; }
      if (entry.isDirectory()) {
        if (TOOLING.has(entry.name)) { skipped.push({ path: relPath, reason: 'tooling' }); continue; }
        await visit(path.join(dir, entry.name), relPath);
        continue;
      }
      if (!entry.isFile()) { skipped.push({ path: relPath, reason: 'not-a-file' }); continue; }
      files.push({ local: path.join(dir, entry.name), path: relPath });
      if (files.length > MAX_FILES) {
        throw new ClayError('too-many-files', `This folder has more than ${MAX_FILES} files.`, {
          hint: 'Publish a smaller folder, or split it into several sites.',
        });
      }
    }
  }
  await visit(root, '');
  if (!files.some((file) => file.path === 'index.html')) {
    throw new ClayError('no-index', 'A site folder needs an index.html at its top level.');
  }
  return { files, skipped };
}

// Why the server would refuse this path, or null.
function refusalFor(to, relPath) {
  const segments = `${to}/${relPath}`.split('/');
  const name = segments[segments.length - 1];
  const folders = segments.slice(0, -1);
  if (folders.length > MAX_FOLDER_DEPTH) return 'too-deep';
  if (folders.some((folder) => !FOLDER.test(folder))) return 'folder-name';
  if (isPage(name) && !/^[a-z0-9_-]+\.[a-z]+$/.test(name)) return 'page-name';
  if (HTML_LIKE.test(name)) return 'html-like-name';
  return null;
}

// Reads each file once: its etag, and a refusal of the whole publish if any file holds an agent
// key. The bytes are not kept; C4.3 reads them again and checks the etag just before sending.
export async function readLocal(files, to) {
  const local = [];
  const refused = [];
  for (const file of files) {
    const reason = refusalFor(to, file.path);
    if (reason) { refused.push({ path: file.path, reason }); continue; }
    const bytes = await fs.readFile(file.local);
    if (KEY.test(bytes.toString('latin1'))) {
      throw new ClayError('secret-in-content', `${file.path} contains an agent key. Remove it, then publish again.`);
    }
    if (isPage(file.path) && !HTML_ROOT.test(bytes.toString('utf8'))) {
      refused.push({ path: file.path, reason: 'not-whole-html', message: NOT_WHOLE });
      continue;
    }
    local.push({ ...file, etag: etagOf(bytes), size: bytes.length, kind: isPage(file.path) ? 'document' : 'file' });
  }
  return { local, refused };
}

// The publish plan against the remote listing of `to`. Pages are always sent as conditional
// replacements, because the server stores formatted HTML and answers changed: false when nothing
// changed. Other files are compared by etag. Remote-only files are reported here; only a prune
// (planPrune) moves any of them to the Trash.
export function planPublish({ local, remote, to }) {
  const prefix = `${to}/`;
  const remoteFiles = new Map(remote
    .filter((entry) => entry.path.startsWith(prefix) && entry.kind !== 'folder')
    .map((entry) => [entry.path.slice(prefix.length), entry]));
  const steps = [];
  const refused = [];
  for (const file of local) {
    const there = remoteFiles.get(file.path);
    if (!there) { steps.push({ ...file, action: 'create' }); continue; }
    if (there.kind !== file.kind) { refused.push({ path: file.path, reason: 'path-conflict' }); continue; }
    if (file.kind === 'file' && there.etag === file.etag) { steps.push({ ...file, action: 'unchanged' }); continue; }
    steps.push({ ...file, action: 'replace', remoteEtag: there.etag });
  }
  if (!local.some((file) => file.path === STORE) && !remoteFiles.has(STORE)) {
    const bytes = Buffer.from('{}\n');
    steps.push({ path: STORE, local: null, bytes, etag: etagOf(bytes), size: bytes.length, kind: 'file', action: 'create' });
  }
  // The site's own site.json is what makes the folder a site, so a publish keeps it whether or not
  // the local folder has one, and it is never reported as left alone.
  const localPaths = new Set(local.map((file) => file.path));
  const remoteOnly = [...remoteFiles.keys()].filter((relPath) => relPath !== STORE && !localPaths.has(relPath)).sort();
  const order = (step) => (step.path === STORE ? 2 : step.kind === 'document' ? 1 : 0);
  steps.sort((a, b) => order(a) - order(b) || a.path.localeCompare(b.path));
  return { steps, refused, remoteOnly };
}

// The remote-only files a prune moves to the Trash, each with the etag the listing gave. Never
// site.json, never anything inside a nested site folder (one with its own site.json, here or on
// hyperclay.com), and never anything at or under a path this publish skipped or refused, such as a
// symlinked folder whose files are still served. A file with no etag cannot be judged, so it stays.
// A file the listing marks managed (a collection record) was never published, so it stays, and so
// does one whose name matches a local file but for case, which a page may still link to. The site's
// _redirects stays too: it may have been written in the dashboard, and without it every old address
// it sends on would answer 404.
export function planPrune({ local, remote, to, skipped = [], refused = [] }) {
  const prefix = `${to}/`;
  const under = (relPath, base) => relPath === base || relPath.startsWith(`${base}/`);
  const nestedSites = new Set();
  for (const entry of remote) {
    if (!entry.path.startsWith(prefix)) continue;
    const relPath = entry.path.slice(prefix.length);
    if (entry.kind === 'folder' && entry.site === true) nestedSites.add(relPath);
    if (entry.kind !== 'folder' && relPath.endsWith(`/${STORE}`)) nestedSites.add(relPath.slice(0, -STORE.length - 1));
  }
  for (const file of local) if (file.path.endsWith(`/${STORE}`)) nestedSites.add(file.path.slice(0, -STORE.length - 1));
  const held = [...skipped, ...refused].map((entry) => entry.path);
  const localPaths = new Set(local.map((file) => file.path.toLowerCase()));
  return remote
    .filter((entry) => entry.path.startsWith(prefix) && entry.kind !== 'folder' && entry.managed !== true
      && typeof entry.etag === 'string' && entry.etag)
    .map((entry) => ({ path: entry.path.slice(prefix.length), etag: entry.etag, kind: entry.kind }))
    .filter((entry) => entry.path !== STORE && entry.path !== REDIRECTS && !localPaths.has(entry.path.toLowerCase())
      && ![...nestedSites].some((site) => under(entry.path, site))
      && !held.some((base) => under(entry.path, base)))
    .sort((a, b) => a.path.localeCompare(b.path));
}

const MAX_RETRIES = 3;
const sleep = (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));

// `longest` is the longest wait worth sitting through: the hourly Trash window can answer an hour,
// and waiting a minute three times for each file would only hang the publish.
async function withRetries(send, wait, { longest = Infinity } = {}) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await send();
    } catch (error) {
      const seconds = error?.details?.retryAfter;
      if (!error?.retryable || attempt >= MAX_RETRIES || (Number.isFinite(seconds) && seconds > longest)) throw error;
      await wait(Math.min(Number.isFinite(seconds) ? seconds : 5, 60));
    }
  }
}

// site.json lands last, so until then the server reads this folder as part of whatever site is
// above it. The first publish of a site therefore says private itself, or its pages would match
// that outer site and open to everyone.
export const visibilityFor = (plan, asked) =>
  asked ?? (plan.steps.some((step) => step.path === STORE && step.action === 'create') ? 'private' : undefined);

// `remote` is { putFile(path, bytes, { create, etag }), listAllFiles(path), claimSubdomain(sitePath, name),
// trashFile(path, etag) }. File bytes never appear in the answer: only paths, counts and codes.
// `prune` is { files, max } from planPrune, or null to leave remote-only files alone. `visibility`
// goes with new pages only; the server never changes who can open a page it already has, so
// `privatePages` names every page of this publish that only its owner can open. A page asked to be
// public that the server is still checking opens to everyone on its own, so it is not one of them.
export async function runPublish({ plan, to, remote, subdomain = null, refused = [], prune = null, visibility: asked, wait = sleep }) {
  const visibility = visibilityFor(plan, asked);
  const result = { created: [], replaced: [], unchanged: [], failed: [], pending: [], privatePages: [], subdomain: null };
  for (const step of plan.steps) {
    if (step.action === 'unchanged') { result.unchanged.push(step.path); continue; }
    const bytes = step.bytes ?? await fs.readFile(step.local).catch(() => null);
    if (!bytes || etagOf(bytes) !== step.etag) {
      result.failed.push({ path: step.path, code: 'changed-locally', message: 'The file changed on this computer while publishing. Publish again.' });
      continue;
    }
    try {
      const answer = await withRetries(() => remote.putFile(`${to}/${step.path}`, bytes, {
        create: step.action === 'create', etag: step.remoteEtag,
        ...(visibility && step.action === 'create' && step.kind === 'document' ? { visibility } : {}),
      }), wait);
      if (answer?.visibility === 'private' && !answer.checking) result.privatePages.push(step.path);
      if (step.action === 'create') result.created.push(step.path);
      else if (answer?.changed === false) result.unchanged.push(step.path);
      else result.replaced.push(step.path);
    } catch (error) {
      if (error?.code === 'outcome-unknown') result.pending.push(step);
      else result.failed.push({ path: step.path, code: error?.code ?? 'error', message: error?.message ?? String(error) });
    }
  }
  // Only a file proves it landed: its etag is in the listing. A page whose answer was lost stays
  // pending, since a later publish replaces it conditionally and the server answers changed: false
  // when the content is the same.
  if (result.pending.length) {
    const listed = new Map((await remote.listAllFiles(to)).map((entry) => [entry.path, entry]));
    const still = [];
    for (const step of result.pending) {
      const there = listed.get(`${to}/${step.path}`);
      const landed = step.kind === 'file' && there?.kind === 'file' && there.etag === step.etag;
      if (landed) (step.action === 'create' ? result.created : result.replaced).push(step.path);
      else still.push(step.path);
    }
    result.pending = still;
  } else {
    result.pending = [];
  }
  // Pruning runs last, after site.json, and only when every file landed: a site whose new pages did
  // not all arrive keeps its old ones. Over the cap nothing moves, so a wrong target folder or a
  // half-empty local copy cannot clear a site.
  if (prune) {
    const count = prune.files.length;
    result.trashed = [];
    result.trashFailed = [];
    if (count > prune.max) {
      result.prune = { refused: 'too-many', count, max: prune.max };
    } else if (result.failed.length || result.pending.length || refused.length) {
      result.prune = { refused: 'upload-incomplete', count, max: prune.max };
    } else {
      result.prune = { count, max: prune.max };
      for (const file of prune.files) {
        try {
          await withRetries(() => remote.trashFile(`${to}/${file.path}`, file.etag), wait, { longest: 60 });
          result.trashed.push(file.path);
        } catch (error) {
          result.trashFailed.push({ path: file.path, code: error?.code ?? 'error', message: error?.message ?? String(error) });
        }
      }
    }
  }
  if (subdomain) {
    if (result.failed.length || result.pending.length || refused.length) {
      result.subdomain = { claimed: false, reason: 'Some files were refused or did not land, so the address was not claimed. Fix them and publish again.' };
    } else {
      try {
        const claimed = await withRetries(() => remote.claimSubdomain(to, subdomain), wait);
        result.subdomain = { claimed: true, subdomain: claimed.subdomain, url: claimed.url, changed: claimed.changed, warnings: claimed.warnings ?? [] };
      } catch (error) {
        result.subdomain = { claimed: false, code: error?.code ?? 'error', message: error?.message ?? String(error) };
      }
    }
  }
  return result;
}
