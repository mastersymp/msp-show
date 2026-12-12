import {
  PROFILES, fixtureChannels, fixtureFootprint, timelineLook, fadeLook, targetFor, finalizeFrame,
  patchConflicts, nextFreeAddress, formatTime, parseTime, uid, applyTarget, fixtureTypeName,
  channelRanges, rangeAt, rangeValue, parseRanges, formatRanges,
} from './engine.js';
import { AudioEngine } from './audio.js';
import { Timeline, hexA, textOn, isLayer } from './timeline.js';
import { EFFECT_TYPES, newChase, newEffect, applyChase, applyEffect, applyTimelineLayers, tapTempo, beatSeconds, speedOf, SPEED_MIN, SPEED_MAX } from './fx.js';
import { CHASE_PRESETS, EFFECT_PRESETS, buildChasePreset, buildEffectPreset } from './presets.js';
import { layoutButtons, firstFree, fits, clusterOf, rowsUsed } from './livegrid.js';
import { LTC_RATES, parseTimecode, tcAtPosition, formatTc, LtcReader, tcToSeconds, rateInfo, renderLtc } from './ltc.js';
import { parseMidi, midiKey, describeMidiKey, mscForUs } from './midi.js';
import { importFixtureFile } from './fixture-import.js';
import { StageView, SHAPES, DEFAULT_STAGE, defaultPlacement, STAGE_GRID } from './stage.js';
import { Stage3D } from './stage3d.js';
import { TRUSS_TYPES, newTruss, goalpost } from './truss.js';
import { isMover, panTiltChannels, panTiltValues, readPanTilt, aimAt, panTiltDegrees, panRange, tiltRange, stageSize, mountOf, depthOf, onFloor } from './aim.js';
import { ACTIONS, WORKS_WHILE_TYPING, mergeKeymap, defaultKeymap, comboFromEvent, findAction, formatCombo } from './keymap.js';
import { HELP_SECTIONS } from './help.js';

const IS_MAC = /Mac/i.test(navigator.platform || navigator.userAgent);

// ---------------------------------------------------------------- per-computer preferences

const DEFAULT_PREFS = { goGuardMs: 400, confirmQuit: true, followPlayhead: true, splash: true, dmxRate: 40, autoConnect: true, seenHelp: false, inspectorPos: 'under', showStage: true, panicLights: true, checkUpdates: true, backupMinutes: 3, midiIn: '', ltcInEnabled: false, ltcInDevice: '', ltcInCh: 1, ltcFreewheel: 1 };
let prefs = { ...DEFAULT_PREFS, ...JSON.parse(localStorage.getItem('msp-prefs') || '{}') };
function savePrefs() { localStorage.setItem('msp-prefs', JSON.stringify(prefs)); }
let keymap = mergeKeymap(JSON.parse(localStorage.getItem('msp-keymap') || 'null'));
function saveKeymap() { localStorage.setItem('msp-keymap', JSON.stringify(keymap)); }

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const basename = (p) => String(p || '').split(/[\\/]/).pop();
const stripExt = (n) => n.replace(/\.[^.]+$/, '');
const SCENE_COLORS = ['#e74c3c', '#3498db', '#2ecc71', '#f1c40f', '#9b59b6', '#e67e22', '#1abc9c', '#ecf0f1', '#e84393', '#00cec9'];

// ---------------------------------------------------------------- state

function newShow() {
  return {
    format: 'msp-show', version: 1,
    cues: [],
    fixtures: [],
    scenes: [],
    chases: [],
    effects: [],
    live: { bpm: 120, columns: 6, buttons: [], touchExclusive: true, backFade: 2 },
    settings: {
      output: { type: 'none', serialPath: '', host: '255.255.255.255', universe: 0 },
      audio: { deviceId: '', musicCh: 1, ltcCh: 0, ltcLevelDb: -10, ltcRate: '30' },
      defaultFade: 1,
      stopFade: 2,
      house: { mode: 'white', sceneId: '', level: 70, fade: 1 },
      midi: { map: {}, mscDevice: 127 },
      chase: { mode: 'lights' },
    },
    stage: { ...DEFAULT_STAGE },
  };
}

const S = {
  show: newShow(),
  filePath: null,
  dirty: false,
  selectedCueId: null,
  selectedEventId: null,
  selectedSceneId: null,
  sceneLive: false,
  selectedFixtures: new Set(),
  runs: new Map(), // cueId -> run
  lightSource: { type: 'static' },
  look: new Float32Array(512),
  lastFrame: new Uint8Array(512),
  master: 1,
  blackout: false,
  cursor: new Map(), // cueId -> cursor time
  record: false,
  preview: false,
  focus: 'cues', // 'cues' | 'timeline'
  undo: [],
  redo: [],
  missing: new Set(),
  loadingCues: new Set(),
  dmxStatus: null,
  sceneCache: new Map(),
  looksMode: 'scenes', // Scenes & FX tab: 'scenes' | 'chases' | 'effects'
  selectedChaseId: null,
  selectedEffectId: null,
  editorStart: performance.now() / 1000, // time base for previewing a chase/effect in its editor
  layers: new Map(), // live button id -> { start, fade, releasedAt, relAmount }
  liveMaster: 1,
  liveEdit: false,
  selectedButtonId: null,
  taps: [],
  beatAnchor: performance.now() / 1000,
  tlSnap: false,
  tlGrid: '0.5',
};

let audio;
let timeline;
let stageView;
let miniStage;
let liveStage;
let fxStage;
let stageSelected = null;
let stageDual, miniDual, liveDual, fxDual; // 2D / 3D pairs

// ---------------------------------------------------------------- helpers

const cues = () => S.show.cues;
const cueById = (id) => cues().find((c) => c.id === id);
const cueIndex = (id) => cues().findIndex((c) => c.id === id);
const scenesById = () => new Map(S.show.scenes.map((s) => [s.id, s]));
const selectedCue = () => cueById(S.selectedCueId);

const chasesById = () => new Map((S.show.chases || []).map((c) => [c.id, c]));
const effectsById = () => new Map((S.show.effects || []).map((c) => [c.id, c]));
const liveBpm = () => Number(S.show.live?.bpm) || 120;

// A "ref" names anything that can light the stage: a scene id, '__blackout', 'chase:<id>' or 'fx:<id>'.
function refOfEvent(ev) {
  if (ev.kind === 'chase') return `chase:${ev.refId}`;
  if (ev.kind === 'effect') return `fx:${ev.refId}`;
  return ev.sceneId;
}
function refInfo(ref) {
  if (typeof ref === 'string' && ref.startsWith('chase:')) {
    const c = chasesById().get(ref.slice(6));
    return c ? { name: c.name, color: c.color, kind: 'chase' } : { name: '(missing chase)', color: '#666666', kind: 'chase' };
  }
  if (typeof ref === 'string' && ref.startsWith('fx:')) {
    const f = effectsById().get(ref.slice(3));
    return f ? { name: f.name, color: f.color, kind: 'effect' } : { name: '(missing effect)', color: '#666666', kind: 'effect' };
  }
  return { ...sceneInfo(ref), kind: 'scene' };
}
const eventInfo = (ev) => refInfo(refOfEvent(ev));

// <select> options for anything that can go on a timeline or a live button.
function refOptions(selected, { blackout = true } = {}) {
  const sc = S.show.scenes.map((s, i) => `<option value="${s.id}" ${s.id === selected ? 'selected' : ''}>${i < 9 ? `${i + 1}. ` : ''}${esc(s.name)}</option>`);
  if (blackout) sc.push(`<option value="__blackout" ${selected === '__blackout' ? 'selected' : ''}>Blackout</option>`);
  const ch = (S.show.chases || []).map((c) => `<option value="chase:${c.id}" ${`chase:${c.id}` === selected ? 'selected' : ''}>${esc(c.name)}</option>`);
  const fx = (S.show.effects || []).map((c) => `<option value="fx:${c.id}" ${`fx:${c.id}` === selected ? 'selected' : ''}>${esc(c.name)}</option>`);
  return `<optgroup label="Scenes">${sc.join('')}</optgroup>`
    + (ch.length ? `<optgroup label="Chases">${ch.join('')}</optgroup>` : '')
    + (fx.length ? `<optgroup label="Effects">${fx.join('')}</optgroup>` : '');
}

function refExists(ref) {
  if (!ref) return false;
  if (ref === '__blackout') return true;
  if (ref.startsWith('chase:')) return chasesById().has(ref.slice(6));
  if (ref.startsWith('fx:')) return effectsById().has(ref.slice(3));
  return S.show.scenes.some((s) => s.id === ref);
}

function sceneInfo(id) {
  if (id === '__blackout') return { name: 'Blackout', color: '#444444' };
  const sc = S.show.scenes.find((s) => s.id === id);
  return sc ? { name: sc.name, color: sc.color || '#888888' } : { name: '(missing look)', color: '#666666' };
}

function toast(msg, kind = 'info') {
  if (kind === 'error' && window.msp.log) window.msp.log('warn', 'message', msg);
  const t = $('#toast');
  t.textContent = msg;
  t.className = `show ${kind}`;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { t.className = ''; }, kind === 'error' ? 5000 : 2500);
}

function snapshot() { return JSON.stringify(S.show); }

function mutate(fn, opts = {}) {
  if (!opts.noUndo) {
    S.undo.push(snapshot());
    if (S.undo.length > 100) S.undo.shift();
    S.redo = [];
  }
  fn();
  S.sceneCache.clear();
  markDirty();
  if (opts.render !== false) renderAll();
}

// Autosave: a crash-recovery copy in local storage, written a moment after every change.
function writeAutosave() {
  try { localStorage.setItem('msp-autosave', JSON.stringify({ show: S.show, filePath: S.filePath, dirty: S.dirty, time: Date.now() })); } catch { /* */ }
}

// Rolling backups to disk (Settings → Autosave & backups).
let lastBackupJson = '';
let lastBackupAt = Date.now();
async function backupNow(reason) {
  if (S.sandbox) return;
  if (reason === 'timer' && Date.now() - lastBackupAt < (Number(prefs.backupMinutes) || 3) * 60000) return;
  lastBackupAt = Date.now();
  const json = JSON.stringify(S.show);
  if (json === lastBackupJson) return;
  try {
    await window.msp.writeBackup(S.filePath ? stripExt(basename(S.filePath)) : 'Untitled show', S.show);
    lastBackupJson = json;
  } catch (e) { console.warn('backup failed', reason, e); }
}

function markDirty() {
  S.dirty = true;
  updateTitle();
  clearTimeout(markDirty._t);
  markDirty._t = setTimeout(() => {
    if (S.sandbox) return; // trial changes aren't autosaved
    writeAutosave();
  }, 500);
}

function undo() {
  if (!S.undo.length) return;
  S.redo.push(snapshot());
  S.show = JSON.parse(S.undo.pop());
  S.sceneCache.clear();
  markDirty(); renderAll();
  toast('Undo');
}
function redo() {
  if (!S.redo.length) return;
  S.undo.push(snapshot());
  S.show = JSON.parse(S.redo.pop());
  S.sceneCache.clear();
  markDirty(); renderAll();
  toast('Redo');
}

function updateTitle() {
  const name = S.filePath ? stripExt(basename(S.filePath)) : 'Untitled show';
  document.title = `${name}${S.dirty ? ' •' : ''} — MSP StageQ`;
  $('#showname').textContent = `${name}${S.dirty ? ' (edited)' : ''}`;
}

function nextCueNumber() {
  let max = 0;
  for (const c of cues()) { const n = parseFloat(c.number); if (!isNaN(n) && n > max) max = n; }
  return String(Math.floor(max) + 1);
}

// ---------------------------------------------------------------- cue creation

async function addAudioFiles(paths) {
  if (!paths.length) return;
  const created = [];
  mutate(() => {
    let insertAt = S.selectedCueId ? cueIndex(S.selectedCueId) + 1 : cues().length;
    for (const p of paths) {
      const cue = {
        id: uid('cue'), number: nextCueNumber(), name: stripExt(basename(p)), type: 'audio', file: p,
        volumeDb: 0, fadeIn: 0, startAt: 0, endAt: 0, follow: 'none', duration: 0,
        timecode: { enabled: true, start: defaultTcStart() }, events: [],
      };
      cues().splice(insertAt++, 0, cue);
      created.push(cue);
    }
    S.selectedCueId = created[0].id;
    S.standbyEnd = false;
  });
  for (const c of created) ensureLoaded(c);
}

function defaultTcStart() {
  // Each new song gets the next hour: 01:00:00:00, 02:00:00:00, ...
  const used = cues().filter((c) => c.type === 'audio').length;
  const h = Math.min(23, used + 1);
  return `${String(h).padStart(2, '0')}:00:00:00`;
}

function addLightCue() {
  mutate(() => {
    const cue = {
      id: uid('cue'), number: nextCueNumber(), name: 'Lights', type: 'light',
      sceneId: S.show.scenes[0] ? S.show.scenes[0].id : '__blackout',
      fade: S.show.settings.defaultFade, follow: 'none',
    };
    if (cue.sceneId !== '__blackout') cue.name = sceneInfo(cue.sceneId).name;
    const at = S.selectedCueId ? cueIndex(S.selectedCueId) + 1 : cues().length;
    cues().splice(at, 0, cue);
    S.selectedCueId = cue.id; S.standbyEnd = false;
  });
}

function addStopCue() {
  mutate(() => {
    const cue = { id: uid('cue'), number: nextCueNumber(), name: 'Stop all audio', type: 'stop', fade: S.show.settings.stopFade, follow: 'none' };
    const at = S.selectedCueId ? cueIndex(S.selectedCueId) + 1 : cues().length;
    cues().splice(at, 0, cue);
    S.selectedCueId = cue.id; S.standbyEnd = false;
  });
}

function deleteSelectedCue() {
  const c = selectedCue();
  if (!c) return;
  const run = S.runs.get(c.id);
  if (run) audio.stop(run, 0);
  const i = cueIndex(c.id);
  mutate(() => {
    cues().splice(i, 1);
    const n = cues()[Math.min(i, cues().length - 1)];
    S.selectedCueId = n ? n.id : null;
  });
}

function moveSelectedCue(dir) {
  const i = cueIndex(S.selectedCueId);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= cues().length) return;
  mutate(() => { const [c] = cues().splice(i, 1); cues().splice(j, 0, c); });
}

// ---------------------------------------------------------------- audio loading

async function ensureLoaded(cue) {
  if (!cue || cue.type !== 'audio' || !cue.file) return null;
  if (audio.buffers.has(cue.file)) return audio.buffers.get(cue.file);
  S.loadingCues.add(cue.id);
  renderCueListStatus();
  try {
    const exists = await window.msp.fileExists(cue.file);
    if (!exists) { S.missing.add(cue.file); throw new Error(`File not found: ${cue.file}`); }
    S.missing.delete(cue.file);
    const entry = await audio.load(cue.file);
    if (Math.abs((cue.duration || 0) - entry.buffer.duration) > 0.01) {
      cue.duration = entry.buffer.duration; // not an undoable edit
      markDirty();
    }
    return entry;
  } catch (e) {
    console.error(e);
    toast(e.message || String(e), 'error');
    return null;
  } finally {
    S.loadingCues.delete(cue.id);
    renderCueList();
    if (S.selectedCueId === cue.id) renderTimelinePanel();
  }
}

// Keep the selected cue and the next two audio cues decoded so GO is instant. One file at a
// time, nearest first, so opening a show with long recordings doesn't swamp the app.
let preloadQueue = [], preloading = false;
function preloadAround() {
  const i = Math.max(0, cueIndex(S.selectedCueId));
  const keep = new Set();
  const want = [];
  for (let j = i; j < cues().length && want.length < 3; j++) {
    const c = cues()[j];
    if (c.type === 'audio' && c.file) { keep.add(c.file); want.push(c.id); }
  }
  for (const r of S.runs.values()) { const c = cueById(r.cueId); if (c) keep.add(c.file); }
  audio.evict(keep, 6);
  preloadQueue = want;
  if (!preloading) runPreload();
}
async function runPreload() {
  preloading = true;
  try {
    while (preloadQueue.length) {
      const c = cueById(preloadQueue.shift());
      if (c && c.file && !audio.buffers.has(c.file)) await ensureLoaded(c);
    }
  } finally { preloading = false; }
}
// Waveforms saved from last time: show them straight away, before any decoding.
async function loadCachedWaveforms() {
  for (const c of cues()) {
    if (c.type !== 'audio' || !c.file || audio.peaks.has(c.file)) continue;
    const p = await audio.loadCachedPeaks(c.file);
    if (p && S.selectedCueId === c.id) renderTimelinePanel();
  }
}

// ---------------------------------------------------------------- playback

let lastGo = 0;
async function go() {
  const c = selectedCue();
  if (!c || S.standbyEnd) return;
  const now = performance.now();
  if (prefs.goGuardMs > 0 && now - lastGo < prefs.goGuardMs) { toast('GO ignored (GO protection)'); return; }
  lastGo = now;
  const i = cueIndex(c.id);
  const next = cues()[i + 1];
  if (next) S.selectedCueId = next.id;
  else S.standbyEnd = true; // don't re-fire the last cue on a second GO
  renderAll();
  await fireCue(c);
}

// Pre-wait and post-wait (like QLab). A cue with a pre-wait counts down before it starts;
// the post-wait is how long after it the next cue fires (auto-continue: after this one
// starts; auto-follow: after it ends). Stop all and Panic cancel any waits.
const waits = new Map(); // cueId -> { kind: 'pre' | 'post', until, timer }
function startWait(cueId, kind, secs, fn) {
  cancelWait(cueId, kind);
  const w = { kind, until: performance.now() + secs * 1000, timer: setTimeout(() => { if (waits.get(`${kind}:${cueId}`) === w) waits.delete(`${kind}:${cueId}`); fn(); }, secs * 1000) };
  waits.set(`${kind}:${cueId}`, w);
}
function cancelWait(cueId, kind) { const k = `${kind}:${cueId}`; const w = waits.get(k); if (w) { clearTimeout(w.timer); waits.delete(k); } }
function cancelAllWaits() { for (const w of waits.values()) clearTimeout(w.timer); waits.clear(); }
const waitLeft = (cueId, kind) => { const w = waits.get(`${kind}:${cueId}`); return w ? Math.max(0, (w.until - performance.now()) / 1000) : null; };

function fireNext(c) {
  const nxt = cues()[cueIndex(c.id) + 1];
  if (!nxt) return;
  if (S.selectedCueId === nxt.id) S.selectedCueId = (cues()[cueIndex(nxt.id) + 1] || nxt).id;
  const post = Math.max(0, Number(c.postWait) || 0);
  if (post > 0) startWait(c.id, 'post', post, () => fireCue(nxt));
  else fireCue(nxt);
}

async function fireCue(c, fromPos) {
  const pre = Math.max(0, Number(c.preWait) || 0);
  if (pre > 0 && fromPos == null) { startWait(c.id, 'pre', pre, () => startCue(c)); renderCueListStatus(); return; }
  return startCue(c, fromPos);
}

async function startCue(c, fromPos) {
  if (c.type === 'audio') {
    const entry = await ensureLoaded(c);
    if (!entry) return;
    const existing = S.runs.get(c.id);
    if (existing) audio.stop(existing, 0);
    const from = fromPos != null ? fromPos : (c.startAt || 0);
    const run = audio.start(c, entry, from, onRunEnded);
    S.runs.delete(c.id); // re-insert so the newest run is last ("stop the last cue")
    S.runs.set(c.id, run);
    if ((c.events || []).length) {
      S.lightSource = { type: 'timeline', cueId: c.id, base: Float32Array.from(S.look) };
    }
    renderCueList();
  } else if (c.type === 'light') {
    S.lightSource = {
      type: 'fade', from: Float32Array.from(S.look), target: targetFor(c.sceneId, scenesById(), S.show.fixtures),
      start: performance.now() / 1000, dur: Math.max(0, Number(c.fade) || 0), cueId: c.id,
    };
    flash(c.id);
  } else if (c.type === 'stop') {
    stopAll(Math.max(0, Number(c.fade) || 0));
    flash(c.id);
  }
  if (c.follow === 'continue') {
    fireNext(c);
  } else if (c.follow === 'follow' && c.type !== 'audio') {
    // Light/stop cues "follow" once their fade completes.
    startWait(c.id, 'fade', Math.max(0, Number(c.fade) || 0), () => fireNext(c));
  }
}

const flashing = new Map();
function flash(cueId) {
  flashing.set(cueId, performance.now());
  renderCueListStatus();
  setTimeout(() => { flashing.delete(cueId); renderCueListStatus(); }, 1500);
}

function onRunEnded(run, why) {
  if (S.runs.get(run.cueId) !== run) return;
  S.runs.delete(run.cueId);
  if (S.lightSource.type === 'timeline' && S.lightSource.cueId === run.cueId) S.lightSource = { type: 'static' };
  renderCueList();
  const c = cueById(run.cueId);
  if (why === 'ended' && c && c.follow === 'follow') fireNext(c);
}

// Stop one cue: its audio fades out (stop fade from Settings) and any wait it has is cancelled.
function stopCue(c) {
  if (!c) return false;
  const run = S.runs.get(c.id);
  const waiting = waitLeft(c.id, 'pre') != null || waitLeft(c.id, 'post') != null || waitLeft(c.id, 'fade') != null;
  for (const k of ['pre', 'post', 'fade']) cancelWait(c.id, k);
  if (run) audio.stop(run, Math.max(0, Number(S.show.settings.stopFade) || 0));
  if (run || waiting) { toast(`Stopped ${c.number ? `${c.number} ` : ''}${c.name}`); renderCueListStatus(); return true; }
  return false;
}
// The shortcut: stop the selected (standby) cue if it's playing, otherwise the cue started most recently.
function stopOneCue() {
  const sel = selectedCue();
  if (sel && (S.runs.has(sel.id) || waitLeft(sel.id, 'pre') != null)) return stopCue(sel);
  const ids = [...S.runs.keys()];
  const last = ids.length ? cueById(ids[ids.length - 1]) : null;
  if (last) return stopCue(last);
  toast('Nothing is playing');
  return false;
}

function stopAll(fade) {
  cancelAllWaits();
  if (chase.reader) chase.hold = true; // don't let incoming timecode restart it until the timecode stops
  for (const run of [...S.runs.values()]) audio.stop(run, fade);
}

function panic() {
  stopAll(0.05);
  if (S.lightSource.type === 'chase') S.lightSource = { type: 'static' };
  if (S.lightSource.type === 'fade' || S.lightSource.type === 'timeline') S.lightSource = { type: 'static' };
  if (prefs.panicLights !== false) {
    releaseAllLive(); S.layers.clear();
    setBlackout(true);
    toast(S.house ? 'Panic: audio stopped, lights blacked out (House lights still on)' : 'Panic: audio stopped and lights blacked out. Press B (Blackout) to bring them back.');
  } else toast('Panic: all audio stopped');
}

// ---------------------------------------------------------------- house lights
// One press: a safe working light on every fixture that overrides everything,
// including blackout and the grand master. Fades in and out.

function setHouse(on) {
  S.house = on;
  S.houseFrom = { t: performance.now() / 1000, amt: houseAmount() };
  $('#house-btn').classList.toggle('active', on);
  toast(on ? 'House lights on' : 'House lights off');
}
function houseAmount() {
  if (!S.houseFrom) return S.house ? 1 : 0;
  const fade = Math.max(0, Number(S.show.settings.house?.fade) || 0);
  const k = fade > 0 ? Math.min(1, (performance.now() / 1000 - S.houseFrom.t) / fade) : 1;
  return S.houseFrom.amt + ((S.house ? 1 : 0) - S.houseFrom.amt) * k;
}
function houseFrame(base) {
  const h = S.show.settings.house || {};
  const out = Float32Array.from(base);
  if (h.mode === 'scene' && h.sceneId && S.show.scenes.some((x) => x.id === h.sceneId)) {
    applyTarget(out, targetFor(h.sceneId, scenesById(), S.show.fixtures), 1);
    return finalizeFrame(out, S.show.fixtures, 1, false);
  }
  const lv = Math.round((Math.max(0, Math.min(100, Number(h.level) || 0)) / 100) * 255);
  for (const fx of S.show.fixtures) {
    const chs = fixtureChannels(fx);
    const set = (re, v) => chs.forEach((n, i) => { if (re.test(n)) { const a = fx.address - 1 + i; if (a >= 0 && a < 512) out[a] = v; } });
    const hasW = chs.some((n) => /^(white|warm ?white|cool ?white)$/i.test(n));
    const hasDim = chs.some((n) => /^(dimmer|intensity|master)$/i.test(n));
    set(/^(dimmer|intensity|master)$/i, hasDim ? lv : 255);
    if (hasW) { set(/^(white|warm ?white|cool ?white)$/i, hasDim ? 255 : lv); set(/^(red|green|blue)$/i, 0); }
    else { set(/^red$/i, hasDim ? 255 : lv); set(/^green$/i, hasDim ? 230 : Math.round(lv * 0.9)); set(/^blue$/i, hasDim ? 200 : Math.round(lv * 0.78)); }
    set(/^(amber|uv)$/i, 0);
    set(/^strobe$/i, 0);
  }
  return finalizeFrame(out, S.show.fixtures, 1, false);
}

function togglePauseAll() {
  const runs = [...S.runs.values()];
  if (!runs.length) return;
  const anyPlaying = runs.some((r) => !r.paused);
  for (const r of runs) anyPlaying ? audio.pause(r) : audio.resume(r);
  renderCueList();
}

function setBlackout(on) {
  S.blackout = on;
  $('#blackout-btn').classList.toggle('active', on);
}

// ---------------------------------------------------------------- lighting tick (runs even when hidden)

function computeShowLook() {
  const src = S.lightSource;
  if (src.type === 'fade') {
    const el = performance.now() / 1000 - src.start;
    S.look = fadeLook(src.from, src.target, el, src.dur);
    if (el >= src.dur) S.lightSource = { type: 'static' };
  } else if (src.type === 'timeline') {
    const run = S.runs.get(src.cueId);
    const c = cueById(src.cueId);
    if (run && c) S.look = timelineLook(src.base, c.events || [], audio.position(run), scenesById(), S.show.fixtures, S.sceneCache);
  } else if (src.type === 'chase') {
    const c = cueById(src.cueId);
    if (c) S.look = timelineLook(src.base, c.events || [], src.pos, scenesById(), S.show.fixtures, S.sceneCache);
  } else if (src.type === 'preview') {
    const c = cueById(src.cueId);
    if (c) S.look = timelineLook(src.base, c.events || [], S.cursor.get(c.id) || 0, scenesById(), S.show.fixtures, S.sceneCache);
  }
  const ctx = fxContext();
  // Chase/effect blocks on the song timeline sit on top of its looks.
  let out = Float32Array.from(S.look);
  if (src.type === 'timeline' || src.type === 'preview' || src.type === 'chase') {
    const c = cueById(src.cueId);
    const run = S.runs.get(src.cueId);
    const t = src.type === 'timeline' ? (run ? audio.position(run) : null) : src.type === 'chase' ? src.pos : (c ? S.cursor.get(c.id) || 0 : null);
    if (c && t != null) applyTimelineLayers(out, c.events || [], t, ctx);
  }
  // Live buttons on top, in the order they were fired (latest wins).
  applyLiveLayers(out, ctx);
  // Movers aimed by hand on the Live page's stage view win over everything above.
  applyLivePositions(out);
  // Scenes & FX: the stage view there always previews what's being edited;
  // the rig only gets it when "Send to rig" is ticked.
  S.previewFrame = null;
  if ($('#tab-scenes').classList.contains('active')) {
    const pv = Float32Array.from(out);
    const now = performance.now() / 1000;
    if (S.looksMode === 'scenes' && S.selectedSceneId) applyTarget(pv, targetFor(S.selectedSceneId, ctx.scenesById, S.show.fixtures), 1);
    else if (S.looksMode === 'chases' && S.selectedChaseId) { const ch = ctx.chasesById.get(S.selectedChaseId); if (ch) applyChase(pv, ch, now - S.editorStart, 1, ctx.scenesById, S.show.fixtures, ctx.bpm); }
    else if (S.looksMode === 'effects' && S.selectedEffectId) { const ef = ctx.effectsById.get(S.selectedEffectId); if (ef) applyEffect(pv, ef, now - S.editorStart, 1, S.show.fixtures, ctx.bpm); }
    S.previewFrame = finalizeFrame(pv, S.show.fixtures, S.master, S.blackout);
    if (S.sceneLive) return S.previewFrame;
  }
  return finalizeFrame(out, S.show.fixtures, S.master, S.blackout);
}

function computeLook() {
  const frame = computeShowLook();
  const amt = houseAmount();
  if (amt <= 0.001) return frame;
  const hf = houseFrame(S.look);
  if (amt >= 0.999) return hf;
  const out = new Uint8Array(512);
  for (let i = 0; i < 512; i++) out[i] = Math.round(frame[i] + (hf[i] - frame[i]) * amt);
  if (S.previewFrame) S.previewFrame = out;
  return out;
}

function fxContext() {
  return { scenesById: scenesById(), chasesById: chasesById(), effectsById: effectsById(), fixtures: S.show.fixtures, bpm: liveBpm() };
}

// ---------------------------------------------------------------- live layers (Live page buttons)

const liveButtons = () => S.show.live.buttons;
const buttonById = (id) => liveButtons().find((b) => b.id === id);

function layerAmount(L, now) {
  const fin = L.fade > 0 ? Math.min(1, (now - L.start) / L.fade) : 1;
  if (L.releasedAt == null) return fin;
  const out = L.fade > 0 ? 1 - (now - L.releasedAt) / L.fade : 0;
  return Math.max(0, Math.min(L.relAmount ?? fin, (L.relAmount ?? 1) * out));
}

function applyLiveLayers(out, ctx) {
  if (!S.layers.size) return out;
  const now = performance.now() / 1000;
  for (const [id, L] of S.layers) {
    const b = buttonById(id);
    const amt = layerAmount(L, now) * S.liveMaster;
    if (!b || (L.releasedAt != null && amt <= 0.0001)) {
      if (!b || L.releasedAt != null) { S.layers.delete(id); markLiveDirty(); }
      continue;
    }
    const ref = b.ref || '';
    // The button's speed knob (and the chase's / effect's own) can change while it runs without it jumping:
    // keep a clock that runs at the combined speed.
    const item = ref.startsWith('chase:') ? ctx.chasesById.get(ref.slice(6)) : ref.startsWith('fx:') ? ctx.effectsById.get(ref.slice(3)) : null;
    const isp = speedOf(item);
    L.clock = (L.clock || 0) + Math.max(0, now - (L.last ?? L.start)) * speedOf(b) * isp; L.last = now;
    const t = L.clock / isp;
    if (ref.startsWith('chase:')) { if (item) applyChase(out, item, t, amt, ctx.scenesById, ctx.fixtures, ctx.bpm); }
    else if (ref.startsWith('fx:')) { if (item) applyEffect(out, item, t, amt, ctx.fixtures, ctx.bpm); }
    else if (ref) applyTarget(out, targetFor(ref, ctx.scenesById, ctx.fixtures), amt);
  }
  return out;
}

function fireLive(id) {
  const b = buttonById(id);
  if (!b || !refExists(b.ref)) { if (b) toast(`"${b.label || 'Button'}" has nothing assigned`, 'error'); return; }
  const now = performance.now() / 1000;
  // Exclusive group: firing one releases the others in the same group.
  if (b.group) for (const [oid, L] of S.layers) { const o = buttonById(oid); if (oid !== id && o && o.group === b.group && L.releasedAt == null) releaseLive(oid); }
  // Touching buttons take turns (like Lightkey): firing one releases the ones it touches.
  if (S.show.live.touchExclusive !== false) for (const oid of clusterOf(liveButtons(), id)) if (isLiveOn(oid)) releaseLive(oid);
  S.layers.delete(id); // re-insert so it's applied last (latest wins)
  S.layers.set(id, { start: now, fade: Math.max(0, Number(b.fade) || 0), releasedAt: null });
  markLiveDirty();
}

