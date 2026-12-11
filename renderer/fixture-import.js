// Import fixture definitions from files into the same shape as the bundled library:
//   { m: manufacturer, n: name, k: key, cat: [...], modes: [{ n, s, c: [channel names], d?: defaults, r?: {ch: rangeId} }], rt?: [ranges] }
// Supported: Open Fixture Library JSON (fixture.json) and QLC+ fixture definitions (.qxf).
// Channel roles are normalised to the names StageQ understands (Dimmer, Red, Pan, Strobe...),
// matching tools/build-fixture-library.py.

const COLOR_NAMES = {
  Red: 'Red', Green: 'Green', Blue: 'Blue', White: 'White', Amber: 'Amber', UV: 'UV',
  'Warm White': 'Warm White', 'Cold White': 'Cool White', Cyan: 'Cyan', Magenta: 'Magenta',
  Yellow: 'Yellow', Lime: 'Lime', Indigo: 'Indigo',
};
const camel = (t) => String(t || '').replace(/([a-z])([A-Z])/g, '$1 $2');
const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// Keeps each fixture's range lists in a shared table (modes point into it).
function rangeTable() {
  const rt = [], index = new Map();
  return { rt, id(rg) { const k = JSON.stringify(rg); if (!index.has(k)) { index.set(k, rt.length); rt.push(rg); } return index.get(k); } };
}

// ---------------------------------------------------------------- Open Fixture Library

const ofCaps = (ch) => (ch.capability ? [ch.capability] : ch.capabilities || []);
function dmxValue(v) {
  if (typeof v === 'number') return Math.round(v);
  if (typeof v === 'string' && v.endsWith('%')) { const n = parseFloat(v); return Number.isFinite(n) ? Math.round((n / 100) * 255) : null; }
  return null;
}
function speedText(c) {
  if (c.speedStart && c.speedEnd && c.speedStart !== c.speedEnd) return ` ${c.speedStart}→${c.speedEnd}`;
  return c.speed ? ` ${c.speed}` : '';
}
function ofLabel(c) {
  const t = c.type || '', com = String(c.comment || '').trim();
  if (t === 'NoFunction') return com || 'No function';
  if (t === 'ShutterStrobe') {
    const eff = c.shutterEffect || '';
    let base = { Open: 'Open', Closed: 'Closed (off)', Strobe: 'Strobe', Pulse: 'Pulse', RampUp: 'Ramp up', RampDown: 'Ramp down', RampUpDown: 'Ramp up/down', Lightning: 'Lightning', Spikes: 'Spikes' }[eff] || camel(eff) || 'Shutter';
    if (c.randomTiming) base = `Random ${base.toLowerCase()}`;
    const lab = base + speedText(c);
    return com && !lab.toLowerCase().includes(com.toLowerCase()) ? `${lab} (${com})` : lab;
  }
  if (t === 'ColorPreset') { if (com) return com; const cols = c.colors || c.colorsStart; return cols ? `Colour ${cols.join('/')}` : 'Colour preset'; }
  if (t === 'WheelSlot') return com || (c.slotNumber != null ? `Slot ${c.slotNumber}` : 'Wheel slot');
  if (t === 'Effect') {
    let n = c.effectName || camel(c.effectPreset) || 'Effect';
    if (c.soundControlled) n += ' (sound)';
    return (com && !n.toLowerCase().includes(com.toLowerCase()) ? `${n}: ${com}` : n) + speedText(c);
  }
  if (t === 'Speed' || t === 'EffectSpeed') return (com || (t === 'EffectSpeed' ? 'Effect speed' : 'Speed')) + speedText(c);
  if (t === 'Intensity') return com || 'Dimmer';
  if (t === 'ColorIntensity') return com || `${c.color || 'Colour'} level`;
  if (t === 'Maintenance') return com || 'Maintenance';
  if (t === 'Generic') return com || 'Function';
  return com ? `${camel(t)}: ${com}` : camel(t);
}
function ofRole(key, ch) {
  const cs = ofCaps(ch);
  if (!cs.length) return [key, null];
  const c0 = cs[0];
  if (cs.every((c) => c.type === 'Intensity')) return ['Dimmer', null];
  if (c0.type === 'ColorIntensity' && COLOR_NAMES[c0.color]) return [COLOR_NAMES[c0.color], null];
  if (c0.type === 'Pan' && cs.every((c) => c.type === 'Pan')) return ['Pan', null];
  if (c0.type === 'Tilt' && cs.every((c) => c.type === 'Tilt')) return ['Tilt', null];
  if (cs.some((c) => c.type === 'ShutterStrobe')) {
    const at0 = cs.find((c) => (c.dmxRange || [0])[0] === 0) || c0;
    if (at0.type === 'ShutterStrobe' && at0.shutterEffect === 'Closed') {
      const op = cs.find((c) => c.type === 'ShutterStrobe' && c.shutterEffect === 'Open');
      return ['Shutter', op && op.dmxRange ? op.dmxRange[0] : 255];
    }
    return ['Strobe', null];
  }
  return [key, null];
}
function ofRanges(ch) {
  const cs = ofCaps(ch);
  if (cs.length < 2) return null;
  const out = [];
  for (const c of cs) {
    if (!c.dmxRange) return null;
    const a = dmxValue(c.dmxRange[0]), b = dmxValue(c.dmxRange[1]);
    if (a == null || b == null) return null;
    out.push([a, b, ofLabel(c).slice(0, 48)]);
  }
  return out;
}

