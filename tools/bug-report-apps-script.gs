/**
 * MSP StageQ bug reports: Google Apps Script web app.
 *
 * StageQ posts each report here (Help → Report a Bug). This script:
 *   1. checks it (size, the app's token, how many arrived recently),
 *   2. adds a row to the "Reports" tab of the Google Sheet it belongs to,
 *   3. emails you (the Google account that deployed it) a copy.
 * Your email address never appears in StageQ.
 *
 * Setup: see tools/BUG-REPORTS-SETUP.md.
 * Script property (Project Settings → Script properties):
 *   APP_TOKEN   must match BUG_REPORT_TOKEN in StageQ's src/bug-report.js.
 *               It keeps out casual junk; it is not a secret (the app is public).
 */

var MAX_REPORT_CHARS = 20000;   // whole report text
var MAX_FIELD_CHARS = 2000;     // description / contact / version / computer
var MAX_PER_HOUR = 30;          // all reports together
var MAX_PER_INSTALL_PER_HOUR = 5; // from one computer
var SHEET_NAME = 'Reports';

function doPost(e) {
  try {
    var body = e && e.postData && e.postData.contents;
    if (!body || body.length > MAX_REPORT_CHARS + 8 * MAX_FIELD_CHARS) return reply_(false, 'too big');
    var r = JSON.parse(body);
    var token = PropertiesService.getScriptProperties().getProperty('APP_TOKEN');
    if (!token || r.token !== token) return reply_(false, 'not accepted');
    if (r.website) return reply_(true, 'ok'); // hidden field: only robots fill it

    var install = clip_(r.install, 64) || 'unknown';
    if (!allow_('all', MAX_PER_HOUR) || !allow_('i:' + install, MAX_PER_INSTALL_PER_HOUR)) return reply_(false, 'too many reports, try again later');

    var row = [
      new Date(),
      clip_(r.version, 40),
      clip_(r.os, 120),
      clip_(r.what, MAX_FIELD_CHARS),
      clip_(r.contact, 200),
      clip_(r.dmx, 200),
      install,
      clip_(r.report, MAX_REPORT_CHARS),
    ];

    var lock = LockService.getScriptLock();
    lock.waitLock(10000);
    try {
      var ss = SpreadsheetApp.getActiveSpreadsheet();
      var sh = ss.getSheetByName(SHEET_NAME) || ss.insertSheet(SHEET_NAME);
      if (sh.getLastRow() === 0) sh.appendRow(['Received', 'Version', 'Computer', 'What happened', 'Contact', 'DMX', 'Install', 'Full report']);
      sh.appendRow(row);
    } finally { lock.releaseLock(); }

    var me = Session.getEffectiveUser().getEmail();
    if (me) {
      var subject = 'StageQ bug report ' + row[1] + ': ' + String(row[3]).split('\n')[0].slice(0, 60);
      MailApp.sendEmail({ to: me, subject: subject, body: row[7] + (row[4] ? '\n\nReply to: ' + row[4] : ''), replyTo: validEmail_(row[4]) ? row[4] : undefined });
    }
    return reply_(true, 'ok');
  } catch (err) {
    return reply_(false, 'error');
  }
}

// A quick check that the web app is up (open the /exec URL in a browser).
function doGet() { return reply_(true, 'StageQ bug reports are open'); }

function allow_(key, max) {
  var cache = CacheService.getScriptCache();
  var k = 'rl:' + key;
  var n = Number(cache.get(k) || 0);
  if (n >= max) return false;
  cache.put(k, String(n + 1), 3600);
  return true;
}
function clip_(v, n) { return String(v == null ? '' : v).slice(0, n); }
function validEmail_(s) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(s || '')); }
function reply_(ok, message) {
  return ContentService.createTextOutput(JSON.stringify({ ok: ok, message: message })).setMimeType(ContentService.MimeType.JSON);
}
