// Electron end-to-end smoke test: node_modules/.bin/electron test/e2e.js
// Loads the real app, adds a generated WAV, builds a look + timeline, plays it,
// and checks Art-Net output on 127.0.0.1 follows the audio position.
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const dgram = require('dgram');
const os = require('os');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'msp-e2e-'));
app.setPath('userData', path.join(tmp, 'userData'));

function writeWav(file, seconds, sr = 48000) {
  const n = seconds * sr;
  const buf = Buffer.alloc(44 + n * 4);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 4, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(sr, 24); buf.writeUInt32LE(sr * 4, 28); buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++) {
    const v = Math.round(Math.sin((i / sr) * 2 * Math.PI * 220) * 8000 * (0.5 + 0.5 * Math.sin(i / sr * 3)));
    buf.writeInt16LE(v, 44 + i * 4); buf.writeInt16LE(v, 46 + i * 4);
  }
  fs.writeFileSync(file, buf);
}

const wav = path.join(tmp, 'Opener.wav');
writeWav(wav, 8);

const rx = dgram.createSocket({ type: 'udp4', reuseAddr: true });
let last = null; let packets = 0;
rx.on('message', (m) => { if (m.toString('ascii', 0, 7) === 'Art-Net') { last = m.slice(18); packets++; } });
rx.bind(6454, '127.0.0.1');