function releaseLive(id, outFade) {
  const L = S.layers.get(id);
  if (!L || L.releasedAt != null) return;
  const now = performance.now() / 1000;
  L.relAmount = layerAmount(L, now);
  L.releasedAt = now;
  if (outFade != null) L.fade = Math.max(L.fade || 0, outFade);
  if (!(L.fade > 0)) S.layers.delete(id);
  markLiveDirty();
}

function releaseAllLive() {
  for (const id of [...S.layers.keys()]) releaseLive(id);
  releaseLivePositions();
}

// Back to show: let go of everything on the Live page and fade smoothly back to whatever the show is doing.
function backToShow() {
  const fade = Math.max(0, Number(S.show.live.backFade ?? 2));
  const had = [...S.layers.values()].some((L) => L.releasedAt == null) || (S.livePos && S.livePos.size);
  for (const id of [...S.layers.keys()]) releaseLive(id, fade);
  releaseLivePositions();
  toast(had ? `Back to show (${fade} s fade)` : 'Already following the show');
}

// ---------------------------------------------------------------- mover positions set by hand on the Live page

function applyLivePositions(out) {
  if (!S.livePos || !S.livePos.size) return out;
  for (const [id, pt] of S.livePos) {
    const fx = S.show.fixtures.find((f) => f.id === id);
    if (!fx) { S.livePos.delete(id); continue; }
    for (const [i, v] of Object.entries(panTiltValues(fx, pt.pan, pt.tilt))) {
      const a = fx.address - 1 + Number(i);
      if (a >= 0 && a < 512) out[a] = v;
    }
  }
  return out;
}

function releaseLivePositions(id) {
  if (!S.livePos || !S.livePos.size) return;
  if (id) S.livePos.delete(id); else S.livePos.clear();
  markLiveDirty();
}

function aimLive(fx, target, phase) {
  if (phase === 'end' || !target) return;
  S.livePos = S.livePos || new Map();
  const cur = S.livePos.get(fx.id) || readPanTilt(fx, S.lastFrame || new Uint8Array(512));
  const pt = aimAt(fx, target, S.show.stage, cur);
  if (phase === 'start' && !S.livePos.has(fx.id)) markLiveDirty();
  S.livePos.set(fx.id, { pan: pt.pan, tilt: pt.tilt });
}

// ---------------------------------------------------------------- mover positions in a scene

// Pan / tilt (0..1) stored in a scene for a fixture, or null where it isn't set.
function scenePanTilt(sc, fx) {
  const v = (sc && sc.values && sc.values[fx.id]) || {};
  const c = panTiltChannels(fx);
  const get = (a, f) => (v[a] === undefined ? null : f >= 0 && v[f] !== undefined ? (v[a] * 256 + v[f]) / 65535 : v[a] / 255);
  return { pan: c.pan >= 0 ? get(c.pan, c.panFine) : null, tilt: c.tilt >= 0 ? get(c.tilt, c.tiltFine) : null };
}

function setScenePanTilt(sc, fx, pan, tilt) {
  sc.values = sc.values || {};
  const v = (sc.values[fx.id] = sc.values[fx.id] || {});
  Object.assign(v, panTiltValues(fx, pan, tilt));
}

const sceneMovers = (fx) => (S.selectedFixtures.has(fx.id) ? S.show.fixtures.filter((f) => S.selectedFixtures.has(f.id) && isMover(f)) : [fx]);

let aimUndoPushed = false;
function aimScene(fx, target, phase) {
  const sc = S.looksMode === 'scenes' && S.show.scenes.find((x) => x.id === S.selectedSceneId);
  if (!sc) { if (phase === 'start') toast('Select a scene to aim movers in it'); return; }
  if (phase === 'end') { aimUndoPushed = false; renderSceneEditor(); return; }
  if (!target) return;
  if (!aimUndoPushed) { S.undo.push(snapshot()); S.redo = []; aimUndoPushed = true; }
  // every selected mover points at the same spot
  for (const t of sceneMovers(fx)) {
    const cur = scenePanTilt(sc, t);
    const live = readPanTilt(t, S.previewFrame || S.lastFrame || new Uint8Array(512));
    const pt = aimAt(t, target, S.show.stage, { pan: cur.pan ?? live.pan ?? 0.5, tilt: cur.tilt ?? live.tilt ?? 0.5 });
    setScenePanTilt(sc, t, pt.pan, pt.tilt);
  }
  S.sceneCache.clear(); markDirty();
  refreshFaderLabels(sc);
}

const isLiveOn = (id) => { const L = S.layers.get(id); return !!L && L.releasedAt == null; };

function pressLive(id) {
  const b = buttonById(id); if (!b) return;
  if (b.mode === 'flash') fireLive(id);
  else if (isLiveOn(id)) releaseLive(id);
  else fireLive(id);
}
function unpressLive(id) {
  const b = buttonById(id); if (!b) return;
  if (b.mode === 'flash') releaseLive(id);
}

let liveDirty = false;
function markLiveDirty() { liveDirty = true; }

function tap() {
  const r = tapTempo(S.taps, performance.now());
  S.taps = r.taps;
  S.beatAnchor = performance.now() / 1000;
  if (r.bpm) {
    S.show.live.bpm = Math.max(20, Math.min(300, r.bpm));
    markDirty();
    const inp = $('#live-bpm'); if (inp && document.activeElement !== inp) inp.value = S.show.live.bpm;
  }
  const t = $('#tap-btn'); if (t) { t.classList.add('hit'); setTimeout(() => t.classList.remove('hit'), 90); }
}

let lastSent = 0;
function lightingTick() {
  chaseTick();
  const frame = computeLook();
  let changed = false;
  for (let i = 0; i < 512; i++) if (frame[i] !== S.lastFrame[i]) { changed = true; break; }
  const now = performance.now();
  if (changed || now - lastSent > 500) {
    // In the sandbox the rig holds the look it had when you went in (unless "Send to rig").
    const out = S.sandbox && !S.sandbox.toRig ? S.sandbox.held : frame;
    window.msp.sendDmxFrame(out);
    S.lastFrame = frame; // the virtual stage always shows what you're trying
    lastSent = now;
  }
}

// ---------------------------------------------------------------- sandbox

function enterSandbox() {
  if (S.sandbox) return;
  S.sandbox = { snapshot: snapshot(), held: Uint8Array.from(S.lastFrame), toRig: false, dirty: S.dirty, undoLen: S.undo.length };
  $('#sandbox-rig').checked = false;
  updateSandboxUi();
  toast('Sandbox on: the rig is held, and nothing is kept unless you choose Keep changes');
}

function leaveSandbox(keep) {
  const sb = S.sandbox;
  if (!sb) return;
  S.sandbox = null;
  if (!keep) {
    releaseAllLive();
    S.layers.clear();
    S.show = JSON.parse(sb.snapshot);
    S.undo.length = Math.min(S.undo.length, sb.undoLen);
    S.redo = [];
    S.sceneCache.clear();
    S.sceneLive = false;
    S.dirty = sb.dirty; updateTitle();
    writeAutosave();
    renderAll();
    if ($('#tab-scenes').classList.contains('active')) renderScenes();
    if ($('#tab-stage').classList.contains('active')) renderStage();
    toast('Sandbox changes thrown away');
  } else {
    toast(S.dirty ? 'Sandbox changes kept (save the show to store them)' : 'Sandbox off');
  }
  updateSandboxUi();
}

function updateSandboxUi() {
  const on = !!S.sandbox;
  document.body.classList.toggle('sandbox', on);
  $('#sandbox-bar').classList.toggle('hidden', !on);
  $('#sandbox-btn').classList.toggle('on', on);
  $('#sandbox-btn').classList.toggle('hidden', !on);
  $('#fx-sandbox').classList.toggle('on', on);
  $('#fx-sandbox').textContent = on ? 'Sandbox on: Keep or Throw away above' : 'Try in sandbox';
  if (on) $('#sandbox-msg').textContent = S.sandbox.toRig
    ? 'Try anything. The real lights follow what you do, but nothing is kept unless you choose Keep changes.'
    : 'Try anything. The rig is holding its last look, and only the virtual stage shows your changes.';
}

// ---------------------------------------------------------------- UI: cue list

function cueDuration(c) {
  if (c.type !== 'audio') return c.fade ? `${c.fade}s fade` : '';
  const d = c.duration || 0;
  if (!d) return '';
  const end = c.endAt && c.endAt > 0 ? Math.min(c.endAt, d) : d;
  return formatTime(end - (c.startAt || 0), false);
}

function renderCueList() {
  const tb = $('#cuelist tbody');
  tb.innerHTML = cues().map((c) => {
    const sel = c.id === S.selectedCueId;
    const missing = c.type === 'audio' && S.missing.has(c.file);
    const typeLabel = { audio: 'Audio', light: 'Light', stop: 'Stop' }[c.type];
    const extra = c.type === 'light' ? `<span class="chip" style="background:${sceneInfo(c.sceneId).color};color:${textOn(sceneInfo(c.sceneId).color)}">${esc(sceneInfo(c.sceneId).name)}</span>`
      : c.type === 'audio' && (c.events || []).length ? `<span class="chip lt">${c.events.length} light${c.events.length === 1 ? '' : 's'}</span>` : '';
    return `<tr data-id="${c.id}" class="${sel ? 'sel' : ''} ${missing ? 'missing' : ''} t-${c.type}">
      <td class="c-sb">${sel ? '▶' : ''}</td>
      <td class="c-num">${esc(c.number)}</td>
      <td class="c-name">${esc(c.name)} ${extra} ${missing ? '<span class="warn">file missing</span>' : ''}</td>
      <td class="c-type">${typeLabel}</td>
      <td class="c-dur">${cueDuration(c)}</td>
      <td class="c-follow">${c.preWait > 0 ? `<span class="muted small" title="Pre-wait">⏱${c.preWait}s</span> ` : ''}${{ none: '', continue: '↓ with next', follow: '↓ after' }[c.follow || 'none']}${c.follow && c.follow !== 'none' && c.postWait > 0 ? ` +${c.postWait}s` : ''}</td>
      <td class="c-state"><div class="cstate"><div class="prog"><div class="bar"></div><span class="ptxt"></span></div><button class="cstop" data-stop="${c.id}" title="Stop this cue (${esc(keymap.stopCue && keymap.stopCue[0] ? formatCombo(keymap.stopCue[0], IS_MAC) : '')})">■</button></div></td>
    </tr>`;
  }).join('');
  $('#drop-hint').style.display = cues().length ? 'none' : 'block';
  const sc = selectedCue();
  $('#standby-name').textContent = sc && !S.standbyEnd ? `${sc.number}  ${sc.name}` : '— end of list —';
  renderCueListStatus();
  const selRow = $(`#cuelist tr.sel`);
  if (selRow) selRow.scrollIntoView({ block: 'nearest' });
}

function renderCueListStatus() {
  for (const tr of $$('#cuelist tbody tr')) {
    const id = tr.dataset.id;
    const run = S.runs.get(id);
    const bar = $('.bar', tr), txt = $('.ptxt', tr);
    tr.classList.toggle('running', !!run);
    tr.classList.toggle('waiting', !run && (waitLeft(id, 'pre') != null || waitLeft(id, 'post') != null));
    tr.classList.toggle('flash', flashing.has(id));
    if (run) {
      const pos = audio.position(run);
      const c = cueById(id);
      const st = c.startAt || 0;
      const frac = (pos - st) / Math.max(0.01, run.end - st);
      bar.style.width = `${Math.max(0, Math.min(1, frac)) * 100}%`;
      txt.textContent = `${run.paused ? '❚❚ ' : ''}${formatTime(pos, false)} / -${formatTime(run.end - pos, false)}`;
    } else if (waitLeft(id, 'pre') != null) {
      bar.style.width = '0'; txt.textContent = `pre-wait ${waitLeft(id, 'pre').toFixed(1)} s`;
    } else if (waitLeft(id, 'post') != null) {
      bar.style.width = '0'; txt.textContent = `next in ${waitLeft(id, 'post').toFixed(1)} s`;
    } else if (S.loadingCues.has(id)) {
      bar.style.width = '0'; txt.textContent = 'loading…';
    } else { bar.style.width = '0'; txt.textContent = flashing.has(id) ? 'fired' : ''; }
  }
}

// ---------------------------------------------------------------- UI: inspector

// Keep the cue info fields in step while a waveform handle is dragged (without rebuilding the panel).
function syncInspectorTrim(c) {
  const set = (f, v) => { const el = $(`#inspector [data-f="${f}"]`); if (el && document.activeElement !== el) el.value = v; };
  set('volumeDb', c.volumeDb);
  set('fadeIn', c.fadeIn || 0);
  set('fadeOut', c.fadeOut || 0);
  set('startAt', formatTime(c.startAt || 0));
  set('endAt', c.endAt ? formatTime(c.endAt) : '');
}

function renderInspector() {
  const el = $('#inspector');
  const c = selectedCue();
  if (!c) { el.innerHTML = '<div class="empty">Select a cue</div>'; return; }
  const followSel = `<label>Then <select data-f="follow">
      <option value="none" ${c.follow === 'none' ? 'selected' : ''}>Wait for GO</option>
      <option value="continue" ${c.follow === 'continue' ? 'selected' : ''}>Auto-continue (fire next with this)</option>
      <option value="follow" ${c.follow === 'follow' ? 'selected' : ''}>Auto-follow (fire next when this ends)</option>
    </select></label>`;
  let body = '';
  if (c.type === 'audio') {
    const rate = S.show.settings.audio.ltcRate;
    const tcOk = parseTimecode(c.timecode?.start, rate) != null;
    body = `
      <div class="file">${esc(c.file)} <button data-act="reveal" class="link">Show in Finder</button> <button data-act="relink" class="link">Replace file…</button></div>
      <div class="grid">
        <label>Volume <input data-f="volumeDb" type="number" step="0.5" min="-60" max="12" value="${c.volumeDb}" class="num" /> dB</label>
        <label>Fade in <input data-f="fadeIn" type="number" step="0.1" min="0" value="${c.fadeIn}" class="num" /> s</label>
        <label title="Fades out before the end point">Fade out <input data-f="fadeOut" type="number" step="0.1" min="0" value="${c.fadeOut || 0}" class="num" /> s</label>
        <label>Start at <input data-f="startAt" data-time type="text" value="${formatTime(c.startAt)}" class="tm" /></label>
        <label>End at <input data-f="endAt" data-time type="text" value="${c.endAt ? formatTime(c.endAt) : ''}" placeholder="end" class="tm" /></label>
      </div>
      <div class="grid">
        <label><input data-f="timecode.enabled" type="checkbox" ${c.timecode?.enabled ? 'checked' : ''}/> Send SMPTE LTC</label>
        <label>TC at file start <input data-f="timecode.start" type="text" value="${esc(c.timecode?.start || '')}" class="tc ${tcOk ? '' : 'bad'}" /></label>
        <span class="muted">${audio.ltcEnabled ? `LTC on output ${S.show.settings.audio.ltcCh}, ${LTC_RATES[rate].label}` : 'LTC output is off (Settings)'}</span>
      </div>
      <div class="grid">
        <label title="Used for the Beat / Bar snap grid and for timeline chases that follow the song">Song tempo <input data-f="bpm" type="number" step="0.1" min="20" max="300" value="${c.bpm || ''}" placeholder="${liveBpm()}" class="num" /> BPM</label>
        <label title="Where the first downbeat is, so the grid lines up with the music">First beat at <input data-f="beatStart" data-time type="text" value="${formatTime(c.beatStart || 0)}" class="tm" /></label>
      </div>`;
  } else if (c.type === 'light') {
    body = `<div class="grid">
        <label>Look <select data-f="sceneId">${sceneOptions(c.sceneId)}</select></label>
        <label>Fade <input data-f="fade" type="number" step="0.1" min="0" value="${c.fade}" class="num" /> s</label>
      </div>
      <p class="muted">Fades the stage to this look. It takes over from any song timeline that is running.</p>`;
  } else if (c.type === 'stop') {
    body = `<div class="grid"><label>Fade out <input data-f="fade" type="number" step="0.1" min="0" value="${c.fade}" class="num" /> s</label></div>
      <p class="muted">Fades out and stops all playing audio. Lights hold.</p>`;
  }
  el.innerHTML = `
    <div class="insp-head">
      <input data-f="number" class="cnum" value="${esc(c.number)}" title="Cue number" />
      <input data-f="name" class="cname" value="${esc(c.name)}" />
    </div>
    ${body}
    <div class="grid">
      <label title="How long to wait after GO before this cue starts">Pre-wait <input data-f="preWait" type="number" step="0.1" min="0" value="${c.preWait || 0}" class="num" /> s</label>
      ${followSel}
      <label title="With Auto-continue: how long after this cue starts the next one fires. With Auto-follow: how long after it ends.">Post-wait <input data-f="postWait" type="number" step="0.1" min="0" value="${c.postWait || 0}" class="num" ${(c.follow || 'none') === 'none' ? 'disabled' : ''}/> s</label>
    </div>`;
}

function sceneOptions(selected, withBlackout = true) {
  const opts = S.show.scenes.map((s, i) => `<option value="${s.id}" ${s.id === selected ? 'selected' : ''}>${i < 9 ? `${i + 1}. ` : ''}${esc(s.name)}</option>`);
  if (withBlackout) opts.push(`<option value="__blackout" ${selected === '__blackout' ? 'selected' : ''}>Blackout</option>`);
  return opts.join('');
}

function setPath(obj, path, value) {
  const parts = path.split('.');
  let o = obj;
  for (let i = 0; i < parts.length - 1; i++) { o[parts[i]] = o[parts[i]] || {}; o = o[parts[i]]; }
  o[parts[parts.length - 1]] = value;
}

function onInspectorChange(e) {
  const t = e.target;
  const f = t.dataset.f;
  const c = selectedCue();
  if (!f || !c) return;
  let v;
  if (t.type === 'checkbox') v = t.checked;
  else if (t.dataset.time !== undefined) {
    v = t.value.trim() === '' ? 0 : parseTime(t.value);
    if (isNaN(v)) { toast('Use m:ss.xx or seconds', 'error'); renderInspector(); return; }
  } else if (t.type === 'number') v = Number(t.value);
  else v = t.value;
  mutate(() => {
    setPath(c, f, v);
    if (f === 'sceneId' && c.type === 'light' && (c.name === 'Lights' || S.show.scenes.some((s) => s.name === c.name) || c.name === 'Blackout')) {
      c.name = sceneInfo(v).name;
    }
  });
  const run = S.runs.get(c.id);
  if (run && f === 'volumeDb') audio.setVolume(run, v);
  if (run && (f === 'fadeIn' || f === 'fadeOut')) audio.setEnvelope(run, { fadeIn: c.fadeIn, fadeOut: c.fadeOut });
}

// ---------------------------------------------------------------- UI: timeline panel

function renderTimelinePanel() {
  const c = selectedCue();
  const panel = $('#timeline-panel');
  const isAudio = c && c.type === 'audio';
  panel.classList.toggle('disabled', !isAudio);
  if (!S.tlScene || (!S.tlSceneUser && S.tlScene === '__blackout' && S.show.scenes.length) || !refExists(S.tlScene)) {
    S.tlScene = S.show.scenes[0] ? S.show.scenes[0].id : '__blackout';
  }
  $('#tl-scene').innerHTML = refOptions(S.tlScene);
  applyTimelineSnap();
  if (!isAudio) {
    $('#tl-title').textContent = 'Lighting timeline';
    timeline.setCue({ peaks: null, duration: 0, events: [] });
    $('#tl-events tbody').innerHTML = '';
    return;
  }
  $('#tl-title').textContent = `Lighting timeline: ${c.number} ${c.name}`;
  const peaks = audio.peaks.get(c.file);
  const sameCue = timeline._cueId === c.id;
  timeline._cueId = c.id;
  timeline.selectedId = S.selectedEventId;
  timeline.cursor = S.cursor.get(c.id) || 0;
  timeline.setCue({
    peaks, duration: (peaks && peaks.duration) || c.duration || 0, events: c.events || [],
    info: eventInfo, startAt: c.startAt, endAt: c.endAt, fadeIn: c.fadeIn, fadeOut: c.fadeOut, volumeDb: c.volumeDb, keepView: sameCue,
  });
  renderEventTable();
}

function applyTimelineSnap() {
  const c = selectedCue();
  const g = S.tlGrid;
  let step = 0;
  if (S.tlSnap) {
    const bpm = Number(c && c.bpm) || liveBpm();
    step = g === 'beat' ? beatSeconds(bpm) : g === 'bar' ? beatSeconds(bpm) * 4 : Number(g) || 0.5;
  }
  timeline.snapStep = step;
  timeline.gridOrigin = (c && Number(c.beatStart)) || 0;
  $('#tl-snap').checked = S.tlSnap;
  $('#tl-grid').value = g;
}

function renderEventTable() {
  const c = selectedCue();
  if (!c || c.type !== 'audio') return;
  const evs = [...(c.events || [])].sort((a, b) => a.time - b.time);
  $('#tl-events tbody').innerHTML = evs.map((ev) => {
    const info = eventInfo(ev);
    const layer = isLayer(ev);
    return `<tr data-ev="${ev.id}" class="${ev.id === S.selectedEventId ? 'sel' : ''}">
      <td><input data-ef="time" value="${formatTime(ev.time)}" class="tm" /></td>
      <td><span class="swatch" style="background:${info.color}"></span><select data-ef="ref">${refOptions(refOfEvent(ev))}</select></td>
      <td><input data-ef="fade" type="number" min="0" step="0.1" value="${ev.fade}" class="num" /></td>
      <td>${layer ? `<input data-ef="length" type="number" min="0.1" step="0.1" value="${ev.length}" class="num" />` : '<span class="muted">until next</span>'}</td>
      <td><button data-act="del-ev" class="link">Delete</button> <button data-act="jump-ev" class="link">Go to</button></td>
    </tr>`;
  }).join('') || '<tr><td colspan="5" class="muted">No lighting yet. Pick a look, chase or effect and double-click the waveform, press M, or arm ● Rec and hit 1-9 while the song plays.</td></tr>';
}

// Apply a ref ('scene id' | '__blackout' | 'chase:id' | 'fx:id') to a timeline event.
function setEventRef(ev, ref, cue) {
  delete ev.sceneId; delete ev.kind; delete ev.refId;
  if (ref.startsWith('chase:') || ref.startsWith('fx:')) {
    ev.kind = ref.startsWith('chase:') ? 'chase' : 'effect';
    ev.refId = ref.slice(ref.indexOf(':') + 1);
    if (!(Number(ev.length) > 0)) {
      // default block: 8 beats of the song's tempo, or 8 s
      const bpm = Number(cue && cue.bpm) || liveBpm();
      ev.length = Math.round(beatSeconds(bpm) * 8 * 100) / 100;
    }
  } else {
    ev.sceneId = ref;
    delete ev.length;
  }
}

function addEventAt(time, ref) {
  const c = selectedCue();
  if (!c || c.type !== 'audio') return;
  const r = ref || S.tlScene || (S.show.scenes[0] && S.show.scenes[0].id);
  if (!r || (!refExists(r))) { toast('Create a look in the Scenes & FX tab first', 'error'); return; }
  const fade = Math.max(0, Number($('#tl-fade').value) || 0);
  if (S.tlSnap && timeline.snapStep > 0) time = timeline.snap(time, null).t;
  const ev = { id: uid('ev'), time: Math.round(time * 1000) / 1000, fade };
  setEventRef(ev, r, c);
  mutate(() => { c.events = c.events || []; c.events.push(ev); S.selectedEventId = ev.id; }, { render: false });
  renderTimelinePanel(); renderCueList();
  if (S.lightSource.type !== 'timeline' && S.runs.get(c.id)) {
    S.lightSource = { type: 'timeline', cueId: c.id, base: Float32Array.from(S.look) };
  }
}

function currentTimeForCue(c) {
  const run = S.runs.get(c.id);
  return run ? audio.position(run) : (S.cursor.get(c.id) || 0);
}

function deleteEvent(id) {
  const c = selectedCue();
  if (!c) return;
  mutate(() => { c.events = (c.events || []).filter((e) => e.id !== id); if (S.selectedEventId === id) S.selectedEventId = null; }, { render: false });
  renderTimelinePanel(); renderCueList();
}

function setPreview(on) {
  S.preview = on;
  $('#tl-preview').checked = on;
  const c = selectedCue();
  if (on && c && c.type === 'audio' && !S.runs.size) {
    S.lightSource = { type: 'preview', cueId: c.id, base: new Float32Array(512) };
  } else if (!on && S.lightSource.type === 'preview') {
    S.lightSource = { type: 'static' };
  }
}

// ---------------------------------------------------------------- UI: scenes

function renderScenes() {
  $$('#looks-mode button').forEach((b) => b.classList.toggle('on', b.dataset.mode === S.looksMode));
  const pre = $('#looks-preset');
  pre.classList.toggle('hidden', S.looksMode === 'scenes');
  if (S.looksMode !== 'scenes' && pre.dataset.mode !== S.looksMode) {
    pre.dataset.mode = S.looksMode;
    const list = S.looksMode === 'chases' ? CHASE_PRESETS : EFFECT_PRESETS;
    pre.innerHTML = `<option value="">+ Preset…</option>${list.map((p) => `<option value="${p.key}">${esc(p.name)}</option>`).join('')}`;
  }
  if (S.looksMode === 'chases') { renderChaseList(); renderChaseEditor(); return; }
  if (S.looksMode === 'effects') { renderEffectList(); renderEffectEditor(); return; }
  const list = $('#scene-list');
  list.innerHTML = S.show.scenes.map((s, i) => `<li data-id="${s.id}" class="${s.id === S.selectedSceneId ? 'sel' : ''}">
      <span class="swatch" style="background:${s.color}"></span>
      <span class="key">${i < 9 ? i + 1 : ''}</span>${esc(s.name)}
    </li>`).join('') || '<li class="muted">No looks yet</li>';
  renderSceneEditor();
}

// ---------------------------------------------------------------- UI: chases & effects

const liveToggle = () => `<label class="live ${S.sceneLive ? 'on' : ''}" title="Also send this to the real lights (the stage view on the right always shows it)"><input type="checkbox" id="scene-live" ${S.sceneLive ? 'checked' : ''}/> Send to rig</label>`;

function renderChaseList() {
  $('#scene-list').innerHTML = (S.show.chases || []).map((c) => `<li data-id="${c.id}" class="${c.id === S.selectedChaseId ? 'sel' : ''}">
      <span class="swatch" style="background:${c.color}"></span>↻ ${esc(c.name)} <span class="muted small">${c.steps.length} step${c.steps.length === 1 ? '' : 's'}</span></li>`).join('')
    || '<li class="muted">No chases yet. A chase steps through scenes in time.</li>';
}

