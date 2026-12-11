// MIDI input: turns raw MIDI bytes into simple messages, and messages into the
// "key" a mapping is stored under. MIDI Show Control (MSC) GO/STOP/RESUME are
// understood without any mapping.

const MSC_COMMANDS = { 0x01: 'go', 0x02: 'stop', 0x03: 'resume', 0x04: 'timed_go', 0x0a: 'all_off', 0x0b: 'restore', 0x0c: 'reset' };

// bytes: Uint8Array / array of one MIDI message (Web MIDI delivers one per event).
export function parseMidi(bytes) {
  const d = Array.from(bytes || []);
  if (!d.length) return null;
  const st = d[0];
  if (st === 0xf0) return parseSysex(d);
  if (st < 0x80 || st >= 0xf0) return null; // running status / realtime: ignore
  const ch = (st & 0x0f) + 1;
  switch (st & 0xf0) {
    case 0x90: return d[2] > 0 ? { type: 'note', channel: ch, number: d[1], value: d[2] } : { type: 'noteoff', channel: ch, number: d[1], value: 0 };
    case 0x80: return { type: 'noteoff', channel: ch, number: d[1], value: 0 };
    case 0xb0: return { type: 'cc', channel: ch, number: d[1], value: d[2] ?? 0 };
    case 0xc0: return { type: 'pc', channel: ch, number: d[1], value: 127 };
    default: return null;
  }
}

// F0 7F <device> 02 <format> <command> [cue] [00 list] [00 path] F7
function parseSysex(d) {
  if (d[1] !== 0x7f || d[3] !== 0x02 || d.length < 7) return null;
  const command = MSC_COMMANDS[d[5]];
  if (!command) return null;
  const end = d.indexOf(0xf7);
  const data = d.slice(6, end < 0 ? d.length : end);
  if (command === 'timed_go') data.splice(0, 5); // skip the 5-byte time field
  const fields = [];
  let cur = '';
  for (const b of data) {
    if (b === 0x00) { fields.push(cur); cur = ''; } else cur += String.fromCharCode(b);
  }
  fields.push(cur);
  return { type: 'msc', device: d[2], format: d[4], command: command === 'timed_go' ? 'go' : command, cue: fields[0] || '', list: fields[1] || '' };
}

// The key a mapping is stored under. Note off shares its note's key.
export function midiKey(m) {
  if (!m) return null;
  if (m.type === 'note' || m.type === 'noteoff') return `note:${m.channel}:${m.number}`;
  if (m.type === 'cc') return `cc:${m.channel}:${m.number}`;
  if (m.type === 'pc') return `pc:${m.channel}:${m.number}`;
  return null;
}

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export function describeMidiKey(key) {
  const [t, ch, n] = String(key || '').split(':');
  const num = Number(n);
  if (t === 'note') return `Note ${NOTE_NAMES[num % 12]}${Math.floor(num / 12) - 1} (${num}), ch ${ch}`;
  if (t === 'cc') return `CC ${num}, ch ${ch}`;
  if (t === 'pc') return `Program ${num + 1}, ch ${ch}`;
  return key || '';
}

// MSC device ID matching: 0x7F is "all call".
export function mscForUs(m, deviceId) {
  return m.device === 0x7f || deviceId === 0x7f || m.device === deviceId;
}
