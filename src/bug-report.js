// Help → Report a Bug: builds the report the person reviews, and sends it to MSP's bug inbox
// (a Google Apps Script web app that saves it to a Google Sheet and emails MSP; see
// tools/bug-report-apps-script.gs and tools/BUG-REPORTS-SETUP.md). Nothing is sent until the
// person presses Send.
'use strict';

// The web app's /exec address, from MSP's own Google account. Empty = not set up yet: the app
// then offers Copy report / Show log file only.
const BUG_REPORT_URL = 'https://script.google.com/macros/s/AKfycbzor9-WgOEEjC-7DRojAwTp_MGJIvQKYsGpv6Yoe3gUja5PuNMi6WNUqBrEjmHjRCaxAg/exec';
// Must match APP_TOKEN in the script's properties. Not a secret (this app is public); it only
// keeps casual junk out. The script also limits size and how many reports arrive per hour.
const BUG_REPORT_TOKEN = 'sq-0c5c840783baed04618e014a';

const MAX_REPORT = 20000;

function buildReport({ what = '', info = {}, logLines = [], includeLog = true, contact = '' }) {
  const lines = [
    'What happened:',
    String(what || '').trim() || '(please describe what happened and what you were doing)',
    '',
    '---',
    `MSP StageQ ${info.version || '?'}`,
    `Computer: ${info.os || '?'} (${info.arch || '?'})`,
    info.dmx ? `DMX output: ${info.dmx}` : null,
    String(contact || '').trim() ? `Reply to: ${String(contact).trim()}` : null,
  ].filter((l) => l !== null);
  if (includeLog && logLines.length) lines.push('', `Recent log (last ${logLines.length} lines):`, ...logLines);
  let text = lines.join('\n');
  // Too long: drop the oldest log lines first.
  while (text.length > MAX_REPORT && includeLog && logLines.length > 1) {
    logLines = logLines.slice(Math.ceil(logLines.length / 4));
    return buildReport({ what, info, logLines, includeLog, contact });
  }
  if (text.length > MAX_REPORT) text = `${text.slice(0, MAX_REPORT - 1)}…`;
  return text;
}

// Only a Google Apps Script web app (or a local test server while developing).
function isAllowedUrl(url, { allowLocal = false } = {}) {
  if (/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(String(url || ''))) return true;
  return allowLocal && /^http:\/\/127\.0\.0\.1:\d+\//.test(String(url || ''));
}

function payload({ report, what, contact, info = {}, install }) {
  return {
    token: BUG_REPORT_TOKEN,
    version: String(info.version || ''),
    os: `${info.os || ''} (${info.arch || ''})`,
    dmx: String(info.dmx || ''),
    what: String(what || '').slice(0, 2000),
    contact: String(contact || '').slice(0, 200),
    install: String(install || '').slice(0, 64),
    report: String(report || '').slice(0, MAX_REPORT),
  };
}

// POST the report. Apps Script answers through a redirect, which fetch follows.
async function sendReport(fetchFn, url, body, { timeoutMs = 20000 } = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetchFn(url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(body), redirect: 'follow', signal: ctl.signal });
    const text = await r.text();
    let j = null;
    try { j = JSON.parse(text); } catch { /* not JSON */ }
    if (!r.ok) return { ok: false, error: `The bug inbox said ${r.status}` };
    if (!j) return { ok: false, error: 'The bug inbox gave an unexpected answer' };
    return j.ok ? { ok: true } : { ok: false, error: j.message || 'Not accepted' };
  } catch (e) {
    return { ok: false, error: e && e.name === 'AbortError' ? 'No answer from the bug inbox (timed out)' : 'Could not reach the bug inbox. Check the internet connection.' };
  } finally { clearTimeout(t); }
}

module.exports = { BUG_REPORT_URL, BUG_REPORT_TOKEN, buildReport, isAllowedUrl, payload, sendReport };