function renderChaseEditor() {
  const el = $('#scene-editor');
  const ch = (S.show.chases || []).find((c) => c.id === S.selectedChaseId);
  if (!ch) { el.innerHTML = '<div class="empty">Click <b>+ New</b> to make a chase. A chase steps through your scenes in time, at its own speed or to the tap tempo.</div>'; return; }
  const scenes = scenesById();
  el.innerHTML = `
    <div class="scene-head">
      <input id="ch-name" value="${esc(ch.name)}" class="cname" />
      <input id="ch-color" type="color" value="${ch.color}" title="Colour on the timeline and Live page" />
      ${liveToggle()}
    </div>
    <div class="grid">
      <label>Speed <input id="ch-bpm" type="number" min="20" max="300" step="0.1" value="${ch.bpm}" class="num" ${ch.useTempo ? 'disabled' : ''}/> BPM</label>
      <label title="Follow the tap tempo on the Live page"><input id="ch-tempo" type="checkbox" ${ch.useTempo ? 'checked' : ''}/> Follow tap tempo (${liveBpm()} BPM)</label>
      <label title="Its own speed, on top of the BPM or tap tempo: drag up or down, double-click for 1×">Speed knob <span class="knob-row">${knobHtml(`data-knob="ch" data-id="${ch.id}"`, speedOf(ch))}<span class="muted small knob-bpm" data-bpm="${ch.useTempo ? liveBpm() : ch.bpm}">${Math.round((ch.useTempo ? liveBpm() : ch.bpm) * speedOf(ch) * 10) / 10} BPM</span></span></label>
      <label>Beats per step <select id="ch-beats">${[0.25, 0.5, 1, 2, 4, 8].map((v) => `<option value="${v}" ${Number(ch.beatsPerStep) === v ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
      <label>Crossfade <input id="ch-fade" type="range" min="0" max="100" value="${Math.round((ch.fade || 0) * 100)}" /> <span>${Math.round((ch.fade || 0) * 100)}%</span></label>
      <label>Order <select id="ch-mode">${[['loop', 'Loop'], ['bounce', 'Bounce'], ['random', 'Random']].map(([v, n]) => `<option value="${v}" ${ch.mode === v ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
    </div>
    <h3>Steps</h3>
    <ol class="chase-steps">
      ${ch.steps.map((id, i) => `<li class="chase-step" data-i="${i}">
        <span class="swatch" style="background:${(scenes.get(id) || {}).color || '#666'}"></span>
        <select data-step="${i}">${sceneOptions(id, false)}</select>
        <button data-act="up" title="Move up">↑</button><button data-act="down" title="Move down">↓</button><button data-act="rm" title="Remove step">✕</button>
      </li>`).join('') || '<li class="muted">No steps yet. Add the scenes you want it to step through.</li>'}
    </ol>
    <div class="grid">
      ${S.show.scenes.length ? `<label>Add step <select id="ch-add-scene">${sceneOptions(S.show.scenes[0].id, false)}</select></label><button id="ch-add">+ Add</button><button id="ch-add-all">Add every scene</button>` : '<span class="muted">Make some scenes first (Scenes tab).</span>'}
    </div>
    <p class="muted small">Each step lasts ${ch.beatsPerStep} beat${Number(ch.beatsPerStep) === 1 ? '' : 's'} at ${ch.useTempo ? liveBpm() : ch.bpm} BPM${speedOf(ch) !== 1 ? `, ${fmtSpeed(speedOf(ch))}` : ''} (${(beatSeconds(ch.useTempo ? liveBpm() : ch.bpm) * ch.beatsPerStep / speedOf(ch)).toFixed(2)} s). Channels used by any step belong to the chase while it runs.</p>`;
}

function renderEffectList() {
  $('#scene-list').innerHTML = (S.show.effects || []).map((c) => `<li data-id="${c.id}" class="${c.id === S.selectedEffectId ? 'sel' : ''}">
      <span class="swatch" style="background:${c.color}"></span>✦ ${esc(c.name)} <span class="muted small">${EFFECT_TYPES[c.type]?.name || c.type}</span></li>`).join('')
    || '<li class="muted">No effects yet. Effects are strobes, pulses, colour fades, rainbows and sweeps.</li>';
}

function renderEffectEditor() {
  const el = $('#scene-editor');
  const ef = (S.show.effects || []).find((c) => c.id === S.selectedEffectId);
  if (!ef) { el.innerHTML = '<div class="empty">Click <b>+ New</b> to make an effect: strobe, pulse, colour fade, rainbow or sweep.</div>'; return; }
  const colourType = ef.type === 'rainbow' || ef.type === 'colorfade';
  el.innerHTML = `
    <div class="scene-head">
      <input id="ef-name" value="${esc(ef.name)}" class="cname" />
      <input id="ef-color" type="color" value="${ef.color}" title="Colour on the timeline and Live page" />
      ${liveToggle()}
    </div>
    <div class="grid">
      <label>Effect <select id="ef-type">${Object.entries(EFFECT_TYPES).map(([k, v]) => `<option value="${k}" ${ef.type === k ? 'selected' : ''}>${v.name}</option>`).join('')}</select></label>
      <span class="muted">${esc(EFFECT_TYPES[ef.type]?.desc || '')}</span>
    </div>
    <div class="grid">
      <label>Speed <input id="ef-bpm" type="number" min="20" max="300" step="0.1" value="${ef.bpm}" class="num" ${ef.useTempo ? 'disabled' : ''}/> BPM</label>
      <label><input id="ef-tempo" type="checkbox" ${ef.useTempo ? 'checked' : ''}/> Follow tap tempo (${liveBpm()} BPM)</label>
      <label title="Its own speed, on top of the BPM or tap tempo: drag up or down, double-click for 1×">Speed knob <span class="knob-row">${knobHtml(`data-knob="ef" data-id="${ef.id}"`, speedOf(ef))}<span class="muted small knob-bpm" data-bpm="${ef.useTempo ? liveBpm() : ef.bpm}">${Math.round((ef.useTempo ? liveBpm() : ef.bpm) * speedOf(ef) * 10) / 10} BPM</span></span></label>
      <label>One cycle every <select id="ef-beats">${[0.25, 0.5, 1, 2, 4, 8, 16].map((v) => `<option value="${v}" ${Number(ef.beats) === v ? 'selected' : ''}>${v}</option>`).join('')}</select> beats</label>
    </div>
    <div class="grid">
      ${colourType ? '' : `<label>Depth <input id="ef-depth" type="range" min="0" max="100" value="${Math.round((ef.depth ?? 1) * 100)}" /> <span>${Math.round((ef.depth ?? 1) * 100)}%</span></label>`}
      ${ef.type === 'strobe' ? `<label>On time <input id="ef-duty" type="range" min="5" max="95" value="${Math.round((ef.duty ?? 0.5) * 100)}" /> <span>${Math.round((ef.duty ?? 0.5) * 100)}%</span></label>` : ''}
      ${ef.type !== 'strobe' && ef.type !== 'sweep' ? `<label title="0% = all fixtures together, 100% = spread evenly across fixtures">Spread <input id="ef-spread" type="range" min="0" max="100" value="${Math.round((ef.spread ?? 1) * 100)}" /> <span>${Math.round((ef.spread ?? 1) * 100)}%</span></label>` : ''}
      ${colourType ? `<label><input id="ef-dimfull" type="checkbox" ${ef.dimmerFull !== false ? 'checked' : ''}/> Bring dimmers to full</label>` : ''}
    </div>
    ${ef.type === 'colorfade' ? `<h3>Colours</h3><div class="colors-row">
      ${(ef.colors || []).map((c, i) => `<span class="cc"><input type="color" data-ci="${i}" value="${c}" />${(ef.colors || []).length > 2 ? `<button data-act="rm-color" data-ci="${i}" class="link" title="Remove">✕</button>` : ''}</span>`).join('')}
      <button id="ef-add-color">+ Colour</button></div>` : ''}
    <h3>Fixtures</h3>
    <p class="muted small">${ef.fixtures.length ? `${ef.fixtures.length} ticked.` : 'None ticked, so it runs on every fixture.'} ${ef.type === 'strobe' || ef.type === 'pulse' || ef.type === 'sweep' ? 'Intensity effects work on top of whatever look is on stage.' : 'Colour effects replace the colour of the ticked fixtures.'}</p>
    <div class="fx-fixtures">
      ${S.show.fixtures.map((f) => `<label><input type="checkbox" data-efx="${f.id}" ${ef.fixtures.includes(f.id) ? 'checked' : ''}/> ${esc(f.name)}</label>`).join('') || '<span class="muted">Patch fixtures first.</span>'}
    </div>`;
}

function onChaseEffectInput(e) {
  const t = e.target;
  if (S.looksMode === 'chases') {
    const ch = (S.show.chases || []).find((c) => c.id === S.selectedChaseId); if (!ch) return;
    if (t.id === 'ch-fade') { ch.fade = Number(t.value) / 100; t.nextElementSibling.textContent = `${t.value}%`; markDirty(); }
    if (t.id === 'ch-color') { ch.color = t.value; markDirty(); }
  } else if (S.looksMode === 'effects') {
    const ef = (S.show.effects || []).find((c) => c.id === S.selectedEffectId); if (!ef) return;
    const pct = { 'ef-depth': 'depth', 'ef-duty': 'duty', 'ef-spread': 'spread' }[t.id];
    if (pct) { ef[pct] = Number(t.value) / 100; t.nextElementSibling.textContent = `${t.value}%`; markDirty(); }
    if (t.id === 'ef-color') { ef.color = t.value; markDirty(); }
    if (t.dataset.ci !== undefined && t.type === 'color') { ef.colors[Number(t.dataset.ci)] = t.value; markDirty(); }
  }
}

function onChaseEffectChange(e) {
  const t = e.target;
  if (t.id === 'scene-live') { S.sceneLive = t.checked; S.editorStart = performance.now() / 1000; t.closest('label').classList.toggle('on', t.checked); return; }
  if (S.looksMode === 'chases') {
    const ch = (S.show.chases || []).find((c) => c.id === S.selectedChaseId); if (!ch) return;
    const set = (fn) => { mutate(fn, { render: false }); renderChaseList(); renderChaseEditor(); };
    if (t.id === 'ch-name') set(() => { ch.name = t.value || 'Chase'; });
    else if (t.id === 'ch-bpm') set(() => { ch.bpm = Math.max(20, Math.min(300, Number(t.value) || 120)); });
    else if (t.id === 'ch-tempo') set(() => { ch.useTempo = t.checked; });
    else if (t.id === 'ch-beats') set(() => { ch.beatsPerStep = Number(t.value); });
    else if (t.id === 'ch-mode') set(() => { ch.mode = t.value; });
    else if (t.id === 'ch-fade' || t.id === 'ch-color') set(() => {});
    else if (t.dataset.step !== undefined) set(() => { ch.steps[Number(t.dataset.step)] = t.value; });
  } else if (S.looksMode === 'effects') {
    const ef = (S.show.effects || []).find((c) => c.id === S.selectedEffectId); if (!ef) return;
    const set = (fn) => { mutate(fn, { render: false }); renderEffectList(); renderEffectEditor(); };
    if (t.id === 'ef-name') set(() => { ef.name = t.value || 'Effect'; });
    else if (t.id === 'ef-type') set(() => { ef.type = t.value; });
    else if (t.id === 'ef-bpm') set(() => { ef.bpm = Math.max(20, Math.min(300, Number(t.value) || 120)); });
    else if (t.id === 'ef-tempo') set(() => { ef.useTempo = t.checked; });
    else if (t.id === 'ef-beats') set(() => { ef.beats = Number(t.value); });
    else if (t.id === 'ef-dimfull') set(() => { ef.dimmerFull = t.checked; });
    else if (t.dataset.efx) set(() => { ef.fixtures = t.checked ? [...new Set([...ef.fixtures, t.dataset.efx])] : ef.fixtures.filter((x) => x !== t.dataset.efx); });
    else if (t.type === 'range' || t.type === 'color') set(() => {});
  }
}

function onChaseEffectClick(e) {
  const t = e.target;
  if (S.looksMode === 'chases') {
    const ch = (S.show.chases || []).find((c) => c.id === S.selectedChaseId); if (!ch) return;
    const set = (fn) => { mutate(fn, { render: false }); renderChaseList(); renderChaseEditor(); };
    const li = t.closest('.chase-step');
    if (li && t.dataset.act) {
      const i = Number(li.dataset.i);
      if (t.dataset.act === 'rm') set(() => ch.steps.splice(i, 1));
      if (t.dataset.act === 'up' && i > 0) set(() => ch.steps.splice(i - 1, 0, ch.steps.splice(i, 1)[0]));
      if (t.dataset.act === 'down' && i < ch.steps.length - 1) set(() => ch.steps.splice(i + 1, 0, ch.steps.splice(i, 1)[0]));
    } else if (t.id === 'ch-add') set(() => ch.steps.push($('#ch-add-scene').value));
    else if (t.id === 'ch-add-all') set(() => { ch.steps.push(...S.show.scenes.map((s) => s.id)); });
  } else if (S.looksMode === 'effects') {
    const ef = (S.show.effects || []).find((c) => c.id === S.selectedEffectId); if (!ef) return;
    const set = (fn) => { mutate(fn, { render: false }); renderEffectEditor(); };
    if (t.id === 'ef-add-color') set(() => { ef.colors = [...(ef.colors || []), SCENE_COLORS[(ef.colors || []).length % SCENE_COLORS.length]]; });
    if (t.dataset.act === 'rm-color') set(() => ef.colors.splice(Number(t.dataset.ci), 1));
  }
}

function looksNew() {
  if (S.looksMode === 'chases') {
    mutate(() => {
      const ch = newChase(uid('ch'), `Chase ${(S.show.chases || []).length + 1}`);
      ch.steps = S.show.scenes.slice(0, 4).map((s) => s.id);
      ch.bpm = liveBpm();
      S.show.chases.push(ch); S.selectedChaseId = ch.id;
    }, { render: false });
  } else if (S.looksMode === 'effects') {
    mutate(() => {
      const ef = newEffect(uid('ef'), `Effect ${(S.show.effects || []).length + 1}`, 'rainbow');
      ef.bpm = liveBpm();
      S.show.effects.push(ef); S.selectedEffectId = ef.id;
    }, { render: false });
  }
  renderScenes();
}

function looksDup() {
  const [arr, key, prefix] = S.looksMode === 'chases' ? [S.show.chases, 'selectedChaseId', 'ch'] : [S.show.effects, 'selectedEffectId', 'ef'];
  const it = arr.find((x) => x.id === S[key]); if (!it) return;
  mutate(() => { const copy = { ...JSON.parse(JSON.stringify(it)), id: uid(prefix), name: `${it.name} copy` }; arr.splice(arr.indexOf(it) + 1, 0, copy); S[key] = copy.id; }, { render: false });
  renderScenes();
}

function looksDel() {
  const chase = S.looksMode === 'chases';
  const [arr, key] = chase ? [S.show.chases, 'selectedChaseId'] : [S.show.effects, 'selectedEffectId'];
  const it = arr.find((x) => x.id === S[key]); if (!it) return;
  const ref = `${chase ? 'chase' : 'fx'}:${it.id}`;
  const uses = cues().reduce((n, c) => n + (c.events || []).filter((e) => refOfEvent(e) === ref).length, 0) + liveButtons().filter((b) => b.ref === ref).length;
  if (uses && !confirm(`"${it.name}" is used ${uses} time(s) on timelines or Live buttons. Delete anyway?`)) return;
  mutate(() => { const i = arr.indexOf(it); arr.splice(i, 1); S[key] = (arr[i] || arr[i - 1] || {}).id || null; }, { render: false });
  renderScenes();
}

function renderSceneEditor() {
  const el = $('#scene-editor');
  const sc = S.show.scenes.find((s) => s.id === S.selectedSceneId);
  if (!sc) { el.innerHTML = '<div class="empty">Create or select a look on the left.</div>'; return; }
  if (!S.show.fixtures.length) {
    el.innerHTML = `<div class="empty">Patch some fixtures first (Patch tab), then build looks here.</div>`;
    return;
  }
  const quick = [['Red', '#ff0000'], ['Orange', '#ff7a00'], ['Yellow', '#ffd000'], ['Green', '#00ff00'], ['Cyan', '#00ffff'], ['Blue', '#0000ff'], ['Magenta', '#ff00ff'], ['White', '#ffffff']];
  const allSel = S.show.fixtures.every((f) => S.selectedFixtures.has(f.id));
  el.innerHTML = `
    <div class="scene-head">
      <input id="scene-name" value="${esc(sc.name)}" class="cname" />
      <input id="scene-color" type="color" value="${sc.color}" title="Look colour on the timeline" />
      <label class="live ${S.sceneLive ? 'on' : ''}" title="Also send this to the real lights (the stage view on the right always shows it)"><input type="checkbox" id="scene-live" ${S.sceneLive ? 'checked' : ''}/> Send to rig</label>
      <button id="scene-clear">Clear look</button>
    </div>
    <div class="scene-tools">
      <label><input type="checkbox" id="fx-all" ${allSel ? 'checked' : ''}/> Select all</label>
      <span class="muted">Selected fixtures:</span>
      ${quick.map(([n, c]) => `<button class="qc" data-color="${c}" title="${n}" style="background:${c}"></button>`).join('')}
      <label>Intensity <input type="range" id="sel-int" min="0" max="255" value="255" /></label>
      <button id="sel-full">Full</button><button id="sel-off">Off</button><button id="sel-release">Remove from look</button>
    </div>
    <div class="muted small">Faders you touch become part of the look. Grey faders aren't in the look, so those channels keep their previous level. Click a value to remove it. With several fixtures selected, moving one fader moves the same channel on all of them.</div>
    <div id="fixture-cards">
      ${S.show.fixtures.map((fx) => fixtureCard(fx, sc)).join('')}
    </div>`;
}

function fixtureCard(fx, sc) {
  const chs = fixtureChannels(fx);
  const vals = (sc.values && sc.values[fx.id]) || {};
  const ri = chs.findIndex((n) => /^red$/i.test(n)), gi = chs.findIndex((n) => /^green$/i.test(n)), bi = chs.findIndex((n) => /^blue$/i.test(n));
  const hasRgb = ri >= 0 && gi >= 0 && bi >= 0;
  const hex = hasRgb ? `#${[ri, gi, bi].map((i) => (vals[i] ?? 0).toString(16).padStart(2, '0')).join('')}` : '';
  const sel = S.selectedFixtures.has(fx.id);
  return `<div class="fx-card ${sel ? 'sel' : ''}" data-fx="${fx.id}">
    <div class="fx-head">
      <label><input type="checkbox" class="fx-sel" ${sel ? 'checked' : ''}/> <b>${esc(fx.name)}</b></label>
      <span class="muted">@${fx.address}</span>
      ${hasRgb ? `<input type="color" class="fx-color" value="${hex}" title="Set colour" />` : ''}
    </div>
    <div class="faders">
      ${isMover(fx) ? positionPad(fx, sc) : ''}
      ${chs.map((n, i) => {
        const inc = vals[i] !== undefined;
        const rg = channelRanges(fx, i);
        const cur = inc ? rangeAt(rg, vals[i]) : -1;
        return `<div class="fader ${inc ? 'inc' : ''} ${rg ? 'ranged' : ''}">
          <span class="fval" data-ch="${i}" title="${inc ? 'Click to remove from look' : 'Not in look'}">${inc ? vals[i] : '–'}</span>
          <input type="range" orient="vertical" min="0" max="255" value="${vals[i] ?? 0}" data-ch="${i}" ${rg ? `title="${esc(rg.map(([a, b, l]) => `${a}-${b} ${l}`).join('\n'))}"` : ''} />
          <span class="fname" title="${esc(n)}">${esc(n)}</span>
          ${rg ? `<select class="frange" data-ch="${i}" title="What this channel does at each value">
            <option value="" ${cur < 0 ? 'selected' : ''}>${inc ? 'Other value' : 'Choose…'}</option>
            ${rg.map(([a, b, l], k) => `<option value="${k}" ${k === cur ? 'selected' : ''}>${esc(l)} (${a}${b !== a ? `–${b}` : ''})</option>`).join('')}
          </select>` : ''}
        </div>`;
      }).join('')}
    </div>
  </div>`;
}

// Pan / tilt pad for moving heads: drag the dot (pan across, tilt up / down).
function positionPad(fx, sc) {
  const pt = scenePanTilt(sc, fx);
  const set = pt.pan !== null || pt.tilt !== null;
  const d = panTiltDegrees(fx, { pan: pt.pan ?? 0.5, tilt: pt.tilt ?? 0.5 });
  return `<div class="pos-pad-wrap ${set ? 'inc' : ''}">
    <div class="pos-pad" data-fx="${fx.id}" title="Drag to set Pan (across) and Tilt (up / down). Double-click to centre.">
      <span class="pos-cross"></span>
      <span class="pos-dot" style="left:${((pt.pan ?? 0.5) * 100).toFixed(2)}%;top:${((1 - (pt.tilt ?? 0.5)) * 100).toFixed(2)}%"></span>
    </div>
    <span class="pos-read">${set ? `P ${d.pan}° T ${d.tilt}°` : 'Position'}</span>
  </div>`;
}

function refreshPositionPads(sc) {
  for (const pad of $$('#fixture-cards .pos-pad')) {
    const fx = S.show.fixtures.find((f) => f.id === pad.dataset.fx); if (!fx) continue;
    const pt = scenePanTilt(sc, fx);
    const set = pt.pan !== null || pt.tilt !== null;
    const dot = $('.pos-dot', pad);
    dot.style.left = `${((pt.pan ?? 0.5) * 100).toFixed(2)}%`; dot.style.top = `${((1 - (pt.tilt ?? 0.5)) * 100).toFixed(2)}%`;
    pad.parentElement.classList.toggle('inc', set);
    const d = panTiltDegrees(fx, { pan: pt.pan ?? 0.5, tilt: pt.tilt ?? 0.5 });
    $('.pos-read', pad.parentElement).textContent = set ? `P ${d.pan}° T ${d.tilt}°` : 'Position';
  }
}

// Set channel `ci` (by name match) on the fixture and, if it's selected, all selected fixtures.
function setSceneChannel(sc, fx, ci, value, opts = {}) {
  const name = fixtureChannels(fx)[ci];
  const targets = S.selectedFixtures.has(fx.id) && !opts.only ? S.show.fixtures.filter((f) => S.selectedFixtures.has(f.id)) : [fx];
  for (const t of targets) {
    const idx = t === fx ? ci : fixtureChannels(t).findIndex((n) => n.toLowerCase() === name.toLowerCase());
    if (idx < 0) continue;
    sc.values = sc.values || {};
    sc.values[t.id] = sc.values[t.id] || {};
    if (value === null) delete sc.values[t.id][idx];
    else sc.values[t.id][idx] = value;
  }
}

function applyColorToFixtures(sc, fxList, hex) {
  const n = parseInt(hex.slice(1), 16);
  const rgb = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  for (const fx of fxList) {
    const chs = fixtureChannels(fx);
    sc.values = sc.values || {};
    const v = (sc.values[fx.id] = sc.values[fx.id] || {});
    const set = (re, val) => chs.forEach((c, i) => { if (re.test(c)) v[i] = val; });
    const isWhite = rgb[0] === 255 && rgb[1] === 255 && rgb[2] === 255;
    const hasW = chs.some((c) => /^white$/i.test(c));
    if (isWhite && hasW) { set(/^red$/i, 0); set(/^green$/i, 0); set(/^blue$/i, 0); set(/^white$/i, 255); }
    else { set(/^red$/i, rgb[0]); set(/^green$/i, rgb[1]); set(/^blue$/i, rgb[2]); if (hasW) set(/^white$/i, 0); }
    if (chs.some((c) => /^(dimmer|intensity)$/i.test(c)) && v[chs.findIndex((c) => /^(dimmer|intensity)$/i.test(c))] === undefined) set(/^(dimmer|intensity)$/i, 255);
  }
}

function setIntensity(sc, fxList, val) {
  for (const fx of fxList) {
    const chs = fixtureChannels(fx);
    sc.values = sc.values || {};
    const v = (sc.values[fx.id] = sc.values[fx.id] || {});
    const hasDim = chs.some((c) => /^(dimmer|intensity)$/i.test(c));
    if (hasDim) chs.forEach((c, i) => { if (/^(dimmer|intensity)$/i.test(c)) v[i] = val; });
    else chs.forEach((c, i) => { if (/^(red|green|blue|white|amber|uv)$/i.test(c)) v[i] = val; });
  }
}

// ---------------------------------------------------------------- UI: live page

let liveCapture = null; // button id while recording its key

function newButton(ref) {
  return { id: uid('lb'), w: 1, h: 1, speed: 1, label: '', ref: ref || (S.show.scenes[0] ? S.show.scenes[0].id : '__blackout'), color: '', mode: 'toggle', fade: 0, key: '', group: '' };
}

function buttonColor(b) { return b.color || refInfo(b.ref).color || '#888888'; }
function buttonLabel(b) { return b.label || refInfo(b.ref).name; }

// Row height follows the column width, so a 1 x 1 button keeps its shape whatever the window size.
function sizeLiveRows() {
  const grid = $('#live-grid'); if (!grid) return;
  const cols = Number(S.show.live.columns) || 6;
  const w = grid.clientWidth - 28;
  if (w <= 0) return;
  const cell = (w - 12 * (cols - 1)) / cols;
  grid.style.gridAutoRows = `${Math.max(48, Math.round(cell / 1.35))}px`;
}

// A speed knob: drag up / down to change, double-click to go back to 1x. 1x sits at the top.
function knobHtml(attrs, v, size = '') {
  const f = (Math.log2(v) - Math.log2(SPEED_MIN)) / (Math.log2(SPEED_MAX) - Math.log2(SPEED_MIN));
  const a0 = -135, a1 = a0 + f * 270;
  const pt = (deg) => { const r = (deg - 90) * Math.PI / 180; return `${(18 + 13 * Math.cos(r)).toFixed(2)} ${(18 + 13 * Math.sin(r)).toFixed(2)}`; };
  const arc = (from, to) => `M ${pt(from)} A 13 13 0 ${Math.abs(to - from) > 180 ? 1 : 0} ${to > from ? 1 : 0} ${pt(to)}`;
  return `<span class="knob ${size}" ${attrs} title="Speed ${fmtSpeed(v)}: drag up or down, double-click for 1×"><svg viewBox="0 0 36 36"><path class="kt" d="${arc(-135, 135)}"/>${Math.abs(a1) > 0.5 ? `<path class="kv" d="${arc(0, a1)}"/>` : ''}<circle class="kd" cx="${pt(a1).split(' ')[0]}" cy="${pt(a1).split(' ')[1]}" r="2.6"/></svg><b>${fmtSpeed(v)}</b></span>`;
}
const fmtSpeed = (v) => `${v >= 1 ? v.toFixed(v >= 2 ? 1 : 2) : v.toFixed(2)}×`.replace('.00×', '×');

function knobTarget(el) {
  const id = el.dataset.id;
  if (el.dataset.knob === 'lb') return buttonById(id);
  if (el.dataset.knob === 'ch') return (S.show.chases || []).find((c) => c.id === id);
  if (el.dataset.knob === 'ef') return (S.show.effects || []).find((c) => c.id === id);
  return null;
}
function setKnob(el, v) {
  const tmp = document.createElement('span');
  tmp.innerHTML = knobHtml('', v, el.classList.contains('small') ? 'small' : '');
  el.innerHTML = tmp.firstChild.innerHTML; el.title = tmp.firstChild.title;
  const out = el.parentElement && el.parentElement.querySelector('.knob-bpm');
  if (out) out.textContent = out.dataset.bpm ? `${Math.round(Number(out.dataset.bpm) * v * 10) / 10} BPM` : '';
}
function wireKnobs() {
  let drag = null;
  document.addEventListener('mousedown', (e) => {
    const el = e.target.closest('.knob[data-knob]'); if (!el || e.button !== 0) return;
    const t = knobTarget(el); if (!t) return;
    e.preventDefault(); e.stopPropagation();
    drag = { el, t, y: e.clientY, v0: speedOf(t) };
  }, true);
  window.addEventListener('mousemove', (e) => {
    if (!drag) return;
    let v = drag.v0 * 2 ** ((drag.y - e.clientY) / (e.shiftKey ? 240 : 60));
    v = Math.max(SPEED_MIN, Math.min(SPEED_MAX, v));
    if (Math.abs(v - 1) < 0.04) v = 1; // a soft detent at 1x
    drag.t.speed = Math.round(v * 100) / 100; drag.moved = true;
    setKnob(drag.el, drag.t.speed);
  });
  window.addEventListener('mouseup', () => {
    if (!drag) return;
    const d = drag; drag = null;
    if (!d.moved) return;
    const v = d.t.speed; d.t.speed = d.v0;
    mutate(() => { d.t.speed = v; }, { render: false });
  });
  document.addEventListener('dblclick', (e) => {
    const el = e.target.closest('.knob[data-knob]'); if (!el) return;
    const t = knobTarget(el); if (!t) return;
    e.stopPropagation();
    mutate(() => { t.speed = 1; }, { render: false });
    setKnob(el, 1);
  }, true);
}

function renderLive() {
  const L = S.show.live;
  $('#live-bpm').value = L.bpm;
  if (document.activeElement !== $('#back-fade')) $('#back-fade').value = L.backFade ?? 2;
  $('#live-cols').innerHTML = [3, 4, 5, 6, 7, 8, 10].map((n) => `<option value="${n}" ${Number(L.columns) === n ? 'selected' : ''}>${n}</option>`).join('');
  $('#live-edit').checked = S.liveEdit;
  $('#live-edit').closest('label').classList.toggle('on', S.liveEdit);
  $('#live-master').value = Math.round(S.liveMaster * 100);
  $('#live-touch').checked = L.touchExclusive !== false;
  const cols = Number(L.columns) || 6;
  layoutButtons(L.buttons, cols);
  const grid = $('#live-grid');
  grid.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
  grid.classList.toggle('editing', S.liveEdit);
  sizeLiveRows();
  const place = (c, r, w = 1, h = 1) => `grid-column:${c + 1} / span ${w};grid-row:${r + 1} / span ${h}`;
  const touchOn = L.touchExclusive !== false;
  let html = '';
  // In edit mode the empty cells show, so you can see which buttons touch; click one to add a button there.
  if (S.liveEdit || !L.buttons.length) {
    const occ = new Set(L.buttons.flatMap((b) => { const o = []; for (let r = b.row; r < b.row + b.h; r++) for (let c = b.col; c < b.col + b.w; c++) o.push(`${c},${r}`); return o; }));
    const rows = Math.max(rowsUsed(L.buttons) + 1, 2);
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) if (!occ.has(`${c},${r}`)) html += `<button class="lcell" data-c="${c}" data-r="${r}" style="${place(c, r)}" title="Add a button here">+</button>`;
  }
  html += L.buttons.map((b) => {
    const info = refInfo(b.ref);
    const missing = !refExists(b.ref);
    const linked = touchOn && clusterOf(L.buttons, b.id).length > 0;
    const knob = info.kind === 'chase' || info.kind === 'effect' ? knobHtml(`data-knob="lb" data-id="${b.id}"`, speedOf(b), 'small') : '';
    return `<button class="lbtn ${isLiveOn(b.id) ? 'on' : ''} ${S.liveEdit && b.id === S.selectedButtonId ? 'sel' : ''} ${missing ? 'missing' : ''}" data-lb="${b.id}" style="--c:${buttonColor(b)};${place(b.col, b.row, b.w, b.h)}">
      <span class="bar" style="background:${buttonColor(b)}"></span>
      <span class="mode">${b.mode === 'flash' ? 'FLASH' : ''}${b.group ? ` · ${esc(b.group)}` : ''}${linked ? `<span class="linked" title="Touches other buttons: only one of them is on at a time">⇋</span>` : ''}</span>
      ${b.key ? `<span class="key kbd">${esc(formatCombo(b.key, IS_MAC))}</span>` : ''}
      ${knob}
      <span class="kind">${missing ? 'missing' : { scene: b.ref === '__blackout' ? 'blackout' : 'scene', chase: 'chase', effect: 'effect' }[info.kind]}</span>
      <span>${esc(buttonLabel(b))}</span>
      <span class="lvl"></span>
      ${S.liveEdit ? '<span class="rs" title="Drag to resize"></span>' : ''}
    </button>`;
  }).join('');
  grid.innerHTML = html;
  renderLiveSide();
}

function renderLiveSide() {
  const el = $('#live-side');
  const b = S.liveEdit && buttonById(S.selectedButtonId);
  if (b) {
    el.innerHTML = `
      <h3>Button</h3>
      <div class="grid col">
        <label>Fires <select data-lf="ref">${refOptions(b.ref)}</select></label>
        <label>Label <input data-lf="label" value="${esc(b.label)}" placeholder="${esc(refInfo(b.ref).name)}" /></label>
        <label>Colour <span><input data-lf="color" type="color" value="${buttonColor(b)}" /> <button data-act="color-auto" class="link">use its own</button></span></label>
        <label>When pressed <select data-lf="mode">
          <option value="toggle" ${b.mode !== 'flash' ? 'selected' : ''}>Toggle: on until pressed again</option>
          <option value="flash" ${b.mode === 'flash' ? 'selected' : ''}>Flash: on only while held</option>
        </select></label>
        <label>Fade in / out <span><input data-lf="fade" type="number" min="0" step="0.1" value="${b.fade}" class="num" /> s</span></label>
        <label>Size <span><input data-lf="w" type="number" min="1" max="${Number(S.show.live.columns) || 6}" step="1" value="${b.w || 1}" class="num" /> wide × <input data-lf="h" type="number" min="1" max="8" step="1" value="${b.h || 1}" class="num" /> tall</span></label>
        ${refInfo(b.ref).kind === 'chase' || refInfo(b.ref).kind === 'effect' ? `<label>Speed <span class="knob-row">${knobHtml(`data-knob="lb" data-id="${b.id}"`, speedOf(b))}<span class="muted small">this button only, on top of the ${refInfo(b.ref).kind}'s own speed</span></span></label>` : ''}
        <label title="Buttons with the same group name replace each other, like radio buttons">Group <input data-lf="group" value="${esc(b.group || '')}" placeholder="none" /></label>
        <label>Key or foot pedal <span>${b.key ? `<span class="kbd">${esc(formatCombo(b.key, IS_MAC))}</span>` : '<span class="muted">none</span>'}
          <button data-act="set-key" class="kbd ${liveCapture === b.id ? 'capturing' : ''}">${liveCapture === b.id ? 'Press a key…' : 'Set'}</button>
          ${b.key ? '<button data-act="clear-key" class="link">clear</button>' : ''}</span></label>
        <label>MIDI <span>${midiKeysFor(`live:${b.id}`).map((k) => `<span class="kbd">${esc(describeMidiKey(k))}</span>`).join(' ') || '<span class="muted">none</span>'}
          <button data-act="midi-learn" class="kbd ${midi.learn === `live:${b.id}` ? 'capturing' : ''}">${midi.learn === `live:${b.id}` ? 'Play a note or pad…' : 'Learn'}</button>
          ${midiKeysFor(`live:${b.id}`).length ? '<button data-act="midi-clear" class="link">clear</button>' : ''}</span></label>
      </div>
      <p class="muted small">Most USB foot pedals type a key (often Page Down, an arrow or Space). Click Set and press the pedal. On the Live page, button keys take priority over the normal shortcuts.</p>
      <p><button data-act="dup">Duplicate</button> <button data-act="del" class="danger">Delete button</button></p>`;
    return;
  }
  const active = [...S.layers.entries()].filter(([, L]) => L.releasedAt == null).map(([id]) => buttonById(id)).filter(Boolean);
  el.innerHTML = `
    <h3>On stage now</h3>
    <div class="active-list">${active.map((x) => `<div><span class="swatch" style="background:${buttonColor(x)}"></span>${esc(buttonLabel(x))} <button class="link" data-act="rel" data-id="${x.id}">release</button></div>`).join('') || '<span class="muted">Nothing live. The song timeline or last cue is in control.</span>'}</div>
    ${S.livePos && S.livePos.size ? `<h3>Movers aimed by hand</h3>
    <div class="active-list">${[...S.livePos.keys()].map((id) => S.show.fixtures.find((f) => f.id === id)).filter(Boolean).map((f) => `<div>${esc(f.name)} <button class="link" data-act="rel-pos" data-id="${f.id}">release</button></div>`).join('')}
      <div><button class="link" data-act="rel-pos-all">release all positions</button></div></div>` : ''}
    <h3>How it works</h3>
    <p class="muted small">Drag a moving head (or its target ring) on the stage view to aim it by hand. It holds that position over everything until you release it or press <b>Release all</b>.</p>
    <p class="muted small">Live buttons sit on top of whatever the cue list or song timeline is doing. The last button you fire wins where two use the same channels. Release a button to hand those channels back.</p>
    <p class="muted small">${S.show.live.touchExclusive !== false ? '<b>Touching buttons take turns:</b> buttons side by side or one above the other (⇋) work as a group, so only one of them is on at a time. Leave an empty cell between buttons you want to stack.' : 'Tick <b>Touching buttons take turns</b> to make buttons that touch work as a group, so only one of them is on at a time.'}</p>
    <p class="muted small">Chase and effect buttons have a speed knob: drag it up or down (double-click for 1×). It works on top of the chase's own speed and the tap tempo.</p>
    <p class="muted small">Tick <b>Edit buttons</b> to add (click an empty cell), move (drag), resize (drag the corner), colour and set keys or a foot pedal for buttons. <b>TAP</b> (or T) sets the tempo for chases and effects that follow tap tempo. <b>Release all</b> (X) clears every live button. <b>Back to show</b> (⇧X) lets go of every button and hand-aimed mover and fades back to the show over the time next to it.</p>`;
}

function updateLiveUi() {
  if (!$('#tab-live').classList.contains('active')) return;
  const now = performance.now() / 1000;
  for (const el of $$('#live-grid .lbtn[data-lb]')) {
    const L = S.layers.get(el.dataset.lb);
    const amt = L ? layerAmount(L, now) : 0;
    el.classList.toggle('on', !!L && L.releasedAt == null);
    el.style.setProperty('--lvl', amt.toFixed(3));
  }
  const ph = ((now - S.beatAnchor) / beatSeconds(liveBpm())) % 1;
  $('#beat-dot').classList.toggle('on', ph < 0.15);
  if (liveDirty) { liveDirty = false; if (!S.liveEdit) renderLiveSide(); }
}

function captureLiveKey(e) {
  e.preventDefault();
  const combo = comboFromEvent(e);
  if (!combo) return;
  const b = buttonById(liveCapture);
  liveCapture = null;
  if (!b || combo === 'Escape') { renderLiveSide(); return; }
  const other = liveButtons().find((x) => x.key === combo && x !== b);
  mutate(() => { if (other) other.key = ''; b.key = combo; }, { render: false });
  const action = findAction(keymap, combo);
  if (other) toast(`${formatCombo(combo, IS_MAC)} moved from "${buttonLabel(other)}"`);
  else if (action) toast(`${formatCombo(combo, IS_MAC)} is also "${ACTIONS.find((a) => a.id === action).label}". On the Live page it fires this button instead.`);
  renderLive();
}

function wireLive() {
  const grid = $('#live-grid');
  // Which grid cell is under the pointer.
  const cellAt = (e) => {
    const r = grid.getBoundingClientRect(), cols = Number(S.show.live.columns) || 6;
    const rowH = parseFloat(grid.style.gridAutoRows) || 100;
    const cw = (grid.clientWidth - 28 - 12 * (cols - 1)) / cols;
    const x = e.clientX - r.left - 14, y = e.clientY - r.top - 14 + grid.scrollTop;
    return { c: Math.max(0, Math.min(cols - 1, Math.floor(x / (cw + 12)))), r: Math.max(0, Math.floor(y / (rowH + 12))), cols };
  };
  grid.addEventListener('mousedown', (e) => {
    const el = e.target.closest('.lbtn[data-lb]');
    if (!el || e.button !== 0) return;
    const id = el.dataset.lb;
    if (S.liveEdit) {
      // Edit mode: click selects; drag moves it to another free place; the corner handle resizes it.
      const b = buttonById(id); if (!b) return;
      if (S.selectedButtonId !== id) { S.selectedButtonId = id; renderLive(); }
      const resize = !!e.target.closest('.rs');
      const start = cellAt(e), orig = { col: b.col, row: b.row, w: b.w, h: b.h };
      const btnEl = () => grid.querySelector(`.lbtn[data-lb="${id}"]`);
      let moved = false;
      const mv = (ev) => {
        const c = cellAt(ev);
        let n = { ...orig };
        if (resize) { n.w = Math.max(1, orig.w + c.c - start.c); n.h = Math.max(1, Math.min(8, orig.h + c.r - start.r)); }
        else { n.col = Math.max(0, Math.min(c.cols - orig.w, orig.col + c.c - start.c)); n.row = Math.max(0, orig.row + c.r - start.r); }
        if (n.col === b.col && n.row === b.row && n.w === b.w && n.h === b.h) return;
        if (!fits(liveButtons(), id, n.col, n.row, n.w, n.h, c.cols)) return;
        Object.assign(b, n); moved = true;
        const be = btnEl(); if (be) { be.style.gridColumn = `${n.col + 1} / span ${n.w}`; be.style.gridRow = `${n.row + 1} / span ${n.h}`; be.classList.add('moving'); }
      };
      const up = () => {
        window.removeEventListener('mousemove', mv); window.removeEventListener('mouseup', up);
        if (!moved) return;
        const end = { col: b.col, row: b.row, w: b.w, h: b.h };
        Object.assign(b, orig);
        mutate(() => { const x = buttonById(id); if (x) Object.assign(x, end); }, { render: false });
        renderLive();
      };
      window.addEventListener('mousemove', mv); window.addEventListener('mouseup', up);
      return;
    }
    pressLive(id);
    const up = () => { unpressLive(id); window.removeEventListener('mouseup', up); };
    window.addEventListener('mouseup', up);
  });
  grid.addEventListener('click', (e) => {
    const cell = e.target.closest('.lcell');
    if (cell) addLiveButton({ col: Number(cell.dataset.c), row: Number(cell.dataset.r) });
  });
  new ResizeObserver(() => sizeLiveRows()).observe(grid);
  $('#live-touch').addEventListener('change', (e) => { mutate(() => { S.show.live.touchExclusive = e.target.checked; }, { render: false }); renderLive(); });

  $('#live-add').addEventListener('click', () => addLiveButton());
  $('#tap-btn').addEventListener('mousedown', (e) => { e.preventDefault(); tap(); });
  $('#release-all').addEventListener('click', releaseAllLive);
  $('#back-to-show').addEventListener('click', backToShow);
  $('#back-fade').addEventListener('change', (e) => { mutate(() => { S.show.live.backFade = Math.max(0, Math.min(30, Number(e.target.value) || 0)); }, { render: false }); });
  $('#live-master').addEventListener('input', (e) => { S.liveMaster = e.target.value / 100; });
  $('#live-bpm').addEventListener('change', (e) => { mutate(() => { S.show.live.bpm = Math.max(20, Math.min(300, Number(e.target.value) || 120)); }, { render: false }); S.beatAnchor = performance.now() / 1000; });
  $('#live-cols').addEventListener('change', (e) => { mutate(() => { S.show.live.columns = Number(e.target.value); layoutButtons(liveButtons(), S.show.live.columns); }, { render: false }); renderLive(); });
  $('#live-edit').addEventListener('change', (e) => { S.liveEdit = e.target.checked; if (S.liveEdit && !S.selectedButtonId && liveButtons()[0]) S.selectedButtonId = liveButtons()[0].id; liveCapture = null; renderLive(); });

  const side = $('#live-side');
  side.addEventListener('change', (e) => {
    const b = buttonById(S.selectedButtonId); const f = e.target.dataset.lf;
    if (!b || !f) return;
    let v = e.target.value;
    if (f === 'fade') v = Math.max(0, Number(v) || 0);
    if (f === 'w' || f === 'h') {
      const cols = Number(S.show.live.columns) || 6, n = Math.max(1, Math.min(f === 'w' ? cols : 8, Math.round(Number(v) || 1)));
      const w = f === 'w' ? n : b.w, h = f === 'h' ? n : b.h;
      let col = Math.min(b.col, cols - w), row = b.row;
      if (!fits(liveButtons(), b.id, col, row, w, h, cols)) { toast('No room there: move it or the buttons around it first', 'error'); renderLiveSide(); return; }
      mutate(() => { Object.assign(b, { w, h, col, row }); }, { render: false });
      renderLive(); return;
    }
    if (f === 'label' || f === 'group') v = v.trim();
    mutate(() => { b[f] = v; }, { render: false });
    renderLive();
  });
  side.addEventListener('click', (e) => {
    const act = e.target.dataset.act; if (!act) return;
    if (act === 'rel') { releaseLive(e.target.dataset.id); return; }
    if (act === 'rel-pos') { releaseLivePositions(e.target.dataset.id); return; }
    if (act === 'rel-pos-all') { releaseLivePositions(); return; }
    const b = buttonById(S.selectedButtonId); if (!b) return;
    if (act === 'set-key') { liveCapture = b.id; renderLiveSide(); }
    if (act === 'clear-key') { mutate(() => { b.key = ''; }, { render: false }); renderLive(); }
    if (act === 'midi-learn') { const a = `live:${b.id}`; midi.learn = midi.learn === a ? null : a; if (midi.learn) startMidi(); renderLiveSide(); }
    if (act === 'midi-clear') { mutate(() => { for (const k of midiKeysFor(`live:${b.id}`)) delete midiMap().map[k]; }, { render: false }); renderLiveSide(); }
    if (act === 'color-auto') { mutate(() => { b.color = ''; }, { render: false }); renderLive(); }
    if (act === 'dup') { mutate(() => { const c = { ...b, id: uid('lb'), key: '' }; Object.assign(c, firstFree(liveButtons(), Number(S.show.live.columns) || 6, b.w, b.h)); liveButtons().splice(liveButtons().indexOf(b) + 1, 0, c); S.selectedButtonId = c.id; }, { render: false }); renderLive(); }
    if (act === 'del') { releaseLive(b.id); mutate(() => { const i = liveButtons().indexOf(b); liveButtons().splice(i, 1); S.selectedButtonId = (liveButtons()[i] || liveButtons()[i - 1] || {}).id || null; }, { render: false }); renderLive(); }
  });
}

function addLiveButton(at) {
  // Suggest the next scene/chase/effect that doesn't have a button yet.
  const used = new Set(liveButtons().map((b) => b.ref));
  const all = [...S.show.scenes.map((s) => s.id), ...S.show.chases.map((c) => `chase:${c.id}`), ...S.show.effects.map((f) => `fx:${f.id}`), '__blackout'];
  const ref = all.find((r) => !used.has(r)) || all[0];
  mutate(() => {
    const b = newButton(ref);
    Object.assign(b, at && at.col != null ? at : firstFree(liveButtons(), Number(S.show.live.columns) || 6));
    liveButtons().push(b); S.selectedButtonId = b.id;
  }, { render: false });
  S.liveEdit = true;
  renderLive();
}

// ---------------------------------------------------------------- UI: patch

function renderPatch() {
  const el = $('#patch-panel');
  const conflicts = patchConflicts(S.show.fixtures);
  el.innerHTML = `
    <h3>Add fixtures</h3>
    <div class="grid add-fx">
      <label>Name <input id="fx-name" value="Par" /></label>
      <label>Type <select id="fx-profile">
        <option value="library" ${patchUi.profile === 'library' ? 'selected' : ''}>From the fixture library (real models)…</option>
        <optgroup label="Generic">${Object.entries(PROFILES).filter(([k]) => k !== 'library').map(([k, p]) => `<option value="${k}" ${patchUi.profile === k ? 'selected' : ''}>${esc(p.name)}${k !== 'custom' ? ` (${p.channels.length}ch)` : ''}</option>`).join('')}</optgroup>
      </select></label>
      <label id="fx-custom-wrap" style="display:${patchUi.profile === 'custom' ? '' : 'none'}">Channels (comma separated) <input id="fx-custom" placeholder="Dimmer, Red, Green, Blue, Strobe" size="36" /></label>
      <label>How many <input id="fx-count" type="number" min="1" max="64" value="4" class="num" /></label>
      <label>Start address <input id="fx-addr" type="number" min="1" max="512" value="${nextFreeAddress(S.show.fixtures, 4)}" class="num" /></label>
      <button id="fx-add" class="primary">Add</button>
    </div>
    <div id="lib-picker" class="${patchUi.profile === 'library' ? '' : 'hidden'}">
      <div class="grid">
        <label>Search <input id="lib-q" placeholder="e.g. Chauvet SlimPAR, ADJ Mega, Martin MAC" size="34" value="${esc(patchUi.q)}" /></label>
        <label>Kind <select id="lib-cat"><option value="">Any</option>${['Color Changer', 'Moving Head', 'Dimmer', 'Strobe', 'Pixel Bar', 'Blinder', 'Effect', 'Scanner', 'Laser', 'Smoke', 'Hazer'].map((c) => `<option ${patchUi.cat === c ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
        <span class="muted small" id="lib-count"></span>
        <button id="lib-import" title="Open Fixture Library .json or QLC+ .qxf">Import fixture file…</button>
        <input type="file" id="lib-import-file" accept=".json,.qxf,application/json,text/xml" class="hidden" />
      </div>
      <div class="lib-row">
        <select id="lib-results" size="9"></select>
        <div id="lib-detail" class="muted small"></div>
      </div>
    </div>
    ${conflicts.length ? `<div class="banner error">Address clash: ${conflicts.map(([a, b]) => `${esc(a)} / ${esc(b)}`).join(', ')}</div>` : ''}
    <h3>Patch (universe 1)</h3>
    <table class="patch">
      <thead><tr><th>Name</th><th>Type</th><th>Address</th><th>Uses</th><th>Channels</th><th></th></tr></thead>
      <tbody>
      ${S.show.fixtures.map((fx) => `<tr data-fx="${fx.id}">
        <td><input data-pf="name" value="${esc(fx.name)}" /></td>
        <td>${esc(fixtureTypeName(fx))}</td>
        <td><input data-pf="address" type="number" min="1" max="512" value="${fx.address}" class="num" /></td>
        <td>${fx.address}–${fx.address + fixtureFootprint(fx) - 1}</td>
        <td class="muted">${fixtureChannels(fx).map(esc).join(', ')}</td>
        <td><button data-act="edit-ch" class="link">${fx.ranges && Object.keys(fx.ranges).length ? 'Channels ✓' : 'Channels…'}</button> <button data-act="del-fx" class="link">Remove</button></td>
      </tr>`).join('') || '<tr><td colspan="6" class="muted">No fixtures patched</td></tr>'}
      </tbody>
    </table>
    ${renderChannelEditor()}`;
  if (patchUi.profile === 'library') renderLibResults();
}

// ---------------------------------------------------------------- fixture library (Open Fixture Library data, bundled)

const patchUi = { profile: 'library', q: '', cat: '', key: '', mode: 0, edit: null };

// Fixtures that are the same type as fx (same model/profile and channel list).
const sameTypeAs = (fx) => S.show.fixtures.filter((f) => fixtureTypeName(f) === fixtureTypeName(fx) && fixtureChannels(f).join('|') === fixtureChannels(fx).join('|'));

// Channel names and what each value range does, typed in from the fixture's manual.
function renderChannelEditor() {
  const fx = S.show.fixtures.find((f) => f.id === patchUi.edit);
  if (!fx) return '';
  const same = sameTypeAs(fx);
  return `<div class="panel ch-editor" id="ch-editor">
    <h3>Channels: ${esc(fx.name)} <span class="muted small">${esc(fixtureTypeName(fx))}</span></h3>
    <p class="muted small">Name each channel. Where one channel does different things across 0-255 (like a budget par's strobe or mode channel), type the ranges from the manual, one per line: <code>0-10 Off</code>, <code>11-255 Strobe slow to fast</code>. In Scenes &amp; FX that channel then gets a menu of its functions.</p>
    <table class="patch ch-table"><thead><tr><th>Ch</th><th>DMX</th><th>Name</th><th>Value ranges (optional)</th></tr></thead><tbody>
      ${fixtureChannels(fx).map((n, i) => `<tr>
        <td>${i + 1}</td><td class="muted">${fx.address + i}</td>
        <td><input class="ce-name" data-ch="${i}" value="${esc(n)}" size="14" /></td>
        <td><textarea class="ce-ranges" data-ch="${i}" rows="${Math.min(8, Math.max(2, (channelRanges(fx, i) || []).length + 1))}" cols="44" placeholder="e.g. 0-10 Off&#10;11-255 Strobe slow to fast">${esc(formatRanges(channelRanges(fx, i)))}</textarea></td>
      </tr>`).join('')}
    </tbody></table>
    <p><button class="link" id="ce-addch">+ Add a channel</button></p>
    <p>${same.length > 1 ? `<label><input type="checkbox" id="ce-all" checked /> Apply to all ${same.length} fixtures of this type</label> ` : ''}
      <button id="ce-save" class="primary">Save channels</button> <button id="ce-cancel">Close</button></p>
  </div>`;
}

function saveChannelEditor() {
  const fx = S.show.fixtures.find((f) => f.id === patchUi.edit);
  if (!fx) return;
  const names = $$('#ch-editor .ce-name').map((i) => i.value.trim() || `Ch ${Number(i.dataset.ch) + 1}`);
  const ranges = {};
  $$('#ch-editor .ce-ranges').forEach((t) => { const r = parseRanges(t.value); if (r.length) ranges[t.dataset.ch] = r; });
  const targets = $('#ce-all') && $('#ce-all').checked ? sameTypeAs(fx) : [fx];
  mutate(() => {
    for (const f of targets) {
      const renamed = names.join('|') !== fixtureChannels(f).join('|');
      if (renamed && f.profile !== 'library') f.profile = 'custom';
      if (renamed || f.profile === 'custom' || f.profile === 'library') f.channels = [...names];
      f.ranges = JSON.parse(JSON.stringify(ranges));
      if (!Object.keys(f.ranges).length) delete f.ranges;
    }
  }, { render: false });
  toast(`Saved channels for ${targets.length} fixture${targets.length === 1 ? '' : 's'}`);
  S.sceneCache.clear();
  renderPatch();
}
let fixtureLib = null;
async function loadFixtureLib() {
  if (fixtureLib) return fixtureLib;
  const mod = await import('./fixtures/library.json', { with: { type: 'json' } });
  fixtureLib = [...userFixtures(), ...mod.default.fixtures];
  // Fixtures patched before the library had value ranges: fill them in.
  for (const fx of S.show.fixtures) {
    if (fx.profile !== 'library' || !fx.model) continue;
    const f = fixtureLib.find((x) => x.k === fx.model.key);
    if (f && f.pt && !fx.pt) fx.pt = [...f.pt];
    if (f && f.ba && !fx.beamDeg) fx.beamDeg = f.ba;
    if (fx.ranges) continue;
    const m = f && f.modes.find((x) => (x.s || x.n) === fx.model.mode && x.c.length === (fx.channels || []).length);
    if (m && m.r && f.rt) fx.ranges = libRanges(f, m);
  }
  return fixtureLib;
}
// Fixture files the person imported (OFL .json / QLC+ .qxf), kept on this computer.
function userFixtures() {
  try { const a = JSON.parse(localStorage.getItem('msp-user-fixtures') || '[]'); return Array.isArray(a) ? a : []; } catch { return []; }
}
async function importFixtureText(name, text) {
  const f = importFixtureFile(name, text);
  const mine = userFixtures().filter((x) => x.k !== f.k);
  mine.unshift(f);
  localStorage.setItem('msp-user-fixtures', JSON.stringify(mine));
  await loadFixtureLib();
  fixtureLib = [f, ...fixtureLib.filter((x) => x.k !== f.k)];
  patchUi.profile = 'library'; patchUi.q = ''; patchUi.cat = ''; patchUi.key = f.k; patchUi.mode = 0;
  return f;
}
const libRanges = (f, m) => Object.fromEntries(Object.entries(m.r).map(([i, id]) => [i, f.rt[id]]));

async function renderLibResults() {
  const sel = $('#lib-results'); if (!sel) return;
  const lib = await loadFixtureLib();
  const words = patchUi.q.toLowerCase().split(/\s+/).filter(Boolean);
  const hits = lib.filter((f) => (!patchUi.cat || f.cat.includes(patchUi.cat))
    && words.every((w) => `${f.m} ${f.n}`.toLowerCase().includes(w)));
  $('#lib-count').textContent = `${hits.length} of ${lib.length} fixtures`;
  sel.innerHTML = hits.slice(0, 300).map((f) => `<option value="${esc(f.k)}" ${f.k === patchUi.key ? 'selected' : ''}>${esc(f.m)} · ${esc(f.n)}</option>`).join('');
  if (!hits.some((f) => f.k === patchUi.key)) { patchUi.key = hits[0] ? hits[0].k : ''; patchUi.mode = 0; if (sel.options[0]) sel.options[0].selected = true; }
  renderLibDetail();
}

function renderLibDetail() {
  const el = $('#lib-detail'); if (!el) return;
  const f = fixtureLib && fixtureLib.find((x) => x.k === patchUi.key);
  if (!f) { el.innerHTML = 'No match. Try fewer words, or use a Generic type.'; return; }
  const m = f.modes[Math.min(patchUi.mode, f.modes.length - 1)];
  el.innerHTML = `<b class="lib-name">${esc(f.m)} ${esc(f.n)}</b>
    <label>Mode <select id="lib-mode">${f.modes.map((x, i) => `<option value="${i}" ${i === patchUi.mode ? 'selected' : ''}>${esc(x.n || x.s)} (${x.c.length}ch)</option>`).join('')}</select></label>
    <ol class="lib-chs">${m.c.map((c) => `<li>${esc(c)}</li>`).join('')}</ol>
    <span>Check the mode matches the one set on the fixture itself.</span>`;
  if ($('#fx-name') && !$('#fx-name').dataset.touched) $('#fx-name').value = f.n.replace(/\s*\(.*\)$/, '');
  if ($('#fx-addr') && !$('#fx-addr').dataset.touched) $('#fx-addr').value = nextFreeAddress(S.show.fixtures, m.c.length);
}

function selectedLibMode() {
  const f = fixtureLib && fixtureLib.find((x) => x.k === patchUi.key);
  if (!f) return null;
  const m = f.modes[Math.min(patchUi.mode, f.modes.length - 1)];
  return { f, m };
}

// ---------------------------------------------------------------- UI: settings

async function renderSettings() {
  const el = $('#settings-panel');
  const o = S.show.settings.output;
  const a = S.show.settings.audio;
  const [ports, devices, chaseHtml] = await Promise.all([window.msp.listSerialPorts(), AudioEngine.listOutputDevices(), renderChaseSection()]);
  settingsPorts = ports;
  const max = audio.maxChannels;
  const chOpts = (sel, withOff) => (withOff ? [`<option value="0" ${!Number(sel) ? 'selected' : ''}>Off</option>`] : [])
    .concat(Array.from({ length: max }, (_, i) => `<option value="${i + 1}" ${Number(sel) === i + 1 ? 'selected' : ''}>${i + 1}</option>`)).join('');
  const P = prefs;
  const sec = (id, title, body, note = '') => `<section class="set-sec" id="set-${id}"><h2>${title}</h2>${note ? `<p class="muted small">${note}</p>` : ''}${body}</section>`;
  el.innerHTML = `
    <div class="settings-layout">
    <nav class="set-nav">
      ${[['dmx', 'DMX output'], ['audio', 'Audio & timecode'], ['midi', 'MIDI'], ['show', 'Show defaults'], ['backups', 'Autosave & backups'], ['live', 'Live show'], ['appearance', 'Appearance'], ['keys', 'Keyboard shortcuts'], ['about', 'About']]
        .map(([id, n]) => `<button data-sec="${id}">${n}</button>`).join('')}
    </nav>
    <div class="set-body">
    ${sec('dmx', 'DMX output', `
      <div class="grid col">
        <label>Interface <select id="out-type">
          <option value="none" ${o.type === 'none' ? 'selected' : ''}>None</option>
          <option value="enttec" ${o.type === 'enttec' ? 'selected' : ''}>USB: DMXking ultraDMX / Enttec DMX USB Pro</option>
          <option value="artnet" ${o.type === 'artnet' ? 'selected' : ''}>Network: Art-Net (DMXking eDMX etc.)</option>
          <option value="sacn" ${o.type === 'sacn' ? 'selected' : ''}>Network: sACN / E1.31</option>
        </select></label>
        <div id="out-enttec" class="${o.type === 'enttec' ? '' : 'hidden'}">
          <label>USB port <select id="out-serial">
            <option value="">— choose —</option>
            ${ports.map((p) => `<option value="${esc(p.path)}" ${p.path === o.serialPath ? 'selected' : ''}>${p.name ? `${esc(p.name)} · ` : ''}${esc(basename(p.path))}${!p.name && p.manufacturer ? ` (${esc(p.manufacturer)})` : ''}${p.likelyEnttec ? ' ★' : ''}</option>`).join('')}
          </select></label> <button id="out-rescan" class="link">Rescan</button>
          <p class="muted small">Pick your interface by name. ★ marks FTDI-based devices such as the ultraDMX Micro / Pro and Enttec Pro. You can also click the DMX status at the top of the window to pick, rescan or reconnect.</p>
        </div>
        <div id="out-net" class="${o.type === 'artnet' || o.type === 'sacn' ? '' : 'hidden'}">
          <label>Destination IP <input id="out-host" value="${esc(o.host || '')}" placeholder="${o.type === 'sacn' ? 'blank = multicast' : '255.255.255.255 or node IP'}" /></label>
          <label>Universe <input id="out-univ" type="number" min="0" max="32767" value="${o.universe}" class="num" /></label>
          <p class="muted small">Art-Net universes start at 0, sACN at 1. A unicast IP to your node is best.</p>
        </div>
        <label>Refresh rate <select id="pref-dmxRate">${[25, 30, 40, 44].map((r) => `<option value="${r}" ${P.dmxRate === r ? 'selected' : ''}>${r} Hz</option>`).join('')}</select></label>
        <label><input type="checkbox" id="pref-autoConnect" ${P.autoConnect ? 'checked' : ''}/> Connect automatically when a show opens</label>
        <div><button id="out-connect" class="primary">Connect</button> <span id="out-msg" class="muted"></span></div>
      </div>
      <h3>DMX monitor</h3>
      <div id="dmx-monitor"></div>`, 'Saved with the show, so each venue file can remember its own interface.')}
    ${sec('audio', 'Audio & timecode', `
      <div class="grid col">
        <label>Device <select id="au-device">
          <option value="">System default</option>
          ${devices.map((d) => `<option value="${esc(d.id)}" ${d.id === a.deviceId ? 'selected' : ''}>${esc(d.label)}</option>`).join('')}
        </select></label>
        <span class="muted small">This device has ${max} output channel${max === 1 ? '' : 's'}.</span>
        <label>Music on outputs <select id="au-music">${chOpts(a.musicCh, false)}</select> + next</label>
      </div>
      <h3>SMPTE timecode (LTC)</h3>
      <div class="grid col">
        <label>LTC on output <select id="au-ltc">${chOpts(a.ltcCh, true)}</select></label>
        <label>Frame rate <select id="au-rate">${Object.entries(LTC_RATES).map(([k, r]) => `<option value="${k}" ${k === a.ltcRate ? 'selected' : ''}>${r.label}</option>`).join('')}</select></label>
        <label>Level <input id="au-ltclevel" type="number" min="-40" max="0" step="1" value="${a.ltcLevelDb}" class="num" /> dBFS</label>
        <p class="muted small">Each audio cue sends LTC that is sample-locked to the song. Set each cue's start timecode in its inspector. Keep LTC on its own output, never on the PA.</p>
      </div>
      ${chaseHtml}`)}
    ${sec('midi', 'MIDI', `<div class="midi-body">${renderMidiSection()}</div>`, 'Notes, CCs and program changes can fire GO, cues, live buttons and more. MIDI Show Control (MSC) GO / STOP / RESUME works with no setup. The input choice is saved on this computer; mappings are saved with the show.')}
    ${sec('show', 'Show defaults', `
      <div class="grid col">
        <label>New look fade <input id="def-fade" type="number" min="0" step="0.1" value="${S.show.settings.defaultFade}" class="num" /> s</label>
        <label>Stop cue / Stop all fade <input id="def-stop" type="number" min="0" step="0.1" value="${S.show.settings.stopFade}" class="num" /> s</label>
      </div>
      <h3>House lights</h3>
      <div class="grid col">
        <label>House lights are <select id="house-mode">
          <option value="white" ${(S.show.settings.house?.mode || 'white') === 'white' ? 'selected' : ''}>Every fixture warm white</option>
          <option value="scene" ${S.show.settings.house?.mode === 'scene' ? 'selected' : ''}>A scene</option>
        </select></label>
        ${S.show.settings.house?.mode === 'scene' ? `<label>Scene <select id="house-scene">${sceneOptions(S.show.settings.house?.sceneId || '', false)}</select></label>`
          : `<label>Level <input id="house-level" type="range" min="5" max="100" value="${S.show.settings.house?.level ?? 70}" /> <span>${S.show.settings.house?.level ?? 70}%</span></label>`}
        <label>Fade <input id="house-fade" type="number" min="0" step="0.1" value="${S.show.settings.house?.fade ?? 1}" class="num" /> s</label>
        <p class="muted small">House lights (H, or the House button at the top) override everything, including Blackout and the GM, so you always have light to work by.</p>
      </div>`, 'Saved with the show.')}
    ${sec('backups', 'Autosave & backups', `
      <div class="grid col">
        <label>Back up the show every <select id="pref-backupMinutes">${[1, 3, 5, 10].map((m) => `<option value="${m}" ${Number(P.backupMinutes) === m ? 'selected' : ''}>${m} min</option>`).join('')}</select> while it has changes</label>
        <p class="muted small">Your work is also autosaved every few seconds. If the app or computer crashes, MSP StageQ offers to recover your unsaved changes next time it opens. Backups are kept for every save and every few minutes (the newest 30 per show).</p>
        <p><button id="bk-restore">Restore from backup…</button> <button id="bk-reveal">Show backups folder</button></p>
      </div>`, 'Saved on this computer.')}
    ${sec('live', 'Live show', `
      <div class="grid col">
        <label><input type="checkbox" id="pref-goGuard" ${P.goGuardMs > 0 ? 'checked' : ''}/> GO protection: ignore a second GO within
          <input id="pref-goGuardMs" type="number" min="0.1" max="5" step="0.05" value="${(P.goGuardMs || 400) / 1000}" class="num" /> s</label>
        <label><input type="checkbox" id="pref-panicLights" ${P.panicLights !== false ? 'checked' : ''}/> Panic (Esc) also blacks out the lights</label>
        <label><input type="checkbox" id="pref-confirmQuit" ${P.confirmQuit ? 'checked' : ''}/> Ask before quitting while audio is playing</label>
        <label><input type="checkbox" id="pref-followPlayhead" ${P.followPlayhead ? 'checked' : ''}/> Timeline follows the playhead</label>
        <label><input type="checkbox" id="pref-splash" ${P.splash ? 'checked' : ''}/> Show the splash screen at launch</label>
      </div>`, 'Saved on this computer.')}
    ${sec('appearance', 'Appearance', `
      <div class="grid col">
        <label>Theme <select id="ui-theme">
          ${[['system', 'Match my computer'], ['dark', 'Dark'], ['light', 'Light']].map(([v, n]) => `<option value="${v}" ${uiTheme() === v ? 'selected' : ''}>${n}</option>`).join('')}
        </select></label>
        <label><input type="checkbox" id="pref-showStage" ${prefs.showStage !== false ? 'checked' : ''}/> Show the stage view on the Show page</label>
        <label>Cue info <select id="pref-inspectorPos">
          ${[['under', 'Full width under the waveform'], ['swap', 'Swap with the waveform (Waveform / Cue info toggle)'], ['side', 'Beside the cue list']].map(([v, n]) => `<option value="${v}" ${prefs.inspectorPos === v ? 'selected' : ''}>${n}</option>`).join('')}
        </select></label>
      </div>`, 'Saved on this computer.')}
    ${sec('keys', 'Keyboard shortcuts', renderKeymapTable(), 'Click a shortcut to remove it, or <b>+</b> to add a new key. Saved on this computer. While ● Rec is armed, keys 1-9 always drop scenes 1-9.')}
    ${sec('about', 'About', `
      <p><b>MSP StageQ</b> ${esc(window.msp.version || '')} by MasterSym Productions</p>
      <p class="muted small">Audio cue playback, DMX lighting synced to the playhead, and SMPTE LTC. <button class="link" id="open-help">Open the How to Use guide</button></p>
      <p class="muted small">The fixture library comes from the Open Fixture Library, open-fixture-library.org (MIT licence).</p>
      <label><input type="checkbox" id="pref-checkUpdates" ${P.checkUpdates !== false ? 'checked' : ''}/> Tell me when a new version is available</label>
      <p><button id="check-updates">Check for updates now</button> <span id="update-msg" class="muted small"></span></p>
      <p><button id="set-report-bug">Report a bug…</button> <button id="set-show-log" class="link">Show log file</button></p>
      <p class="muted small">When an update is available, <b>Install update</b> downloads it inside StageQ and restarts on the new version, so there's no Terminal or Open Anyway step on a Mac.</p>
      <h3>Support StageQ</h3>
      <p class="muted small">StageQ is free. If it helps your shows, you can support it with a PayPal donation.</p>
      <p><button data-ext="https://paypal.me/OJSymister">Donate in US dollars</button> <button data-ext="https://paypal.me/OSymister">Donate in Jamaican dollars</button></p>`)}
    </div>
    </div>`;
  updateOutStatus();
  buildMonitor();
}

function buildMonitor() {
  const m = $('#dmx-monitor');
  if (!m) return;
  m.innerHTML = Array.from({ length: 512 }, (_, i) => `<div class="cell"><span class="a">${i + 1}</span><span class="v"></span></div>`).join('');
}

function updateMonitor() {
  const m = $('#dmx-monitor');
  if (!m || !$('#tab-settings').classList.contains('active')) return;
  const cells = m.children;
  for (let i = 0; i < 512; i++) {
    const v = S.lastFrame[i];
    const cell = cells[i];
    const vs = cell.lastChild;
    const txt = v ? String(v) : '';
    if (vs.textContent !== txt) { vs.textContent = txt; cell.style.background = v ? `rgba(95,168,211,${0.15 + (v / 255) * 0.6})` : ''; }
  }
}

async function connectOutput() {
  const o = S.show.settings.output;
  $('#out-msg') && ($('#out-msg').textContent = 'Connecting…');
  const st = await window.msp.configureDmx({ ...o, rateHz: prefs.dmxRate });
  S.dmxStatus = st;
  updateOutStatus();
  if (st.error === 'Not connected' && o.type === 'enttec') toast(`DMX: ${outName(st)} isn't plugged in. StageQ will connect when it is.`, 'error');
  else if (st.error) toast(`DMX: ${st.error}`, 'error');
  return st;
}

function outName(st) {
  const o = S.show.settings.output;
  const t = (st && st.type) || o.type;
  if (t === 'enttec') return (st && st.deviceName) || o.deviceName || 'USB DMX interface';
  if (t === 'artnet') return `Art-Net ${o.host} u${o.universe}`;
  if (t === 'sacn') return `sACN u${o.universe}`;
  return 'No DMX output';
}

function updateOutStatus() {
  const st = S.dmxStatus;
  const o = S.show.settings.output;
  const dot = $('#outstatus .dot');
  let text = 'No DMX output', cls = '';
  if (o.type && o.type !== 'none') {
    const what = outName(st);
    if (st && st.connected) { text = what; cls = 'ok'; }
    else if (!st) { text = `${what}: not connected`; cls = 'err'; }
    else { text = `${what}: ${(st.error || 'not connected').replace(/^Not connected$/, 'not connected')}`; cls = 'err'; }
  }
  dot.className = `dot ${cls}`;
  $('#outstatus-text').textContent = text;
  $('#outstatus').title = `${o.type === 'enttec' && o.serialPath ? `DMX output: ${outName(st)}, port ${o.serialPath}` : 'DMX output'}. Click to choose or reconnect.`;
  if ($('#out-msg')) $('#out-msg').textContent = st ? (st.connected ? 'Connected' : (o.type !== 'none' ? (st.error || 'Not connected') : '')) : '';
  if (!$('#dmx-menu').classList.contains('hidden')) renderDmxMenu();
}

// Click the DMX status in the header: see what's plugged in, pick it, rescan, reconnect, disconnect.
let dmxPorts = null;
let settingsPorts = [];
async function rescanDmxPorts() {
  dmxPorts = null; renderDmxMenu();
  dmxPorts = await window.msp.listSerialPorts();
  renderDmxMenu();
}
function renderDmxMenu() {
  const o = S.show.settings.output, st = S.dmxStatus;
  const on = !!(st && st.connected);
  const list = dmxPorts == null ? '<div class="muted small">Looking for USB interfaces…</div>'
    : !dmxPorts.length ? '<div class="muted small">No USB interfaces found. Plug one in and press Rescan.</div>'
    : dmxPorts.map((p) => {
      const cur = o.type === 'enttec' && p.path === o.serialPath;
      return `<button class="dm-port ${cur ? 'cur' : ''}" data-port="${esc(p.path)}" title="${esc(p.path)}"><b>${esc(p.name || 'USB serial device')}</b><span class="muted small">${esc(basename(p.path))}${p.likelyEnttec ? ' ★' : ''}</span>${cur ? `<span class="dm-tag ${on ? 'ok' : 'err'}">${on ? 'Connected' : 'Chosen'}</span>` : ''}</button>`;
    }).join('');
  $('#dmx-menu').innerHTML = `<div class="pm-title">DMX output</div>
    <div class="dm-now"><span class="dot ${o.type === 'none' ? '' : on ? 'ok' : 'err'}"></span>${esc(o.type === 'none' ? 'No DMX output' : outName(st))}${o.type !== 'none' && !on ? ` <span class="muted">(${esc(((st && st.error) || 'not connected').replace(/^Not connected$/, 'not connected'))})</span>` : ''}</div>
    <div class="pm-title">USB interfaces</div>
    <div class="dm-ports">${list}</div>
    <div class="dm-acts">
      <button data-act="rescan">Rescan</button>
      ${o.type !== 'none' ? `<button data-act="reconnect" class="primary">${on ? 'Reconnect' : 'Connect'}</button>` : ''}
      ${on ? '<button data-act="disconnect">Disconnect</button>' : ''}
      <button class="link" data-act="settings">DMX settings…</button>
    </div>
    ${o.type === 'enttec' ? '<div class="muted small">Unplugged? StageQ reconnects by itself when the interface comes back.</div>' : ''}`;
}
async function chooseDmxPort(path) {
  const p = (dmxPorts || []).find((x) => x.path === path);
  mutate(() => {
    const o = S.show.settings.output;
    o.type = 'enttec'; o.serialPath = path;
    o.deviceName = (p && p.name) || ''; o.serialNumber = (p && p.serialNumber) || '';
  }, { render: false });
  await connectOutput();
  if ($('#tab-settings').classList.contains('active')) renderSettings();
}
function wireDmxMenu() {
  const menu = $('#dmx-menu');
  $('#outstatus').addEventListener('click', (e) => {
    e.stopPropagation();
    const open = menu.classList.toggle('hidden') === false;
    if (open) {
      const r = $('#outstatus').getBoundingClientRect();
      menu.style.top = `${r.bottom + 6}px`; menu.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - 340))}px`;
      rescanDmxPorts();
    }
  });
  menu.addEventListener('click', async (e) => {
    e.stopPropagation();
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.port) return chooseDmxPort(b.dataset.port);
    const act = b.dataset.act;
    if (act === 'rescan') rescanDmxPorts();
    else if (act === 'reconnect') { await connectOutput(); rescanDmxPorts(); }
    else if (act === 'disconnect') { S.dmxStatus = await window.msp.dmxDisconnect(); updateOutStatus(); }
    else if (act === 'settings') { menu.classList.add('hidden'); openSettingsSection('dmx'); }
  });
  document.addEventListener('click', () => menu.classList.add('hidden'));
  if (window.msp.onDmxStatus) window.msp.onDmxStatus((st) => {
    const was = S.dmxStatus && S.dmxStatus.connected;
    S.dmxStatus = st; updateOutStatus();
    if (st.connected && !was) toast(`DMX: ${outName(st)} connected`);
    else if (!st.connected && was) toast(`DMX: ${outName(st)} ${st.error === 'Device disconnected' ? 'unplugged' : 'lost'}. It will reconnect when it's back.`, 'error');
  });
}

// ---------------------------------------------------------------- render all

function renderAll() {
  renderCueList();
  renderInspector();
  renderTimelinePanel();
  if ($('#tab-scenes').classList.contains('active')) renderScenes();
  if ($('#tab-patch').classList.contains('active')) renderPatch();
  if ($('#tab-live').classList.contains('active')) renderLive();
  updateTitle();
  preloadAround();
}

// ---------------------------------------------------------------- MIDI input

// Things a MIDI note / CC / program change can do (besides live buttons and cues).
const MIDI_ACTIONS = [
  ['go', 'GO'], ['panic', 'Panic'], ['pause', 'Pause / resume all audio'], ['stopAll', 'Fade out all audio'], ['stopCue', 'Stop one cue (selected, or the last started)'],
  ['blackout', 'Blackout on / off'], ['house', 'House lights on / off'], ['standbyUp', 'Move standby up'],
  ['standbyDown', 'Move standby down'], ['tapTempo', 'Tap tempo'], ['releaseLive', 'Release all live buttons'], ['backToShow', 'Back to show'],
  ['sandbox', 'Sandbox on / off'], ['gm', 'Grand master (CC fader)'], ['liveMaster', 'Live master (CC fader)'],
];
const midi = { access: null, learn: null, last: '', ccState: new Map(), error: '' };
const midiMap = () => { const s = S.show.settings; if (!s.midi) s.midi = { map: {}, mscDevice: 127 }; if (!s.midi.map) s.midi.map = {}; return s.midi; };
const midiKeysFor = (action) => Object.entries(midiMap().map).filter(([, a]) => a === action).map(([k]) => k);
function midiActionLabel(a) {
  if (a.startsWith('live:')) { const b = buttonById(a.slice(5)); return b ? `Live button: ${b.label || refInfo(b.ref).name}` : 'Live button (deleted)'; }
  if (a.startsWith('cue:')) { const c = cueById(a.slice(4)); return c ? `Fire cue ${c.number} ${c.name}` : 'Cue (deleted)'; }
  return (MIDI_ACTIONS.find(([id]) => id === a) || [a, a])[1];
}

async function startMidi() {
  if (midi.access) { attachMidiInputs(); return; }
  if (!navigator.requestMIDIAccess) { midi.error = 'MIDI is not available on this computer'; return; }
  try {
    midi.access = await navigator.requestMIDIAccess({ sysex: true });
    midi.error = '';
    midi.access.onstatechange = () => { attachMidiInputs(); if ($('#tab-settings').classList.contains('active')) refreshMidiSection(); };
    attachMidiInputs();
  } catch (e) { midi.error = `MIDI could not start: ${e.message || e}`; }
}
function attachMidiInputs() {
  if (!midi.access) return;
  for (const inp of midi.access.inputs.values()) {
    const use = prefs.midiIn !== 'off' && (!prefs.midiIn || prefs.midiIn === inp.name);
    inp.onmidimessage = use ? (ev) => handleMidi(ev.data, inp.name) : null;
  }
}
const midiInputNames = () => (midi.access ? [...midi.access.inputs.values()].map((i) => i.name) : []);

function handleMidi(bytes, from = '') {
  const m = parseMidi(bytes);
  if (!m) return;
  const key = midiKey(m);
  midi.last = m.type === 'msc' ? `MSC ${m.command.toUpperCase()}${m.cue ? ` cue ${m.cue}` : ''} (device ${m.device})` : `${describeMidiKey(key)}${m.type === 'noteoff' ? ' off' : ''} = ${m.value}`;
  const lastEl = $('#midi-last'); if (lastEl) lastEl.textContent = `${midi.last}${from ? ` from ${from}` : ''}`;
  if (m.type === 'msc') { handleMsc(m); return; }
  if (midi.learn && m.type !== 'noteoff') {
    const action = midi.learn;
    midi.learn = null;
    mutate(() => { midiMap().map[key] = action; }, { render: false });
    toast(`${describeMidiKey(key)} now does "${midiActionLabel(action)}"`);
    refreshMidiSection(); if (action.startsWith('live:')) renderLiveSide();
    return;
  }
  const action = midiMap().map[key];
  if (!action) return;
  // Note on / program change = press. CC: crossing the middle = press / release.
  let edge = null;
  if (m.type === 'note' || m.type === 'pc') edge = 'down';
  else if (m.type === 'noteoff') edge = 'up';
  else if (m.type === 'cc') {
    const was = midi.ccState.get(key) ?? 0; midi.ccState.set(key, m.value);
    if (was < 64 && m.value >= 64) edge = 'down'; else if (was >= 64 && m.value < 64) edge = 'up';
  }
  if (action === 'gm' || action === 'liveMaster') {
    if (m.type !== 'cc') return;
    const v = Math.round((m.value / 127) * 100);
    if (action === 'gm') { S.master = v / 100; $('#gm').value = v; $('#gm-val').textContent = `${v}%`; }
    else { S.liveMaster = v / 100; const lm = $('#live-master'); if (lm) lm.value = v; }
    return;
  }
  if (action.startsWith('live:')) {
    const id = action.slice(5);
    if (edge === 'down') pressLive(id); else if (edge === 'up') unpressLive(id);
    return;
  }
  if (edge !== 'down') return;
  if (action.startsWith('cue:')) { const c = cueById(action.slice(4)); if (c) fireCue(c); return; }
  runAction(action);
}

function handleMsc(m) {
  if (!mscForUs(m, Number(midiMap().mscDevice ?? 127))) return;
  const c = m.cue ? cues().find((x) => String(x.number) === m.cue || parseFloat(x.number) === parseFloat(m.cue)) : null;
  if (m.cue && !c) { toast(`MSC: there is no cue ${m.cue}`, 'error'); return; }
  if (m.command === 'go') {
    if (!c) { go(); return; }
    const nxt = cues()[cueIndex(c.id) + 1];
    S.selectedCueId = nxt ? nxt.id : c.id; S.standbyEnd = !nxt;
    renderAll(); fireCue(c);
  } else if (m.command === 'stop') {
    if (c) { const r = S.runs.get(c.id); if (r) audio.stop(r, 0.05); }
    else for (const r of S.runs.values()) audio.pause(r);
    renderCueList();
  } else if (m.command === 'resume') {
    for (const r of S.runs.values()) if (!c || r.cueId === c.id) audio.resume(r);
    renderCueList();
  } else if (m.command === 'all_off' || m.command === 'reset') panic();
}

function renderMidiSection() {
  const mm = midiMap();
  const names = midiInputNames();
  const rows = Object.entries(mm.map).sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }));
  const cueOpts = cues().map((c) => `<option value="cue:${c.id}">Fire cue ${esc(c.number)} ${esc(c.name)}</option>`).join('');
  const liveOpts = liveButtons().map((b) => `<option value="live:${b.id}">Live button: ${esc(b.label || refInfo(b.ref).name)}</option>`).join('');
  return `
    <div class="grid col">
      <label>Listen to <select id="pref-midiIn">
        <option value="" ${!prefs.midiIn ? 'selected' : ''}>All MIDI inputs</option>
        ${names.map((n) => `<option value="${esc(n)}" ${prefs.midiIn === n ? 'selected' : ''}>${esc(n)}</option>`).join('')}
        ${prefs.midiIn && prefs.midiIn !== 'off' && !names.includes(prefs.midiIn) ? `<option value="${esc(prefs.midiIn)}" selected>${esc(prefs.midiIn)} (not connected)</option>` : ''}
        <option value="off" ${prefs.midiIn === 'off' ? 'selected' : ''}>Off</option>
      </select></label>
      <span class="muted small">${midi.error ? esc(midi.error) : names.length ? `${names.length} MIDI input${names.length === 1 ? '' : 's'} found.` : 'No MIDI inputs found. Plug one in and it shows up here.'}</span>
      <span class="small">Last received: <span id="midi-last" class="mono">${esc(midi.last || 'nothing yet')}</span></span>
      <label>MIDI Show Control device ID <input id="midi-msc" type="number" min="0" max="127" value="${Number(mm.mscDevice ?? 127)}" class="num" /> <span class="muted small">127 = respond to all</span></label>
    </div>
    <h3>Mappings</h3>
    <table class="keys">${rows.length ? rows.map(([k, a]) => `<tr><td class="kl">${esc(describeMidiKey(k))}</td><td>${esc(midiActionLabel(a))}</td><td><button class="link" data-midi-del="${esc(k)}">remove</button></td></tr>`).join('') : '<tr><td class="muted">No mappings yet</td></tr>'}</table>
    <p><select id="midi-learn-action">
      <optgroup label="Show">${MIDI_ACTIONS.map(([id, n]) => `<option value="${id}">${esc(n)}</option>`).join('')}</optgroup>
      ${liveOpts ? `<optgroup label="Live buttons">${liveOpts}</optgroup>` : ''}
      ${cueOpts ? `<optgroup label="Cues">${cueOpts}</optgroup>` : ''}
    </select> <button id="midi-learn" class="${midi.learn ? 'capturing' : ''}">${midi.learn ? 'Waiting for MIDI… (click to cancel)' : 'Learn'}</button></p>`;
}
function refreshMidiSection() {
  const body = $('#set-midi .midi-body');
  if (body) body.innerHTML = renderMidiSection();
}

