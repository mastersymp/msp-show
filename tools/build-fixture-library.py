#!/usr/bin/env python3
"""Build renderer/fixtures/library.json from a checkout of the Open Fixture Library
(https://github.com/OpenLightingProject/open-fixture-library, MIT licence).

    python3 tools/build-fixture-library.py /path/to/open-fixture-library

Each mode becomes a list of channel names. Channels are renamed to the names MSP
StageQ understands (Dimmer, Red, Green, Blue, White, Amber, UV, Pan, Tilt, Strobe,
Shutter...) from what the channel does, so colour pickers, effects, blackout and
the grand master work on library fixtures. A shutter that is closed at 0 gets an
"open" default so the fixture isn't dark when no look sets it. Channels whose
DMX range does different things (0-10 off, 11-255 strobe...) carry those ranges
with a short label each, for the look editor. Moving heads carry their pan / tilt
range in degrees ('pt') and fixtures their beam angle ('ba') for the stage views.
"""
import json, os, sys, re

COLOR_NAMES = {
    'Red': 'Red', 'Green': 'Green', 'Blue': 'Blue', 'White': 'White', 'Amber': 'Amber', 'UV': 'UV',
    'Warm White': 'Warm White', 'Cold White': 'Cool White', 'Cyan': 'Cyan', 'Magenta': 'Magenta',
    'Yellow': 'Yellow', 'Lime': 'Lime', 'Indigo': 'Indigo',
}

def caps(ch):
    if 'capability' in ch: return [ch['capability']]
    return ch.get('capabilities', [])

def dmx_value(v, res=255):
    if isinstance(v, (int, float)): return int(v)
    if isinstance(v, str) and v.endswith('%'):
        try: return round(float(v[:-1]) / 100 * res)
        except ValueError: return None
    return None

def role(key, ch):
    cs = caps(ch)
    if not cs: return key, None
    c0 = cs[0]
    t = c0.get('type')
    if all(c.get('type') == 'Intensity' for c in cs): return 'Dimmer', None
    if t == 'ColorIntensity' and c0.get('color') in COLOR_NAMES: return COLOR_NAMES[c0['color']], None
    if t == 'Pan' and all(c.get('type') == 'Pan' for c in cs): return 'Pan', None
    if t == 'Tilt' and all(c.get('type') == 'Tilt' for c in cs): return 'Tilt', None
    if any(c.get('type') == 'ShutterStrobe' for c in cs):
        at0 = next((c for c in cs if c.get('dmxRange', [0, 255])[0] == 0), c0)
        if at0.get('type') == 'ShutterStrobe' and at0.get('shutterEffect') == 'Closed':
            op = next((c for c in cs if c.get('type') == 'ShutterStrobe' and c.get('shutterEffect') == 'Open'), None)
            return 'Shutter', (op['dmxRange'][0] if op and 'dmxRange' in op else 255)
        return 'Strobe', None
    return key, None

def camel(t):
    return re.sub(r'(?<=[a-z])(?=[A-Z])', ' ', t or '')

def speed_text(c):
    a, b = c.get('speedStart'), c.get('speedEnd')
    if a and b and a != b: return f' {a}→{b}'
    if c.get('speed'): return f" {c['speed']}"
    return ''

# One short label for what a DMX range does.
def cap_label(c):
    t = c.get('type', '')
    com = (c.get('comment') or '').strip()
    if t == 'NoFunction': return com or 'No function'
    if t == 'ShutterStrobe':
        eff = c.get('shutterEffect', '')
        base = {'Open': 'Open', 'Closed': 'Closed (off)', 'Strobe': 'Strobe', 'Pulse': 'Pulse', 'RampUp': 'Ramp up',
                'RampDown': 'Ramp down', 'RampUpDown': 'Ramp up/down', 'Lightning': 'Lightning', 'Spikes': 'Spikes'}.get(eff, camel(eff) or 'Shutter')
        if c.get('randomTiming'): base = 'Random ' + base.lower()
        lab = base + speed_text(c)
        return f'{lab} ({com})' if com and com.lower() not in lab.lower() else lab
    if t == 'ColorPreset':
        if com: return com
        cols = c.get('colors') or c.get('colorsStart')
        return 'Colour preset' if not cols else 'Colour ' + '/'.join(cols)
    if t == 'WheelSlot': return com or (f"Slot {c.get('slotNumber')}" if c.get('slotNumber') is not None else 'Wheel slot')
    if t == 'WheelRotation' or t == 'WheelShake' or t == 'WheelSlotRotation': return (com or camel(t)) + speed_text(c)
    if t == 'Effect':
        n = c.get('effectName') or camel(c.get('effectPreset', '')) or 'Effect'
        if c.get('soundControlled'): n += ' (sound)'
        return (f'{n}: {com}' if com and com.lower() not in n.lower() else n) + speed_text(c)
    if t in ('Speed', 'EffectSpeed'): return (com or ('Effect speed' if t == 'EffectSpeed' else 'Speed')) + speed_text(c)
    if t == 'Intensity': return com or 'Dimmer'
    if t == 'ColorIntensity': return com or f"{c.get('color', 'Colour')} level"
    if t == 'Maintenance': return com or 'Maintenance'
    if t == 'Generic': return com or 'Function'
    lab = camel(t)
    return f'{lab}: {com}' if com else lab

