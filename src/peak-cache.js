// Waveform cache on disk: the min/max peaks of each audio file, so a show with long recordings
// opens with its waveforms at once instead of re-reading and re-analysing every file.
// One small file per audio file, checked against the audio file's size and date.
'use strict';

const fs = require('fs/promises');
const path = require('path');
const crypto = require('crypto');

const keyFor = (audioPath) => crypto.createHash('sha1').update(String(audioPath)).digest('hex');

async function stamp(audioPath) {
  const st = await fs.stat(audioPath);
  return { size: st.size, mtime: Math.round(st.mtimeMs) };
}

// File layout: 4-byte header length, JSON header, then min floats, then max floats.
async function save(dir, audioPath, peaks) {
  const min = Float32Array.from(peaks.min), max = Float32Array.from(peaks.max);
  if (min.length !== max.length || !min.length) return false;
  const head = Buffer.from(JSON.stringify({ v: 1, path: String(audioPath), ...(await stamp(audioPath)), n: min.length, bucket: peaks.bucket, sampleRate: peaks.sampleRate, duration: peaks.duration }));
  const len = Buffer.alloc(4); len.writeUInt32LE(head.length);
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, `${keyFor(audioPath)}.peaks`);
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, Buffer.concat([len, head, Buffer.from(min.buffer), Buffer.from(max.buffer)]));
  await fs.rename(tmp, file);
  return true;
}

async function load(dir, audioPath) {
  try {
    const buf = await fs.readFile(path.join(dir, `${keyFor(audioPath)}.peaks`));
    const hl = buf.readUInt32LE(0);
    const h = JSON.parse(buf.subarray(4, 4 + hl).toString('utf8'));
    const now = await stamp(audioPath);
    if (h.v !== 1 || h.path !== String(audioPath) || h.size !== now.size || h.mtime !== now.mtime) return null;
    const off = 4 + hl, bytes = h.n * 4;
    if (buf.length < off + bytes * 2) return null;
    const copy = (o) => { const a = new Float32Array(h.n); Buffer.from(a.buffer).set(buf.subarray(o, o + bytes)); return a; };
    return { min: copy(off), max: copy(off + bytes), bucket: h.bucket, sampleRate: h.sampleRate, duration: h.duration };
  } catch { return null; }
}

module.exports = { save, load, keyFor };