// ---------------------------------------------------------------- incoming timecode (LTC chase)

// Lights (and optionally audio) follow SMPTE LTC arriving on an audio input.
// The audio cue whose "TC at file start" range covers the incoming time is the one followed.
const chase = { hold: false, ctx: null, stream: null, node: null, reader: null, lastSec: null, lastAt: 0, tc: null, cueId: null, starting: false, error: '', level: 0 };

async function startChase() {
  stopChase();
  if (!prefs.ltcInEnabled) return;
  chase.error = '';
  try {
    chase.stream = await navigator.mediaDevices.getUserMedia({ audio: {
      deviceId: prefs.ltcInDevice ? { exact: prefs.ltcInDevice } : undefined,
      echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: Math.max(2, Number(prefs.ltcInCh) || 1) },
    } });
  } catch (e) { chase.error = `Can't open the timecode input: ${e.message || e.name}`; toast(chase.error, 'error'); refreshChaseStatus(); return; }
  chase.ctx = new AudioContext({ latencyHint: 'interactive' });
  const src = chase.ctx.createMediaStreamSource(chase.stream);
  const n = Math.max(1, src.channelCount || 2);
  const splitter = chase.ctx.createChannelSplitter(Math.max(n, Number(prefs.ltcInCh) || 1));
  src.connect(splitter);
  // ScriptProcessor is deprecated but runs everywhere with no extra file; 1024 samples is ~21 ms.
  chase.node = chase.ctx.createScriptProcessor(1024, 1, 1);
  splitter.connect(chase.node, Math.min(n, Number(prefs.ltcInCh) || 1) - 1, 0);
  const mute = chase.ctx.createGain(); mute.gain.value = 0;
  chase.node.connect(mute).connect(chase.ctx.destination);
  chase.reader = new LtcReader(onChaseFrame);
  chase.node.onaudioprocess = (ev) => {
    const d = ev.inputBuffer.getChannelData(0);
    let pk = 0; for (let i = 0; i < d.length; i += 8) pk = Math.max(pk, Math.abs(d[i]));
    chase.level = pk;
    chase.reader.push(d);
  };
}

