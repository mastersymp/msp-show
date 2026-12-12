'use strict';
const { app, BrowserWindow, ipcMain, dialog, Menu, session, shell, net, powerSaveBlocker, clipboard } = require('electron');
const path = require('path');
const fs = require('fs/promises');
const { DmxOutputManager } = require('./src/dmx-output');
const updater = require('./src/updater');
const peakCache = require('./src/peak-cache');
const { Logger } = require('./src/logger');
const bugReport = require('./src/bug-report');
const os = require('os');

// Log file on this computer only (see src/logger.js). Made on first use, after userData is set.
let logger = null;
const log = (level, area, msg) => { if (!logger) logger = new Logger(path.join(app.getPath('userData'), 'logs')); return logger.write(level, area, msg); };
process.on('uncaughtException', (err) => { log('error', 'crash', (err && err.stack) || err); console.error(err); });
process.on('unhandledRejection', (err) => { log('error', 'main', `unhandled: ${(err && err.stack) || err}`); });
function osName() {
  const r = os.release();
  if (process.platform === 'darwin') return `macOS (Darwin ${r})`;
  if (process.platform === 'win32') return `Windows ${r}`;
  return `${process.platform} ${r}`;
}
function dmxLogLine(st) {
  if (!st || !st.type || st.type === 'none') return 'off';
  const name = st.deviceName || (st.config && (st.config.serialPath || st.config.host)) || st.type;
  return st.connected ? `${name} connected` : `${name} not connected${st.error ? ` (${st.error})` : ''}`;
}

const dmx = new DmxOutputManager();
let win = null;

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    backgroundColor: '#0e0e0b',
    title: 'MSP StageQ',
    icon: path.join(__dirname, 'renderer', 'brand', 'icon-256.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // A show must keep running (audio + DMX) when the window is in the background.
      backgroundThrottling: false,
      additionalArguments: [`--msp-version=${app.getVersion()}`],
    },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.webContents.on('render-process-gone', (_e, d) => log('error', 'crash', `window stopped: ${d.reason} (exit ${d.exitCode})`));
  win.on('unresponsive', () => log('warn', 'app', 'window not responding'));
  win.on('responsive', () => log('info', 'app', 'window responding again'));
  win.webContents.on('console-message', (e) => { if (e && e.level === 'error') log('error', 'window', e.message); });
  win.on('close', (e) => {
    // Let the renderer warn about unsaved changes.
    if (win && !win.__forceClose) {
      e.preventDefault();
      win.webContents.send('menu', 'request-close');
    }
  });
}

function sendMenu(cmd) { if (win) win.webContents.send('menu', cmd); }

function buildMenu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac ? [{
      label: app.name,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { label: 'Settings…', accelerator: 'CmdOrCtrl+,', registerAccelerator: false, click: () => sendMenu('settings') },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'New Show', accelerator: 'CmdOrCtrl+N', click: () => sendMenu('new') },
        { label: 'Open Show…', accelerator: 'CmdOrCtrl+O', click: () => sendMenu('open') },
        { type: 'separator' },
        { label: 'Save', accelerator: 'CmdOrCtrl+S', click: () => sendMenu('save') },
        { label: 'Save As…', accelerator: 'CmdOrCtrl+Shift+S', click: () => sendMenu('save-as') },
        { type: 'separator' },
        { label: 'Add Audio Cues…', accelerator: 'CmdOrCtrl+Shift+A', click: () => sendMenu('add-audio') },
        { type: 'separator' },
        { label: 'Restore from Backup…', click: () => sendMenu('restore-backup') },
        { label: 'Show Backups Folder', click: () => shell.openPath(backupDir()) },
        ...(isMac ? [] : [{ type: 'separator' }, { label: 'Settings…', accelerator: 'CmdOrCtrl+,', registerAccelerator: false, click: () => sendMenu('settings') }, { type: 'separator' }, { role: 'quit' }]),
      ],
    },
    { role: 'editMenu' },
    {
      label: 'Show',
      submenu: [
        { label: 'Panic (stop everything)', accelerator: 'Escape', registerAccelerator: false, click: () => sendMenu('panic') },
        { label: 'Blackout toggle', accelerator: 'CmdOrCtrl+B', click: () => sendMenu('blackout') },
        { label: 'House lights toggle', click: () => sendMenu('house') },
      ],
    },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [
        { label: 'How to Use MSP StageQ', accelerator: 'F1', registerAccelerator: false, click: () => sendMenu('help') },
        { label: 'Keyboard Shortcuts', click: () => sendMenu('shortcuts') },
        { type: 'separator' },
        { label: 'Check for Updates…', click: () => sendMenu('check-updates') },
        { label: 'MSP StageQ on GitHub', click: () => shell.openExternal('https://github.com/mastersymp/msp-stage-q') },
        { label: 'Report a Bug…', click: () => sendMenu('report-bug') },
        { label: 'Show Log File', click: () => { if (!logger) log('info', 'app', 'log opened'); shell.showItemInFolder(logger.file); } },
        { label: 'Support StageQ…', click: () => sendMenu('support') },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---------- IPC ----------

ipcMain.handle('dialog:open-audio', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Add audio files',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Audio', extensions: ['wav', 'aif', 'aiff', 'mp3', 'm4a', 'aac', 'flac', 'ogg', 'caf'] }],
  });
  return r.canceled ? [] : r.filePaths;
});

