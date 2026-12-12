// StageQ's log file: errors, crashes, DMX connects / drops and updates, kept on this computer
// only (userData/logs/stageq.log, with one older file when it gets big). Nothing is sent
// anywhere; Help → Report a Bug lets the person look at it and choose to email it.
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');

const MAX_BYTES = 1024 * 1024;
const MAX_LINE = 2000;

// Home folder paths carry the computer's user name: show them as ~.
function tidy(text) {
  let s = String(text == null ? '' : text);
  const home = os.homedir();
  if (home && home.length > 1) s = s.split(home).join('~');
  s = s.replace(/[\r\n]+\s*/g, ' ⏎ ');
  return s.length > MAX_LINE ? `${s.slice(0, MAX_LINE)}…` : s;
}

class Logger {
  constructor(dir, { maxBytes = MAX_BYTES } = {}) {
    this.dir = dir;
    this.file = path.join(dir, 'stageq.log');
    this.old = path.join(dir, 'stageq.old.log');
    this.maxBytes = maxBytes;
    this.ready = false;
  }

  write(level, area, message) {
    try {
      if (!this.ready) { fs.mkdirSync(this.dir, { recursive: true }); this.ready = true; }
      try { if (fs.statSync(this.file).size > this.maxBytes) fs.renameSync(this.file, this.old); } catch { /* no file yet */ }
      const line = `${new Date().toISOString()} ${String(level || 'info').toUpperCase().padEnd(5)} ${tidy(area || 'app')}: ${tidy(message)}\n`;
      fs.appendFileSync(this.file, line); // sync on purpose: the line is on disk even if the app dies next
      return line;
    } catch { return null; }
  }
  info(area, msg) { return this.write('info', area, msg); }
  warn(area, msg) { return this.write('warn', area, msg); }
  error(area, msg) { return this.write('error', area, msg); }

  // The last `n` lines (from the older file too if needed).
  tail(n = 80) {
    const read = (f) => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean); } catch { return []; } };
    let lines = read(this.file);
    if (lines.length < n) lines = read(this.old).concat(lines);
    return lines.slice(-n);
  }
}

module.exports = { Logger, tidy };