function stopChase() {
  if (chase.node) { chase.node.onaudioprocess = null; try { chase.node.disconnect(); } catch {} }
  if (chase.stream) for (const t of chase.stream.getTracks()) t.stop();
  if (chase.ctx) chase.ctx.close().catch(() => {});
  Object.assign(chase, { ctx: null, stream: null, node: null, reader: null, lastSec: null, tc: null });
  if (S.lightSource.type === 'chase') S.lightSource = { type: 'static' };
}

function onChaseFrame(tc) {
  const rate = S.show.settings.audio.ltcRate;
  const sec = tcToSeconds(tc, rate);
  if (sec == null) return;
  // A frame is decoded as its last bit arrives, so it's one frame old by now.
  chase.lastSec = sec + 1 / rateInfo(rate).real;
  chase.lastAt = performance.now() / 1000;
  chase.tc = tc;
}

const chaseMode = () => S.show.settings.chase?.mode || 'lights';
// Incoming time now (extrapolated between frames), or null once timecode has stopped.
function chaseTime() {
  if (chase.lastSec == null) return null;
  const age = performance.now() / 1000 - chase.lastAt;
  return age > (Number(prefs.ltcFreewheel) || 1) ? null : chase.lastSec + age;
}

function cueAtTimecode(t) {
  const rate = S.show.settings.audio.ltcRate;
  const real = rateInfo(rate).real;
  for (const c of cues()) {
    if (c.type !== 'audio') continue;
    const st = parseTimecode(c.timecode?.start, rate);
    if (st == null) continue;
    const pos = t - st / real;
    const end = c.endAt || c.duration || 0;
    if (pos >= (c.startAt || 0) && (end ? pos < end : pos < 24 * 3600)) return { c, pos };
  }
  return null;
}

function chaseTick() {
  if (!prefs.ltcInEnabled || !chase.reader) return;
  const t = chaseTime();
  if (t == null) chase.hold = false;
  if (chase.hold) return;
  const hit = t == null ? null : cueAtTimecode(t);
  if (chaseMode() === 'audio') {
    if (!hit) {
      // Timecode stopped or left every cue: stop what chase started.
      if (chase.cueId) { const r = S.runs.get(chase.cueId); if (r) audio.stop(r, 0.1); chase.cueId = null; }
      return;
    }
    if (chase.cueId && chase.cueId !== hit.c.id) { const r = S.runs.get(chase.cueId); if (r) audio.stop(r, 0.1); }
    chase.cueId = hit.c.id;
    const run = S.runs.get(hit.c.id);
    if (!run) { if (!chase.starting) { chase.starting = true; fireCue(hit.c, hit.pos).finally(() => { chase.starting = false; }); } }
    else if (run.paused) audio.resume(run);
    else if (Math.abs(audio.position(run) - hit.pos) > 0.15) audio.seek(run, hit.pos);
    return;
  }
  // Lights only: hold the last look when timecode stops.
  if (!hit) { if (S.lightSource.type === 'chase' && t == null) S.lightSource = { type: 'static' }; return; }
  if (S.lightSource.type !== 'chase' || S.lightSource.cueId !== hit.c.id) {
    S.lightSource = { type: 'chase', cueId: hit.c.id, base: Float32Array.from(S.look), pos: hit.pos };
  } else S.lightSource.pos = hit.pos;
}

function refreshChaseStatus() {
  const el = $('#ltcin-status'); if (!el) return;
  if (!prefs.ltcInEnabled) { el.textContent = 'Off'; return; }
  if (chase.error) { el.textContent = chase.error; return; }
  const t = chaseTime();
  const rate = S.show.settings.audio.ltcRate;
  if (t == null) { el.textContent = `Waiting for timecode… (input level ${Math.round(chase.level * 100)}%)`; return; }
  const hit = cueAtTimecode(t);
  el.textContent = `Receiving ${formatTc(chase.tc, rate)}${hit ? `: following cue ${hit.c.number} ${hit.c.name} at ${formatTime(hit.pos)}` : ': no cue at this time'}`;
}

