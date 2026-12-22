'use strict';
// Pictures from Gemini (2026-12-21): the Antigravity CLI (agy), signed in through the Antigravity app, runs its own
// generate_image tool headless and saves the picture where we ask. Used by imagegen.generate as route 'gemini', and in
// auto after the Codex app (GPT). No API keys: the Antigravity sign-in on this PC is the account.
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn, execFile } = require('child_process');

const IMG = /\.(png|jpe?g|webp)$/i;
const AGY = path.join(os.homedir(), '.gemini', 'bin', 'agy.exe');
const isFile = (p) => { try { return !!p && fs.statSync(p).isFile(); } catch { return false; } };
const ext = () => require('./extaccounts');
const ASPECT = { square: '1:1', landscape: '3:2', portrait: '2:3', wide: '16:9', tall: '9:16' };

function gemini(o, prompt, refs) {
  if (!isFile(AGY)) return Promise.reject(new Error('Antigravity is not installed on this PC.'));
  const acct = ext().pickFor('gemini');
  if (!acct) return Promise.reject(new Error('No Gemini account is ready (Accounts panel > Gemini: sign in through the Antigravity app, or wait for its limit to reset).'));
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-agyimg-'));
  const t0 = Date.now();
  const size = o.size ? ` Aspect ratio: ${ASPECT[String(o.size).toLowerCase()] || o.size}.` : '';
  const ask = `Make this picture with your generate_image tool: exactly one image unless asked for more. Save it as a PNG in ${work} (copy it there if the tool saved it elsewhere). Do nothing else. Reply with the full path of the file.${size}${refs.length ? ` Reference images: ${refs.join(', ')}.` : ''}\n\n${prompt}`;
  const env = Object.assign({}, process.env, ext().env(acct));
  for (const k of Object.keys(env)) if (/^(CLAUDECODE|CLAUDE_CODE_|ANTHROPIC_)/.test(k)) delete env[k];
  return new Promise((resolve, reject) => {
    const p = spawn(AGY, ['--print', ask, '--output-format', 'stream-json', '--dangerously-skip-permissions', '--add-dir', work], { cwd: work, env, windowsHide: true });
    let out = '', err = '';
    const timer = setTimeout(() => { try { execFile('taskkill', ['/pid', String(p.pid), '/T', '/F'], { windowsHide: true }, () => {}); } catch {} }, o.timeoutMs || 420000);
    p.stdout.on('data', (d) => { out = (out + d).slice(-400000); });
    p.stderr.on('data', (d) => { err = (err + d).slice(-8000); });
    p.on('error', (e) => { clearTimeout(timer); reject(e); });
    p.on('close', () => {
      clearTimeout(timer);
      const found = new Set();
      const walk = (d, n = 0) => { try { for (const f of fs.readdirSync(d)) { const x = path.join(d, f); const st = fs.statSync(x); if (st.isDirectory() && n < 3) walk(x, n + 1); else if (IMG.test(f) && st.mtimeMs >= t0 - 2000) found.add(x); } } catch {} };
      walk(work);
      // Antigravity keeps what it generates under its own folders: take those too if it did not copy into the work folder.
      for (const m of out.matchAll(/[A-Za-z]:(?:\\\\|\\)[^"<>|*?\r\n]+?\.(?:png|jpe?g|webp)/gi)) { const f = m[0].replace(/\\\\/g, '\\'); try { if (isFile(f) && fs.statSync(f).mtimeMs >= t0 - 2000) found.add(f); } catch {} }
      if (found.size) return resolve({ items: [...found].slice(0, 4).map((src) => ({ src })), model: 'Gemini (Antigravity)' });
      const t = (out + '\n' + err).replace(/\s+/g, ' ');
      const lim = /credits balance is too low|RESOURCE_EXHAUSTED|quota|429/i.test(t);
      if (lim) ext().cool(acct.id, ext().resetFrom(t), 'Antigravity limit reached');
      reject(new Error(lim ? 'Gemini (Antigravity) usage limit reached: ' + ((/error: ([^{]+?)(?:AGY_ERROR|$)/.exec(t) || [])[1] || '').trim() : /sign in|not logged|unauthenticated/i.test(t) ? 'Antigravity is not signed in: open the Antigravity app and sign in.' : 'Gemini made no picture: ' + t.slice(-300)));
    });
  });
}

function status() { return { gemini: { ready: isFile(AGY) && !!ext().pickFor('gemini') } }; }

module.exports = { gemini, status, AGY };
