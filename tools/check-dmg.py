#!/usr/bin/env python3
"""Check .dmg files are whole before they're published: the UDIF trailer is there,
its sizes match the file, and the partition map (an XML plist) reads. A broken map
is what makes macOS say "The disk image couldn't be opened (error 3840)"."""
import plistlib, struct, sys

bad = 0
for path in sys.argv[1:]:
    with open(path, 'rb') as f:
        data = f.read()
    trailer = data[-512:]
    problem = None
    if trailer[:4] != b'koly':
        problem = 'no UDIF trailer'
    else:
        df_off, df_len = struct.unpack('>QQ', trailer[24:40])
        xml_off, xml_len = struct.unpack('>QQ', trailer[216:232])
        if xml_off + xml_len > len(data) - 512 or df_off + df_len > len(data):
            problem = 'sizes in the trailer do not match the file'
        else:
            try:
                p = plistlib.loads(data[xml_off:xml_off + xml_len])
                if not p.get('resource-fork', {}).get('blkx'):
                    problem = 'partition map is empty'
            except Exception as e:  # noqa: BLE001
                problem = f'partition map does not read ({e.__class__.__name__})'
    print(f"{'BROKEN' if problem else 'ok    '} {path} ({len(data)} bytes){': ' + problem if problem else ''}")
    bad += bool(problem)
sys.exit(1 if bad else 0)
