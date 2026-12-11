import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { importOfl, importQxf, importFixtureFile } from '../renderer/fixture-import.js';

const read = (f) => fs.readFileSync(new URL(`./fixtures/${f}`, import.meta.url), 'utf8');

test('imports an Open Fixture Library file with roles and value ranges', () => {
  const f = importOfl(read('ofl-slimpar-pro-rgba.json'), 'Chauvet DJ');
  assert.equal(f.m, 'Chauvet DJ');
  assert.ok(f.k.startsWith('user/'));
  assert.ok(f.cat.includes('Imported'));
  const all = f.modes.flatMap((m) => m.c);
  for (const n of ['Red', 'Green', 'Blue', 'Amber']) assert.ok(all.includes(n), n);
  const withRanges = f.modes.find((m) => m.r);
  assert.ok(withRanges && f.rt.length);
  assert.throws(() => importOfl('{"name":"x"}'), /Open Fixture Library/);
});

test('imports a QLC+ .qxf file', (t) => {
  let DOMParser;
  try { ({ DOMParser } = createRequire(import.meta.url)('@xmldom/xmldom')); } catch { t.skip('no XML parser in node'); return; }
  const f = importQxf(read('czgor-par.qxf'), new DOMParser());
  assert.equal(f.m, 'Czgor'); assert.equal(f.n, '36W RGB Par');
  assert.deepEqual(f.modes[0].c, ['Dimmer', 'Red', 'Green', 'Blue', 'Strobe', 'Mode', 'Speed']);
  assert.deepEqual(f.rt[f.modes[0].r[4]], [[0, 7, 'No flash'], [8, 255, 'Strobe slow to fast']]);
  assert.equal(f.rt[f.modes[0].r[5]].length, 6);
  assert.equal(importFixtureFile('x.qxf', read('czgor-par.qxf'), new DOMParser()).n, '36W RGB Par');
});
