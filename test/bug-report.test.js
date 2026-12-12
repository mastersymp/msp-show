'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { buildReport, isAllowedUrl, payload, sendReport, BUG_REPORT_TOKEN } = require('../src/bug-report');

test('report has the description, version, computer, contact and recent log', () => {
  const r = buildReport({ what: 'GO did nothing', contact: 'me@example.com', info: { version: '0.13.0', os: 'macOS', arch: 'x64', dmx: 'ultraDMX (connected)' }, logLines: ['a', 'b'] });
  assert.match(r, /^What happened:\nGO did nothing\n/);
  assert.match(r, /MSP StageQ 0\.13\.0/);
  assert.match(r, /Computer: macOS \(x64\)/);
  assert.match(r, /Reply to: me@example\.com/);
  assert.match(r, /Recent log \(last 2 lines\):\na\nb$/);
  assert.doesNotMatch(buildReport({ what: 'x', logLines: ['a'], includeLog: false }), /Recent log/);
});

test('a huge log is trimmed from the oldest end', () => {
  const log = Array.from({ length: 2000 }, (_, i) => `line ${i} ${'x'.repeat(60)}`);
  const r = buildReport({ what: 'crash', logLines: log });
  assert.ok(r.length <= 20000);
  assert.match(r, /line 1999/);
  assert.doesNotMatch(r, /line 0 /);
});

test('only an Apps Script web app address is accepted', () => {
  assert.ok(isAllowedUrl('https://script.google.com/macros/s/AKfycbx_abc-123/exec'));
  assert.ok(!isAllowedUrl('https://evil.example.com/macros/s/x/exec'));
  assert.ok(!isAllowedUrl('http://127.0.0.1:9999/x'));
  assert.ok(isAllowedUrl('http://127.0.0.1:9999/x', { allowLocal: true }));
});

test('sends the report and reads the answer', async () => {
  let got = null;
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (d) => { b += d; });
    req.on('end', () => { got = JSON.parse(b); res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(got.what === 'no' ? { ok: false, message: 'too many reports' } : { ok: true })); });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${srv.address().port}/exec`;
  const ok = await sendReport(fetch, url, payload({ report: 'R', what: 'hi', info: { version: '1' }, install: 'abc' }));
  assert.deepEqual(ok, { ok: true });
  assert.equal(got.token, BUG_REPORT_TOKEN);
  assert.equal(got.install, 'abc');
  const no = await sendReport(fetch, url, payload({ report: 'R', what: 'no' }));
  assert.deepEqual(no, { ok: false, error: 'too many reports' });
  srv.close();
  const down = await sendReport(fetch, url, payload({ report: 'R' }), { timeoutMs: 2000 });
  assert.equal(down.ok, false);
});
