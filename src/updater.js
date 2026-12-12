// In-app updates. The app downloads the new installer itself, so macOS doesn't
// quarantine it (no Terminal / "Open Anyway" step), then swaps itself for the new
// version and restarts. Windows: runs the new installer. Manual download still works.
'use strict';

const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFile, spawn } = require('child_process');

const REPO = 'mastersymp/msp-stage-q';
const API = `https://api.github.com/repos/${REPO}/releases/latest`;

// Which file in the release is for this computer.
function pickAsset(release, platform = process.platform, arch = process.arch) {
  const assets = (release && release.assets) || [];
  const ok = (a) => typeof a.browser_download_url === 'string' && a.browser_download_url.startsWith(`https://github.com/${REPO}/releases/download/`);
  let re;
  if (platform === 'darwin') re = arch === 'arm64' ? /-mac-arm64\.dmg$/ : /-mac-x64\.dmg$/;
  else if (platform === 'win32') re = /Setup-[\d.]+\.exe$/;
  else return null;
  const a = assets.find((x) => re.test(x.name) && ok(x));
  return a ? { name: a.name, url: a.browser_download_url, size: a.size } : null;
}

const run = (cmd, args) => new Promise((resolve, reject) => execFile(cmd, args, { timeout: 120000 }, (err, out, errOut) => (err ? reject(new Error((errOut || err.message || '').trim())) : resolve(out))));

// A .dmg ends with a 512-byte "koly" trailer; a cut-off download won't have it.
function looksLikeDmg(file) {
  const st = fs.statSync(file);
  if (st.size < 1024) return false;
  const fd = fs.openSync(file, 'r');
  try { const b = Buffer.alloc(4); fs.readSync(fd, b, 0, 4, st.size - 512); return b.toString('latin1') === 'koly'; } finally { fs.closeSync(fd); }
}

async function download(net, url, file, expected, onProgress) {
  const r = await net.fetch(url, { headers: { 'User-Agent': 'MSP-StageQ' } });
  if (!r.ok || !r.body) throw new Error(`Download failed (${r.status})`);
  const total = Number(r.headers.get('content-length')) || expected || 0;
  const out = fs.createWriteStream(file);
  let got = 0, last = 0;
  const reader = r.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      got += value.length;
      if (!out.write(Buffer.from(value))) await new Promise((res) => out.once('drain', res));
      const now = Date.now();
      if (now - last > 150) { last = now; onProgress && onProgress(got, total); }
    }
  } finally { await new Promise((res) => out.end(res)); }
  onProgress && onProgress(got, total);
  if (expected && got !== expected) throw new Error('The download was incomplete. Please try again.');
}

// The running app's .app bundle (macOS), or null when not running from one.
function currentBundle(exePath) {
  const p = path.resolve(exePath, '..', '..', '..');
  return p.endsWith('.app') ? p : null;
}

const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

async function prepareMac(dmg, bundle) {
  if (!looksLikeDmg(dmg)) throw new Error('The downloaded file is damaged. Please try again.');
  const dir = path.dirname(bundle);
  try { fs.accessSync(dir, fs.constants.W_OK); } catch { throw new Error(`StageQ can't replace itself in ${dir} (no permission). Use the download page instead.`); }
  const mnt = fs.mkdtempSync(path.join(os.tmpdir(), 'msp-stageq-mnt-'));
  await run('hdiutil', ['attach', '-nobrowse', '-readonly', '-noautoopen', '-mountpoint', mnt, dmg]);
  const staged = path.join(dir, `.${path.basename(bundle, '.app')} update.app`);
  try {
    const appName = fs.readdirSync(mnt).find((n) => n.endsWith('.app'));
    if (!appName) throw new Error('No app found in the download.');
    fs.rmSync(staged, { recursive: true, force: true });
    await run('ditto', [path.join(mnt, appName), staged]);
  } finally {
    try { await run('hdiutil', ['detach', mnt, '-force']); } catch { /* */ }
  }
  // Swap the apps once this one has quit, then open the new one.
  const script = path.join(os.tmpdir(), `msp-stageq-update-${Date.now()}.sh`);
  fs.writeFileSync(script, [
    '#!/bin/bash',
    `while kill -0 ${process.pid} 2>/dev/null; do sleep 0.3; done`,
    `rm -rf ${q(bundle)} && mv ${q(staged)} ${q(bundle)}`,
    `xattr -dr com.apple.quarantine ${q(bundle)} 2>/dev/null`,
    `open ${q(bundle)}`,
    `rm -f ${q(script)} ${q(dmg)}`,
  ].join('\n'), { mode: 0o755 });
  return () => spawn('/bin/bash', [script], { detached: true, stdio: 'ignore' }).unref();
}

function prepareWin(exe) {
  return () => spawn(exe, [], { detached: true, stdio: 'ignore' }).unref();
}

// Check, download and get ready to install. Returns a function that starts the
// install (call it just before quitting), or throws with a message for the person.
async function prepareUpdate({ net, currentVersion, exePath, isPackaged, onProgress, isNewer }) {
  if (!isPackaged) throw new Error('Updates install only in the installed app.');
  const r = await net.fetch(API, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'MSP-StageQ' } });
  if (!r.ok) throw new Error(`GitHub said ${r.status}`);
  const rel = await r.json();
  if (!isNewer(rel.tag_name, currentVersion)) throw new Error("You're already on the latest version.");
  const asset = pickAsset(rel);
  if (!asset) throw new Error('This version has no installer for this computer yet.');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'msp-stageq-update-'));
  const file = path.join(dir, asset.name);
  onProgress && onProgress({ phase: 'download', version: rel.tag_name, received: 0, total: asset.size });
  await download(net, asset.url, file, asset.size, (received, total) => onProgress && onProgress({ phase: 'download', version: rel.tag_name, received, total }));
  onProgress && onProgress({ phase: 'install', version: rel.tag_name });
  if (process.platform === 'darwin') {
    const bundle = currentBundle(exePath);
    if (!bundle) throw new Error("Couldn't find the installed app to update.");
    return { version: rel.tag_name, start: await prepareMac(file, bundle) };
  }
  if (process.platform === 'win32') return { version: rel.tag_name, start: prepareWin(file) };
  throw new Error('In-app updates are for Mac and Windows.');
}

function isNewer(tag, cur) {
  const a = String(tag || '').replace(/^v/, '').split('.').map(Number), b = String(cur || '').replace(/^v/, '').split('.').map(Number);
  for (let i = 0; i < 3; i++) { if ((a[i] || 0) > (b[i] || 0)) return true; if ((a[i] || 0) < (b[i] || 0)) return false; }
  return false;
}

module.exports = { pickAsset, currentBundle, looksLikeDmg, prepareUpdate, isNewer };
