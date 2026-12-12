// Help → Report a Bug: builds the email the person reviews and sends themselves.
'use strict';

const BUG_EMAIL = 'mastersymproductions@outlook.com';

function buildReport({ what = '', info = {}, logLines = [], includeLog = true }) {
  const lines = [
    'What happened:',
    String(what || '').trim() || '(please describe what happened and what you were doing)',
    '',
    '---',
    `MSP StageQ ${info.version || '?'}`,
    `Computer: ${info.os || '?'} (${info.arch || '?'})`,
    info.dmx ? `DMX output: ${info.dmx}` : null,
  ].filter((l) => l !== null);
  if (includeLog && logLines.length) lines.push('', `Recent log (last ${logLines.length} lines):`, ...logLines);
  return lines.join('\n');
}

// mailto: link with as much of the report as fits. Some mail apps (and Windows) cut long links,
// so the log is trimmed from the oldest end to fit; the full report is copied to the clipboard too.
function mailtoUrl(report, { subject = 'MSP StageQ bug report', maxLength = 8000 } = {}) {
  const make = (body) => `mailto:${BUG_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  let body = report;
  let url = make(body);
  if (url.length <= maxLength) return { url, trimmed: false };
  const parts = body.split('\n');
  const logStart = parts.findIndex((l) => /^Recent log/.test(l));
  const note = '(log trimmed to fit the email; the full report is on the clipboard)';
  if (logStart >= 0) {
    const head = parts.slice(0, logStart + 1);
    let log = parts.slice(logStart + 1);
    while (log.length && url.length > maxLength) { log = log.slice(Math.max(1, Math.ceil(log.length / 8))); url = make([...head, note, ...log].join('\n')); }
    if (url.length <= maxLength) return { url, trimmed: true };
    body = head.slice(0, -1).join('\n');
    url = make(`${body}\n${note}`);
  }
  while (url.length > maxLength && body.length > 50) { body = body.slice(0, Math.floor(body.length * 0.8)); url = make(`${body}…\n${note}`); }
  return { url, trimmed: true };
}

module.exports = { BUG_EMAIL, buildReport, mailtoUrl };