export function importOfl(json, manufacturerName) {
  const d = typeof json === 'string' ? JSON.parse(json) : json;
  if (!d || !Array.isArray(d.modes) || !d.availableChannels) throw new Error('Not an Open Fixture Library fixture file');
  const avail = d.availableChannels;
  const alias = {};
  for (const [k, ch] of Object.entries(avail)) {
    (ch.fineChannelAliases || []).forEach((a, i) => { alias[a] = [k, i === 0 ? ' fine' : ` fine ${i + 1}`]; });
    for (const [a, sw] of Object.entries(ch.switchChannels || {})) alias[a] = [sw, ''];
  }
  const table = rangeTable();
  const modes = [];
  for (const m of d.modes) {
    const names = [], defaults = {}, ranges = {};
    let ok = true;
    for (const ref of m.channels || []) {
      if (ref == null) { names.push('(unused)'); continue; }
      if (typeof ref !== 'string') { ok = false; break; } // pixel matrix inserts: not supported yet
      if (avail[ref]) {
        const [n, dv] = ofRole(ref, avail[ref]);
        if (dv) defaults[names.length] = dv;
        const rg = ofRanges(avail[ref]);
        if (rg) ranges[names.length] = table.id(rg);
        names.push(n);
      } else if (alias[ref]) {
        const [parent, suf] = alias[ref];
        const pn = avail[parent] ? ofRole(parent, avail[parent])[0] : parent;
        names.push(suf ? `${pn}${suf}` : pn);
      } else names.push(ref);
    }
    if (!ok || !names.length) continue;
    modes.push({ n: m.name || '', s: m.shortName || '', c: names, ...(Object.keys(defaults).length ? { d: defaults } : {}), ...(Object.keys(ranges).length ? { r: ranges } : {}) });
  }
  if (!modes.length) throw new Error('This fixture has no modes StageQ can use (pixel-matrix modes are not supported yet)');
  const man = manufacturerName || d.manufacturer || (d.meta && d.meta.manufacturer) || 'Imported';
  // pan / tilt range in degrees and beam angle, for the stage views
  const deg = (v) => (typeof v === 'number' ? v : typeof v === 'string' && v.endsWith('deg') ? Number(v.slice(0, -3)) : NaN);
  const range = {};
  for (const ch of Object.values(avail)) {
    for (const c of ch.capability ? [ch.capability] : ch.capabilities || []) {
      if ((c.type === 'Pan' || c.type === 'Tilt') && !range[c.type]) { const r = Math.abs(deg(c.angleEnd) - deg(c.angleStart)); if (r >= 20) range[c.type] = Math.round(r); }
    }
  }
  const lens = d.physical && d.physical.lens && d.physical.lens.degreesMinMax;
  const motion = { ...(range.Pan || range.Tilt ? { pt: [range.Pan || 540, range.Tilt || 270] } : {}), ...(lens && lens[1] ? { ba: (lens[0] + lens[1]) / 2 } : {}) };
  return { m: man, n: d.name || 'Fixture', k: `user/${slug(man)}/${slug(d.name)}`, cat: [...(d.categories || []), 'Imported'], modes, ...(table.rt.length ? { rt: table.rt } : {}), ...motion };
}

// ---------------------------------------------------------------- QLC+ (.qxf)

const QLC_PRESET_ROLE = {
  IntensityMasterDimmer: 'Dimmer', IntensityDimmer: 'Dimmer', IntensityRed: 'Red', IntensityGreen: 'Green', IntensityBlue: 'Blue',
  IntensityWhite: 'White', IntensityAmber: 'Amber', IntensityUV: 'UV', IntensityCyan: 'Cyan', IntensityMagenta: 'Magenta',
  IntensityYellow: 'Yellow', IntensityLime: 'Lime', IntensityIndigo: 'Indigo', IntensityWarmWhite: 'Warm White', IntensityColdWhite: 'Cool White',
  PositionPan: 'Pan', PositionTilt: 'Tilt', PositionPanFine: 'Pan fine', PositionTiltFine: 'Tilt fine',
  IntensityRedFine: 'Red fine', IntensityGreenFine: 'Green fine', IntensityBlueFine: 'Blue fine', IntensityDimmerFine: 'Dimmer fine', IntensityMasterDimmerFine: 'Dimmer fine',
  ShutterStrobeSlowFast: 'Strobe', ShutterStrobeFastSlow: 'Strobe',
};
const kids = (el, tag) => Array.from(el.childNodes).filter((c) => c.nodeType === 1 && (c.localName || c.nodeName) === tag);
const kid = (el, tag) => kids(el, tag)[0];