ipcMain.handle('file:read', async (_e, filePath) => {
  const buf = await fs.readFile(filePath);
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
});

// Waveform cache (see src/peak-cache.js).
const peakDir = () => path.join(app.getPath('userData'), 'waveforms');
ipcMain.handle('peaks:load', (_e, p) => peakCache.load(peakDir(), p));
ipcMain.handle('peaks:save', (_e, p, peaks) => peakCache.save(peakDir(), p, peaks).catch(() => false));

ipcMain.handle('file:exists', async (_e, filePath) => {
  try { await fs.access(filePath); return true; } catch { return false; }
});

ipcMain.handle('show:open', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Open show',
    properties: ['openFile'],
    filters: [{ name: 'MSP StageQ show', extensions: ['stageq', 'mspshow', 'json'] }],
  });
  if (r.canceled || !r.filePaths[0]) return null;
  const text = await fs.readFile(r.filePaths[0], 'utf8');
  return { path: r.filePaths[0], data: JSON.parse(text) };
});

ipcMain.handle('show:save', async (_e, { filePath, data, saveAs }) => {
  let target = filePath;
  if (!target || saveAs) {
    const r = await dialog.showSaveDialog(win, {
      title: 'Save show',
      defaultPath: target || 'Untitled.stageq',
      filters: [{ name: 'MSP StageQ show', extensions: ['stageq'] }],
    });
    if (r.canceled || !r.filePath) return null;
    target = r.filePath;
  }
  // Write to a temp file then rename, so a crash mid-save never leaves a half-written show.
  const tmp = `${target}.saving`;
  await fs.writeFile(tmp, JSON.stringify(data, null, 2), 'utf8');
  await fs.rename(tmp, target);
  app.addRecentDocument(target);
  return target;
});

ipcMain.handle('show:confirm-discard', async () => {
  const r = await dialog.showMessageBox(win, {
    type: 'warning',
    buttons: ['Save', "Don't Save", 'Cancel'],
    defaultId: 0,
    cancelId: 2,
    message: 'Save changes to this show?',
  });
  return ['save', 'discard', 'cancel'][r.response];
});

ipcMain.on('app:force-close', () => {
  if (win) { win.__forceClose = true; win.close(); }
});

ipcMain.handle('dmx:list-ports', () => DmxOutputManager.listSerialPorts());
// While DMX is going out, stop macOS App Nap (and system sleep) from slowing the
// app down when its window is hidden or in the background, so looks, chases and
// effects keep running on the rig.
let keepAwakeId = null;
function keepRunning(on) {
  if (on && keepAwakeId == null) keepAwakeId = powerSaveBlocker.start('prevent-app-suspension');
  if (!on && keepAwakeId != null) { powerSaveBlocker.stop(keepAwakeId); keepAwakeId = null; }
}
ipcMain.handle('dmx:configure', async (_e, config) => {
  const res = await dmx.configure(config);
  log(res.connected || res.type === 'none' ? 'info' : 'warn', 'dmx', dmxLogLine(res));
  keepRunning(!!config && config.type && config.type !== 'none');
  return res;
});
ipcMain.handle('dmx:status', () => dmx.status());
ipcMain.handle('dmx:disconnect', () => { log('info', 'dmx', 'disconnected by hand'); return dmx.disconnect(); });
// Notice a USB interface being unplugged / plugged back in, and reconnect by itself.
dmx.startWatch((st) => {
  log(st.connected ? 'info' : 'warn', 'dmx', st.connected ? `${dmxLogLine(st)} (reconnected)` : dmxLogLine(st));
  if (win && !win.isDestroyed()) win.webContents.send('dmx:status-changed', st);
});