def ranges_of(ch):
    cs = caps(ch)
    if len(cs) < 2: return None
    out = []
    for c in cs:
        r = c.get('dmxRange')
        if not r: return None
        lo, hi = dmx_value(r[0]), dmx_value(r[1])
        if lo is None or hi is None: return None
        out.append([lo, hi, cap_label(c)[:48]])
    return out

def deg(v):
    if isinstance(v, (int, float)): return float(v)
    if isinstance(v, str) and v.endswith('deg'):
        try: return float(v[:-3])
        except ValueError: return None
    return None

# Pan / tilt range in degrees (from the Pan / Tilt capabilities) and beam angle (from the lens).
def motion(d):
    out = {}
    for k, ch in d.get('availableChannels', {}).items():
        for c in caps(ch):
            t = c.get('type')
            if t in ('Pan', 'Tilt') and t not in out:
                a, b = deg(c.get('angleStart')), deg(c.get('angleEnd'))
                if a is not None and b is not None and abs(b - a) >= 20: out[t] = round(abs(b - a))
    lens = (d.get('physical') or {}).get('lens') or {}
    mm = lens.get('degreesMinMax')
    extra = {}
    if 'Pan' in out or 'Tilt' in out: extra['pt'] = [out.get('Pan', 540), out.get('Tilt', 270)]
    if mm and len(mm) == 2 and mm[1]: extra['ba'] = round((mm[0] + mm[1]) / 2, 1)
    return extra

def build(ofl):
    mans = json.load(open(os.path.join(ofl, 'fixtures', 'manufacturers.json')))
    out = []
    skipped = 0
    for mkey in sorted(os.listdir(os.path.join(ofl, 'fixtures'))):
        mdir = os.path.join(ofl, 'fixtures', mkey)
        if not os.path.isdir(mdir): continue
        mname = mans.get(mkey, {}).get('name', mkey)
        for fn in sorted(os.listdir(mdir)):
            if not fn.endswith('.json'): continue
            d = json.load(open(os.path.join(mdir, fn)))
            if 'redirectTo' in d: continue
            avail = d.get('availableChannels', {})
            # fine / switching aliases -> (parent channel, suffix)
            alias = {}
            for k, ch in avail.items():
                for i, a in enumerate(ch.get('fineChannelAliases', [])):
                    alias[a] = (k, ' fine' if i == 0 else f' fine {i + 1}')
                for a, sw in (ch.get('switchChannels') or {}).items():
                    alias[a] = (sw, '')
            modes = []
            rtable, rindex = [], {}  # range lists shared by this fixture's modes
            def rid(rg):
                key = json.dumps(rg)
                if key not in rindex: rindex[key] = len(rtable); rtable.append(rg)
                return rindex[key]
            for m in d.get('modes', []):
                names, defaults, ranges, ok = [], {}, {}, True
                for ref in m.get('channels', []):
                    if ref is None: names.append('(unused)'); continue
                    if not isinstance(ref, str): ok = False; break  # matrix inserts: skip mode
                    if ref in avail:
                        n, dv = role(ref, avail[ref])
                        if dv: defaults[len(names)] = dv
                        rg = ranges_of(avail[ref])
                        if rg: ranges[len(names)] = rid(rg)
                        names.append(n)
                    elif ref in alias:
                        parent, suf = alias[ref]
                        pn = role(parent, avail[parent])[0] if parent in avail else parent
                        names.append(f'{pn}{suf}' if suf else pn)
                    else:
                        names.append(ref)
                if not ok or not names: continue
                # make repeated role names unique except colour/dimmer (pixel bars repeat those on purpose)
                modes.append({'n': m.get('name', ''), 's': m.get('shortName', ''), 'c': names, **({'d': defaults} if defaults else {}), **({'r': ranges} if ranges else {})})
            if not modes: skipped += 1; continue
            out.append({'m': mname, 'n': d['name'], 'k': f'{mkey}/{fn[:-5]}', 'cat': d.get('categories', []), 'modes': modes, **({'rt': rtable} if rtable else {}), **motion(d)})
    return out, skipped

if __name__ == '__main__':
    ofl = sys.argv[1]
    lib, skipped = build(ofl)
    dest = os.path.join(os.path.dirname(__file__), '..', 'renderer', 'fixtures', 'library.json')
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    json.dump({'source': 'Open Fixture Library (MIT), https://open-fixture-library.org', 'count': len(lib), 'fixtures': lib}, open(dest, 'w'), separators=(',', ':'))
    print(f'{len(lib)} fixtures, {sum(len(f["modes"]) for f in lib)} modes, {skipped} skipped -> {dest} ({os.path.getsize(dest) // 1024} KB)')