function qlcRole(ch) {
  const preset = ch.getAttribute('Preset');
  if (preset && QLC_PRESET_ROLE[preset]) return QLC_PRESET_ROLE[preset];
  const group = kid(ch, 'Group');
  const g = group ? group.textContent.trim() : '';
  const colour = kid(ch, 'Colour');
  if (g === 'Intensity' && colour && COLOR_NAMES[colour.textContent.trim()]) return COLOR_NAMES[colour.textContent.trim()];
  if (g === 'Intensity') return /dimmer|master|intensity/i.test(ch.getAttribute('Name')) ? 'Dimmer' : ch.getAttribute('Name');
  if (g === 'Pan') return 'Pan';
  if (g === 'Tilt') return 'Tilt';
  if (g === 'Shutter' && /strobe/i.test(ch.getAttribute('Name'))) return 'Strobe';
  return ch.getAttribute('Name');
}

export function importQxf(xmlText, parser = typeof DOMParser !== 'undefined' ? new DOMParser() : null) {
  if (!parser) throw new Error('No XML parser available');
  const doc = parser.parseFromString(xmlText, 'application/xml');
  const root = doc.documentElement;
  if (!root || (root.localName || root.nodeName) !== 'FixtureDefinition' || doc.getElementsByTagName('parsererror').length) throw new Error('Not a QLC+ fixture definition (.qxf)');
  const man = (kid(root, 'Manufacturer')?.textContent || 'Imported').trim();
  const model = (kid(root, 'Model')?.textContent || 'Fixture').trim();
  const type = (kid(root, 'Type')?.textContent || '').trim();
  const channels = new Map();
  for (const ch of kids(root, 'Channel')) {
    const capsEls = kids(ch, 'Capability');
    const rg = capsEls.length >= 2 ? capsEls.map((c) => [Number(c.getAttribute('Min')), Number(c.getAttribute('Max')), (c.textContent || camel(c.getAttribute('Preset')) || '').trim().slice(0, 48)]) : null;
    channels.set(ch.getAttribute('Name'), { role: qlcRole(ch), ranges: rg && rg.every(([a, b]) => Number.isFinite(a) && Number.isFinite(b)) ? rg : null });
  }
  const table = rangeTable();
  const modes = kids(root, 'Mode').map((m) => {
    const list = kids(m, 'Channel').sort((a, b) => Number(a.getAttribute('Number')) - Number(b.getAttribute('Number')));
    const names = [], ranges = {};
    for (const c of list) {
      const info = channels.get(c.textContent.trim()) || { role: c.textContent.trim(), ranges: null };
      if (info.ranges) ranges[names.length] = table.id(info.ranges);
      names.push(info.role);
    }
    return { n: m.getAttribute('Name') || '', s: '', c: names, ...(Object.keys(ranges).length ? { r: ranges } : {}) };
  }).filter((m) => m.c.length);
  if (!modes.length) throw new Error('This file has no modes');
  const phys = kid(root, 'Physical');
  const focus = phys && kid(phys, 'Focus');
  const lens = phys && kid(phys, 'Lens');
  const pm = focus ? Number(focus.getAttribute('PanMax')) : 0, tm = focus ? Number(focus.getAttribute('TiltMax')) : 0;
  const lmin = lens ? Number(lens.getAttribute('DegreesMin')) : 0, lmax = lens ? Number(lens.getAttribute('DegreesMax')) : 0;
  const motion = { ...(pm > 0 || tm > 0 ? { pt: [pm > 0 ? pm : 540, tm > 0 ? tm : 270] } : {}), ...(lmax > 0 ? { ba: ((lmin || lmax) + lmax) / 2 } : {}) };
  return { m: man, n: model, k: `user/${slug(man)}/${slug(model)}`, cat: [type || 'Other', 'Imported'], modes, ...(table.rt.length ? { rt: table.rt } : {}), ...motion };
}

// Pick the right importer from the file name / contents.
export function importFixtureFile(name, text, parser) {
  if (/\.qxf$/i.test(name) || /^\s*<\?xml|<FixtureDefinition/.test(text)) return importQxf(text, parser);
  return importOfl(text);
}