// ---------- Log + bug reports ----------
ipcMain.on('log:write', (_e, level, area, msg) => {
  if (!['info', 'warn', 'error'].includes(level)) return;
  log(level, `window ${String(area || '').slice(0, 20)}`.trim(), String(msg || '').slice(0, 2000));
});
ipcMain.handle('log:path', () => { log('info', 'app', 'log opened'); return logger.file; });
ipcMain.handle('log:reveal', () => { if (!logger) log('info', 'app', 'log opened'); shell.showItemInFolder(logger.file); });
function bugInfo(dmxText) { return { version: app.getVersion(), os: osName(), arch: process.arch, dmx: dmxText || dmxLogLine(dmx.status()) }; }
// Where reports go: MSP's Google Apps Script web app. While developing / testing (not packaged),
// MSP_BUG_URL can point at a local test server.
function bugUrl() {
  const dev = !app.isPackaged && process.env.MSP_BUG_URL;
  const url = dev || bugReport.BUG_REPORT_URL;
  return bugReport.isAllowedUrl(url, { allowLocal: !!dev }) ? url : '';
}
// A random id for this computer, so the inbox can limit how many reports one computer sends.
function installId() {
  const f = path.join(app.getPath('userData'), 'install-id');
  try { return require('fs').readFileSync(f, 'utf8').trim(); } catch { /* new */ }
  const id = require('crypto').randomBytes(8).toString('hex');
  try { require('fs').writeFileSync(f, id); } catch { /* ignore */ }
  return id;
}
ipcMain.handle('bug:preview', (_e, { what, includeLog, dmx: dmxText, contact } = {}) => {
  if (!logger) log('info', 'app', 'bug report opened');
  return { text: bugReport.buildReport({ what, contact, info: bugInfo(dmxText), logLines: logger.tail(80), includeLog: includeLog !== false }), canSend: !!bugUrl() };
});
// Sends the report the person has just looked at. Only when they press Send.
let lastBugSend = 0;
ipcMain.handle('bug:send', async (_e, { what, includeLog, dmx: dmxText, contact } = {}) => {
  const url = bugUrl();
  if (!url) return { ok: false, error: 'Sending reports isn\'t set up in this version yet.' };
  if (Date.now() - lastBugSend < 15000) return { ok: false, error: 'Just sent one. Wait a few seconds before sending another.' };
  lastBugSend = Date.now();
  if (!logger) log('info', 'app', 'bug report opened');
  const info = bugInfo(dmxText);
  const report = bugReport.buildReport({ what, contact, info, logLines: logger.tail(80), includeLog: includeLog !== false });
  const res = await bugReport.sendReport(net.fetch, url, bugReport.payload({ report, what, contact, info, install: installId() }));
  log(res.ok ? 'info' : 'warn', 'app', res.ok ? 'bug report sent' : `bug report not sent: ${res.error}`);
  if (!res.ok) lastBugSend = 0;
  return res;
});
ipcMain.handle('bug:copy', (_e, report) => { clipboard.writeText(String(report || '')); return true; });
ipcMain.on('dmx:frame', (_e, data) => dmx.setFrame(data));

ipcMain.handle('shell:reveal', (_e, p) => shell.showItemInFolder(p));

// Only our own download page / repo can be opened from the renderer.
// Donation links (PayPal), shown under Help → Support StageQ.
const SUPPORT_LINKS = ['https://paypal.me/OJSymister', 'https://paypal.me/OSymister'];
ipcMain.handle('shell:open-external', (_e, url) => {
  if (typeof url === 'string' && /^https:\/\/(mastersymp\.github\.io\/msp-stage-q|github\.com\/mastersymp\/msp-stage-q)(\/|$)/.test(url)) return shell.openExternal(url);
  if (SUPPORT_LINKS.includes(url)) return shell.openExternal(url);
  return false;
});

// ---------- Backups ----------

function backupDir() { return path.join(app.getPath('userData'), 'Backups'); }
const KEEP_BACKUPS = 30;