async function renderChaseSection() {
  let inputs = [];
  try { inputs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput' && d.deviceId !== 'default' && d.deviceId !== 'communications'); } catch {}
  return `
    <h3>Timecode in (chase)</h3>
    <div class="grid col">
      <label><input type="checkbox" id="pref-ltcInEnabled" ${prefs.ltcInEnabled ? 'checked' : ''}/> Follow incoming SMPTE LTC</label>
      <label>Input device <select id="pref-ltcInDevice">
        <option value="">System default input</option>
        ${inputs.map((d) => `<option value="${esc(d.deviceId)}" ${d.deviceId === prefs.ltcInDevice ? 'selected' : ''}>${esc(d.label || 'Input device')}</option>`).join('')}
      </select></label>
      <label>On input <select id="pref-ltcInCh">${Array.from({ length: 16 }, (_, i) => `<option value="${i + 1}" ${Number(prefs.ltcInCh) === i + 1 ? 'selected' : ''}>${i + 1}</option>`).join('')}</select></label>
      <label>When timecode arrives <select id="chase-mode">
        <option value="lights" ${chaseMode() === 'lights' ? 'selected' : ''}>Lights follow it (audio plays elsewhere)</option>
        <option value="audio" ${chaseMode() === 'audio' ? 'selected' : ''}>Play the audio cue too, locked to it</option>
      </select></label>
      <label>Keep going for <select id="pref-ltcFreewheel">${[0.25, 0.5, 1, 2, 4].map((s) => `<option value="${s}" ${Number(prefs.ltcFreewheel) === s ? 'selected' : ''}>${s} s</option>`).join('')}</select> after timecode drops out</label>
      <span class="small">Status: <span id="ltcin-status" class="mono"></span></span>
      <p class="muted small">Uses the frame rate above. Each audio cue covers the time from its "TC at file start" to its end, so give every song its own timecode range (for example song 1 at 01:00:00:00, song 2 at 02:00:00:00). Device and input are saved on this computer; the mode is saved with the show.</p>
    </div>`;
}

// ---------------------------------------------------------------- frame UI loop (visual only)

function uiLoop() {
  // clock + timeline playhead
  let shown = null;
  const sel = selectedCue();
  // Prefer the timeline-driving cue, else most recent run.
  const runs = [...S.runs.values()];
  if (S.lightSource.type === 'timeline' && S.runs.get(S.lightSource.cueId)) shown = S.runs.get(S.lightSource.cueId);
  else if (runs.length) shown = runs[runs.length - 1];
  if (shown) {
    const pos = audio.position(shown);
    const c = cueById(shown.cueId);
    $('#clock-pos').textContent = formatTime(pos);
    $('#clock-remain').textContent = `-${formatTime(shown.end - pos, false)}`;
    const rate = S.show.settings.audio.ltcRate;
    const st = c && c.timecode && c.timecode.enabled ? parseTimecode(c.timecode.start, rate) : null;
    $('#clock-tc').textContent = st != null && audio.ltcEnabled ? formatTc(tcAtPosition(st, pos, rate), rate) : '--:--:--:--';
  } else {
    $('#clock-pos').textContent = '0:00.00';
    $('#clock-remain').textContent = '';
    $('#clock-tc').textContent = '--:--:--:--';
  }
  // Incoming timecode wins the TC display while it's arriving.
  const chasing = prefs.ltcInEnabled && chase.tc && chaseTime() != null;
  $('#clock-tc').classList.toggle('chasing', !!chasing);
  if (chasing) {
    $('#clock-tc').textContent = formatTc(chase.tc, S.show.settings.audio.ltcRate);
    if (!shown && S.lightSource.type === 'chase') { $('#clock-pos').textContent = formatTime(S.lightSource.pos); }
  }
  if (sel && sel.type === 'audio') {
    const run = S.runs.get(sel.id);
    timeline.setPlayhead(run ? audio.position(run) : S.lightSource.type === 'chase' && S.lightSource.cueId === sel.id ? S.lightSource.pos : null);
  }
  $('#pause-btn').textContent = runs.length && runs.every((r) => r.paused) ? 'Resume' : 'Pause';
  $('#tl-record').classList.toggle('armed', S.record);
  // Live preview only applies while nothing plays; say so instead of looking broken.
  // A paused song still owns the lights: clicking moves its position and the lights follow it.
  const songLoaded = runs.length > 0;
  $('#tl-preview-wrap').classList.toggle('dim', songLoaded);
  $('#tl-following').classList.toggle('hidden', !songLoaded);
  if (songLoaded) $('#tl-following').textContent = runs.every((r) => r.paused) ? 'Paused: lights follow the song position' : 'Playing: lights follow the song';
  renderCueListStatus();
  updateMonitor();
  updateLiveUi();
  const stg = S.show.stage || DEFAULT_STAGE;
  if (S.show.fixtures.some((f) => !f.stage)) { if (S.show.fixtures.some((f) => f.stage)) defaultPlacementAppend(); else defaultPlacement(S.show.fixtures); }
  if ($('#tab-stage').classList.contains('active')) stageDual.draw(S.show.fixtures, S.lastFrame, stg);
  else if ($('#tab-show').classList.contains('active') && prefs.showStage !== false) miniDual.draw(S.show.fixtures, S.lastFrame, stg);
  else if ($('#tab-live').classList.contains('active')) liveDual.draw(S.show.fixtures, S.lastFrame, stg);
  else if ($('#tab-scenes').classList.contains('active')) {
    fxDual.v2.selected = S.looksMode === 'scenes' ? S.selectedFixtures : new Set();
    fxDual.draw(S.show.fixtures, S.previewFrame || S.lastFrame, stg);
  }
  requestAnimationFrame(uiLoop);
}

// ---------------------------------------------------------------- file ops

function loadShowData(data, filePath) {
  if (!data || data.format !== 'msp-show') { toast('Not an MSP StageQ show file', 'error'); return; }
  stopAll(0);
  const base = newShow();
  S.show = { ...base, ...data, chases: data.chases || [], effects: data.effects || [], live: { ...base.live, ...(data.live || {}) }, stage: { ...DEFAULT_STAGE, ...(data.stage || {}), trusses: Array.isArray(data.stage?.trusses) ? data.stage.trusses : [] }, settings: { ...base.settings, ...data.settings, output: { ...base.settings.output, ...(data.settings?.output || {}) }, audio: { ...base.settings.audio, ...(data.settings?.audio || {}) } } };
  // Shows from before the button grid: every button touched its neighbours, so don't make them take turns.
  if (data.live && data.live.touchExclusive === undefined && (data.live.buttons || []).length > 1) S.show.live.touchExclusive = false;
  layoutButtons(S.show.live.buttons, Number(S.show.live.columns) || 6);
  S.filePath = filePath || null;
  S.dirty = false;
  S.undo = []; S.redo = [];
  S.selectedCueId = cues()[0]?.id || null;
  S.selectedSceneId = S.show.scenes[0]?.id || null;
  S.selectedChaseId = S.show.chases[0]?.id || null;
  S.selectedEffectId = S.show.effects[0]?.id || null;
  S.selectedButtonId = null;
  S.layers.clear();
  if (S.sandbox) { S.sandbox = null; updateSandboxUi(); }
  S.missing.clear();
  S.sceneCache.clear();
  audio.applySettings(S.show.settings.audio);
  renderAll();
  loadCachedWaveforms();
  if (S.show.settings.output.type !== 'none' && prefs.autoConnect) connectOutput();
  else { S.dmxStatus = null; updateOutStatus(); }
}

async function saveShow(saveAs) {
  if (S.sandbox) { toast('You are in the sandbox. Choose Keep changes or Throw away first, then save.', 'error'); return false; }
  const p = await window.msp.saveShow(S.filePath, S.show, saveAs);
  if (!p) return false;
  S.filePath = p; S.dirty = false;
  updateTitle();
  writeAutosave();
  backupNow('save');
  toast(`Saved ${basename(p)}`);
  return true;
}

async function confirmDiscard() {
  if (!S.dirty) return true;
  const r = await window.msp.confirmDiscard();
  if (r === 'save') return saveShow(false);
  return r === 'discard';
}

async function onMenu(cmd) {
  if (cmd === 'new') { if (await confirmDiscard()) { loadShowData(newShow(), null); } }
  else if (cmd === 'open') {
    if (!(await confirmDiscard())) return;
    const r = await window.msp.openShow();
    if (r) loadShowData(r.data, r.path);
  } else if (cmd === 'save') saveShow(false);
  else if (cmd === 'save-as') saveShow(true);
  else if (cmd === 'add-audio') addAudioFiles(await window.msp.openAudioDialog());
  else if (cmd === 'panic') panic();
  else if (cmd === 'blackout') setBlackout(!S.blackout);
  else if (cmd === 'house') setHouse(!S.house);
  else if (cmd === 'restore-backup') {
    if (!(await confirmDiscard())) return;
    const r = await window.msp.openBackup();
    if (r) { loadShowData(r.data, null); S.dirty = true; updateTitle(); toast('Backup opened as an untitled show. Use Save As to keep it.'); }
  }
  else if (cmd === 'check-updates') checkForUpdates(true);
  else if (cmd === 'support') openHelp('support');
  else if (cmd === 'report-bug') openBugReport();
  else if (cmd === 'request-close') {
    if (S.runs.size && prefs.confirmQuit && !confirm('Audio is still playing. Quit MSP StageQ anyway?')) return;
    if (await confirmDiscard()) {
      // Closing without saving: don't offer those changes back as a "recovery" next time.
      if (S.dirty) { try { localStorage.setItem('msp-autosave', JSON.stringify({ show: null, filePath: S.filePath, dirty: false, time: Date.now() })); } catch { /* */ } }
      window.msp.forceClose();
    }
  }
  else if (cmd === 'settings') showTab('settings');
  else if (cmd === 'help') openHelp();
  else if (cmd === 'shortcuts') { showTab('settings'); setTimeout(() => $('#set-keys') && $('#set-keys').scrollIntoView(), 50); }
}

// ---------------------------------------------------------------- events

function isTyping(e) {
  const t = e.target;
  return t && (t.tagName === 'INPUT' && !['checkbox', 'range', 'color', 'button'].includes(t.type) || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT');
}

let capturing = null; // { action } while recording a new shortcut

function runAction(id, e) {
  const c = selectedCue();
  const showTabActive = $('#tab-show').classList.contains('active');
  switch (id) {
    case 'go': if (document.activeElement) document.activeElement.blur(); go(); return true;
    case 'panic': if (document.activeElement) document.activeElement.blur(); panic(); return true;
    case 'pause': togglePauseAll(); return true;
    case 'stopAll': stopAll(S.show.settings.stopFade); return true;
    case 'stopCue': stopOneCue(); return true;
    case 'blackout': setBlackout(!S.blackout); return true;
    case 'undo': undo(); return true;
    case 'redo': redo(); return true;
    case 'tabShow': showTab('show'); return true;
    case 'tabLive': showTab('live'); return true;
    case 'tapTempo': tap(); return true;
    case 'house': setHouse(!S.house); return true;
    case 'toggleInfo':
      if (prefs.inspectorPos !== 'swap') return false;
      setTlView(tlView === 'info' ? 'wave' : 'info'); return true;
    case 'sandbox': S.sandbox ? leaveSandbox(true) : enterSandbox(); return true;
    case 'releaseLive': releaseAllLive(); return true;
    case 'backToShow': backToShow(); return true;
    case 'tabScenes': showTab('scenes'); return true;
    case 'tabStage': showTab('stage'); return true;
    case 'tabPatch': showTab('patch'); return true;
    case 'tabSettings': showTab('settings'); return true;
    case 'help': openHelp(); return true;
    case 'moveCueUp': moveSelectedCue(-1); return true;
    case 'moveCueDown': moveSelectedCue(1); return true;
    case 'record': S.record = !S.record; toast(S.record ? 'Record armed: press 1-9 to drop looks at the playhead' : 'Record off'); return true;
  }
  if (!showTabActive) return false;
  switch (id) {
    case 'standbyUp': case 'standbyDown': {
      const i = cueIndex(S.selectedCueId) + (id === 'standbyUp' ? -1 : 1);
      if (cues()[i]) { S.selectedCueId = cues()[i].id; S.standbyEnd = false; S.selectedEventId = null; S.focus = 'cues'; renderAll(); }
      return true;
    }
    case 'nudgeLeft': case 'nudgeRight': case 'nudgeLeftBig': case 'nudgeRightBig': {
      const ev = c && S.selectedEventId && (c.events || []).find((x) => x.id === S.selectedEventId);
      if (!ev) return false;
      const d = (id.includes('Left') ? -1 : 1) * (id.endsWith('Big') ? 1 : 0.1);
      mutate(() => { ev.time = Math.max(0, Math.round((ev.time + d) * 100) / 100); }, { render: false });
      renderTimelinePanel();
      return true;
    }
    case 'deleteItem':
      if (S.focus === 'timeline' && S.selectedEventId) deleteEvent(S.selectedEventId);
      else deleteSelectedCue();
      return true;
    case 'addLook':
      if (c && c.type === 'audio') addEventAt(currentTimeForCue(c));
      return true;
  }
  return false;
}

function liveButtonForKey(e) {
  const combo = comboFromEvent(e);
  if (!combo) return null;
  const b = liveButtons().find((x) => x.key === combo);
  if (!b) return null;
  // On the Live page a button key beats the normal shortcut; elsewhere only unbound keys fire buttons.
  if ($('#tab-live').classList.contains('active') || !findAction(keymap, combo)) return b;
  return null;
}

function onKeyUp(e) {
  if (capturing || liveCapture || isTyping(e)) return;
  const b = liveButtonForKey(e);
  if (b) { e.preventDefault(); unpressLive(b.id); }
}

function onKey(e) {
  if (capturing) { captureKey(e); return; }
  if (!$('#ctxmenu').classList.contains('hidden')) { if (e.key === 'Escape') { e.preventDefault(); closeMenu(); return; } closeMenu(); }
  if (liveCapture) { captureLiveKey(e); return; }
  // Report a Bug is open: typing goes to it (Esc closes it; press Esc again to panic).
  if (!$('#bug-dlg').classList.contains('hidden')) { if (e.key === 'Escape') { e.preventDefault(); closeBugReport(); } return; }
  if (!$('#help').classList.contains('hidden') && e.key === 'Escape' && !e.repeat) { e.preventDefault(); closeHelp(); return; }
  const combo = comboFromEvent(e);
  const action = findAction(keymap, combo);
  if (isTyping(e)) {
    if (action && WORKS_WHILE_TYPING.has(action)) { e.preventDefault(); runAction(action, e); }
    else if (e.key === 'Enter') e.target.blur();
    return;
  }
  const lb = liveButtonForKey(e);
  if (lb && !S.record) {
    e.preventDefault();
    if (!e.repeat) pressLive(lb.id);
    return;
  }
  if (action) {
    if (e.repeat && ['go', 'record', 'blackout', 'house', 'pause', 'tapTempo'].includes(action)) { e.preventDefault(); return; }
    if (runAction(action, e)) { e.preventDefault(); return; }
  }
  if (S.record && /^Digit[1-9]$/.test(e.code) && !e.metaKey && !e.ctrlKey) {
    const sc = S.show.scenes[Number(e.code.slice(5)) - 1];
    const c = selectedCue();
    // Drop on the cue that's driving the lights, else the selected one.
    const target = S.lightSource.type === 'timeline' ? cueById(S.lightSource.cueId) : c;
    if (sc && target && target.type === 'audio') {
      if (target.id !== S.selectedCueId) { S.selectedCueId = target.id; renderAll(); }
      addEventAt(currentTimeForCue(target), sc.id);
      toast(`${sc.name} @ ${formatTime(currentTimeForCue(target))}`);
    }
  }
}

// ---------------------------------------------------------------- shortcuts editor

function renderKeymapTable() {
  const groups = [...new Set(ACTIONS.map((a) => a.group))];
  return `<div class="keymap">${groups.map((g) => `
    <h3>${g}</h3>
    <table class="keys">${ACTIONS.filter((a) => a.group === g).map((a) => `
      <tr data-action="${a.id}"><td class="kl">${esc(a.label)}</td><td>
        ${(keymap[a.id] || []).map((k) => `<button class="kbd" data-combo="${esc(k)}" title="Click to remove">${esc(formatCombo(k, IS_MAC))}</button>`).join('')}
        <button class="kbd add" data-add="1" title="Add a shortcut">+</button>
      </td></tr>`).join('')}
    </table>`).join('')}
    <p><button id="keys-reset">Reset all shortcuts to defaults</button></p></div>`;
}

function startCapture(action, btn) {
  capturing = { action, btn };
  btn.textContent = 'Press keys…';
  btn.classList.add('capturing');
}

function captureKey(e) {
  e.preventDefault();
  const combo = comboFromEvent(e);
  if (!combo) return; // modifier only, keep waiting
  const { action } = capturing;
  capturing = null;
  if (combo === 'Escape' && action !== 'panic') { refreshKeymapSection(); return; }
  const other = findAction(keymap, combo);
  if (other && other !== action) {
    keymap[other] = keymap[other].filter((k) => k !== combo);
    toast(`${formatCombo(combo, IS_MAC)} moved from "${ACTIONS.find((a) => a.id === other).label}"`);
  }
  if (!keymap[action].includes(combo)) keymap[action].push(combo);
  saveKeymap();
  refreshKeymapSection();
}

function refreshKeymapSection() {
  const sec = $('#set-keys');
  if (!sec) return;
  const old = $('.keymap', sec);
  old.outerHTML = renderKeymapTable();
}

// ---------------------------------------------------------------- help

function openHelp(sectionId) {
  const h = $('#help');
  if (!h.dataset.built) {
    $('#help-toc').innerHTML = HELP_SECTIONS.map((s) => `<button data-help="${s.id}">${esc(s.title)}</button>`).join('')
      + `<button data-help="__keys">Keyboard shortcuts</button>`;
    h.dataset.built = '1';
  }
  const keysHtml = `<h2 id="help-__keys">Keyboard shortcuts</h2><p class="muted">Change these in Settings → Keyboard shortcuts.</p>
    <table class="keys">${ACTIONS.map((a) => `<tr><td class="kl">${esc(a.label)}</td><td>${(keymap[a.id] || []).map((k) => `<span class="kbd">${esc(formatCombo(k, IS_MAC))}</span>`).join(' ') || '<span class="muted">none</span>'}</td></tr>`).join('')}</table>`;
  $('#help-body').innerHTML = HELP_SECTIONS.map((s) => `<h2 id="help-${s.id}">${esc(s.title)}</h2>${s.html}`).join('') + keysHtml;
  h.classList.remove('hidden');
  if (sectionId) $(`#help-${sectionId}`)?.scrollIntoView();
  else $('#help-body').scrollTop = 0;
}
function closeHelp() { $('#help').classList.add('hidden'); }

function showTab(name) {
  const b = $(`#tabs button[data-tab="${name}"]`);
  if (b) b.click();
}
function openSettingsSection(id) {
  showTab('settings');
  let tries = 0;
  const go = () => { const el = $(`#set-${id}`); if (el) el.scrollIntoView(); else if (tries++ < 20) setTimeout(go, 50); };
  go();
}

function wireEvents() {
  document.addEventListener('keydown', onKey, true);
  document.addEventListener('keyup', onKeyUp, true);
  window.msp.onMenu(onMenu);

  $('#help-btn').addEventListener('click', () => openHelp());
  $('#fx-sandbox').addEventListener('click', () => (S.sandbox ? leaveSandbox(true) : enterSandbox()));
  $('#sandbox-btn').addEventListener('click', () => (S.sandbox ? leaveSandbox(true) : enterSandbox()));
  $('#sandbox-keep').addEventListener('click', () => leaveSandbox(true));
  $('#sandbox-discard').addEventListener('click', () => leaveSandbox(false));
  $('#sandbox-rig').addEventListener('change', (e) => { if (S.sandbox) { S.sandbox.toRig = e.target.checked; if (!e.target.checked) S.sandbox.held = Uint8Array.from(S.lastFrame); updateSandboxUi(); } });
  $('#help-close').addEventListener('click', closeHelp);
  // Support (donation) links: only these exact links open in the browser.
  document.addEventListener('click', (e) => { const b = e.target.closest('[data-ext]'); if (b) { e.preventDefault(); window.msp.openExternal(b.dataset.ext); } });
  $('#help').addEventListener('click', (e) => {
    if (e.target.id === 'help') closeHelp();
    if (e.target.dataset.act === 'report-bug') { openBugReport(); return; }
    const id = e.target.dataset.help;
    if (id) $(`#help-${id}`)?.scrollIntoView({ behavior: 'smooth' });
  });

  $$('#tabs button[data-tab]').forEach((b) => b.addEventListener('click', () => {
    $$('#tabs button').forEach((x) => x.classList.toggle('active', x === b));
    $$('.tab').forEach((t) => t.classList.toggle('active', t.id === `tab-${b.dataset.tab}`));
    if (b.dataset.tab === 'scenes') { if (!S.selectedSceneId && S.show.scenes[0]) S.selectedSceneId = S.show.scenes[0].id; renderScenes(); }
    if (b.dataset.tab === 'patch') renderPatch();
    if (b.dataset.tab === 'live') renderLive();
    if (b.dataset.tab === 'stage') renderStage();
    if (b.dataset.tab === 'settings') renderSettings();
    if (b.dataset.tab === 'show') renderAll();
  }));

  // top bar
  $('#go-btn').addEventListener('click', (e) => { e.currentTarget.blur(); go(); });
  $('#pause-btn').addEventListener('click', togglePauseAll);
  $('#stopall-btn').addEventListener('click', () => stopAll(S.show.settings.stopFade));
  $('#panic-btn').addEventListener('click', panic);
  $('#gm').addEventListener('input', (e) => { S.master = e.target.value / 100; $('#gm-val').textContent = `${e.target.value}%`; });
  $('#blackout-btn').addEventListener('click', () => setBlackout(!S.blackout));
  $('#house-btn').addEventListener('click', () => setHouse(!S.house));

  // cue list
  $('#add-audio').addEventListener('click', async () => addAudioFiles(await window.msp.openAudioDialog()));
  $('#add-light').addEventListener('click', addLightCue);
  $('#add-stop').addEventListener('click', addStopCue);
  $('#cue-del').addEventListener('click', deleteSelectedCue);
  $('#cue-up').addEventListener('click', () => moveSelectedCue(-1));
  $('#cue-down').addEventListener('click', () => moveSelectedCue(1));
  $('#cuelist tbody').addEventListener('mousedown', (e) => {
    const stopBtn = e.target.closest('.cstop');
    if (stopBtn) { e.stopPropagation(); e.preventDefault(); stopCue(cueById(stopBtn.dataset.stop)); return; }
    const tr = e.target.closest('tr[data-id]');
    if (!tr) return;
    S.focus = 'cues';
    S.standbyEnd = false;
    if (S.selectedCueId !== tr.dataset.id) { S.selectedCueId = tr.dataset.id; S.selectedEventId = null; if (S.preview) setPreview(true); renderAll(); }
  });
  $('#cuelist-scroll').addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const tr = e.target.closest('tr[data-id]');
    if (!tr) { emptyListMenu(e); return; }
    const c = cueById(tr.dataset.id); if (!c) return;
    if (S.selectedCueId !== c.id) { S.selectedCueId = c.id; S.selectedEventId = null; S.standbyEnd = false; renderAll(); }
    cueMenu(e, c);
  });
  window.addEventListener('mousedown', (e) => { if (!e.target.closest('#ctxmenu')) closeMenu(); }, true);
  window.addEventListener('blur', closeMenu);
  window.addEventListener('resize', closeMenu);
  $('#cuelist tbody').addEventListener('dblclick', (e) => {
    if (e.target.closest('.cstop')) return;
    const tr = e.target.closest('tr[data-id]');
    if (tr) { const c = cueById(tr.dataset.id); if (c) fireCue(c); }
  });
  const dropZone = $('#cuelist-panel');
  dropZone.addEventListener('dragover', (e) => { e.preventDefault(); dropZone.classList.add('drag'); });
  dropZone.addEventListener('dragleave', () => dropZone.classList.remove('drag'));
  dropZone.addEventListener('drop', (e) => {
    e.preventDefault(); dropZone.classList.remove('drag');
    const paths = [...e.dataTransfer.files].map((f) => window.msp.pathForFile(f)).filter((p) => /\.(wav|aiff?|mp3|m4a|aac|flac|ogg|caf)$/i.test(p));
    addAudioFiles(paths);
  });

  // inspector
  $('#inspector').addEventListener('change', onInspectorChange);
  $('#inspector').addEventListener('click', async (e) => {
    const act = e.target.dataset.act;
    const c = selectedCue();
    if (!c) return;
    if (act === 'reveal') window.msp.reveal(c.file);
    if (act === 'relink') {
      const [p] = await window.msp.openAudioDialog();
      if (p) { mutate(() => { c.file = p; c.duration = 0; }); ensureLoaded(c); }
    }
  });

  // timeline
  timeline = new Timeline($('#tl-canvas'), {
    onScrub: (t) => {
      const c = selectedCue(); if (!c) return;
      S.focus = 'timeline';
      const run = S.runs.get(c.id);
      if (run) {
        audio.seek(run, t);
        // seeking a cue makes its timeline drive the lights again
        if ((c.events || []).length && !(S.lightSource.type === 'timeline' && S.lightSource.cueId === c.id)) {
          S.lightSource = { type: 'timeline', cueId: c.id, base: Float32Array.from(S.look) };
        }
      } else {
        S.cursor.set(c.id, t); timeline.cursor = t; timeline.draw();
      }
    },
    onSelectEvent: (id) => { S.selectedEventId = id; S.focus = 'timeline'; renderEventTable(); },
    onDragging: () => {},
    onCommit: (ev, before) => {
      // The widget already moved the event live; put it back so undo records the pre-drag state.
      const after = { time: ev.time, length: ev.length };
      ev.time = before.time; if (before.length !== undefined) ev.length = before.length;
      mutate(() => { ev.time = after.time; if (after.length !== undefined) ev.length = after.length; }, { render: false });
      renderEventTable();
    },
    // Start / end / fade / volume handles on the waveform: live while dragging, one undo step at the end.
    onTrimming: (v, what) => {
      const c = selectedCue(); if (!c || c.type !== 'audio') return;
      Object.assign(c, v);
      const run = S.runs.get(c.id);
      if (run) {
        if (what === 'vol' || v.volumeDb !== run.lastDb) { audio.setVolume(run, v.volumeDb); run.lastDb = v.volumeDb; }
        if (what === 'fadeIn' || what === 'fadeOut') audio.setEnvelope(run, { fadeIn: v.fadeIn, fadeOut: v.fadeOut });
      }
      syncInspectorTrim(c);
    },
    onTrimCommit: (v, before) => {
      const c = selectedCue(); if (!c) return;
      Object.assign(c, before);
      mutate(() => { Object.assign(c, v); });
      const run = S.runs.get(c.id);
      if (run && !run.stopping) {
        // a new end point applies to the song that's playing too
        const end = c.endAt && c.endAt > 0 ? Math.min(c.endAt, run.entry.buffer.duration) : run.entry.buffer.duration;
        if (Math.abs(end - run.end) > 0.001) { const pos = audio.position(run); run.end = end; if (pos < end - 0.05) audio.seek(run, pos); else audio.stop(run, 0.3); }
      }
    },
    onDeleteEvent: (id) => deleteEvent(id),
    onAddAt: (t) => addEventAt(t),
    onEditEvent: (id) => { S.selectedEventId = id; renderEventTable(); const inp = $(`#tl-events tr[data-ev="${id}"] select`); inp && inp.focus(); },
  });
  timeline.follow = timeline.followPref = prefs.followPlayhead;
  $('#tl-scene').addEventListener('change', (e) => { S.tlScene = e.target.value; S.tlSceneUser = true; });
  $('#insp-pos').addEventListener('change', (e) => setInspectorPos(e.target.value));
  $('#tl-view').addEventListener('click', (e) => { if (e.target.dataset.view) setTlView(e.target.dataset.view); });
  applyInspectorPos();
  applyShowStage();
  $('#show-stage-toggle').addEventListener('change', (e) => { prefs.showStage = e.target.checked; savePrefs(); applyShowStage(); });
  S.tlSnap = localStorage.getItem('msp-tl-snap') === '1';
  S.tlGrid = localStorage.getItem('msp-tl-grid') || '0.5';
  $('#tl-snap').addEventListener('change', (e) => { S.tlSnap = e.target.checked; localStorage.setItem('msp-tl-snap', S.tlSnap ? '1' : '0'); applyTimelineSnap(); timeline.draw(); });
  $('#tl-grid').addEventListener('change', (e) => {
    S.tlGrid = e.target.value; localStorage.setItem('msp-tl-grid', S.tlGrid);
    if (!S.tlSnap) { S.tlSnap = true; localStorage.setItem('msp-tl-snap', '1'); }
    applyTimelineSnap(); timeline.draw();
  });
  $('#tl-add').addEventListener('click', () => { const c = selectedCue(); if (c) addEventAt(currentTimeForCue(c)); });
  $('#tl-record').addEventListener('click', () => { S.record = !S.record; toast(S.record ? 'Record armed: press 1-9 to drop looks at the playhead' : 'Record off'); });
  $('#tl-preview').addEventListener('change', (e) => setPreview(e.target.checked));
  $('#tl-play-cursor').addEventListener('click', () => { const c = selectedCue(); if (c && c.type === 'audio') fireCue(c, S.cursor.get(c.id) || 0); });
  $('#tl-zoom-in').addEventListener('click', () => timeline.zoom(1 / 1.5, timeline.playhead ?? undefined));
  $('#tl-zoom-out').addEventListener('click', () => timeline.zoom(1.5, timeline.playhead ?? undefined));
  $('#tl-fit').addEventListener('click', () => timeline.fit());
  $('#tl-fade').value = S.show.settings.defaultFade;

  $('#tl-events').addEventListener('change', (e) => {
    const tr = e.target.closest('tr[data-ev]'); const c = selectedCue();
    if (!tr || !c) return;
    const ev = (c.events || []).find((x) => x.id === tr.dataset.ev);
    const f = e.target.dataset.ef;
    if (!ev || !f) return;
    let v = e.target.value;
    if (f === 'time') { v = parseTime(v); if (isNaN(v)) { toast('Use m:ss.xx or seconds', 'error'); renderEventTable(); return; } }
    if (f === 'fade') v = Math.max(0, Number(v) || 0);
    if (f === 'length') v = Math.max(0.1, Number(v) || 1);
    if (f === 'ref') mutate(() => setEventRef(ev, v, c), { render: false });
    else mutate(() => { ev[f] = v; }, { render: false });
    renderTimelinePanel(); renderCueList();
  });
  $('#tl-events').addEventListener('click', (e) => {
    const tr = e.target.closest('tr[data-ev]'); const c = selectedCue();
    if (!tr || !c) return;
    S.selectedEventId = tr.dataset.ev; S.focus = 'timeline';
    const ev = (c.events || []).find((x) => x.id === tr.dataset.ev);
    if (e.target.dataset.act === 'del-ev') { deleteEvent(tr.dataset.ev); return; }
    if (e.target.dataset.act === 'jump-ev' && ev) {
      const run = S.runs.get(c.id);
      if (run) audio.seek(run, ev.time); else S.cursor.set(c.id, ev.time);
    }
    $$('#tl-events tr').forEach((r) => r.classList.toggle('sel', r === tr));
    timeline.selectedId = S.selectedEventId; timeline.cursor = S.cursor.get(c.id) || 0; timeline.draw();
  });

  // scenes
  $('#looks-mode').addEventListener('click', (e) => {
    const m = e.target.dataset.mode; if (!m) return;
    S.looksMode = m;
    if (m === 'chases' && !S.selectedChaseId && S.show.chases[0]) S.selectedChaseId = S.show.chases[0].id;
    if (m === 'effects' && !S.selectedEffectId && S.show.effects[0]) S.selectedEffectId = S.show.effects[0].id;
    S.editorStart = performance.now() / 1000;
    renderScenes();
  });
  $('#looks-preset').addEventListener('change', (e) => {
    const key = e.target.value; e.target.value = '';
    if (!key) return;
    if (S.looksMode === 'chases') {
      const r = buildChasePreset(key, { fixtures: S.show.fixtures, scenes: S.show.scenes, uid, bpm: liveBpm(), colors: SCENE_COLORS });
      if (!r || !r.chase.steps.length) { toast('Patch some fixtures first: chase presets are made from your rig', 'error'); return; }
      mutate(() => { S.show.scenes.push(...r.scenes); S.show.chases.push(r.chase); S.selectedChaseId = r.chase.id; }, { render: false });
      toast(r.scenes.length ? `Added "${r.chase.name}" and ${r.scenes.length} scene${r.scenes.length === 1 ? '' : 's'} for its steps` : `Added "${r.chase.name}"`);
    } else if (S.looksMode === 'effects') {
      const ef = buildEffectPreset(key, { uid, bpm: liveBpm() });
      if (!ef) return;
      mutate(() => { S.show.effects.push(ef); S.selectedEffectId = ef.id; }, { render: false });
      toast(`Added "${ef.name}"`);
    }
    renderScenes();
  });
  $('#scene-new').addEventListener('click', () => {
    if (S.looksMode !== 'scenes') { looksNew(); return; }
    mutate(() => {
      const sc = { id: uid('sc'), name: `Look ${S.show.scenes.length + 1}`, color: SCENE_COLORS[S.show.scenes.length % SCENE_COLORS.length], values: {} };
      S.show.scenes.push(sc); S.selectedSceneId = sc.id;
    });
    renderScenes();
  });
  $('#scene-dup').addEventListener('click', () => {
    if (S.looksMode !== 'scenes') { looksDup(); return; }
    const sc = S.show.scenes.find((s) => s.id === S.selectedSceneId); if (!sc) return;
    mutate(() => {
      const copy = { ...JSON.parse(JSON.stringify(sc)), id: uid('sc'), name: `${sc.name} copy` };
      S.show.scenes.splice(S.show.scenes.indexOf(sc) + 1, 0, copy); S.selectedSceneId = copy.id;
    });
    renderScenes();
  });
  $('#scene-del').addEventListener('click', () => {
    if (S.looksMode !== 'scenes') { looksDel(); return; }
    const sc = S.show.scenes.find((s) => s.id === S.selectedSceneId); if (!sc) return;
    const uses = cues().reduce((n, c) => n + (c.sceneId === sc.id ? 1 : 0) + (c.events || []).filter((e) => e.sceneId === sc.id).length, 0);
    if (uses && !confirm(`"${sc.name}" is used ${uses} time(s) in your cues. Delete anyway?`)) return;
    mutate(() => {
      const i = S.show.scenes.indexOf(sc);
      S.show.scenes.splice(i, 1);
      S.selectedSceneId = (S.show.scenes[i] || S.show.scenes[i - 1] || {}).id || null;
    });
    renderScenes();
  });
  $('#scene-list').addEventListener('click', (e) => {
    const li = e.target.closest('li[data-id]'); if (!li) return;
    if (S.looksMode === 'chases') S.selectedChaseId = li.dataset.id;
    else if (S.looksMode === 'effects') S.selectedEffectId = li.dataset.id;
    else S.selectedSceneId = li.dataset.id;
    S.editorStart = performance.now() / 1000;
    renderScenes();
  });

  const ed = $('#scene-editor');
  let faderUndoPushed = false;
  let padDrag = null;
  const padSet = (e) => {
    const sc = S.show.scenes.find((x) => x.id === S.selectedSceneId); if (!sc || !padDrag) return;
    const r = padDrag.pad.getBoundingClientRect();
    const pan = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    const tilt = Math.max(0, Math.min(1, 1 - (e.clientY - r.top) / r.height));
    for (const t of sceneMovers(padDrag.fx)) setScenePanTilt(sc, t, pan, tilt);
    S.sceneCache.clear(); markDirty(); refreshFaderLabels(sc);
  };
  ed.addEventListener('pointerdown', (e) => {
    const pad = e.target.closest('.pos-pad'); if (!pad || S.looksMode !== 'scenes') return;
    const fx = S.show.fixtures.find((f) => f.id === pad.dataset.fx); if (!fx) return;
    e.preventDefault();
    S.undo.push(snapshot()); S.redo = [];
    padDrag = { pad, fx };
    try { pad.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
    padSet(e);
  });
  ed.addEventListener('pointermove', (e) => { if (padDrag) padSet(e); });
  ed.addEventListener('pointerup', () => { if (padDrag) { padDrag = null; renderSceneEditor(); } });
  ed.addEventListener('dblclick', (e) => {
    const pad = e.target.closest('.pos-pad'); if (!pad) return;
    const sc = S.show.scenes.find((x) => x.id === S.selectedSceneId); const fx = S.show.fixtures.find((f) => f.id === pad.dataset.fx);
    if (!sc || !fx) return;
    mutate(() => { for (const t of sceneMovers(fx)) setScenePanTilt(sc, t, 0.5, 0.5); }, { render: false });
    renderSceneEditor();
  });
  ed.addEventListener('input', (e) => {
    if (S.looksMode !== 'scenes') { onChaseEffectInput(e); return; }
    const sc = S.show.scenes.find((s) => s.id === S.selectedSceneId); if (!sc) return;
    const t = e.target;
    const card = t.closest('.fx-card');
    if (t.type === 'range' && card && t.dataset.ch !== undefined) {
      const fx = S.show.fixtures.find((f) => f.id === card.dataset.fx);
      if (!faderUndoPushed) { S.undo.push(snapshot()); S.redo = []; faderUndoPushed = true; }
      setSceneChannel(sc, fx, Number(t.dataset.ch), Number(t.value));
      S.sceneCache.clear(); markDirty();
      // update labels of affected faders without a full re-render (keeps drag smooth)
      refreshFaderLabels(sc);
    } else if (t.classList.contains('fx-color') && card) {
      const fx = S.show.fixtures.find((f) => f.id === card.dataset.fx);
      if (!faderUndoPushed) { S.undo.push(snapshot()); S.redo = []; faderUndoPushed = true; }
      const list = S.selectedFixtures.has(fx.id) ? S.show.fixtures.filter((f) => S.selectedFixtures.has(f.id)) : [fx];
      applyColorToFixtures(sc, list, t.value);
      S.sceneCache.clear(); markDirty(); refreshFaderLabels(sc);
    } else if (t.id === 'sel-int') {
      if (!faderUndoPushed) { S.undo.push(snapshot()); S.redo = []; faderUndoPushed = true; }
      setIntensity(sc, S.show.fixtures.filter((f) => S.selectedFixtures.has(f.id)), Number(t.value));
      S.sceneCache.clear(); markDirty(); refreshFaderLabels(sc);
    } else if (t.id === 'scene-color') {
      sc.color = t.value; markDirty();
      $(`#scene-list li[data-id="${sc.id}"] .swatch`).style.background = t.value;
    }
  });
  ed.addEventListener('change', (e) => {
    faderUndoPushed = false;
    if (S.looksMode !== 'scenes') { onChaseEffectChange(e); return; }
    const sc = S.show.scenes.find((s) => s.id === S.selectedSceneId); if (!sc) return;
    const t = e.target;
    if (t.id === 'scene-name') { mutate(() => { sc.name = t.value || 'Look'; }, { render: false }); renderScenes(); }
    else if (t.id === 'scene-live') { S.sceneLive = t.checked; t.closest('label').classList.toggle('on', t.checked); }
    else if (t.id === 'fx-all') { S.show.fixtures.forEach((f) => (t.checked ? S.selectedFixtures.add(f.id) : S.selectedFixtures.delete(f.id))); renderSceneEditor(); }
    else if (t.classList.contains('fx-sel')) {
      const id = t.closest('.fx-card').dataset.fx; t.checked ? S.selectedFixtures.add(id) : S.selectedFixtures.delete(id);
      t.closest('.fx-card').classList.toggle('sel', t.checked);
    } else if (t.id === 'scene-color') { renderScenes(); }
    else if (t.classList.contains('frange') && t.value !== '') {
      const fx = S.show.fixtures.find((f) => f.id === t.closest('.fx-card').dataset.fx);
      const r = channelRanges(fx, Number(t.dataset.ch))[Number(t.value)];
      mutate(() => setSceneChannel(sc, fx, Number(t.dataset.ch), rangeValue(r)), { render: false });
      S.sceneCache.clear(); renderSceneEditor();
    }
    else if (t.type === 'range' || t.type === 'color') renderSceneEditor();
  });
  ed.addEventListener('click', (e) => {
    if (S.looksMode !== 'scenes') { onChaseEffectClick(e); return; }
    const sc = S.show.scenes.find((s) => s.id === S.selectedSceneId); if (!sc) return;
    const t = e.target;
    const selList = S.show.fixtures.filter((f) => S.selectedFixtures.has(f.id));
    if (t.classList.contains('qc')) {
      if (!selList.length) { toast('Tick some fixtures first'); return; }
      mutate(() => applyColorToFixtures(sc, selList, t.dataset.color), { render: false }); renderSceneEditor();
    } else if (t.id === 'sel-full' || t.id === 'sel-off') {
      if (!selList.length) { toast('Tick some fixtures first'); return; }
      mutate(() => setIntensity(sc, selList, t.id === 'sel-full' ? 255 : 0), { render: false }); renderSceneEditor();
    } else if (t.id === 'sel-release') {
      mutate(() => selList.forEach((f) => { if (sc.values) delete sc.values[f.id]; }), { render: false }); renderSceneEditor();
    } else if (t.id === 'scene-clear') {
      mutate(() => { sc.values = {}; }, { render: false }); renderSceneEditor();
    } else if (t.classList.contains('fval')) {
      const fx = S.show.fixtures.find((f) => f.id === t.closest('.fx-card').dataset.fx);
      mutate(() => setSceneChannel(sc, fx, Number(t.dataset.ch), null, { only: true }), { render: false }); renderSceneEditor();
    }
  });

  // patch
  const pp = $('#patch-panel');
  pp.addEventListener('input', (e) => {
    if (e.target.id === 'lib-q') { patchUi.q = e.target.value; clearTimeout(pp._qt); pp._qt = setTimeout(renderLibResults, 120); }
  });
  pp.addEventListener('change', (e) => {
    const t = e.target;
    if (t.id === 'lib-cat') { patchUi.cat = t.value; renderLibResults(); return; }
    if (t.id === 'lib-import-file') {
      const file = t.files && t.files[0]; t.value = '';
      if (!file) return;
      file.text().then((text) => importFixtureText(file.name, text)).then((f) => {
        renderPatch();
        toast(`Imported ${f.m} ${f.n} (${f.modes.length} mode${f.modes.length === 1 ? '' : 's'}). It's selected below; pick the mode and click Add.`);
      }).catch((err) => toast(`Couldn't import ${file.name}: ${err.message}`, 'error'));
      return;
    }
    if (t.id === 'lib-results') { patchUi.key = t.value; patchUi.mode = 0; renderLibDetail(); return; }
    if (t.id === 'lib-mode') { patchUi.mode = Number(t.value); renderLibDetail(); return; }
    if (t.id === 'fx-name' || t.id === 'fx-addr') { t.dataset.touched = '1'; return; }
    if (t.id === 'fx-profile') {
      patchUi.profile = t.value;
      $('#lib-picker').classList.toggle('hidden', t.value !== 'library');
      $('#fx-custom-wrap').style.display = t.value === 'custom' ? '' : 'none';
      if (t.value === 'library') { renderLibResults(); return; }
      const fp = t.value === 'custom' ? ($('#fx-custom').value.split(',').filter((s) => s.trim()).length || 1) : PROFILES[t.value].channels.length;
      $('#fx-addr').value = nextFreeAddress(S.show.fixtures, fp);
      $('#fx-name').value = { dimmer: 'Dimmer', mover: 'Mover', custom: 'Fixture', czgor7: 'Czgor' }[t.value] || 'Par';
      return;
    }
    const tr = t.closest('tr[data-fx]'); if (!tr) return;
    const fx = S.show.fixtures.find((f) => f.id === tr.dataset.fx);
    if (t.dataset.pf === 'address') {
      const v = Math.max(1, Math.min(512, Math.round(Number(t.value) || 1)));
      mutate(() => { fx.address = v; }, { render: false });
    } else if (t.dataset.pf === 'name') mutate(() => { fx.name = t.value; }, { render: false });
    renderPatch();
  });
  pp.addEventListener('click', (e) => {
    const t = e.target;
    if (t.id === 'fx-add') {
      const profile = $('#fx-profile').value;
      if (profile === 'library') {
        const pick = selectedLibMode();
        if (!pick) { toast('Pick a fixture from the list first', 'error'); return; }
        const count = Math.max(1, Math.min(64, Number($('#fx-count').value) || 1));
        let addr = Math.max(1, Number($('#fx-addr').value) || 1);
        const prefix = $('#fx-name').value.trim() || pick.f.n;
        mutate(() => {
          const existing = S.show.fixtures.filter((f) => f.name.startsWith(prefix)).length;
          for (let i = 0; i < count; i++) {
            const fx = { id: uid('fx'), name: `${prefix} ${existing + i + 1}`, profile: 'library', universe: 1, address: addr, channels: [...pick.m.c],
              model: { manufacturer: pick.f.m, name: pick.f.n, mode: pick.m.s || pick.m.n, key: pick.f.k } };
            if (pick.m.d) fx.defaults = { ...pick.m.d };
            if (pick.m.r && pick.f.rt) fx.ranges = libRanges(pick.f, pick.m);
            if (pick.f.pt) fx.pt = [...pick.f.pt];
            if (pick.f.ba) fx.beamDeg = pick.f.ba;
            S.show.fixtures.push(fx);
            addr += pick.m.c.length;
          }
          defaultPlacementAppend();
        }, { render: false });
        renderPatch();
        toast(`Added ${count} × ${pick.f.m} ${pick.f.n}`);
        return;
      }
      const custom = $('#fx-custom').value.split(',').map((s) => s.trim()).filter(Boolean);
      if (profile === 'custom' && !custom.length) { toast('List the channels, e.g. Dimmer, Red, Green, Blue', 'error'); return; }
      const count = Math.max(1, Math.min(64, Number($('#fx-count').value) || 1));
      let addr = Math.max(1, Number($('#fx-addr').value) || 1);
      const prefix = $('#fx-name').value.trim() || 'Fixture';
      mutate(() => {
        const existing = S.show.fixtures.filter((f) => f.name.startsWith(prefix)).length;
        for (let i = 0; i < count; i++) {
          const fx = { id: uid('fx'), name: `${prefix} ${existing + i + 1}`, profile, universe: 1, address: addr };
          if (profile === 'custom') fx.channels = custom;
          S.show.fixtures.push(fx);
          addr += fixtureFootprint(fx);
        }
        defaultPlacementAppend();
      }, { render: false });
      renderPatch();
      toast(`Added ${count} fixture${count > 1 ? 's' : ''}`);
    } else if (t.id === 'lib-import') { $('#lib-import-file').click();
    } else if (t.dataset.act === 'edit-ch') {
      patchUi.edit = t.closest('tr').dataset.fx; renderPatch();
      $('#ch-editor')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } else if (t.id === 'ce-save') { saveChannelEditor();
    } else if (t.id === 'ce-cancel') { patchUi.edit = null; renderPatch();
    } else if (t.id === 'ce-addch') {
      const tb = $('#ch-editor tbody'); const i = tb.children.length; const fx = S.show.fixtures.find((f) => f.id === patchUi.edit);
      tb.insertAdjacentHTML('beforeend', `<tr><td>${i + 1}</td><td class="muted">${fx.address + i}</td><td><input class="ce-name" data-ch="${i}" value="Ch ${i + 1}" size="14" /></td><td><textarea class="ce-ranges" data-ch="${i}" rows="2" cols="44"></textarea></td></tr>`);
    } else if (t.dataset.act === 'del-fx') {
      const id = t.closest('tr').dataset.fx;
      mutate(() => {
        S.show.fixtures = S.show.fixtures.filter((f) => f.id !== id);
        for (const sc of S.show.scenes) if (sc.values) delete sc.values[id];
      }, { render: false });
      renderPatch();
    }
  });

  // settings
  const sp = $('#settings-panel');
  sp.addEventListener('change', async (e) => {
    const t = e.target;
    const o = S.show.settings.output, a = S.show.settings.audio;
    if (t.id === 'out-type') {
      mutate(() => { o.type = t.value; if (t.value === 'sacn' && !o.universe) o.universe = 1; if (t.value === 'sacn' && o.host === '255.255.255.255') o.host = ''; if (t.value === 'artnet' && !o.host) o.host = '255.255.255.255'; }, { render: false });
      if (t.value === 'none') await connectOutput();
      renderSettings();
    } else if (t.id === 'out-serial') {
      const p = (settingsPorts || []).find((x) => x.path === t.value);
      mutate(() => { o.serialPath = t.value; o.deviceName = (p && p.name) || ''; o.serialNumber = (p && p.serialNumber) || ''; }, { render: false });
      if (t.value) connectOutput();
    }
    else if (t.id === 'out-host') mutate(() => { o.host = t.value.trim(); }, { render: false });
    else if (t.id === 'out-univ') mutate(() => { o.universe = Math.max(0, Number(t.value) || 0); }, { render: false });
    else if (t.id === 'au-device') { mutate(() => { a.deviceId = t.value; }, { render: false }); await audio.applySettings({ deviceId: t.value }); renderSettings(); }
    else if (t.id === 'au-music') { mutate(() => { a.musicCh = Number(t.value); }, { render: false }); audio.applySettings({ musicCh: a.musicCh }); }
    else if (t.id === 'au-ltc') { mutate(() => { a.ltcCh = Number(t.value); }, { render: false }); audio.applySettings({ ltcCh: a.ltcCh }); toast('LTC routing applies to cues started from now on'); }
    else if (t.id === 'au-rate') { mutate(() => { a.ltcRate = t.value; }, { render: false }); audio.applySettings({ ltcRate: t.value }); }
    else if (t.id === 'au-ltclevel') { mutate(() => { a.ltcLevelDb = Number(t.value); }, { render: false }); audio.applySettings({ ltcLevelDb: a.ltcLevelDb }); }
    else if (t.id === 'def-fade') { mutate(() => { S.show.settings.defaultFade = Math.max(0, Number(t.value) || 0); }, { render: false }); $('#tl-fade').value = S.show.settings.defaultFade; }
    else if (t.id === 'ui-theme') setUiTheme(t.value);
    else if (t.id === 'pref-inspectorPos') setInspectorPos(t.value);
    else if (t.id === 'pref-backupMinutes') { prefs.backupMinutes = Number(t.value); savePrefs(); }
    else if (t.id === 'house-mode') { mutate(() => { S.show.settings.house = { ...(S.show.settings.house || {}), mode: t.value, sceneId: S.show.settings.house?.sceneId || S.show.scenes[0]?.id || '' }; }, { render: false }); renderSettings(); }
    else if (t.id === 'house-scene') mutate(() => { S.show.settings.house.sceneId = t.value; }, { render: false });
    else if (t.id === 'house-level') mutate(() => { S.show.settings.house.level = Number(t.value); }, { render: false });
    else if (t.id === 'house-fade') mutate(() => { S.show.settings.house.fade = Math.max(0, Number(t.value) || 0); }, { render: false });
    else if (t.id === 'pref-midiIn') { prefs.midiIn = t.value; savePrefs(); attachMidiInputs(); }
    else if (t.id === 'pref-ltcInDevice' || t.id === 'pref-ltcInCh' || t.id === 'pref-ltcFreewheel') {
      prefs[t.id.slice(5)] = t.id === 'pref-ltcInDevice' ? t.value : Number(t.value); savePrefs();
      if (t.id !== 'pref-ltcFreewheel') startChase();
    }
    else if (t.id === 'chase-mode') { mutate(() => { S.show.settings.chase = { ...(S.show.settings.chase || {}), mode: t.value }; }, { render: false }); if (S.lightSource.type === 'chase') S.lightSource = { type: 'static' }; }
    else if (t.id === 'midi-msc') mutate(() => { midiMap().mscDevice = Math.max(0, Math.min(127, Number(t.value) || 0)); }, { render: false });
    else if (t.id === 'midi-learn-action') { if (midi.learn) { midi.learn = t.value; } }
    else if (t.id && t.id.startsWith('pref-')) {
      const k = t.id.slice(5);
      if (k === 'goGuard') prefs.goGuardMs = t.checked ? Math.max(100, Math.round((Number($('#pref-goGuardMs').value) || 0.4) * 1000)) : 0;
      else if (k === 'goGuardMs') { if ($('#pref-goGuard').checked) prefs.goGuardMs = Math.max(100, Math.round((Number(t.value) || 0.4) * 1000)); }
      else if (k === 'dmxRate') { prefs.dmxRate = Number(t.value); if (S.show.settings.output.type !== 'none') connectOutput(); }
      else prefs[k] = t.checked;
      savePrefs();
      if (k === 'showStage') applyShowStage();
      if (k === 'ltcInEnabled') { if (t.checked) startChase(); else stopChase(); refreshChaseStatus(); }
      if (k === 'followPlayhead') timeline.follow = timeline.followPref = prefs.followPlayhead;
    }
    else if (t.id === 'def-stop') mutate(() => { S.show.settings.stopFade = Math.max(0, Number(t.value) || 0); }, { render: false });
  });
  sp.addEventListener('input', (e) => { if (e.target.id === 'house-level') e.target.nextElementSibling.textContent = `${e.target.value}%`; });
  sp.addEventListener('click', async (e) => {
    const t = e.target;
    if (t.id === 'out-connect') connectOutput();
    if (t.id === 'midi-learn') { midi.learn = midi.learn ? null : $('#midi-learn-action').value; if (midi.learn) startMidi(); refreshMidiSection(); if (midi.learn) $('#midi-learn-action').value = midi.learn; }
    if (t.dataset.midiDel) { const k = t.dataset.midiDel; mutate(() => { delete midiMap().map[k]; }, { render: false }); refreshMidiSection(); }
    if (t.id === 'bk-restore') onMenu('restore-backup');
    if (t.id === 'bk-reveal') window.msp.revealBackups();
    if (t.id === 'check-updates') checkForUpdates(true);
    if (t.id === 'set-report-bug') openBugReport();
    if (t.id === 'set-show-log') window.msp.revealLog();
    if (t.id === 'out-rescan') renderSettings();
    if (t.id === 'open-help') openHelp();
    if (t.dataset.sec) $(`#set-${t.dataset.sec}`)?.scrollIntoView({ behavior: 'smooth' });
    if (t.id === 'keys-reset') { keymap = defaultKeymap(); saveKeymap(); refreshKeymapSection(); toast('Shortcuts reset'); }
    const row = t.closest('tr[data-action]');
    if (row && t.classList.contains('kbd')) {
      const action = row.dataset.action;
      if (t.dataset.add) startCapture(action, t);
      else if (t.dataset.combo) { keymap[action] = keymap[action].filter((k) => k !== t.dataset.combo); saveKeymap(); refreshKeymapSection(); }
    }
  });
}

// Place newly patched fixtures on the truss next to the ones already there.
function defaultPlacementAppend() {
  const placed = S.show.fixtures.filter((f) => f.stage);
  if (!placed.length) { defaultPlacement(S.show.fixtures); return; }
  const fresh = S.show.fixtures.filter((f) => !f.stage);
  fresh.forEach((f, i) => {
    f.stage = { x: Math.min(0.97, 0.06 + ((i + 1) / (fresh.length + 1)) * 0.88), y: 0.3, shape: f.profile === 'mover' || isMover(f) ? 'mover' : f.profile === 'dimmer' ? 'blinder' : 'par', angle: 0, beam: 1 };
  });
}

function refreshFaderLabels(sc) {
  refreshPositionPads(sc);
  for (const card of $$('#fixture-cards .fx-card')) {
    const vals = (sc.values && sc.values[card.dataset.fx]) || {};
    $$('.fader', card).forEach((f, i) => {
      const inc = vals[i] !== undefined;
      f.classList.toggle('inc', inc);
      const lab = $('.fval', f);
      lab.textContent = inc ? vals[i] : '–';
      const r = $('input[type=range]', f);
      if (inc && Number(r.value) !== vals[i] && document.activeElement !== r) r.value = vals[i];
      const sel = $('select.frange', f);
      if (sel) { const fx = S.show.fixtures.find((x) => x.id === card.dataset.fx); const k = inc ? rangeAt(channelRanges(fx, i), vals[i]) : -1; sel.value = k < 0 ? '' : String(k); }
    });
  }
}

// ---------------------------------------------------------------- UI: stage

function renderStage() {
  if (S.show.fixtures.some((f) => !f.stage)) { defaultPlacement(S.show.fixtures); markDirty(); }
  const st = S.show.stage;
  $('#stage-bg').value = st.background;
  $('#stage-floor').value = Math.round(st.floor * 100);
  $('#stage-haze').value = Math.round(st.haze * 100);
  $('#stage-labels').checked = st.showLabels !== false;
  $('#stage-real').checked = st.realistic !== false;
  $('#stage-wall').value = st.wall || DEFAULT_STAGE.wall;
  $('#stage-floortone').value = st.floorTone || DEFAULT_STAGE.floorTone;
  $('#stage-wall').disabled = !!st.backdrop;
  $('#stage-backdrop-clear').classList.toggle('hidden', !st.backdrop);
  $('#stage-backdrop').textContent = st.backdrop ? 'Change image…' : 'Backdrop image…';
  renderStageProps();
}

function selectedTruss() {
  const id = stageView && stageView.trussSel;
  return id ? (S.show.stage.trusses || []).find((t) => t.id === id) || null : null;
}
function selectTruss(id) {
  if (!stageView) return;
  stageView.trussSel = id;
  if (id) { stageSelected = null; stageView.select([]); stageView.trussSel = id; if (stageDual && stageDual.mode === '3d') stageDual.set('2d'); }
  renderStageProps();
}

function renderTrussProps(el, t) {
  const st = S.show.stage, size = stageSize(st), fl = st.floor ?? 0.86;
  const hung = S.show.fixtures.filter((f) => f.stage && f.stage.truss === t.id).length;
  const height = Math.round(((fl - t.y) / fl) * size.h * 10) / 10;
  el.innerHTML = `
    <h3 style="margin-top:0">${esc(TRUSS_TYPES[t.type] || 'Truss')}</h3>
    <div class="muted small">${hung ? `${hung} light${hung === 1 ? '' : 's'} hung on it (they move with it)` : 'Drag lights onto it in the 2D view to hang them on it.'}</div>
    <div class="grid col">
      ${t.type === 'tower' && t.under && st.trusses.some((x) => x.id === t.under) ? `
      <label>Tower height <span class="muted">reaches up to its truss</span></label>`
      : t.type === 'tower' ? `
      <label>Tower height <span><input data-tp="h" type="number" min="0.5" max="25" step="0.1" value="${t.h}" class="num" /> m</span></label>`
      : `
      <label>${t.type === 'circle' ? 'Diameter' : 'Length'} <span><input data-tp="len" type="number" min="0.5" max="40" step="0.5" value="${t.len}" class="num" /> m</span></label>
      <label>Height above the floor <span><input data-tp="height" type="number" min="0" max="${size.h}" step="0.1" value="${height}" class="num" /> m</span></label>`}
      <label title="How far it is from the back wall (left) to the front edge of the stage (right)">Downstage <input data-tp="z" type="range" min="0" max="100" value="${Math.round(t.z * 100)}" /> <span>${Math.round(t.z * size.d * 10) / 10} m</span></label>
      ${t.type === 'tower' || t.type === 'circle' ? '' : `<label title="0° runs across the stage; 90° runs from the back wall to the front">Turn <input data-tp="rot" type="range" min="-90" max="90" value="${t.rot || 0}" /> <span>${t.rot || 0}°</span></label>`}
      ${t.type === 'pipe' ? '' : `<label>Truss size <select data-tp="size">${[[20, '20 cm'], [30, '30 cm'], [40, '40 cm'], [52, '52 cm']].map(([v, n]) => `<option value="${v}" ${Math.round((t.size || 0.3) * 100) === v ? 'selected' : ''}>${n}</option>`).join('')}</select></label>`}
    </div>
    <div class="row" style="gap:8px;margin-top:10px"><button data-truss="dup">Duplicate</button><button data-truss="delete" class="danger">Delete truss</button></div>
    <p class="muted small">Drag the truss in the 2D view to move it (its lights come too). Depth and turn show in the 3D view.</p>`;
}

function renderStageProps() {
  const el = $('#stage-props');
  const tsel = !stageSelected && selectedTruss();
  if (tsel) { renderTrussProps(el, tsel); return; }
  const fx = S.show.fixtures.find((f) => f.id === stageSelected);
  const st = S.show.stage;
  const size = stageSize(st);
  if (!fx) {
    el.innerHTML = `<div class="muted">Click a fixture to set its type, aim and beam width.</div>
      <h3>Stage size</h3>
      <div class="grid col">
        <label>Width <span><input data-ss="w" type="number" min="2" max="60" step="0.5" value="${size.w}" class="num" /> m</span></label>
        <label>Depth <span><input data-ss="d" type="number" min="2" max="40" step="0.5" value="${size.d}" class="num" /> m</span></label>
        <label>Height <span><input data-ss="h" type="number" min="2" max="25" step="0.5" value="${size.h}" class="num" /> m</span></label>
      </div>
      <p class="muted small">${(st.trusses || []).length ? `${st.trusses.length} truss piece${st.trusses.length === 1 ? '' : 's'}. Click one to change it.` : 'Use <b>Add truss</b> to build your rig: box or triangle truss, pipes, towers, circles or a goalpost.'}</p>
      <p class="muted small">Used by the 3D view and for where moving heads land. To stand a light on the floor, drag it below the floor line in 2D (lower = further downstage) or choose <i>On the floor</i>. In 3D, drag a fixture to slide it across the stage, or Alt-drag (Option-drag) to raise it or lower it to the floor.</p>`;
    return;
  }
  const s = fx.stage;
  const mover = isMover(fx);
  const mount = s.mount || '';
  el.innerHTML = `
    <h3 style="margin-top:0">${esc(fx.name)}</h3>
    <div class="muted small">DMX ${fx.address}, ${esc(PROFILES[fx.profile]?.name || fx.profile)}${fx.model ? ` · ${esc(fx.model.name)}` : ''}</div>
    <div class="grid col">
      <label>Drawn as <select data-sp="shape">${Object.entries(SHAPES).map(([k, n]) => `<option value="${k}" ${s.shape === k ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
      <label>Mounted <select data-sp="mount">
        <option value="" ${!mount && !onFloor(s, S.show.stage) ? 'selected' : ''}>Automatic (${mountOf(s, S.show.stage) === 'hang' ? 'hung' : 'on the floor'})</option>
        <option value="hang" ${mount === 'hang' ? 'selected' : ''}>Hung from the truss</option>
        <option value="floor" ${mount === 'floor' || onFloor(s, S.show.stage) ? 'selected' : ''}>On the floor</option></select></label>
      <label title="How far it is from the back wall (left) to the front edge of the stage (right)">Downstage <input data-sp="z" type="range" min="0" max="100" value="${Math.round(depthOf(s, S.show.stage) * 100)}" /> <span>${Math.round(depthOf(s, S.show.stage) * size.d * 10) / 10} m</span></label>
      ${mover ? `
      <label title="Which way the beam goes with Pan at its centre value">Pan centre faces <select data-sp="rot">
        ${[[0, 'The audience'], [180, 'The back wall'], [-90, 'Stage left (audience view)'], [90, 'Stage right (audience view)']].map(([v, n]) => `<option value="${v}" ${Number(s.rot || 0) === v ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
      <label>Pan range <span><input data-sp="panRange" type="number" min="90" max="720" step="1" value="${panRange(fx)}" class="num" />°</span></label>
      <label>Tilt range <span><input data-sp="tiltRange" type="number" min="45" max="360" step="1" value="${tiltRange(fx)}" class="num" />°</span></label>
      <label><input type="checkbox" data-sp="invPan" ${s.invPan ? 'checked' : ''} /> Invert pan</label>
      <label><input type="checkbox" data-sp="invTilt" ${s.invTilt ? 'checked' : ''} /> Invert tilt</label>`
      : `
      <label>Lean left / right <input data-sp="angle" type="range" min="-70" max="70" value="${s.angle || 0}" /> <span>${s.angle || 0}°</span></label>
      <label>Tilt toward audience <input data-sp="pitch" type="range" min="-60" max="80" value="${s.pitch || 0}" /> <span>${s.pitch || 0}°</span></label>`}
      <label>Beam width <input data-sp="beam" type="range" min="20" max="250" value="${Math.round((s.beam || 1) * 100)}" /></label>
    </div>
    <p class="muted small">${mover ? 'Moving heads aim with their Pan and Tilt channels. If one moves the wrong way on the real rig, tick Invert or change which way it faces. Aim them by dragging them (or their target ring) in the Scenes & FX preview or on the Live page.' : 'Fixed fixtures point straight down (or up, on the floor) until you lean or tilt them.'}</p>`;
}

// Backdrop photos are stored in the show file, so shrink them to a sensible size first.
function loadBackdrop(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const sc = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * sc); c.height = Math.round(img.naturalHeight * sc);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/jpeg', 0.85));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('bad image')); };
    img.src = url;
  });
}

// A stage view that can switch between the 2D front view and the 3D view (per view, remembered on this computer).
function makeStageDual(v2, key, opts3d) {
  const canvas = v2.canvas;
  const wrap = document.createElement('div');
  wrap.className = 'stage-wrap';
  wrap.id = `${canvas.id}-wrap`;
  canvas.parentNode.insertBefore(wrap, canvas);
  wrap.appendChild(canvas);
  const c3 = document.createElement('canvas');
  c3.className = 'stage3d hidden';
  c3.id = `${canvas.id}-3d`;
  c3.title = 'Drag empty space to orbit, right-drag or Shift-drag to pan, scroll to zoom, double-click to reset';
  wrap.appendChild(c3);
  const bar = document.createElement('div');
  bar.className = 'view-toggle';
  bar.innerHTML = '<button data-m="2d" title="Front view (2D)">2D</button><button data-m="3d" title="3D view: orbit around the stage">3D</button><button data-m="reset" class="hidden" title="Back to the audience view (or double-click empty space)">↺</button>';
  wrap.appendChild(bar);
  let v3 = null;
  const dual = {
    v2, key, wrap,
    get v3() { return v3; },
    mode: localStorage.getItem(`msp-stage-mode-${key}`) === '3d' ? '3d' : '2d',
    view() { return this.mode === '3d' && v3 && !v3.failed ? v3 : v2; },
    set(mode) {
      this.mode = mode;
      localStorage.setItem(`msp-stage-mode-${key}`, mode);
      if (mode === '3d' && !v3) v3 = new Stage3D(c3, { ...opts3d, key });
      if (v3) { v3.selected = v2.selected; v3.selectedId = v2.selectedId; }
      else v2.selected = v2.selected || new Set();
      canvas.classList.toggle('hidden', mode === '3d');
      c3.classList.toggle('hidden', mode !== '3d');
      $$('button', bar).forEach((b) => b.classList.toggle('on', b.dataset.m === mode));
      $('button[data-m="reset"]', bar).classList.toggle('hidden', mode !== '3d');
      if (v3 && v3.readoutEl && mode !== '3d') v3.readoutEl.style.display = 'none';
    },
    draw(fixtures, frame, stage) {
      if (this.mode === '3d' && v3) { v3.selectedId = key === 'stage' ? stageSelected : v3.selectedId; if (key !== 'stage') v3.selected = v2.selected; }
      this.view().draw(fixtures, frame, stage);
      if (this.mode === '3d' && v3 && v3.failed) { this.set('2d'); toast("The 3D view isn't available on this computer's graphics", 'error'); }
    },
  };
  bar.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-m]'); if (!b) return;
    if (b.dataset.m === 'reset') { v3 && v3.resetView(); return; }
    dual.set(b.dataset.m);
  });
  dual.set(dual.mode);
  return dual;
}