require('../main.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, info = '') => { results.push(`${ok ? 'PASS' : 'FAIL'} ${name} ${info}`); };

app.whenReady().then(async () => {
  await sleep(1500);
  const win = BrowserWindow.getAllWindows()[0];
  const logs = [];
  win.webContents.on('console-message', (_e, level, message) => { if (level >= 2) logs.push(message); });
  const js = (code) => win.webContents.executeJavaScript(code);
  try {
    await sleep(800);
    const helpOpen = await js(`!document.querySelector('#help').classList.contains('hidden')`);
    check('How to Use opens on first launch', helpOpen);
    await js(`document.querySelector('#help-close').click()`);
    await js(`(async () => {
      const m = window.__msp, S = m.S;
      m.mutate(() => {
        S.show.fixtures.push({ id: 'fx1', name: 'Par 1', profile: 'drgb', address: 1 });
        S.show.fixtures.push({ id: 'fx2', name: 'Bar 1', profile: 'rgbw', address: 10 });
        S.show.fixtures.push({ id: 'fx3', name: 'Mover 1', profile: 'mover', address: 20 });
        S.show.scenes.push({ id: 'red', name: 'Red', color: '#ff0000', values: { fx1: { 0: 255, 1: 255, 2: 0, 3: 0 }, fx2: { 0: 255, 3: 80 }, fx3: { 0: 60, 2: 255, 3: 255, 4: 40 } } });
        S.show.scenes.push({ id: 'blue', name: 'Blue', color: '#0000ff', values: { fx1: { 0: 255, 1: 0, 3: 255 } } });
        S.show.settings.output = { type: 'artnet', host: '127.0.0.1', universe: 0 };
        S.show.settings.audio.ltcCh = 2;
      });
      await m.audio.applySettings({ ltcCh: 2 });
      await m.connectOutput();
      await m.addAudioFiles([${JSON.stringify(wav)}]);
    })()`);
    await sleep(1500);
    const cue = await js(`(() => { const c = window.__msp.S.show.cues[0]; return { name: c.name, duration: c.duration }; })()`);
    check('audio cue added and decoded', cue.name === 'Opener' && Math.abs(cue.duration - 8) < 0.05, JSON.stringify(cue));
    await js(`(() => { const m = window.__msp, c = m.S.show.cues[0];
      m.mutate(() => { c.events = [{ id: 'e1', time: 1, sceneId: 'red', fade: 0 }, { id: 'e2', time: 3, sceneId: 'blue', fade: 1 }]; });
      m.S.selectedCueId = c.id; m.renderAll(); })()`);
    await win.webContents.capturePage().then((img) => fs.writeFileSync('/tmp/msp-e2e/before.png', img.toPNG()));
    await js(`window.__msp.go()`);
    await sleep(400);
    check('before first event lights are off', last && last[1] === 0, last && `[${last[0]},${last[1]},${last[3]}]`);
    await sleep(1400); // ~1.8s
    check('red at ~1.8s', last && last[0] === 255 && last[1] === 255 && last[3] === 0, last && `[${last[0]},${last[1]},${last[3]}]`);
    await sleep(1500); // ~3.3s -> mid fade to blue
    check('mid crossfade at ~3.3s', last && last[1] > 0 && last[1] < 255 && last[3] > 0 && last[3] < 255, last && `[${last[0]},${last[1]},${last[3]}]`);
    await win.webContents.capturePage().then((img) => fs.writeFileSync('/tmp/msp-e2e/playing.png', img.toPNG()));
    await js(`document.documentElement.dataset.theme = 'light'`);
    await sleep(150);
    await win.webContents.capturePage().then((img) => fs.writeFileSync('/tmp/msp-e2e/playing-light.png', img.toPNG()));
    await js(`document.documentElement.dataset.theme = 'dark'`);
    await sleep(150);
    await win.webContents.capturePage().then((img) => fs.writeFileSync('/tmp/msp-e2e/playing-dark.png', img.toPNG()));
    await js(`document.querySelector('#tabs button[data-tab="stage"]').click()`);
    await sleep(250);
    await win.webContents.capturePage().then((img) => fs.writeFileSync('/tmp/msp-e2e/stage-live.png', img.toPNG()));
    await js(`document.querySelector('#tabs button[data-tab="show"]').click()`);
    // Seek back to 2.0 -> red again
    await js(`(() => { const m = window.__msp; const r = m.S.runs.get(m.S.show.cues[0].id); m.audio.seek(r, 2.0); })()`);
    await sleep(300);
    check('seek back restores red', last && last[1] === 255 && last[3] === 0, last && `[${last[0]},${last[1]},${last[3]}]`);
    const ltc = await js(`(() => { const m = window.__msp; const r = m.S.runs.get(m.S.show.cues[0].id); return !!(r && r.ltc) + ' ' + (r && r.ltc && r.ltc.length); })()`);
    check('LTC buffer rendered for cue', ltc.startsWith('true'), ltc);
    await sleep(6500);
    const running = await js(`window.__msp.S.runs.size`);
    check('cue ends by itself', running === 0, `runs=${running}`);
    check('art-net packets flowing', packets > 100, `packets=${packets}`);
    // Tabs render without errors
    for (const tab of ['scenes', 'stage', 'patch', 'settings', 'show']) {
      await js(`document.querySelector('#tabs button[data-tab="${tab}"]').click()`);
      await sleep(400);
      await win.webContents.capturePage().then((img) => fs.writeFileSync(`/tmp/msp-e2e/tab-${tab}.png`, img.toPNG()));
    }
    await js(`document.querySelector('#tabs button[data-tab="scenes"]').click(); window.__msp.S.selectedSceneId='red';`);
    await sleep(300);
    await win.webContents.capturePage().then((img) => fs.writeFileSync('/tmp/msp-e2e/tab-scenes.png', img.toPNG()));
    // Settings: rebind GO to Enter via the shortcuts editor and check it fires.
    await js(`document.querySelector('#tabs button[data-tab="settings"]').click()`);
    await sleep(500);
    await win.webContents.capturePage().then((img) => fs.writeFileSync('/tmp/msp-e2e/settings.png', img.toPNG()));
    await js(`document.querySelector('tr[data-action="go"] button.kbd.add').click()`);
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Return' });
    await sleep(200);
    const km = await js(`JSON.parse(localStorage.getItem('msp-keymap')).go`);
    check('shortcut rebinding saves', Array.isArray(km) && km.includes('Enter'), JSON.stringify(km));
    await js(`document.querySelector('#tabs button[data-tab="show"]').click(); window.__msp.S.selectedCueId = window.__msp.S.show.cues[0].id; window.__msp.S.standbyEnd = false; window.__msp.renderAll();`);
    await sleep(600);
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Return' });
    await sleep(500);
    const runsAfterEnter = await js(`window.__msp.S.runs.size`);
    check('rebound key fires GO', runsAfterEnter === 1, `runs=${runsAfterEnter}`);
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    await sleep(600);
    check('Esc panics', (await js(`window.__msp.S.runs.size`)) === 0);
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'F1' });
    await sleep(300);
    await win.webContents.capturePage().then((img) => fs.writeFileSync('/tmp/msp-e2e/help.png', img.toPNG()));
    check('F1 opens help', await js(`!document.querySelector('#help').classList.contains('hidden')`));
    check('no renderer errors', logs.length === 0, logs.join(' | '));
  } catch (e) {
    check('exception', false, e.stack || String(e));
  }
  console.log('\n' + results.join('\n'));
  const failed = results.some((r) => r.startsWith('FAIL'));
  win.__forceClose = true;
  app.exit(failed ? 1 : 0);
});
