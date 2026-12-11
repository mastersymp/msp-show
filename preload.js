'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const verArg = process.argv.find((a) => a.startsWith('--msp-version='));

contextBridge.exposeInMainWorld('msp', {
  version: verArg ? verArg.split('=')[1] : '',
  openAudioDialog: () => ipcRenderer.invoke('dialog:open-audio'),
  readFile: (p) => ipcRenderer.invoke('file:read', p),
  fileExists: (p) => ipcRenderer.invoke('file:exists', p),
  openShow: () => ipcRenderer.invoke('show:open'),
  saveShow: (filePath, data, saveAs) => ipcRenderer.invoke('show:save', { filePath, data, saveAs }),
  confirmDiscard: () => ipcRenderer.invoke('show:confirm-discard'),
  forceClose: () => ipcRenderer.send('app:force-close'),
  listSerialPorts: () => ipcRenderer.invoke('dmx:list-ports'),
  configureDmx: (cfg) => ipcRenderer.invoke('dmx:configure', cfg),
  dmxStatus: () => ipcRenderer.invoke('dmx:status'),
  sendDmxFrame: (u8) => ipcRenderer.send('dmx:frame', u8),
  reveal: (p) => ipcRenderer.invoke('shell:reveal', p),
  onMenu: (fn) => ipcRenderer.on('menu', (_e, cmd) => fn(cmd)),
  pathForFile: (file) => {
    try { return webUtils.getPathForFile(file); } catch { return ''; }
  },
});
