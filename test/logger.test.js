'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Logger, tidy } = require('../src/logger');

test('writes lines, hides the home folder, and keeps one older file when it gets big', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'log-'));
  const log = new Logger(path.join(dir, 'logs'), { maxBytes: 400 });
  log.info('app', 'started');
  log.error('dmx', `could not open ${os.homedir()}/x\nsecond line`);
  const t = log.tail(10);
  assert.equal(t.length, 2);
  assert.match(t[0], /INFO  app: started$/);
  assert.match(t[1], /ERROR dmx: could not open ~\/x ⏎ second line$/);
  for (let i = 0; i < 20; i++) log.warn('ui', `line ${i}`);
  assert.ok(fs.existsSync(path.join(dir, 'logs', 'stageq.old.log')));
  const last = log.tail(30);
  assert.match(last[last.length - 1], /line 19$/);
  assert.ok(last.length > 5);
});

test('long messages are cut', () => {
  assert.ok(tidy('x'.repeat(5000)).length <= 2001);
});