// Time of day in the header (12 / 24-hour remembered on this computer; default follows the system).
function startWallClock() {
  const el = $('#wallclock'); if (!el) return;
  const tick = () => {
    const now = new Date();
    const pref = localStorage.getItem('msp-clock-24');
    const opts = { hour: '2-digit', minute: '2-digit', second: '2-digit' };
    if (pref) opts.hour12 = pref === '12';
    $('#wall-time').textContent = now.toLocaleTimeString([], opts);
    $('#wall-date').textContent = now.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
  };
  el.addEventListener('click', () => {
    const is12 = new Intl.DateTimeFormat([], { hour: 'numeric', hour12: localStorage.getItem('msp-clock-24') ? localStorage.getItem('msp-clock-24') === '12' : undefined }).resolvedOptions().hour12;
    localStorage.setItem('msp-clock-24', is12 ? '24' : '12');
    tick();
  });
  tick();
  setInterval(tick, 250);
}

function wireStage() {
  stageView = new StageView($('#stage-canvas'), {
    editable: true,
    onSelect: (id) => { stageSelected = id; renderStageProps(); },
    onTruss: () => { stageSelected = null; renderStageProps(); },
    onTrussMove: ({ truss, start, fixtures, towers = [] }) => {
      const end = { ...truss }, ends = fixtures.map(({ fx }) => ({ ...fx.stage }));
      const towerEnds = towers.map((x) => ({ ...x.t }));
      Object.assign(truss, start);
      for (const x of towers) Object.assign(x.t, x.start);
      for (const { fx, start: fs } of fixtures) fx.stage = fs;
      mutate(() => {
        for (const e of [end, ...towerEnds]) { const t = (S.show.stage.trusses || []).find((x) => x.id === e.id); if (t) Object.assign(t, e); }
        fixtures.forEach(({ fx }, i) => { const f = S.show.fixtures.find((x) => x.id === fx.id); if (f) f.stage = ends[i]; });
      }, { render: false });
      renderStageProps();
    },
    onMove: (moves) => {
      const ends = moves.map(({ fx }) => ({ ...fx.stage }));
      for (const { fx, start } of moves) fx.stage = start;
      mutate(() => { moves.forEach(({ fx }, i) => { fx.stage = ends[i]; }); }, { render: false });
    },
  });
  miniStage = new StageView($('#mini-stage'));
  liveStage = new StageView($('#live-stage'), { onAim: aimLive });
  fxStage = new StageView($('#fx-stage'), { onAim: aimScene });
  const onMove3d = (moves) => {
    const ends = moves.map(({ fx }) => ({ ...fx.stage }));
    for (const { fx, start } of moves) fx.stage = start;
    mutate(() => { moves.forEach(({ fx }, i) => { fx.stage = ends[i]; }); }, { render: false });
    renderStageProps();
  };
  stageDual = makeStageDual(stageView, 'stage', { editable: true, onSelect: (id) => { stageSelected = id; stageView.select(id ? [id] : [], id); renderStageProps(); }, onMove: onMove3d });
  miniDual = makeStageDual(miniStage, 'mini', {});
  liveDual = makeStageDual(liveStage, 'live', { onAim: aimLive });
  fxDual = makeStageDual(fxStage, 'fx', { onAim: aimScene });
  $('#fx-stage').addEventListener('dblclick', () => $('#tabs button[data-tab="stage"]').click());
  $('#live-stage').addEventListener('dblclick', () => $('#tabs button[data-tab="stage"]').click());
  const setLiveBig = (big) => { $('#live-right').classList.toggle('big', big); $('#live-stage-size').textContent = big ? 'Smaller' : 'Bigger'; localStorage.setItem('msp-live-stage-big', big ? '1' : '0'); };
  setLiveBig(localStorage.getItem('msp-live-stage-big') === '1');
  $('#live-stage-size').addEventListener('click', () => setLiveBig(!$('#live-right').classList.contains('big')));
  $('#mini-stage').addEventListener('dblclick', () => $('#tabs button[data-tab="stage"]').click());
  const tb = $('#stage-panel .toolbar');
  tb.addEventListener('input', (e) => {
    const st = S.show.stage;
    if (e.target.id === 'stage-bg') st.background = e.target.value;
    if (e.target.id === 'stage-floor') st.floor = e.target.value / 100;
    if (e.target.id === 'stage-haze') st.haze = e.target.value / 100;
    if (e.target.id === 'stage-wall') st.wall = e.target.value;
    if (e.target.id === 'stage-floortone') st.floorTone = e.target.value;
    markDirty();
  });
  tb.addEventListener('change', (e) => {
    if (e.target.id === 'stage-labels') { S.show.stage.showLabels = e.target.checked; markDirty(); }
    if (e.target.id === 'stage-real') { S.show.stage.realistic = e.target.checked; markDirty(); }
    if (e.target.id === 'stage-backdrop-file') {
      const f = e.target.files && e.target.files[0]; e.target.value = '';
      if (f) loadBackdrop(f).then((url) => { mutate(() => { S.show.stage.backdrop = url; S.show.stage.realistic = true; }, { render: false }); renderStage(); })
        .catch(() => toast("That image couldn't be opened", 'error'));
    }
    if (e.target.id === 'stage-snap') { stageView.snap = e.target.checked; localStorage.setItem('msp-stage-snap', e.target.checked ? '1' : '0'); }
    if (e.target.id === 'stage-guides') { stageView.guides = e.target.checked; localStorage.setItem('msp-stage-guides', e.target.checked ? '1' : '0'); }
  });
  stageView.snap = $('#stage-snap').checked = localStorage.getItem('msp-stage-snap') === '1';
  stageView.guides = $('#stage-guides').checked = localStorage.getItem('msp-stage-guides') !== '0';
  const selectedOnStage = () => S.show.fixtures.filter((f) => f.stage && stageView.selected.has(f.id));
  const lineUp = (kind) => {
    const list = selectedOnStage();
    if (list.length < 2) { toast('Shift-click two or more fixtures first'); return; }
    mutate(() => {
      if (kind === 'row') { const y = list.reduce((a, f) => a + f.stage.y, 0) / list.length; list.forEach((f) => { f.stage.y = y; }); }
      if (kind === 'col') { const x = list.reduce((a, f) => a + f.stage.x, 0) / list.length; list.forEach((f) => { f.stage.x = x; }); }
      if (kind === 'space') {
        const sorted = [...list].sort((a, b) => a.stage.x - b.stage.x);
        const x0 = sorted[0].stage.x, x1 = sorted[sorted.length - 1].stage.x;
        if (x1 - x0 < 0.02) { // stacked in a column: space vertically instead
          const v = [...list].sort((a, b) => a.stage.y - b.stage.y);
          const y0 = v[0].stage.y, y1 = v[v.length - 1].stage.y;
          v.forEach((f, i) => { f.stage.y = y0 + ((y1 - y0) * i) / (v.length - 1); });
        } else sorted.forEach((f, i) => { f.stage.x = x0 + ((x1 - x0) * i) / (sorted.length - 1); });
      }
      if (stageView.snap) list.forEach((f) => { f.stage.x = Math.round(f.stage.x * STAGE_GRID) / STAGE_GRID; f.stage.y = Math.round(f.stage.y * STAGE_GRID) / STAGE_GRID; });
    }, { render: false });
  };
  $('#stage-align-row').addEventListener('click', () => lineUp('row'));
  $('#stage-align-col').addEventListener('click', () => lineUp('col'));
  $('#stage-distribute').addEventListener('click', () => lineUp('space'));
  $('#stage-backdrop').addEventListener('click', () => $('#stage-backdrop-file').click());
  $('#stage-backdrop-clear').addEventListener('click', () => { mutate(() => { S.show.stage.backdrop = ''; }, { render: false }); renderStage(); });
  $('#stage-arrange').addEventListener('click', () => {
    mutate(() => { for (const f of S.show.fixtures) delete f.stage; defaultPlacement(S.show.fixtures); }, { render: false });
  });
  $('#stage-add-truss').addEventListener('change', (e) => {
    const type = e.target.value; e.target.value = '';
    if (!type) return;
    const st = S.show.stage;
    const add = type === 'goalpost' ? goalpost(st) : [newTruss(type, st)];
    mutate(() => { S.show.stage.trusses = [...(S.show.stage.trusses || []), ...add]; }, { render: false });
    selectTruss(add[add.length - 1].id);
  });
  $('#stage-props').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-truss]'); if (!b) return;
    const t = selectedTruss(); if (!t) return;
    if (b.dataset.truss === 'delete') {
      mutate(() => {
        S.show.stage.trusses = S.show.stage.trusses.filter((x) => x.id !== t.id);
        for (const f of S.show.fixtures) if (f.stage && f.stage.truss === t.id) delete f.stage.truss;
      }, { render: false });
      selectTruss(null);
    } else if (b.dataset.truss === 'dup') {
      const copy = { ...t, id: newTruss(t.type, S.show.stage).id };
      if (t.type === 'tower') copy.x = Math.min(0.98, t.x + 0.1); else copy.z = Math.min(1, t.z + 0.15);
      mutate(() => { S.show.stage.trusses.push(copy); }, { render: false });
      selectTruss(copy.id);
    }
  });
  $('#stage-props').addEventListener('input', (e) => {
    const tk = e.target.dataset.tp;
    if (tk) {
      const t = selectedTruss(); if (!t) return;
      const v = Number(e.target.value), size = stageSize(S.show.stage), fl = S.show.stage.floor ?? 0.86;
      const label = (x) => { if (e.target.nextElementSibling) e.target.nextElementSibling.textContent = x; };
      if (tk === 'len' && v > 0) t.len = v;
      if (tk === 'h' && v > 0) t.h = v;
      if (tk === 'size') t.size = v / 100;
      if (tk === 'rot') { t.rot = v; label(`${v}°`); }
      if (tk === 'z') { t.z = v / 100; label(`${Math.round(t.z * size.d * 10) / 10} m`); }
      if (tk === 'x') t.x = v / 100;
      if (tk === 'height' && v >= 0) {
        // raise or lower it; the lights hung on it go with it
        const ny = Math.max(0.01, Math.min(fl - 0.01, fl * (1 - Math.min(v, size.h) / size.h)));
        const dy = ny - t.y; t.y = ny;
        for (const f of S.show.fixtures) if (f.stage && f.stage.truss === t.id) f.stage.y = Math.max(0.02, Math.min(fl, f.stage.y + dy));
      }
      markDirty();
      return;
    }
    const ss = e.target.dataset.ss;
    if (ss) {
      const v = Number(e.target.value);
      if (Number.isFinite(v) && v >= 1) { S.show.stage.size = { ...stageSize(S.show.stage), [ss]: v }; markDirty(); }
      return;
    }
    const fx = S.show.fixtures.find((f) => f.id === stageSelected);
    const k = e.target.dataset.sp;
    if (!fx || !k) return;
    const label = (t) => { if (e.target.nextElementSibling) e.target.nextElementSibling.textContent = t; };
    if (k === 'angle' || k === 'pitch') { fx.stage[k] = Number(e.target.value); label(`${e.target.value}°`); }
    if (k === 'beam') fx.stage.beam = Number(e.target.value) / 100;
    if (k === 'shape') fx.stage.shape = e.target.value;
    if (k === 'z' && onFloor(fx.stage, S.show.stage)) { const fl = S.show.stage.floor ?? 0.86; fx.stage.y = fl + Math.max(0.01, Number(e.target.value) / 100) * (1 - fl); }
    if (k === 'z') { fx.stage.z = Number(e.target.value) / 100; label(`${Math.round(fx.stage.z * stageSize(S.show.stage).d * 10) / 10} m`); }
    if (k === 'panRange' || k === 'tiltRange') { const v = Number(e.target.value); if (v >= 20) fx.stage[k] = v; }
    markDirty();
  });
  $('#stage-props').addEventListener('change', (e) => {
    const fx = S.show.fixtures.find((f) => f.id === stageSelected);
    const k = e.target.dataset.sp;
    if (!fx || !k) return;
    if (k === 'mount') {
      const fl = S.show.stage.floor ?? 0.86;
      const z = depthOf(fx.stage, S.show.stage);
      if (e.target.value === 'floor') { fx.stage.y = fl + Math.max(0.05, z) * (1 - fl); delete fx.stage.mount; } // stand it on the floor
      else if (e.target.value === 'hang') { if (fx.stage.y > fl - 0.25) { fx.stage.y = 0.14; fx.stage.z = z; } fx.stage.mount = 'hang'; }
      else delete fx.stage.mount;
    }
    else if (k === 'rot') fx.stage.rot = Number(e.target.value);
    else if (k === 'invPan' || k === 'invTilt') fx.stage[k] = e.target.checked;
    else return;
    markDirty(); renderStageProps();
  });
}

