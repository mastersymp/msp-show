# Setting up the StageQ bug inbox (Google Sheets + Apps Script)

Bug reports from **Help → Report a Bug** go to a small Google Apps Script web app in MSP's own
Google account. It adds each report as a row in a Google Sheet and emails the account owner.
No email address is stored in StageQ. This takes about 5 minutes and is free.

1. Open [sheets.google.com](https://sheets.google.com) and create a blank spreadsheet. Name it
   **StageQ bug reports**.
2. In the sheet, choose **Extensions → Apps Script**. Delete the sample code, paste in all of
   [`bug-report-apps-script.gs`](bug-report-apps-script.gs), and press **Save** (the disk icon).
3. Click **Project Settings** (the gear on the left). Under **Script properties**, click
   **Add script property**:
   - Property: `APP_TOKEN`
   - Value: the `BUG_REPORT_TOKEN` value in [`src/bug-report.js`](../src/bug-report.js)

   Then click **Save script properties**.
4. Click **Deploy → New deployment**. Click the gear next to *Select type* and choose **Web app**.
   - Description: `StageQ bug reports`
   - Execute as: **Me**
   - Who has access: **Anyone**

   Click **Deploy**.
5. Google asks you to authorise it. Choose your account. It says *Google hasn't verified this app*
   because it's your own script: click **Advanced → Go to (project name) (unsafe)**, then **Allow**.
   It needs to edit this spreadsheet and send email as you.
6. Copy the **Web app URL**. It ends in `/exec`. Open it in a browser: you should see
   `{"ok":true,"message":"StageQ bug reports are open"}`.
7. Put that URL in `BUG_REPORT_URL` in `src/bug-report.js` (or send it to Claude). Reports start
   arriving from the next release that includes it.

## Later

- **Changing the script:** edit it, then **Deploy → Manage deployments → ✏️ → Version: New version →
  Deploy**. The URL stays the same.
- **Limits:** the script accepts at most 30 reports an hour in total and 5 an hour from one
  computer, and refuses very large reports. A free Google account can send about 100 emails a day.
  The sheet keeps every report even if email runs out.
- **Junk:** the token stops casual junk but isn't secret (StageQ is public). If junk gets through,
  change `APP_TOKEN` in the script and `BUG_REPORT_TOKEN` in StageQ together.
