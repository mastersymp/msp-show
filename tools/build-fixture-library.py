#!/usr/bin/env python3
"""Build renderer/fixtures/library.json from a checkout of the Open Fixture Library
(https://github.com/OpenLightingProject/open-fixture-library, MIT licence).

    python3 tools/build-fixture-library.py /path/to/open-fixture-library

Each mode becomes a list of channel names. Channels are renamed to the names MSP
StageQ understands (Dimmer, Red, Green, Blue, White, Amber, UV, Pan, Tilt, Strobe,
Shutter...) from what the channel does, so colour pickers, effects, blackout and
the grand master work on library fixtures. A shutter that is closed at 0 gets an
"open" default so the fixture isn't dark when no look sets it.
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
            for m in d.get('modes', []):
                names, defaults, ok = [], {}, True
                for ref in m.get('channels', []):
                    if ref is None: names.append('(unused)'); continue
                    if not isinstance(ref, str): ok = False; break  # matrix inserts: skip mode
                    if ref in avail:
                        n, dv = role(ref, avail[ref])
                        if dv: defaults[len(names)] = dv
                        names.append(n)
                    elif ref in alias:
                        parent, suf = alias[ref]
                        pn = role(parent, avail[parent])[0] if parent in avail else parent
                        names.append(f'{pn}{suf}' if suf else pn)
                    else:
                        names.append(ref)
                if not ok or not names: continue
                # make repeated role names unique except colour/dimmer (pixel bars repeat those on purpose)
                modes.append({'n': m.get('name', ''), 's': m.get('shortName', ''), 'c': names, **({'d': defaults} if defaults else {})})
            if not modes: skipped += 1; continue
            out.append({'m': mname, 'n': d['name'], 'k': f'{mkey}/{fn[:-5]}', 'cat': d.get('categories', []), 'modes': modes})
    return out, skipped

if __name__ == '__main__':
    ofl = sys.argv[1]
    lib, skipped = build(ofl)
    dest = os.path.join(os.path.dirname(__file__), '..', 'renderer', 'fixtures', 'library.json')
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    json.dump({'source': 'Open Fixture Library (MIT), https://open-fixture-library.org', 'count': len(lib), 'fixtures': lib}, open(dest, 'w'), separators=(',', ':'))
    print(f'{len(lib)} fixtures, {sum(len(f["modes"]) for f in lib)} modes, {skipped} skipped -> {dest} ({os.path.getsize(dest) // 1024} KB)')
