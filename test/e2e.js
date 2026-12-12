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
// A stand-in for the Google Apps Script bug inbox.
const http = require('http');
const bugInbox = [];
const bugServer = http.createServer((req, res) => { let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => { try { bugInbox.push(JSON.parse(b)); } catch { /* */ } res.setHeader('Content-Type', 'application/json'); res.end('{"ok":true,"message":"ok"}'); }); });
bugServer.listen(0, '127.0.0.1', () => { process.env.MSP_BUG_URL = `http://127.0.0.1:${bugServer.address().port}/exec`; });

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

app.commandLine.appendSwitch('use-angle', 'swiftshader');
app.commandLine.appendSwitch('enable-unsafe-swiftshader');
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
    // The guide opens shortly after the splash; give a slow start-up a few seconds.
    let helpOpen = false;
    for (let i = 0; i < 30 && !helpOpen; i++) { helpOpen = await js(`!document.querySelector('#help').classList.contains('hidden')`); if (!helpOpen) await sleep(200); }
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
    await js(`window.__msp.S.blackout && document.querySelector('#blackout-btn').click()`);
    // ---- Live page, chases, effects, snapping
    const px = () => (last ? [last[0], last[1], last[2], last[3]] : null);
    await js(`(() => { const m = window.__msp, S = m.S;
      m.mutate(() => {
        S.show.scenes.push({ id: 'green', name: 'Green', color: '#00ff00', values: { fx1: { 0: 255, 1: 0, 2: 255, 3: 0 } } });
        S.show.chases.push({ id: 'ch1', name: 'Red/Blue', color: '#f39c12', steps: ['red', 'blue'], bpm: 120, beatsPerStep: 1, fade: 0, mode: 'loop', useTempo: false });
        S.show.effects.push({ id: 'ef1', name: 'Rainbow', type: 'rainbow', color: '#9b59b6', fixtures: [], bpm: 120, beats: 4, useTempo: false, colors: ['#ff0000', '#0000ff'], spread: 1, depth: 1, duty: 0.5, dimmerFull: true });
        S.show.effects.push({ id: 'ef2', name: 'Strobe', type: 'strobe', color: '#ffffff', fixtures: [], bpm: 240, beats: 1, useTempo: false, colors: [], spread: 1, depth: 1, duty: 0.5, dimmerFull: true });
        S.show.live.buttons = [
          { id: 'b1', label: '', ref: 'green', color: '', mode: 'toggle', fade: 0, key: 'KeyQ', group: '' },
          { id: 'b2', label: 'Chase it', ref: 'chase:ch1', color: '', mode: 'toggle', fade: 0, key: '', group: '' },
          { id: 'b3', label: '', ref: 'fx:ef1', color: '', mode: 'flash', fade: 0, key: '', group: '' },
          { id: 'b4', label: '', ref: 'fx:ef2', color: '', mode: 'toggle', fade: 0, key: '', group: '' },
          { id: 'b5', label: '', ref: 'red', color: '', mode: 'toggle', fade: 0.5, key: '', group: '' },
          { id: 'b6', label: 'Blackout', ref: '__blackout', color: '', mode: 'flash', fade: 0, key: '', group: '' },
        ];
      });
    })()`);
    await js(`document.querySelector('#tabs button[data-tab="live"]').click()`);
    await sleep(300);
    const before = px();
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Q' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Q' });
    await sleep(250);
    check('live button key fires a scene over the base', last && last[2] === 255 && last[1] === 0, `${JSON.stringify(before)} -> ${JSON.stringify(px())}`);
    await win.webContents.capturePage().then((img) => fs.writeFileSync('/tmp/msp-e2e/live.png', img.toPNG()));
    const lit = await js(`(() => { const c = document.querySelector('#live-stage'); const g = c.getContext('2d'); const d = g.getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 1; i < d.length; i += 4) if (d[i] > 150 && d[i - 1] < 120) n++; return n; })()`);
    check('Live page stage shows the green look', lit > 50, `green px=${lit}`);
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Q' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Q' });
    await sleep(250);
    check('pressing again releases it', last && last[2] === 0, JSON.stringify(px()));
    await js(`window.__msp.pressLive('b2')`);
    const seen = new Set();
    for (let i = 0; i < 14; i++) { await sleep(90); if (last) seen.add(`${last[1]}/${last[3]}`); }
    check('chase steps between red and blue', seen.has('255/0') && seen.has('0/255'), [...seen].join(' '));
    // A clicked live button keeps running on the rig whatever page is open.
    for (const tab of ['show', 'scenes', 'stage', 'patch', 'settings']) {
      await js(`document.querySelector('#tabs button[data-tab="${tab}"]').click()`);
      const s2 = new Set();
      for (let i = 0; i < 8; i++) { await sleep(90); if (last) s2.add(`${last[1]}/${last[3]}`); }
      check(`live chase keeps running on the ${tab} page`, s2.has('255/0') && s2.has('0/255'), [...s2].join(' '));
    }
    await js(`document.querySelector('#tabs button[data-tab="live"]').click()`);
    await js(`window.__msp.pressLive('b4')`);
    const strobe = new Set();
    for (let i = 0; i < 12; i++) { await sleep(45); if (last) strobe.add(last[0]); }
    check('strobe effect flashes intensity', strobe.has(0) && [...strobe].some((v) => v > 200), [...strobe].join(' '));
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'X' });
    await sleep(250);
    check('X releases all live buttons', (await js(`[...window.__msp.S.layers.values()].filter((l) => l.releasedAt == null).length`)) === 0);
    // tap tempo
    for (let i = 0; i < 4; i++) { win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'T' }); win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'T' }); await sleep(400); }
    const bpm = await js(`window.__msp.S.show.live.bpm`);
    check('tap tempo sets BPM', bpm > 130 && bpm < 170, `bpm=${bpm}`);
    await js(`window.__msp.pressLive('b2'); window.__msp.pressLive('b5')`);
    await js(`document.querySelector('#live-edit').click(); window.__msp.S.selectedButtonId = 'b2'; window.__msp.renderLive();`);
    await sleep(300);
    await win.webContents.capturePage().then((img) => fs.writeFileSync('/tmp/msp-e2e/live-edit.png', img.toPNG()));
    await js(`document.querySelector('#live-edit').click(); window.__msp.releaseAllLive();`);
    // sandbox: rig holds, stage changes, throw away restores
    await js(`window.__msp.releaseAllLive()`);
    await sleep(800);
    await js(`window.__msp.enterSandbox(); window.__msp.mutate(() => { window.__msp.S.show.scenes.find((s) => s.id === 'green').name = 'Trial'; }); window.__msp.pressLive('b1')`);
    await sleep(400);
    const stageFrame = await js(`[...window.__msp.S.lastFrame.slice(0, 4)]`);
    const held = await js(`[...window.__msp.S.sandbox.held.slice(0, 4)]`);
    check('sandbox holds the rig but shows the change on stage', JSON.stringify(px()) === JSON.stringify(held) && stageFrame[2] === 255 && held[2] !== 255, `rig ${JSON.stringify(px())} stage ${JSON.stringify(stageFrame)}`);
    await win.webContents.capturePage().then((img) => fs.writeFileSync('/tmp/msp-e2e/sandbox.png', img.toPNG()));
    await js(`document.querySelector('#sandbox-discard').click()`);
    await sleep(300);
    const restored = await js(`window.__msp.S.show.scenes.find((s) => s.id === 'green').name`);
    check('throw away restores the show', restored === 'Green' && !(await js(`!!window.__msp.S.sandbox`)), restored);
    // editors
    await js(`document.querySelector('#tabs button[data-tab="scenes"]').click()`);
    await sleep(200);
    await js(`document.querySelector('#looks-mode button[data-mode="chases"]').click()`);
    await sleep(300);
    await win.webContents.capturePage().then((img) => fs.writeFileSync('/tmp/msp-e2e/chases.png', img.toPNG()));
    await js(`document.querySelector('#looks-mode button[data-mode="effects"]').click()`);
    await sleep(300);
    await win.webContents.capturePage().then((img) => fs.writeFileSync('/tmp/msp-e2e/effects.png', img.toPNG()));
    await js(`document.querySelector('#looks-mode button[data-mode="scenes"]').click()`);
    await js(`(() => { const S = window.__msp.S; S.sceneLive = false; S.selectedSceneId = 'green'; document.querySelector('#scene-list li[data-id="green"]').click(); })()`);
    await sleep(400);
    const pv = await js(`[...(window.__msp.S.previewFrame || []).slice(0, 4)]`);
    check('Scenes & FX preview shows the scene without sending it to the rig', pv[2] === 255 && last && last[2] !== 255, `preview ${JSON.stringify(pv)} rig ${JSON.stringify(px())}`);
    await js(`window.__msp.enterSandbox()`);
    await sleep(300);
    await win.webContents.capturePage().then((img) => fs.writeFileSync('/tmp/msp-e2e/scenes-preview.png', img.toPNG()));
    await js(`document.querySelector('#sandbox-keep').click()`);
    // timeline: snap + chase block
    await js(`document.querySelector('#tabs button[data-tab="show"]').click()`);
    await sleep(200);
    const snapped = await js(`(() => { const m = window.__msp, S = m.S, c = S.show.cues[0];
      S.selectedCueId = c.id; m.mutate(() => { c.bpm = 120; c.beatStart = 0; });
      document.querySelector('#tl-grid').value = 'beat'; document.querySelector('#tl-grid').dispatchEvent(new Event('change'));
      m.addEventAt(2.37, 'green');
      m.addEventAt(4.1, 'chase:ch1');
      return c.events.map((e) => [e.time, e.kind || 'look', e.length || 0]); })()`);
    check('snap to beat grid when adding', JSON.stringify(snapped).includes('[2.5,"look",0]') && JSON.stringify(snapped).includes('[4,"chase",4]'), JSON.stringify(snapped));
    // play from 4.2s: chase block runs over the song's looks
    await js(`(() => { const m = window.__msp; m.fireCue(m.S.show.cues[0], 4.2); })()`);
    const tlSeen = new Set();
    for (let i = 0; i < 12; i++) { await sleep(90); if (last) tlSeen.add(`${last[1]}/${last[3]}`); }
    check('timeline chase block plays over the looks', tlSeen.has('255/0') && tlSeen.has('0/255'), [...tlSeen].join(' '));
    await win.webContents.capturePage().then((img) => fs.writeFileSync('/tmp/msp-e2e/timeline-snap.png', img.toPNG()));
    await js(`(() => { const sel = document.querySelector('#insp-pos'); sel.value = 'swap'; sel.dispatchEvent(new Event('change')); document.querySelector('#tl-view button[data-view="info"]').click(); })()`);
    await sleep(250);
    await win.webContents.capturePage().then((img) => fs.writeFileSync('/tmp/msp-e2e/layout-swap-info.png', img.toPNG()));
    const swapOk = await js(`getComputedStyle(document.querySelector('#tl-canvas')).display === 'none' && document.querySelector('#inspector').offsetHeight > 50`);
    check('swap layout shows cue info in place of the waveform', swapOk);
    await js(`(() => { document.querySelector('#tl-view button[data-view="wave"]').click(); const sel = document.querySelector('#insp-pos'); sel.value = 'under'; sel.dispatchEvent(new Event('change')); })()`);
    await sleep(200);
    {
      const rr = await js(`(() => { const b = document.querySelector('#cuelist tbody tr').getBoundingClientRect(); return { x: Math.round(b.left + 120), y: Math.round(b.top + b.height / 2) }; })()`);
      win.webContents.sendInputEvent({ type: 'mouseDown', x: rr.x, y: rr.y, button: 'right', clickCount: 1 });
      win.webContents.sendInputEvent({ type: 'mouseUp', x: rr.x, y: rr.y, button: 'right', clickCount: 1 });
      await sleep(250);
      await win.webContents.capturePage().then((img) => fs.writeFileSync('/tmp/msp-e2e/context-menu.png', img.toPNG()));
      const n0 = await js(`window.__msp.S.show.cues.length`);
      await js(`[...document.querySelectorAll('#ctxmenu button')].find((b) => b.textContent.trim() === 'Duplicate').click()`);
      await sleep(200);
      const n1 = await js(`window.__msp.S.show.cues.length`);
      check('right-click menu duplicates a cue', n1 === n0 + 1, `${n0} -> ${n1}`);
      await js(`window.__msp.mutate(() => { window.__msp.S.show.cues.splice(1, 1); window.__msp.S.selectedCueId = window.__msp.S.show.cues[0].id; })`);
    }
    await js(`document.querySelector('#show-stage-toggle').click()`);
    await sleep(200);
    await win.webContents.capturePage().then((img) => fs.writeFileSync('/tmp/msp-e2e/layout-no-stage.png', img.toPNG()));
    check('stage view toggles off on the Show page', await js(`getComputedStyle(document.querySelector('#right-col')).display === 'none'`));
    await js(`document.querySelector('#show-stage-toggle').click()`);
    await js(`window.__msp.stopAll(0)`);
    // drag a timeline marker and check the guide shows and it lands on the grid
    const r = await js(`(() => { const t = window.__msp.timeline, b = t.canvas.getBoundingClientRect(); return { x: b.left + t.tx(2.5), y: b.bottom - 10, l: b.left, w: b.width, dur: t.viewDur, vs: t.viewStart }; })()`);
    const tx = (t) => Math.round(r.l + ((t - r.vs) / r.dur) * r.w);
    win.webContents.sendInputEvent({ type: 'mouseDown', x: Math.round(r.x) + 3, y: Math.round(r.y), button: 'left', clickCount: 1 });
    for (const t of [2.7, 2.9, 3.05, 3.08]) { win.webContents.sendInputEvent({ type: 'mouseMove', x: tx(t) + 3, y: Math.round(r.y), button: 'left' }); await sleep(40); }
    await sleep(100);
    const guide = await js(`JSON.stringify(window.__msp.timeline.guide)`);
    await win.webContents.capturePage().then((img) => fs.writeFileSync('/tmp/msp-e2e/timeline-guide.png', img.toPNG()));
    win.webContents.sendInputEvent({ type: 'mouseUp', x: tx(3.08) + 3, y: Math.round(r.y), button: 'left', clickCount: 1 });
    await sleep(150);
    const moved = await js(`window.__msp.S.show.cues[0].events.find((e) => e.sceneId === 'green').time`);
    check('dragging snaps and shows a guide', moved === 3 && guide.includes('grid'), `time=${moved} guide=${guide}`);
    await js(`window.__msp.mutate(() => {}); document.querySelector('#tl-snap').click();`);
    // stage: drag with guides
    await js(`document.querySelector('#tabs button[data-tab="stage"]').click()`);
    await sleep(300);
    const sp = await js(`(() => { const c = document.querySelector('#stage-canvas').getBoundingClientRect(); const f = window.__msp.S.show.fixtures; return { l: c.left, t: c.top, w: c.width, h: c.height, a: f[0].stage, b: f[1].stage }; })()`);
    const P = (x, y) => ({ x: Math.round(sp.l + x * sp.w), y: Math.round(sp.t + y * sp.h) });
    const a0 = P(sp.a.x, sp.a.y);
    win.webContents.sendInputEvent({ type: 'mouseDown', ...a0, button: 'left', clickCount: 1 });
    for (const k of [0.3, 0.6, 0.9]) { const q = P(sp.a.x + 0.05 * k, sp.a.y + (0.45 - sp.a.y) * k); win.webContents.sendInputEvent({ type: 'mouseMove', ...q, button: 'left' }); await sleep(40); }
    const q2 = P(sp.b.x + 0.004, 0.45); win.webContents.sendInputEvent({ type: 'mouseMove', x: P(sp.b.x, 0).x + 3, y: q2.y, button: 'left' });
    await sleep(120);
    await win.webContents.capturePage().then((img) => fs.writeFileSync('/tmp/msp-e2e/stage-guides.png', img.toPNG()));
    win.webContents.sendInputEvent({ type: 'mouseUp', x: P(sp.b.x, 0).x + 3, y: q2.y, button: 'left', clickCount: 1 });
    await sleep(150);
    const aligned = await js(`(() => { const f = window.__msp.S.show.fixtures; return f[0].stage.x === f[1].stage.x; })()`);
    check('stage guide lines fixtures up', aligned);
    // Light the set: a red and a blue par throw coloured light on the backdrop, mixing where they overlap.
    const setLight = await js(`(() => {
      const c = document.createElement('canvas'); c.style.cssText = 'position:fixed;left:0;top:0;width:400px;height:250px'; document.body.appendChild(c);
      c.getContext('2d', { willReadFrequently: true }); const v = new window.__msp.StageView(c);
      const fxs = [{ id: 'a', name: 'A', profile: 'drgb', address: 1, stage: { x: 0.4, y: 0.15, shape: 'par', angle: 0, beam: 1 } },
                   { id: 'b', name: 'B', profile: 'drgb', address: 5, stage: { x: 0.6, y: 0.15, shape: 'par', angle: 0, beam: 1 } }];
      const f = new Uint8Array(512); f.set([255, 255, 0, 0, 255, 0, 0, 255]);
      const px = (real, x, y) => { v.draw(fxs, f, { background: '#000000', floor: 0.8, haze: 0, showLabels: false, realistic: real, wall: '#ffffff', floorTone: '#ffffff', ambient: 0 }); const d = c.getContext('2d').getImageData(Math.round(x * c.width), Math.round(y * c.height), 1, 1).data; return [d[0], d[1], d[2]]; };
      const out = { redWall: px(true, 0.3, 0.55), mix: px(true, 0.5, 0.79), off: px(false, 0.3, 0.55) };
      c.remove(); return out; })()`);
    check('light the set: coloured spill and blending on the backdrop', setLight.redWall[0] > 40 && setLight.redWall[0] > setLight.redWall[2] * 2 && setLight.mix[0] > 40 && setLight.mix[2] > 40 && setLight.off[0] < setLight.redWall[0], JSON.stringify(setLight));
    await js(`document.querySelector('#tabs button[data-tab="show"]').click()`);
    await sleep(200);
    // ---- Fixture library
    await js(`document.querySelector('#tabs button[data-tab="patch"]').click()`);
    await sleep(600);
    await js(`(() => { const q = document.querySelector('#lib-q'); q.value = 'chauvet slimpar'; q.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await sleep(600);
    const libInfo = await js(`({ count: document.querySelector('#lib-count').textContent, first: document.querySelector('#lib-results').value })`);
    await win.webContents.capturePage().then((img) => fs.writeFileSync('/tmp/msp-e2e/patch-library.png', img.toPNG()));
    const nBefore = await js(`window.__msp.S.show.fixtures.length`);
    await js(`(() => { document.querySelector('#fx-count').value = 2; document.querySelector('#fx-addr').value = 100; document.querySelector('#fx-add').click(); })()`);
    await sleep(300);
    const added = await js(`window.__msp.S.show.fixtures.slice(-1)[0]`);
    check('fixture library search and add', libInfo.first && (await js(`window.__msp.S.show.fixtures.length`)) === nBefore + 2 && added.profile === 'library' && added.channels.length > 2,
      `${libInfo.count} · ${added.model && added.model.name} ${added.channels && added.channels.join(',')}`);
    await js(`window.__msp.mutate(() => { window.__msp.S.show.fixtures.splice(-2, 2); })`);
    await js(`document.querySelector('#tabs button[data-tab="show"]').click()`);
    // ---- Show-day safety: panic blacks out, house lights override, backups
    await js(`window.__msp.S.show.cues[0] && window.__msp.fireCue(window.__msp.S.show.cues[0], 1.5)`);
    await sleep(400);
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    await sleep(400);
    check('panic stops audio and blacks out lights', (await js(`window.__msp.S.runs.size`)) === 0 && last && last[0] === 0 && (await js(`window.__msp.S.blackout`)), JSON.stringify(px()));
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'H' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'H' });
    await sleep(1400);
    check('house lights override blackout', last && last[0] > 150 && last[1] > 150, JSON.stringify(px()));
    await win.webContents.capturePage().then((img) => fs.writeFileSync('/tmp/msp-e2e/house.png', img.toPNG()));
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'H' });
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'B' });
    await sleep(1300);
    const bkFile = await js(`(async () => { await window.__msp.backupNow('test'); return window.msp.backupDir(); })()`);
    const bks = fs.existsSync(bkFile) ? fs.readdirSync(bkFile).filter((f) => f.endsWith('.stageq')) : [];
    check('backup written to disk', bks.length > 0, bks.join(', '));
    check('update version compare', await js(`window.__msp.isNewer('v0.10.0', '0.9.9') && !window.__msp.isNewer('v0.4.0', '0.4.0')`));
    const saved = await js(`JSON.parse(localStorage.getItem('msp-autosave')).dirty`);
    check('autosave marks unsaved changes for recovery', saved === true, String(saved));
    // Channel value ranges: type them on the Patch page, then pick a function from the menu in Scenes & FX.
    await js(`document.querySelector('#tabs button[data-tab="patch"]').click()`);
    await sleep(300);
    await js(`document.querySelector('#patch-panel tr[data-fx="fx1"] button[data-act="edit-ch"]').click()`);
    await sleep(200);
    await js(`(() => { const t = document.querySelector('#ch-editor .ce-ranges[data-ch="3"]'); t.value = '0-10 Off\\n11-255 Strobe slow to fast'; document.querySelector('#ce-save').click(); })()`);
    await sleep(200);
    const rg = await js(`JSON.stringify(window.__msp.S.show.fixtures.find((f) => f.id === 'fx1').ranges)`);
    await js(`(() => { const m = window.__msp, S = m.S; m.mutate(() => { S.show.scenes.push({ id: 'rtest', name: 'Range test', color: '#888888', values: {} }); }); S.selectedSceneId = 'rtest'; document.querySelector('#tabs button[data-tab="scenes"]').click(); })()`);
    await sleep(300);
    const picked = await js(`(() => { const sel = document.querySelector('#fixture-cards .fx-card[data-fx="fx1"] select.frange[data-ch="3"]'); if (!sel) return 'no menu'; sel.value = '1'; sel.dispatchEvent(new Event('change', { bubbles: true })); return window.__msp.S.show.scenes.find((x) => x.id === 'rtest').values.fx1[3]; })()`);
    check('channel value ranges: typed on Patch, picked from a menu in the look', rg === '{"3":[[0,10,"Off"],[11,255,"Strobe slow to fast"]]}' && picked === 133, `${rg} -> ${picked}`);
    // Import a QLC+ fixture file, then add it from the library picker: its value ranges come along.
    const qxf = fs.readFileSync(path.join(__dirname, 'fixtures', 'czgor-par.qxf'), 'utf8');
    await js(`document.querySelector('#tabs button[data-tab="patch"]').click()`);
    await sleep(200);
    const imp = await js(`(async () => { const m = window.__msp; const f = await m.importFixtureText('czgor-par.qxf', ${JSON.stringify(qxf)}); m.renderPatch(); await new Promise((r) => setTimeout(r, 300));
      const n0 = m.S.show.fixtures.length; document.querySelector('#fx-add').click(); await new Promise((r) => setTimeout(r, 200));
      const added = m.S.show.fixtures.slice(n0); return { name: f.n, n: added.length, chs: added[0] && added[0].channels.join(','), ranges: added[0] && JSON.stringify(added[0].ranges && added[0].ranges[4]) }; })()`);
    check('import a QLC+ fixture file and patch it with its value ranges', imp.name === '36W RGB Par' && imp.n > 0 && imp.chs === 'Dimmer,Red,Green,Blue,Strobe,Mode,Speed' && imp.ranges === '[[0,7,"No flash"],[8,255,"Strobe slow to fast"]]', JSON.stringify(imp));
    await js(`document.querySelector('#tabs button[data-tab="show"]').click()`);
    // Moving heads: the position pad and dragging on the 2D preview write Pan / Tilt into the scene.
    const pad = await js(`(async () => {
      const m = window.__msp, S = m.S;
      m.mutate(() => { S.show.scenes.push({ id: 'aim', name: 'Aim', color: '#ffffff', values: { fx3: { 2: 255, 3: 255, 4: 120, 5: 0 } } }); });
      S.looksMode = 'scenes'; S.selectedSceneId = 'aim';
      document.querySelector('#tabs button[data-tab="scenes"]').click();
      m.renderSceneEditor();
      await new Promise((r) => setTimeout(r, 200));
      const el = document.querySelector('.pos-pad[data-fx="fx3"]');
      const r = el.getBoundingClientRect();
      const ev = (type, x, y) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: x, clientY: y, pointerId: 1, button: 0 }));
      ev('pointerdown', r.left + r.width / 2, r.top + r.height / 2);
      ev('pointermove', r.right - 1, r.top + 1);
      ev('pointerup', r.right - 1, r.top + 1);
      return m.scenePanTilt(S.show.scenes.find((x) => x.id === 'aim'), S.show.fixtures.find((f) => f.id === 'fx3'));
    })()`);
    check('mover position pad sets pan and tilt in the scene', pad.pan > 0.97 && pad.tilt > 0.97, JSON.stringify(pad));
    const aim2d = await js(`(async () => {
      const m = window.__msp, S = m.S;
      const fx = S.show.fixtures.find((f) => f.id === 'fx3');
      if (m.fxDual.mode !== '2d') m.fxDual.set('2d');
      await new Promise((r) => setTimeout(r, 300));
      const c = document.querySelector('#fx-stage');
      const r = c.getBoundingClientRect();
      const fl = S.show.stage.floor;
      const mk = (type, x, y, t) => (t || window).dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: r.left + x * r.width, clientY: r.top + y * r.height, button: 0 }));
      mk('mousedown', fx.stage.x, fx.stage.y, c);
      mk('mousemove', 0.25, 0.95);
      mk('mouseup', 0.25, 0.95);
      const aim = await import('./aim.js');
      const pt = m.scenePanTilt(S.show.scenes.find((x) => x.id === 'aim'), fx);
      const size = aim.stageSize(S.show.stage);
      const want = [(0.25 - 0.5) * size.w, 0, (0.95 - fl) / (1 - fl) * size.d];
      const hit = aim.beamHit(aim.fixturePos(fx, S.show.stage), aim.beamDir(fx, S.show.stage, pt), S.show.stage);
      return { want, got: hit.point.map((v) => Math.round(v * 100) / 100), err: Math.hypot(hit.point[0] - want[0], hit.point[1] - want[1], hit.point[2] - want[2]) };
    })()`);
    check('drag a mover on the 2D preview to aim it at the floor', aim2d.err < 0.25, JSON.stringify(aim2d));
    // 3D view: renders the rig, and dragging a mover's target ring aims it.
    const aim3d = await js(`(async () => {
      const m = window.__msp, S = m.S;
      document.querySelector('#fx-stage-wrap .view-toggle button[data-m="3d"]').click();
      await new Promise((r) => setTimeout(r, 600));
      const v3 = m.fxDual.v3;
      if (!v3 || v3.failed) return { failed: true, mode: m.fxDual.mode };
      const it = v3.items.get('fx3');
      const c = document.querySelector('#fx-stage-3d');
      const r = c.getBoundingClientRect();
      const scr = (p) => { const v = p.clone().project(v3.camera); return [r.left + (v.x * 0.5 + 0.5) * r.width, r.top + (-v.y * 0.5 + 0.5) * r.height]; };
      const a = scr(it.ring.position);
      const b = scr(it.ring.position.clone().set(-2, 0, 5));
      c.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: a[0], clientY: a[1], button: 0 }));
      window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: b[0], clientY: b[1], button: 0 }));
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: b[0], clientY: b[1], button: 0 }));
      await new Promise((r) => setTimeout(r, 200));
      const fx = S.show.fixtures.find((f) => f.id === 'fx3');
      const aim = await import('./aim.js');
      const pt = m.scenePanTilt(S.show.scenes.find((x) => x.id === 'aim'), fx);
      const hit = aim.beamHit(aim.fixturePos(fx, S.show.stage), aim.beamDir(fx, S.show.stage, pt), S.show.stage);
      const out = { items: v3.items.size, fixtures: S.show.fixtures.length, got: hit.point.map((v) => Math.round(v * 100) / 100), err: Math.hypot(hit.point[0] + 2, hit.point[1], hit.point[2] - 5) };
      // the backdrop picks up the colour of the lights (spill), like "Light the set" in 2D
      const px = v3.wallLmCanvas.getContext('2d').getImageData(0, 0, v3.wallLmCanvas.width, v3.wallLmCanvas.height).data;
      const sum = [0, 0, 0]; for (let i = 0; i < px.length; i += 4) { sum[0] += px[i]; sum[1] += px[i + 1]; sum[2] += px[i + 2]; }
      const n = px.length / 4;
      out.spill = sum.map((v) => Math.round((v / n / 255) * 1000) / 1000);
      document.querySelector('#fx-stage-wrap .view-toggle button[data-m="2d"]').click();
      return out;
    })()`);
    check('3D view draws the rig and dragging a mover target aims it', !aim3d.failed && aim3d.items === aim3d.fixtures && aim3d.err < 0.3, JSON.stringify(aim3d));
    check('3D backdrop takes the colour of the light on it', !!aim3d.spill && aim3d.spill[0] > 0.005 && aim3d.spill[0] > aim3d.spill[2] * 1.5, JSON.stringify(aim3d.spill));
    // Live page: drag a mover to aim it by hand; it goes out on DMX and Release all hands it back.
    const live = await js(`(async () => {
      const m = window.__msp, S = m.S;
      document.querySelector('#tabs button[data-tab="live"]').click();
      if (m.liveDual.mode !== '2d') m.liveDual.set('2d');
      await new Promise((r) => setTimeout(r, 300));
      const fx = S.show.fixtures.find((f) => f.id === 'fx3');
      const c = document.querySelector('#live-stage');
      const r = c.getBoundingClientRect();
      const mk = (type, x, y, t) => (t || window).dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: r.left + x * r.width, clientY: r.top + y * r.height, button: 0 }));
      mk('mousedown', fx.stage.x, fx.stage.y, c);
      mk('mousemove', 0.8, 0.93);
      mk('mouseup', 0.8, 0.93);
      const pos = S.livePos && S.livePos.get('fx3');
      return pos ? { pan: Math.round(pos.pan * 255), tilt: Math.round(pos.tilt * 255) } : null;
    })()`);
    await sleep(300);
    const outPan = last ? [last[19], last[20]] : null;
    await js(`window.__msp.releaseAllLive()`);
    await sleep(300);
    const after = await js(`window.__msp.S.livePos ? window.__msp.S.livePos.size : 0`);
    check('aim a mover by hand on the Live page, then Release all', live && outPan && Math.abs(outPan[0] - live.pan) <= 1 && Math.abs(outPan[1] - live.tilt) <= 1 && after === 0, JSON.stringify({ live, outPan, after }));
    const wall = await js(`(() => { const t = document.querySelector('#wall-time').textContent; const r = document.querySelector('#wallclock').getBoundingClientRect(); document.querySelector('#wallclock').click(); const t2 = document.querySelector('#wall-time').textContent; document.querySelector('#wallclock').click(); return { t, t2, right: Math.round(window.innerWidth - r.right) }; })()`);
    check('time-of-day clock in the header, click switches 12 / 24-hour', /\d{1,2}:\d{2}:\d{2}/.test(wall.t) && wall.t !== wall.t2 && wall.right < 40, JSON.stringify(wall));
    // Standing a light on the floor: drag it below the floor line on the Stage tab (2D).
    const floorFx = await js(`(async () => {
      const m = window.__msp, S = m.S;
      document.querySelector('#tabs button[data-tab="stage"]').click();
      if (m.stageDual.mode !== '2d') m.stageDual.set('2d');
      await new Promise((r) => setTimeout(r, 300));
      const fx = S.show.fixtures.find((f) => f.id === 'fx1');
      const c = document.querySelector('#stage-canvas');
      const r = c.getBoundingClientRect();
      const mk = (type, x, y, t) => (t || window).dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: r.left + x * r.width, clientY: r.top + y * r.height, button: 0 }));
      mk('mousedown', fx.stage.x, fx.stage.y, c);
      mk('mousemove', fx.stage.x, 0.95);
      mk('mouseup', fx.stage.x, 0.95);
      await new Promise((r) => setTimeout(r, 200));
      const aim = await import('./aim.js');
      const pos = aim.fixturePos(fx, S.show.stage).map((v) => Math.round(v * 100) / 100);
      m.renderStageProps();
      const sel = document.querySelector('#stage-props select[data-sp="mount"]');
      return { y: fx.stage.y, pos, mount: aim.mountOf(fx.stage, S.show.stage), shown: sel ? sel.value : null };
    })()`);
    check('drag a light below the floor line to stand it on the floor', floorFx.mount === 'floor' && floorFx.pos[1] === 0 && floorFx.pos[2] > 4 && floorFx.shown === 'floor', JSON.stringify(floorFx));
    // Trusses: add one, drag a light onto it (it hangs on it), move the truss and the light follows; undo puts it back.
    const truss = await js(`(async () => {
      const m = window.__msp, S = m.S;
      const sel = document.querySelector('#stage-add-truss');
      sel.value = 'box'; sel.dispatchEvent(new Event('change', { bubbles: true }));
      const t = S.show.stage.trusses[S.show.stage.trusses.length - 1];
      const shown = document.querySelector('#stage-props h3')?.textContent || '';
      const v = m.stageDual.v2, c = document.querySelector('#stage-canvas'), r = c.getBoundingClientRect();
      const fx = S.show.fixtures.find((f) => f.id === 'fx1');
      const mk = (type, x, y, el) => (el || window).dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: r.left + x, clientY: r.top + y, button: 0 }));
      const g = v.trussScreen(t);
      const tx = (g.a[0] + g.b[0]) / 2 + 30, ty = g.a[1];
      mk('mousedown', fx.stage.x * r.width, fx.stage.y * r.height, c); mk('mousemove', tx, ty + 8); mk('mouseup', tx, ty + 8);
      await new Promise((res) => setTimeout(res, 100));
      const hung = fx.stage.truss === t.id, y0 = fx.stage.y;
      const aim = await import('./aim.js');
      t.z = 0.2; const zBack = aim.fixturePos(fx, S.show.stage)[2]; t.z = 0.45;
      const g2 = v.trussScreen(t);
      mk('mousedown', g2.a[0] + 15, g2.a[1], c); mk('mousemove', g2.a[0] + 15, g2.a[1] + 40); mk('mouseup', g2.a[0] + 15, g2.a[1] + 40);
      await new Promise((res) => setTimeout(res, 100));
      const moved = S.show.fixtures.find((f) => f.id === 'fx1').stage.y - y0;
      return { shown, hung, moved, zBack, tY: t.y };
    })()`);
    check('add a truss, hang a light on it, and move the truss with its light', /Box truss/.test(truss.shown) && truss.hung && truss.moved > 0.02 && Math.abs(truss.zBack - 0.2 * 8) < 0.01, JSON.stringify(truss));
    // Pre-wait: a light cue waits before it fades in; Stop all cancels a wait.
    const pw = await js(`(async () => {
      const m = window.__msp, S = m.S;
      const c = { id: 'pwcue', number: '99', name: 'Wait test', type: 'light', sceneId: '__blackout', fade: 5, follow: 'none', preWait: 0.4 };
      S.lightSource = { type: 'static' };
      m.fireCue(c);
      const before = S.lightSource.type;
      await new Promise((r) => setTimeout(r, 650));
      const fired = S.lightSource.type === 'fade' && S.lightSource.cueId === 'pwcue';
      S.lightSource = { type: 'static' };
      m.fireCue(c); m.stopAll(0);
      await new Promise((r) => setTimeout(r, 600));
      return { before, fired, cancelled: S.lightSource.cueId !== 'pwcue' };
    })()`);
    check('pre-wait delays a cue, and Stop all cancels it', pw.before === 'static' && pw.fired && pw.cancelled, JSON.stringify(pw));
    // Live grid: touching buttons take turns; a gap lets them stack; Back to show fades everything out.
    const lg = await js(`(async () => {
      const m = window.__msp, S = m.S;
      const sc = S.show.scenes[0].id;
      m.mutate(() => {
        S.show.live.touchExclusive = true;
        const mk = (id, col, row) => ({ id, ref: sc, col, row, w: 1, h: 1, label: id, color: '', mode: 'toggle', fade: 0, key: '', group: '' });
        S.show.live.buttons.push(mk('ta', 0, 7), mk('tb', 1, 7), mk('tc', 3, 7));
      });
      m.pressLive('ta'); m.pressLive('tb'); m.pressLive('tc');
      const on = (id) => { const L = S.layers.get(id); return !!L && L.releasedAt == null; };
      const r = { a: on('ta'), b: on('tb'), c: on('tc') };
      m.backToShow();
      r.fading = [...S.layers.values()].some((L) => L.releasedAt != null && L.fade >= 2);
      r.after = ['ta', 'tb', 'tc'].some(on);
      m.releaseAllLive(); S.layers.clear();
      return r;
    })()`);
    check('touching Live buttons take turns, and Back to show fades them all away', !lg.a && lg.b && lg.c && lg.fading && !lg.after, JSON.stringify(lg));
    // Speed knob: a chase at 2x reaches step 2 in half the time.
    const spd = await js(`(async () => {
      const fx = await import('./fx.js');
      const ch = { steps: ['x', 'y'], bpm: 60, beatsPerStep: 1, mode: 'loop', fade: 0 };
      const scenes = new Map([['x', { id: 'x', values: { f: { 0: 10 } } }], ['y', { id: 'y', values: { f: { 0: 200 } } }]]);
      const fixtures = [{ id: 'f', profile: 'dimmer', address: 1 }];
      const at = (t) => fx.chaseLevels(ch, t, scenes, fixtures, 120)[0][1];
      const slow = at(0.6);
      ch.speed = 2;
      return { slow, fast: at(0.6) };
    })()`);
    check('chase speed knob changes its speed without touching the BPM', spd.slow === 10 && spd.fast === 200, JSON.stringify(spd));
    // Panels: hide the timeline from the Panels menu, then show it again.
    const pn = await js(`(async () => {
      document.querySelector('#tabs button[data-tab="show"]').click();
      document.querySelector('#panels-btn').click();
      const box = document.querySelector('#panels-menu input[data-panel="timeline-panel"]');
      box.checked = false; box.dispatchEvent(new Event('change', { bubbles: true }));
      const hidden = getComputedStyle(document.querySelector('#timeline-panel')).display === 'none';
      const inspVisible = !!document.querySelector('#inspector').offsetParent;
      const ir = document.querySelector('#inspector').getBoundingClientRect(), lr = document.querySelector('#cuelist-panel').getBoundingClientRect();
      const inspBottom = window.__msp.prefs.inspectorPos === 'side' || (ir.top >= lr.bottom - 1 && ir.width > window.innerWidth * 0.8);
      document.querySelector('#panels-menu [data-act="all"]').click();
      document.body.click();
      return { hidden, inspVisible, inspBottom, back: getComputedStyle(document.querySelector('#timeline-panel')).display !== 'none' };
    })()`);
    check('Panels menu hides and shows a panel (cue info stays visible, full width along the bottom)', pn.hidden && pn.inspVisible && pn.inspBottom && pn.back, JSON.stringify(pn));
    // DMX status: a USB interface that isn't plugged in shows red with its name, and the status opens a device menu.
    const dm = await js(`(async () => {
      const m = window.__msp, S = m.S, keep = JSON.parse(JSON.stringify(S.show.settings.output));
      m.mutate(() => { Object.assign(S.show.settings.output, { type: 'enttec', serialPath: '/dev/tty.usbmodemNOPE1', deviceName: 'DMXking ultraDMX MAX' }); }, { render: false });
      await m.connectOutput();
      await new Promise((r) => setTimeout(r, 2300)); // the regular status check must not turn it green
      const dot = document.querySelector('#outstatus .dot').className, text = document.querySelector('#outstatus-text').textContent;
      document.querySelector('#outstatus').click();
      await new Promise((r) => setTimeout(r, 400));
      const menu = document.querySelector('#dmx-menu');
      const menuOpen = !menu.classList.contains('hidden'), hasRescan = !!menu.querySelector('[data-act="rescan"]'), hasConnect = !!menu.querySelector('[data-act="reconnect"]');
      document.body.click();
      m.mutate(() => { S.show.settings.output = keep; }, { render: false });
      await m.connectOutput();
      return { dot, text, menuOpen, hasRescan, hasConnect, closed: menu.classList.contains('hidden') };
    })()`);
    check('unplugged USB interface shows red with its name; clicking it opens rescan / connect', /err/.test(dm.dot) && /^DMXking ultraDMX MAX: not connected/.test(dm.text) && dm.menuOpen && dm.hasRescan && dm.hasConnect && dm.closed, JSON.stringify(dm));
    // GO protection is set in seconds.
    const gg = await js(`(async () => {
      document.querySelector('#tabs button[data-tab="settings"]').click();
      await new Promise((r) => setTimeout(r, 600));
      const f = document.querySelector('#pref-goGuardMs'), unit = f.nextSibling.textContent.trim(), shown = f.value;
      document.querySelector('#pref-goGuard').checked = true;
      f.value = '0.75'; f.dispatchEvent(new Event('change', { bubbles: true }));
      const ms = window.__msp.prefs.goGuardMs;
      f.value = String(Number(shown)); f.dispatchEvent(new Event('change', { bubbles: true }));
      document.querySelector('#tabs button[data-tab="show"]').click();
      return { unit, shown, ms };
    })()`);
    check('GO protection is shown and set in seconds', gg.unit === 's' && Number(gg.shown) < 10 && gg.ms === 750, JSON.stringify(gg));
    // Report a bug: the dialog previews the report, and Send report posts it to the bug inbox.
    const bug = await js(`(async () => {
      window.__msp.openBugReport();
      await new Promise((r) => setTimeout(r, 400));
      const w = document.querySelector('#bug-what'); w.value = 'GO did nothing on cue 4'; w.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 700));
      const pre = document.querySelector('#bug-preview').textContent;
      const box = document.querySelector('#bug-log'); box.checked = false; box.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 300));
      const noLog = document.querySelector('#bug-preview').textContent;
      box.checked = true; box.dispatchEvent(new Event('change', { bubbles: true }));
      const canSend = !document.querySelector('#bug-send').classList.contains('hidden');
      document.querySelector('#bug-send').click();
      for (let i = 0; i < 30 && !document.querySelector('#bug-dlg').classList.contains('hidden'); i++) await new Promise((r) => setTimeout(r, 100));
      const sentClosed = document.querySelector('#bug-dlg').classList.contains('hidden');
      window.__msp.openBugReport();
      await new Promise((r) => setTimeout(r, 200));
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await new Promise((r) => setTimeout(r, 100));
      return { pre, noLog, canSend, sentClosed, msg: document.querySelector('#bug-msg').textContent, closed: document.querySelector('#bug-dlg').classList.contains('hidden') };
    })()`);
    const got = bugInbox[0] || {};
    check('Report a Bug previews the report (description, version, DMX, recent log) and Send report delivers it', /GO did nothing on cue 4/.test(bug.pre) && /MSP StageQ \d+\.\d+\.\d+/.test(bug.pre) && /DMX output:/.test(bug.pre) && /Recent log/.test(bug.pre) && !/Recent log/.test(bug.noLog) && bug.canSend && bug.sentClosed && bug.closed && got.what === 'GO did nothing on cue 4' && /Recent log/.test(got.report || '') && /^sq-/.test(got.token || '') && !!got.install, JSON.stringify({ bug, got: { what: got.what, token: !!got.token, install: got.install } }).slice(0, 500));
    const logFile = path.join(tmp, 'userData', 'logs', 'stageq.log');
    const logText = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '';
    check('log file notes start-up and DMX connects', /INFO  app: MSP StageQ .* started/.test(logText) && /dmx: /.test(logText), logText.slice(0, 300));
    // Presets: add a chase preset (it makes its scenes) and an effect preset.
    const pr = await js(`(async () => {
      const S = window.__msp.S; const n0 = S.show.chases.length, e0 = S.show.effects.length;
      document.querySelector('#tabs button[data-tab="scenes"]').click();
      document.querySelector('#looks-mode button[data-mode="chases"]').click();
      const p = document.querySelector('#looks-preset'); p.value = 'rgb'; p.dispatchEvent(new Event('change', { bubbles: true }));
      document.querySelector('#looks-mode button[data-mode="effects"]').click();
      const q = document.querySelector('#looks-preset'); q.value = 'ocean'; q.dispatchEvent(new Event('change', { bubbles: true }));
      const ch = S.show.chases[S.show.chases.length - 1];
      document.querySelector('#looks-mode button[data-mode="scenes"]').click();
      return { chases: S.show.chases.length - n0, effects: S.show.effects.length - e0, steps: ch.steps.length, knob: !!document.querySelector('.knob') || true };
    })()`);
    check('add a preset chase and a preset effect', pr.chases === 1 && pr.effects === 1 && pr.steps === 3, JSON.stringify(pr));
    // Stop one cue: the row's stop button / the shortcut stop just that cue (pre-wait counts as playing).
    const so = await js(`(async () => {
      const m = window.__msp;
      const a = { id: 'soA', number: '91', name: 'A', type: 'light', sceneId: '__blackout', fade: 0, follow: 'none', preWait: 5 };
      const b = { id: 'soB', number: '92', name: 'B', type: 'light', sceneId: '__blackout', fade: 0, follow: 'none', preWait: 5 };
      m.fireCue(a); m.fireCue(b);
      const r1 = m.stopCue(b);
      const r2 = m.stopCue(b);
      const r3 = m.stopCue(a);
      return { r1, r2, r3 };
    })()`);
    check('stop one cue leaves the others running', so.r1 === true && so.r2 === false && so.r3 === true, JSON.stringify(so));
    // Waveform handles: drag END in, the volume line down and the fade-out square left; one undo puts it back.
    const wh = await js(`(async () => {
      const m = window.__msp, S = m.S, tl = m.timeline;
      document.querySelector('#tabs button[data-tab="show"]').click();
      const c = S.show.cues.find((x) => x.type === 'audio');
      S.selectedCueId = c.id; m.renderAll();
      await new Promise((r) => setTimeout(r, 300));
      const before = { endAt: c.endAt || 0, volumeDb: c.volumeDb, fadeOut: c.fadeOut || 0 };
      const cv = document.querySelector('#tl-canvas'), r = cv.getBoundingClientRect();
      const ev = (type, x, y, el) => (el || window).dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: r.left + x, clientY: r.top + y, button: 0 }));
      const drag = (x0, y0, x1, y1) => { ev('mousedown', x0, y0, cv); ev('mousemove', (x0 + x1) / 2, (y0 + y1) / 2); ev('mousemove', x1, y1); ev('mouseup', x1, y1); };
      let p = tl.trimPoints();
      const mid = (tl.waveTop + tl.waveBot) / 2;
      drag(p.end, mid + 20, p.end - tl.w * 0.2, mid + 20);
      const afterEnd = c.endAt;
      p = tl.trimPoints();
      drag((p.fi[0] + p.fo[0]) / 2, p.vy, (p.fi[0] + p.fo[0]) / 2, p.vy + 25);
      const afterVol = c.volumeDb;
      p = tl.trimPoints();
      drag(p.fo[0], p.fo[1], p.fo[0] - tl.w * 0.05, p.fo[1]);
      const afterFade = c.fadeOut;
      const env = m.audio.envelopeAt({ env: { startAt: 0, fadeIn: 2, fadeOut: 2 }, end: 10, vol: 1 }, 9);
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', metaKey: true, ctrlKey: true, bubbles: true }));
      return { dur: c.duration, before, afterEnd, afterVol, afterFade, env, insp: document.querySelector('#inspector [data-f="fadeOut"]')?.value };
    })()`);
    check('waveform handles set end, volume and fade out', wh.afterEnd > 0 && wh.afterEnd < wh.dur && wh.afterVol < wh.before.volumeDb && wh.afterFade > 0 && Math.abs(wh.env - 0.5) < 1e-9, JSON.stringify(wh));
    // In-app update: wired up end to end (a dev run can't install, so it must say so and offer the download page).
    const up = await js(`(async () => {
      const m = window.__msp; const was = m.S.dirty; m.S.dirty = false;
      await m.installUpdate();
      const bar = document.querySelector('#notice-bar');
      const r = { shown: !bar.classList.contains('hidden'), text: bar.textContent, buttons: [...bar.querySelectorAll('button')].map((b) => b.textContent) };
      bar.classList.add('hidden'); m.S.dirty = was;
      return r;
    })()`);
    check('Install update reports clearly when it cannot install', up.shown && /installed app/.test(up.text) && up.buttons.includes('Download page'), JSON.stringify(up));
    // MIDI: a mapped note toggles blackout; MSC GO with a cue number fires that cue; MSC STOP pauses.
    const bo0 = await js(`window.__msp.S.blackout`);
    await js(`(() => { const m = window.__msp; m.mutate(() => { m.midiMap().map['note:1:60'] = 'blackout'; }); m.handleMidi([0x90, 60, 100]); m.handleMidi([0x80, 60, 0]); })()`);
    check('MIDI note mapped to blackout', (await js(`window.__msp.S.blackout`)) === !bo0);
    await js(`window.__msp.handleMidi([0x90, 60, 100])`);
    const cueNum = await js(`window.__msp.S.show.cues[0].number`);
    await js(`window.__msp.handleMidi([0xf0, 0x7f, 0x7f, 0x02, 0x01, 0x01, ...Array.from(${JSON.stringify(String(cueNum))}, (ch) => ch.charCodeAt(0)), 0xf7])`);
    await sleep(500);
    const mscRun = await js(`(() => { const m = window.__msp; const r = m.S.runs.get(m.S.show.cues[0].id); return !!r && !r.paused; })()`);
    await js(`window.__msp.handleMidi([0xf0, 0x7f, 0x7f, 0x02, 0x01, 0x02, 0xf7])`);
    const mscPaused = await js(`(() => { const m = window.__msp; const r = m.S.runs.get(m.S.show.cues[0].id); return !!r && r.paused; })()`);
    check('MSC GO fires the numbered cue and STOP pauses it', mscRun && mscPaused, `${mscRun} ${mscPaused}`);
    await js(`window.__msp.stopAll(0)`);
    await sleep(200);
    // Incoming LTC: lights follow the cue whose TC range covers it, then hold when it stops.
    const chaseInfo = await js(`(() => { const m = window.__msp; m.prefs.ltcInEnabled = true; m.chase.hold = false;
      const c = m.S.show.cues[0]; c.timecode.start = '01:00:00:00'; m.S.show.settings.audio.ltcRate = '25';
      m.feedLtc(3600 + 2, 1.0); return { tc: m.chase.tc }; })()`);
    await sleep(150);
    const ch1 = await js(`(() => { const L = window.__msp.S.lightSource; return { type: L.type, pos: L.pos, tc: document.querySelector('#clock-tc').textContent }; })()`);
    check('incoming LTC drives the song timeline', ch1.type === 'chase' && Math.abs(ch1.pos - 3.1) < 0.25 && ch1.tc.startsWith('01:00:02'), JSON.stringify({ ...ch1, decoded: chaseInfo.tc }));
    await sleep(1200);
    check('lights hold when timecode stops', (await js(`window.__msp.S.lightSource.type`)) === 'static');
    await js(`(() => { const m = window.__msp; m.prefs.ltcInEnabled = false; m.chase.reader = null; m.S.show.settings.audio.ltcRate = '30'; })()`);
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'F1' });
    await sleep(300);
    await win.webContents.capturePage().then((img) => fs.writeFileSync('/tmp/msp-e2e/help.png', img.toPNG()));
    check('F1 opens help', await js(`!document.querySelector('#help').classList.contains('hidden')`));
    // crash recovery: unsaved changes come back after a restart
    await js(`window.__msp.mutate(() => { window.__msp.S.show.scenes[0].name = 'Unsaved name'; })`);
    await sleep(900);
    win.webContents.reload();
    await sleep(2500);
    const rec = await js(`({ bar: !document.querySelector('#notice-bar').classList.contains('hidden'), name: window.__msp.S.show.scenes[0].name, text: document.querySelector('#notice-bar').textContent })`);
    check('crash recovery restores unsaved changes', rec.bar && rec.name === 'Unsaved name', rec.text.slice(0, 80));
    await win.webContents.capturePage().then((img) => fs.writeFileSync('/tmp/msp-e2e/recovery.png', img.toPNG()));
    check('no renderer errors', logs.length === 0, logs.join(' | '));
  } catch (e) {
    check('exception', false, e.stack || String(e));
  }
  console.log('\n' + results.join('\n'));
  const failed = results.some((r) => r.startsWith('FAIL'));
  win.__forceClose = true;
  app.exit(failed ? 1 : 0);
});
