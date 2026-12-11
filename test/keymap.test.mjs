import test from 'node:test';
import assert from 'node:assert/strict';
import { comboFromEvent, findAction, defaultKeymap, mergeKeymap, formatCombo } from '../renderer/keymap.js';

test('combos from key events', () => {
  assert.equal(comboFromEvent({ code: 'Space' }), 'Space');
  assert.equal(comboFromEvent({ code: 'KeyZ', metaKey: true, shiftKey: true }), 'Mod+Shift+KeyZ');
  assert.equal(comboFromEvent({ code: 'KeyZ', ctrlKey: true }), 'Mod+KeyZ');
  assert.equal(comboFromEvent({ code: 'ShiftLeft', shiftKey: true }), null);
});

test('default map resolves actions and has no duplicate keys', () => {
  const km = defaultKeymap();
  assert.equal(findAction(km, 'Space'), 'go');
  assert.equal(findAction(km, 'Escape'), 'panic');
  assert.equal(findAction(km, 'Mod+Shift+KeyZ'), 'redo');
  const all = Object.values(km).flat();
  assert.equal(new Set(all).size, all.length);
});

test('saved maps merge over defaults', () => {
  const km = mergeKeymap({ go: ['Enter'], bogus: ['KeyQ'] });
  assert.deepEqual(km.go, ['Enter']);
  assert.equal(km.bogus, undefined);
  assert.deepEqual(km.panic, ['Escape']);
});

test('formatting', () => {
  assert.equal(formatCombo('Mod+Shift+KeyZ', true), '⌘⇧Z');
  assert.equal(formatCombo('Mod+Shift+KeyZ', false), 'Ctrl+Shift+Z');
  assert.equal(formatCombo('Period'), '.');
});
