import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMidi, midiKey, describeMidiKey, mscForUs } from '../renderer/midi.js';

test('notes, note off and velocity 0', () => {
  assert.deepEqual(parseMidi([0x91, 60, 100]), { type: 'note', channel: 2, number: 60, value: 100 });
  assert.equal(parseMidi([0x91, 60, 0]).type, 'noteoff');
  assert.equal(parseMidi([0x81, 60, 64]).type, 'noteoff');
  assert.equal(midiKey(parseMidi([0x81, 60, 64])), 'note:2:60');
  assert.equal(midiKey(parseMidi([0x91, 60, 9])), 'note:2:60');
});

test('cc and program change', () => {
  assert.deepEqual(parseMidi([0xb0, 7, 90]), { type: 'cc', channel: 1, number: 7, value: 90 });
  assert.equal(midiKey(parseMidi([0xcf, 4])), 'pc:16:4');
  assert.equal(describeMidiKey('pc:16:4'), 'Program 5, ch 16');
  assert.equal(describeMidiKey('note:1:60'), 'Note C4 (60), ch 1');
  assert.equal(parseMidi([0xf8]), null); // clock
});

test('MIDI Show Control GO with cue and list', () => {
  const go = parseMidi([0xf0, 0x7f, 0x01, 0x02, 0x01, 0x01, 0x31, 0x32, 0x2e, 0x35, 0x00, 0x31, 0xf7]);
  assert.deepEqual(go, { type: 'msc', device: 1, format: 1, command: 'go', cue: '12.5', list: '1' });
  const bare = parseMidi([0xf0, 0x7f, 0x7f, 0x02, 0x01, 0x02, 0xf7]);
  assert.equal(bare.command, 'stop'); assert.equal(bare.cue, '');
  assert.ok(mscForUs(bare, 5));
  assert.ok(!mscForUs(go, 5));
  assert.ok(mscForUs(go, 0x7f));
  assert.equal(parseMidi([0xf0, 0x7e, 0x01, 0x06, 0x01, 0xf7]), null); // other sysex
});