ipcMain.handle('backup:write', async (_e, { name, data }) => {
  const dir = backupDir();
  await fs.mkdir(dir, { recursive: true });
  const safe = String(name || 'Untitled').replace(/[^\w\- .()&]+/g, '_').slice(0, 80) || 'Untitled';
  const d = new Date();
  const p2 = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}-${p2(d.getMinutes())}-${p2(d.getSeconds())}`;
  const file = path.join(dir, `${safe} ${stamp}.stageq`);
  await fs.writeFile(file, JSON.stringify(data), 'utf8');
  // keep the newest KEEP_BACKUPS for this show
  const mine = (await fs.readdir(dir)).filter((f) => f.startsWith(`${safe} `) && f.endsWith('.stageq')).sort();
  for (const old of mine.slice(0, Math.max(0, mine.length - KEEP_BACKUPS))) await fs.unlink(path.join(dir, old)).catch(() => {});
  return file;
});

ipcMain.handle('backup:open', async () => {
  const dir = backupDir();
  await fs.mkdir(dir, { recursive: true });
  const r = await dialog.showOpenDialog(win, {
    title: 'Restore from backup', defaultPath: dir, properties: ['openFile'],
    filters: [{ name: 'MSP StageQ show', extensions: ['stageq', 'mspshow', 'json'] }],
  });
  if (r.canceled || !r.filePaths[0]) return null;
  return { path: r.filePaths[0], data: JSON.parse(await fs.readFile(r.filePaths[0], 'utf8')) };
});
ipcMain.handle('backup:dir', () => backupDir());

// Latest release info for the in-app update alert (fetched here so the page's CSP stays closed).
ipcMain.handle('update:latest', async () => {
  try {
    const r = await net.fetch('https://api.github.com/repos/mastersymp/msp-stage-q/releases/latest', { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'MSP-StageQ' } });
    if (!r.ok) return { error: `GitHub said ${r.status}` };
    const j = await r.json();
    return { tag_name: j.tag_name, html_url: j.html_url };
  } catch (e) { return { error: String(e && e.message || e) }; }
});
ipcMain.handle('backup:reveal', () => shell.openPath(backupDir()));

// In-app update: download the new version (no quarantine, so no Terminal step on a Mac),
// then quit and let the new version take this one's place and start.
let updating = false;
ipcMain.handle('update:install', async (e) => {
  if (updating) return { error: 'An update is already downloading.' };
  updating = true;
  try {
    const u = await updater.prepareUpdate({
      net, currentVersion: app.getVersion(), exePath: app.getPath('exe'), isPackaged: app.isPackaged, isNewer: updater.isNewer,
      onProgress: (p) => { try { e.sender.send('update:progress', p); } catch { /* */ } },
    });
    log('info', 'update', `installing ${u.version} (from ${app.getVersion()})`);
    u.start();
    setTimeout(() => { if (win) win.__forceClose = true; app.quit(); }, 400);
    return { ok: true, version: u.version };
  } catch (err) {
    updating = false;
    log('error', 'update', `install failed: ${(err && err.message) || err}`);
    return { error: String((err && err.message) || err) };
  }
});

ipcMain.handle('show:read', async (_e, p) => {
  try { return JSON.parse(await fs.readFile(p, 'utf8')); } catch { return null; }
});

// ---------- App lifecycle ----------

// Audio devices (output list + timecode input) and MIDI input/MSC.
const ALLOWED_PERMISSIONS = new Set(['media', 'speaker-selection', 'midi', 'midiSysex']);

app.whenReady().then(() => {
  log('info', 'app', `MSP StageQ ${app.getVersion()} started on ${osName()} ${process.arch}, Electron ${process.versions.electron}`);
  app.on('child-process-gone', (_e, d) => { if (d.reason !== 'clean-exit') log('error', 'crash', `${d.type} process stopped: ${d.reason}`); });
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => {
    cb(ALLOWED_PERMISSIONS.has(permission));
  });
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => ALLOWED_PERMISSIONS.has(permission));
  app.setAboutPanelOptions({
    applicationName: 'MSP StageQ',
    applicationVersion: app.getVersion(),
    copyright: 'MasterSym Productions',
    iconPath: path.join(__dirname, 'renderer', 'brand', 'icon-256.png'),
  });
  buildMenu();
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => {
  dmx.stopWatch();
  dmx.stopDriver();
  app.quit();
});

app.on('before-quit', () => {
  if (win) win.__forceClose = win.__forceClose || false;
});