// ---------------------------------------------------------------- crash recovery + update alerts

function showBanner(id, html, actions) {
  const bar = $('#notice-bar');
  bar.dataset.id = id;
  bar.innerHTML = `${html}<div class="spacer"></div>${actions.map((a, i) => `<button data-i="${i}" class="${a.primary ? 'primary' : ''}">${esc(a.label)}</button>`).join('')}`;
  bar.classList.remove('hidden');
  bar.onclick = (e) => { const b = e.target.closest('button[data-i]'); if (!b) return; const a = actions[Number(b.dataset.i)]; bar.classList.add('hidden'); a.run && a.run(); };
}

function showRecovery(saved) {
  const when = new Date(saved.time || Date.now()).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' });
  const name = saved.filePath ? basename(saved.filePath) : 'Untitled show';
  showBanner('recovery', `<b>Recovered</b> <span>unsaved changes to <b>${esc(name)}</b> from ${esc(when)}. They aren't saved to the file yet.</span>`, [
    { label: 'Keep and save', primary: true, run: () => saveShow(false) },
    { label: 'Keep for now', run: () => {} },
    ...(saved.filePath ? [{ label: 'Open the last saved version', run: async () => {
      const data = await window.msp.readShow(saved.filePath);
      if (data) { backupNow('recovered'); loadShowData(data, saved.filePath); toast('Opened the last saved version. The recovered changes are in your backups.'); }
    } }] : []),
  ]);
}

const verParts = (v) => String(v || '').replace(/^v/, '').split(/[.-]/).slice(0, 3).map((n) => parseInt(n, 10) || 0);
function isNewer(a, b) { const x = verParts(a), y = verParts(b); for (let i = 0; i < 3; i++) { if (x[i] !== y[i]) return x[i] > y[i]; } return false; }
const DOWNLOAD_PAGE = 'https://mastersymp.github.io/msp-stage-q/';

// Install update: the app downloads the new version itself (so a Mac doesn't need the
// Terminal / Open Anyway step), then restarts on it. Unsaved changes are offered a save first.
async function installUpdate() {
  if (!(await confirmDiscard())) return;
  const bar = $('#notice-bar');
  bar.dataset.id = 'updating';
  bar.innerHTML = '<b>Update</b> <span id="upd-text">Getting ready…</span><div class="upd-prog"><div id="upd-fill"></div></div>';
  bar.onclick = null;
  bar.classList.remove('hidden');
  const r = await window.msp.installUpdate();
  if (r && r.ok) { $('#upd-text').textContent = `Installed ${r.version}. Restarting…`; return; }
  const err = (r && r.error) || 'Something went wrong.';
  showBanner('update', `<b>Update</b> <span>${esc(err)}</span>`, [
    { label: 'Try again', primary: true, run: () => installUpdate() },
    { label: 'Download page', run: () => window.msp.openExternal(DOWNLOAD_PAGE) },
    { label: 'Close', run: () => {} },
  ]);
}
function onUpdateProgress(p) {
  const t = $('#upd-text'), f = $('#upd-fill'); if (!t) return;
  if (p.phase === 'download') {
    const pct = p.total ? Math.round((p.received / p.total) * 100) : 0;
    t.textContent = `Downloading ${p.version}… ${pct}% (${(p.received / 1048576).toFixed(0)} of ${(p.total / 1048576).toFixed(0)} MB)`;
    if (f) f.style.width = `${pct}%`;
  } else if (p.phase === 'install') {
    t.textContent = `Installing ${p.version}. StageQ will restart in a moment…`;
    if (f) f.style.width = '100%';
  }
}

async function checkForUpdates(manual) {
  const msg = (t) => { if ($('#update-msg')) $('#update-msg').textContent = t; };
  msg('Checking…');
  try {
    const rel = await window.msp.latestRelease();
    if (!rel || rel.error) throw new Error(rel ? rel.error : 'no answer');
    const cur = window.msp.version || '0.0.0';
    if (isNewer(rel.tag_name, cur)) {
      msg(`${rel.tag_name} is available.`);
      if (!manual && localStorage.getItem('msp-update-skip') === rel.tag_name) return rel;
      showBanner('update', `<b>Update</b> <span>MSP StageQ ${esc(rel.tag_name)} is available (you have v${esc(cur)}).</span>`, [
        { label: 'Install update', primary: true, run: () => installUpdate() },
        { label: 'Download page', run: () => window.msp.openExternal(DOWNLOAD_PAGE) },
        { label: "What's new", run: () => window.msp.openExternal(rel.html_url) },
        { label: 'Not now', run: () => {} },
        { label: 'Skip this version', run: () => localStorage.setItem('msp-update-skip', rel.tag_name) },
      ]);
    } else {
      msg(`You're up to date (v${cur}).`);
      if (manual) toast(`You're up to date (v${cur})`);
    }
    return rel;
  } catch (e) {
    msg("Couldn't check (no internet?).");
    if (manual) toast("Couldn't check for updates. Are you online?", 'error');
    return null;
  }
}

// ---------------------------------------------------------------- right-click menu

function openMenu(x, y, items) {
  const m = $('#ctxmenu');
  m.innerHTML = items.map((it, i) => {
    if (it === '-') return '<hr />';
    if (it.header) return `<div class="hd">${esc(it.header)}</div>`;
    return `<button data-i="${i}" ${it.disabled ? 'disabled' : ''} class="${it.danger ? 'danger' : ''}"><span class="ck">${it.checked ? '✓' : ''}</span>${esc(it.label)}${it.key ? `<span class="kb">${esc(it.key)}</span>` : ''}</button>`;
  }).join('');
  m.classList.remove('hidden');
  const r = m.getBoundingClientRect();
  m.style.left = `${Math.min(x, window.innerWidth - r.width - 6)}px`;
  m.style.top = `${Math.min(y, window.innerHeight - r.height - 6)}px`;
  m.onclick = (e) => {
    const b = e.target.closest('button[data-i]'); if (!b) return;
    closeMenu();
    items[Number(b.dataset.i)].run();
  };
}
function closeMenu() { $('#ctxmenu').classList.add('hidden'); }

function duplicateCue(c) {
  mutate(() => {
    const copy = JSON.parse(JSON.stringify(c));
    copy.id = uid('cue'); copy.number = nextCueNumber(); copy.name = `${c.name} copy`;
    (copy.events || []).forEach((e) => { e.id = uid('ev'); });
    cues().splice(cueIndex(c.id) + 1, 0, copy);
    S.selectedCueId = copy.id; S.standbyEnd = false;
  });
}

function cueMenu(e, c) {
  const k = (id) => (keymap[id] && keymap[id][0] ? formatCombo(keymap[id][0], IS_MAC) : '');
  const i = cueIndex(c.id);
  const audioCue = c.type === 'audio';
  const playing = S.runs.has(c.id);
  const items = [
    { label: playing ? 'Restart now' : 'Fire now', run: () => fireCue(c) },
    ...(audioCue ? [{ label: 'Play from cursor', run: () => fireCue(c, S.cursor.get(c.id) || 0), disabled: !(S.cursor.get(c.id) > 0) }] : []),
    ...(playing ? [{ label: 'Stop this cue', run: () => audio.stop(S.runs.get(c.id), Number(S.show.settings.stopFade) || 0) }] : []),
    { label: 'Set as standby', run: () => { S.selectedCueId = c.id; S.standbyEnd = false; renderAll(); } },
    '-',
    { label: 'Rename', run: () => { S.selectedCueId = c.id; renderAll(); setTimeout(() => { const inp = $('#inspector .cname'); if (inp) { if (prefs.inspectorPos === 'swap') setTlView('info'); inp.focus(); inp.select(); } }, 30); } },
    { label: 'Duplicate', run: () => duplicateCue(c) },
    ...(audioCue ? [
      { label: 'Replace file…', run: async () => { const [p] = await window.msp.openAudioDialog(); if (p) { mutate(() => { c.file = p; c.duration = 0; }); ensureLoaded(c); } } },
      { label: IS_MAC ? 'Show in Finder' : 'Show in Explorer', run: () => window.msp.reveal(c.file) },
      { label: 'Send SMPTE timecode', checked: !!c.timecode?.enabled, run: () => mutate(() => { c.timecode = { ...(c.timecode || {}), enabled: !c.timecode?.enabled }; }) },
      { label: 'Clear lighting timeline', disabled: !(c.events || []).length, run: () => { if (confirm(`Remove all ${c.events.length} lighting markers from "${c.name}"?`)) mutate(() => { c.events = []; S.selectedEventId = null; }); } },
    ] : []),
    '-',
    { header: 'Then' },
    ...[['none', 'Wait for GO'], ['continue', 'Auto-continue (with next)'], ['follow', 'Auto-follow (after this)']]
      .map(([v, n]) => ({ label: n, checked: (c.follow || 'none') === v, run: () => mutate(() => { c.follow = v; }) })),
    '-',
    { header: 'Insert after' },
    { label: 'Audio cue…', run: async () => { S.selectedCueId = c.id; addAudioFiles(await window.msp.openAudioDialog()); } },
    { label: 'Light cue', run: () => { S.selectedCueId = c.id; addLightCue(); } },
    { label: 'Stop cue', run: () => { S.selectedCueId = c.id; addStopCue(); } },
    '-',
    { label: 'Move up', key: k('moveCueUp'), disabled: i <= 0, run: () => { S.selectedCueId = c.id; moveSelectedCue(-1); } },
    { label: 'Move down', key: k('moveCueDown'), disabled: i >= cues().length - 1, run: () => { S.selectedCueId = c.id; moveSelectedCue(1); } },
    { label: 'Delete', danger: true, key: k('deleteItem'), run: () => { S.selectedCueId = c.id; deleteSelectedCue(); } },
  ];
  openMenu(e.clientX, e.clientY, items);
}

function emptyListMenu(e) {
  openMenu(e.clientX, e.clientY, [
    { label: 'Add audio cue…', run: async () => addAudioFiles(await window.msp.openAudioDialog()) },
    { label: 'Add light cue', run: addLightCue },
    { label: 'Add stop cue', run: addStopCue },
  ]);
}

// ---------------------------------------------------------------- cue info placement (per computer)

let tlView = 'wave';
function applyInspectorPos() {
  let pos = ['under', 'swap', 'side'].includes(prefs.inspectorPos) ? prefs.inspectorPos : 'under';
  const chosen = pos;
  // With the timeline hidden, cue info runs full width along the bottom (as it does under the
  // waveform) so it doesn't vanish with it. "Beside the cue list" stays where it is.
  if (panelHidden('timeline-panel') && pos !== 'side') pos = 'bottom';
  const insp = $('#inspector');
  $(`#insp-slot-${pos}`).appendChild(insp);
  document.body.classList.remove('insp-under', 'insp-swap', 'insp-side', 'insp-bottom');
  document.body.classList.add(`insp-${pos}`);
  $('#insp-pos').value = chosen;
  if ($('#pref-inspectorPos')) $('#pref-inspectorPos').value = chosen;
  $('#tl-view').classList.toggle('hidden', pos !== 'swap');
  setTlView(pos === 'swap' ? tlView : 'wave');
}
function setTlView(v) {
  tlView = v;
  $('#timeline-panel').classList.toggle('view-info', v === 'info');
  $$('#tl-view button').forEach((b) => b.classList.toggle('on', b.dataset.view === v));
  if (v === 'wave') requestAnimationFrame(() => timeline && timeline.draw());
}
// ---------------------------------------------------------------- show / hide panels (per page, remembered on this computer)
const PANELS = {
  show: [['cuelist-panel', 'Cue list'], ['inspector', 'Cue info'], ['mini-stage-panel', 'Stage view'], ['timeline-panel', 'Lighting timeline']],
  live: [['live-panel', 'Buttons'], ['live-stage-panel', 'Stage view'], ['live-side', 'Side panel']],
  scenes: [['scene-list-panel', 'List'], ['scene-editor', 'Editor'], ['fx-stage-panel', 'Stage preview'], ['fx-sandbox-panel', 'Sandbox']],
  stage: [['stage-toolbar', 'Toolbar'], ['stage-panel', 'Stage view'], ['stage-props', 'Properties']],
};
const panelHidden = (id) => (id === 'mini-stage-panel' ? prefs.showStage === false : (prefs.hiddenPanels || []).includes(id));
function setPanelHidden(id, hidden) {
  if (id === 'mini-stage-panel') prefs.showStage = !hidden;
  else prefs.hiddenPanels = [...new Set([...(prefs.hiddenPanels || []).filter((x) => x !== id), ...(hidden ? [id] : [])])];
  savePrefs();
  applyPanels();
}
function applyPanels() {
  if ($('#inspector') && typeof applyInspectorPos === 'function' && !applyPanels.busy) { applyPanels.busy = true; try { applyInspectorPos(); } finally { applyPanels.busy = false; } }
  for (const list of Object.values(PANELS)) for (const [id] of list) { const el = document.getElementById(id); if (el) el.classList.toggle('panel-off', panelHidden(id)); }
  // a column with nothing left in it goes too, so the rest can use the room
  for (const id of ['right-col', 'show-top', 'live-right', 'fx-right']) {
    const el = document.getElementById(id); if (!el) continue;
    const kids = [...el.querySelectorAll('.panel')];
    el.classList.toggle('panel-off', kids.length > 0 && kids.every((k) => k.closest('.panel-off')  && k.closest('.panel-off') !== el));
  }
  document.body.classList.toggle('no-stage', prefs.showStage === false);
  if ($('#show-stage-toggle')) $('#show-stage-toggle').checked = prefs.showStage !== false;
  if ($('#pref-showStage')) $('#pref-showStage').checked = prefs.showStage !== false;
  if (!$('#panels-menu').classList.contains('hidden')) renderPanelsMenu();
  window.dispatchEvent(new Event('resize'));
}
const currentTab = () => ($('#tabs button.active[data-tab]') || {}).dataset?.tab || 'show';
function renderPanelsMenu() {
  const list = PANELS[currentTab()];
  $('#panels-menu').innerHTML = list
    ? `<div class="pm-title">Panels on this page</div>${list.map(([id, name]) => `<label><input type="checkbox" data-panel="${id}" ${panelHidden(id) ? '' : 'checked'}/> ${esc(name)}</label>`).join('')}
       <button class="link" data-act="all">Show all</button>`
    : '<div class="muted small">This page has just one panel.</div>';
}
function wirePanels() {
  const menu = $('#panels-menu');
  $('#panels-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    const open = menu.classList.toggle('hidden') === false;
    if (open) { renderPanelsMenu(); const r = $('#panels-btn').getBoundingClientRect(); menu.style.top = `${r.bottom + 4}px`; menu.style.right = `${Math.max(8, window.innerWidth - r.right)}px`; }
  });
  menu.addEventListener('click', (e) => e.stopPropagation());
  menu.addEventListener('change', (e) => { const id = e.target.dataset.panel; if (id) setPanelHidden(id, !e.target.checked); });
  menu.addEventListener('click', (e) => {
    if (e.target.dataset.act !== 'all') return;
    for (const [id] of PANELS[currentTab()] || []) if (panelHidden(id)) { if (id === 'mini-stage-panel') prefs.showStage = true; else prefs.hiddenPanels = (prefs.hiddenPanels || []).filter((x) => x !== id); }
    savePrefs(); applyPanels();
  });
  document.addEventListener('click', () => menu.classList.add('hidden'));
  $$('#tabs button[data-tab]').forEach((b) => b.addEventListener('click', () => menu.classList.add('hidden')));
  applyPanels();
}

function applyShowStage() {
  applyPanels();
  document.body.classList.toggle('no-stage', prefs.showStage === false);
  $('#show-stage-toggle').checked = prefs.showStage !== false;
  if ($('#pref-showStage')) $('#pref-showStage').checked = prefs.showStage !== false;
}
function setInspectorPos(pos) { prefs.inspectorPos = pos; savePrefs(); applyInspectorPos(); }

// ---------------------------------------------------------------- appearance (per computer, not per show)

function uiTheme() { return localStorage.getItem('msp-theme') || 'system'; }
function setUiTheme(v) {
  localStorage.setItem('msp-theme', v);
  if (v === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = v;
}

// ---------------------------------------------------------------- report a bug

function bugDmxText() {
  const o = S.show.settings.output, st = S.dmxStatus;
  if (!o.type || o.type === 'none') return 'off';
  return `${outName(st)}${st && st.connected ? ' (connected)' : ` (not connected${st && st.error ? `: ${st.error}` : ''})`}`;
}
const bugOpts = () => ({ what: $('#bug-what').value, contact: $('#bug-contact').value, includeLog: $('#bug-log').checked, dmx: bugDmxText() });
async function refreshBugPreview() {
  const r = await window.msp.bugPreview(bugOpts());
  $('#bug-preview').textContent = r.text;
  $('#bug-send').classList.toggle('hidden', !r.canSend);
  if (!r.canSend && !$('#bug-msg').textContent) $('#bug-msg').textContent = "Sending isn't set up in this version yet. Use Copy report and send it to MSP another way.";
  return r.text;
}
function openBugReport() {
  if (!$('#help').classList.contains('hidden')) closeHelp();
  $('#bug-msg').textContent = '';
  $('#bug-send').disabled = false;
  $('#bug-dlg').classList.remove('hidden');
  refreshBugPreview();
  setTimeout(() => $('#bug-what').focus(), 30);
}
function closeBugReport() { $('#bug-dlg').classList.add('hidden'); }
function wireBugReport() {
  let t = null;
  const later = () => { clearTimeout(t); t = setTimeout(refreshBugPreview, 250); };
  $('#bug-what').addEventListener('input', later);
  $('#bug-contact').addEventListener('input', later);
  $('#bug-log').addEventListener('change', refreshBugPreview);
  $('#bug-close').addEventListener('click', closeBugReport);
  $('#bug-dlg').addEventListener('click', (e) => { if (e.target.id === 'bug-dlg') closeBugReport(); });
  $('#bug-reveal').addEventListener('click', () => window.msp.revealLog());
  $('#bug-copy').addEventListener('click', async () => { await window.msp.bugCopy(await refreshBugPreview()); $('#bug-msg').textContent = 'Copied.'; });
  $('#bug-send').addEventListener('click', async () => {
    if (!$('#bug-what').value.trim()) { $('#bug-msg').textContent = 'Please say what happened first.'; $('#bug-what').focus(); return; }
    const btn = $('#bug-send');
    btn.disabled = true; $('#bug-msg').textContent = 'Sending…';
    const r = await window.msp.bugSend(bugOpts());
    if (r && r.ok) {
      $('#bug-msg').textContent = '';
      closeBugReport();
      $('#bug-what').value = '';
      toast('Bug report sent. Thank you!');
    } else {
      btn.disabled = false;
      $('#bug-msg').textContent = `Not sent: ${(r && r.error) || 'something went wrong'}. You can try again, or use Copy report.`;
    }
  });
  // Errors in the window go to the log too (a few per minute at most).
  let n = 0, since = Date.now();
  const note = (msg) => { if (Date.now() - since > 60000) { n = 0; since = Date.now(); } if (++n <= 20) window.msp.log('error', 'script', msg); };
  window.addEventListener('error', (e) => note(`${e.message} at ${(e.filename || '').split('/').pop()}:${e.lineno}`));
  window.addEventListener('unhandledrejection', (e) => note(`unhandled: ${(e.reason && (e.reason.stack || e.reason.message)) || e.reason}`));
}

// ---------------------------------------------------------------- boot

async function boot() {
  setUiTheme(uiTheme());
  audio = new AudioEngine();
  wireEvents();
  wireStage();
  startWallClock();
  wireLive();
  if (window.msp.onUpdateProgress) window.msp.onUpdateProgress(onUpdateProgress);
  wireKnobs();
  wirePanels();
  wireDmxMenu();
  wireBugReport();
  let restored = false;
  try {
    const saved = JSON.parse(localStorage.getItem('msp-autosave') || 'null');
    const usable = saved && saved.show && saved.show.format === 'msp-show';
    if (usable && saved.dirty) {
      // Unsaved changes from last time (crash, power cut, force quit): recover them.
      loadShowData(saved.show, saved.filePath);
      S.dirty = true; updateTitle();
      showRecovery(saved);
      restored = true;
    } else if (saved && saved.filePath && (await window.msp.fileExists(saved.filePath))) {
      const data = await window.msp.readShow(saved.filePath);
      if (data && data.format === 'msp-show') { loadShowData(data, saved.filePath); restored = true; }
    }
    if (!restored && usable) { loadShowData(saved.show, saved.filePath); restored = true; }
  } catch (e) { console.warn(e); }
  if (!restored) loadShowData(newShow(), null);
  lastBackupJson = JSON.stringify(S.show);
  setInterval(() => { if (S.dirty) backupNow('timer'); }, 60 * 1000 * 0.25); // checks often, writes per the chosen interval
  if (prefs.checkUpdates !== false) setTimeout(() => checkForUpdates(false), 4000);
  setInterval(lightingTick, 1000 / 60);
  startMidi();
  startChase();
  setInterval(() => { if ($('#tab-settings').classList.contains('active')) refreshChaseStatus(); }, 250);
  setInterval(async () => { if (S.show.settings.output.type !== 'none') { S.dmxStatus = await window.msp.dmxStatus(); updateOutStatus(); } }, 2000);
  requestAnimationFrame(uiLoop);
  setTimeout(() => { const sp = $('#splash'); sp.classList.add('hide'); setTimeout(() => sp.remove(), 600); }, prefs.splash ? 1400 : 0);
  if (!prefs.seenHelp) setTimeout(() => { openHelp(); prefs.seenHelp = true; savePrefs(); }, prefs.splash ? 1600 : 200);
  // Browsers start AudioContext suspended until a user gesture.
  const resume = () => { if (audio.ctx.state !== 'running') audio.ctx.resume(); };
  window.addEventListener('mousedown', resume);
  window.addEventListener('keydown', resume);
}

boot();

// Debug/test hook (used by the automated end-to-end test).
// Test hook: feed generated LTC (startSec..startSec+durSec) through the real reader, as if it came in on the input.
function feedLtc(startSec, durSec) {
  const rate = S.show.settings.audio.ltcRate;
  if (!chase.reader) chase.reader = new LtcReader(onChaseFrame);
  chase.reader.push(renderLtc({ startFrames: Math.round(startSec * rateInfo(rate).real), durationSec: durSec, sampleRate: 48000, rate }));
}
window.__msp = { S, openBugReport, installUpdate, stopCue, stopOneCue, backToShow, importFixtureText, renderPatch, StageView, get stageDual() { return stageDual; }, get fxDual() { return fxDual; }, get liveDual() { return liveDual; }, aimScene, aimLive, scenePanTilt, renderStageProps, renderSceneEditor, handleMidi, chase, chaseTime, feedLtc, midiMap, get prefs() { return prefs; }, panic, setHouse, backupNow, checkForUpdates, isNewer, enterSandbox, leaveSandbox, go, fireCue, addAudioFiles, addEventAt, stopAll, connectOutput, renderAll, mutate, pressLive, unpressLive, releaseAllLive, renderLive, get audio() { return audio; }, get timeline() { return timeline; } };
