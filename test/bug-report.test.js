'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { BUG_EMAIL, buildReport, mailtoUrl } = require('../src/bug-report');

test('report has the description, version, computer and recent log', () => {
  const r = buildReport({ what: 'GO did nothing', info: { version: '0.12.1', os: 'macOS 15.1', arch: 'x64', dmx: 'DMXking ultraDMX MAX (connected)' }, logLines: ['a', 'b'] });
  assert.match(r, /^What happened:\nGO did nothing\n/);
  assert.match(r, /MSP StageQ 0\.12\.1/);
  assert.match(r, /Computer: macOS 15\.1 \(x64\)/);
  assert.match(r, /Recent log \(last 2 lines\):\na\nb$/);
  assert.doesNotMatch(buildReport({ what: 'x', logLines: ['a'], includeLog: false }), /Recent log/);
});

test('email link goes to the bug address and trims the log to fit', () => {
  const short = mailtoUrl(buildReport({ what: 'hi', logLines: ['one'] }));
  assert.ok(short.url.startsWith(`mailto:${BUG_EMAIL}?subject=`));
  assert.equal(short.trimmed, false);
  const log = Array.from({ length: 300 }, (_, i) => `2026-12-12T10:00:00Z INFO  dmx: line ${i} ${'x'.repeat(40)}`);
  const long = mailtoUrl(buildReport({ what: 'crash', logLines: log }), { maxLength: 1900 });
  assert.ok(long.url.length <= 1900, String(long.url.length));
  assert.equal(long.trimmed, true);
  const body = decodeURIComponent(long.url.split('&body=')[1]);
  assert.match(body, /crash/);
  assert.match(body, /line 299/); // newest lines kept
  assert.match(body, /clipboard/);
});
