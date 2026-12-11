'use strict';
const { app, BrowserWindow, ipcMain, dialog, Menu, session, shell } = require('electron');
const path = require('path');
const fs = require('fs/promises');
const { DmxOutputManager } = require('./src/dmx-output');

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
        ...(isMac ? [] : [{ type: 'separator' }, { label: 'Settings…', accelerator: 'CmdOrCtrl+,', registerAccelerator: false, click: () => sendMenu('settings') }, { type: 'separator' }, { role: 'quit' }]),
      ],
    },
    { role: 'editMenu' },
    {
      label: 'Show',
      submenu: [
        { label: 'Panic (stop everything)', accelerator: 'Escape', registerAccelerator: false, click: () => sendMenu('panic') },
        { label: 'Blackout toggle', accelerator: 'CmdOrCtrl+B', click: () => sendMenu('blackout') },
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
        { label: 'MSP StageQ on GitHub', click: () => shell.openExternal('https://github.com/mastersymp/msp-stage-q') },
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
  await fs.writeFile(target, JSON.stringify(data, null, 2), 'utf8');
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
ipcMain.handle('dmx:configure', (_e, config) => dmx.configure(config));
ipcMain.handle('dmx:status', () => dmx.status());
ipcMain.on('dmx:frame', (_e, data) => dmx.setFrame(data));

ipcMain.handle('shell:reveal', (_e, p) => shell.showItemInFolder(p));

// ---------- App lifecycle ----------

app.whenReady().then(() => {
  // Allow the renderer to list audio output devices (labels need "media" permission).
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => {
    cb(permission === 'media' || permission === 'speaker-selection');
  });
  session.defaultSession.setPermissionCheckHandler((_wc, permission) =>
    permission === 'media' || permission === 'speaker-selection');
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
  dmx.stopDriver();
  app.quit();
});

app.on('before-quit', () => {
  if (win) win.__forceClose = win.__forceClose || false;
});
