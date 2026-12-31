import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { test } from 'node:test';
import { isDocumentName, isPageName } from '../src/page-name.js';
import { isPage } from '../src/publish.js';

const names = JSON.parse(await fs.readFile(new URL('./fixtures/page-names.json', import.meta.url), 'utf8'));

test('every name of a page is one, with each ending', () => {
  for (const name of Object.keys(names.pages)) assert.equal(isPageName(name), true, name);
  for (const name of names.notPages) assert.equal(isPageName(name), false, name);
  assert.equal(isDocumentName('/Users/sam/notes.hyperclay'), true);
  assert.equal(isDocumentName('/Users/sam/old.htm'), true);
  assert.equal(isDocumentName('/Users/sam/.hyperclay'), false);
});

test('a publish sends a .hyperclay file as a page, and one with capital letters as a plain file', () => {
  assert.equal(isPage('site/notes.hyperclay'), true);
  assert.equal(isPage('site/NOTES.HTML'), false);
});

test('the endings are spelled out in one file only', async () => {
  const src = new URL('../src/', import.meta.url);
  const found = [];
  for (const file of await fs.readdir(src, { recursive: true })) {
    if (file.endsWith('.js') && /html\??\|(?:htmlclay|hyperclay)|htmlclay\|html|'\.htmlclay'/.test(await fs.readFile(new URL(file, src), 'utf8'))) found.push(file);
  }
  assert.deepEqual(found, ['page-name.js']);
});
