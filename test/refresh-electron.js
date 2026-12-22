// Runs under Electron (like the installed app): forces a server-invalid access token on one account,
// then checks the hub's usage fetch renews the login by itself.
const { app } = require('electron');
const fs = require('fs');
app.whenReady().then(async () => {
  const out = process.env.OUT;
  const log = (m) => fs.appendFileSync(out, m + '\n');
  try {
    const usage = require('../src/engine/usage');
    const st = JSON.parse(fs.readFileSync(process.env.APPDATA + '/ClaudeHub/state.json', 'utf8'));
    const a = st.accounts.find((x) => x.label === process.env.ACCT);
    const f = a.configDir + '/.credentials.json';
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    j.claudeAiOauth.accessToken = j.claudeAiOauth.accessToken.slice(0, -6) + 'XXXXXX';
    j.claudeAiOauth.expiresAt = Date.now() - 3600e3;
    fs.writeFileSync(f, JSON.stringify(j));
    log('corrupted access token + expired');
    const u = await usage.fetchUsage(a);
    const c = JSON.parse(fs.readFileSync(f, 'utf8')).claudeAiOauth;
    log('result: ' + (u.error || `5h ${u.five.pct}% week ${u.week.pct}%`) + ' | token valid for ' + Math.round((c.expiresAt - Date.now()) / 60000) + ' min');
  } catch (e) { log('ERR ' + e.stack); }
  app.quit();
});
