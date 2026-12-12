'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'); const os = require('os'); const path = require('path');
const { pickAsset, currentBundle, looksLikeDmg, isNewer } = require('../src/updater');

const D = 'https://github.com/mastersymp/msp-stage-q/releases/download/v0.12.0/';
const rel = { tag_name: 'v0.12.0', assets: [
  { name: 'MSP-StageQ-0.12.0-mac-arm64.dmg', browser_download_url: D + 'MSP-StageQ-0.12.0-mac-arm64.dmg', size: 10 },
  { name: 'MSP-StageQ-0.12.0-mac-x64.dmg', browser_download_url: D + 'MSP-StageQ-0.12.0-mac-x64.dmg', size: 11 },
  { name: 'MSP-StageQ-Setup-0.12.0.exe', browser_download_url: D + 'MSP-StageQ-Setup-0.12.0.exe', size: 12 },
] };

test('picks the installer for this computer', () => {
  assert.equal(pickAsset(rel, 'darwin', 'arm64').name, 'MSP-StageQ-0.12.0-mac-arm64.dmg');
  assert.equal(pickAsset(rel, 'darwin', 'x64').name, 'MSP-StageQ-0.12.0-mac-x64.dmg');
  assert.equal(pickAsset(rel, 'win32', 'x64').name, 'MSP-StageQ-Setup-0.12.0.exe');
  assert.equal(pickAsset(rel, 'linux', 'x64'), null);
});

test('only downloads from this repo', () => {
  const bad = { assets: [{ name: 'MSP-StageQ-0.12.0-mac-x64.dmg', browser_download_url: 'https://evil.example/x.dmg', size: 1 }] };
  assert.equal(pickAsset(bad, 'darwin', 'x64'), null);
});

test('finds the running .app', () => {
  assert.equal(currentBundle('/Applications/MSP StageQ.app/Contents/MacOS/MSP StageQ'), '/Applications/MSP StageQ.app');
  assert.equal(currentBundle('/usr/bin/electron'), null);
});

test('spots a cut-off .dmg', () => {
  const f = path.join(os.tmpdir(), `t-${Date.now()}.dmg`);
  const b = Buffer.alloc(4096); b.write('koly', 4096 - 512, 'latin1'); fs.writeFileSync(f, b);
  assert.equal(looksLikeDmg(f), true);
  fs.writeFileSync(f, b.subarray(0, 3000));
  assert.equal(looksLikeDmg(f), false);
  fs.unlinkSync(f);
});

test('version compare', () => {
  assert.ok(isNewer('v0.12.0', '0.11.1'));
  assert.ok(!isNewer('v0.11.1', '0.11.1'));
  assert.ok(isNewer('v1.0.0', '0.99.9'));
});
