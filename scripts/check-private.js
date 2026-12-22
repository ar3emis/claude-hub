'use strict';
// Leak check: looks for logins, email addresses, home folders and your own private words in what is about to be published.
//   node scripts/check-private.js [--staged]
// Your own words are never in this repository. They come from this computer: the Hub's accounts, your Windows and git
// names, and <data folder>/private-words.txt (one per line).
const fs = require('fs'), os = require('os'), path = require('path'), cp = require('child_process');
const ROOT = path.join(__dirname, '..');
const git = (...a) => cp.execFileSync('git', a, { cwd: ROOT, maxBuffer: 1 << 28, windowsHide: true });
const DATA = process.env.CLAUDEHUB_DATA || path.join(process.env.APPDATA || os.homedir(), 'ClaudeHub');

const OK_MAIL = /@(users\.noreply\.github\.com|anthropic\.com|example\.(com|org)|x\.(com|y))$/i;
const RULES = [
  ['a login or key', /\b(sk-ant-[\w-]{12,}|sk-[A-Za-z0-9]{24,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|AIza[\w-]{30,}|xai-[A-Za-z0-9]{20,}|AKIA[A-Z0-9]{16}|eyJ[\w-]{20,}\.[\w-]{20,}\.[\w-]+)/g],
  ['a private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/g],
  ['a home folder', /[A-Za-z]:[\\/]+Users[\\/]+(?!Public\b|you\b|me\b|name\b|<)[A-Za-z0-9._-]{2,}/gi],
  ['an email address', /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g],
];
function words() {
  const w = new Set(); const add = (x) => { x = String(x || '').trim(); if (x.length >= 4) w.add(x); };
  try { add(os.userInfo().username); } catch {}
  try { add(git('config', '--global', 'user.name').toString()); } catch {}
  try { add(git('config', '--global', 'user.email').toString()); } catch {}
  try {
    for (const a of JSON.parse(fs.readFileSync(path.join(DATA, 'state.json'), 'utf8')).accounts || []) {
      add(a.email); if (!/^(claude|account)[\s\d]*$/i.test(a.label || '')) add(a.label);
    }
  } catch {}
  try { fs.readFileSync(path.join(DATA, 'private-words.txt'), 'utf8').split(/\r?\n/).forEach(add); } catch {}
  return [...w].map((x) => new RegExp(x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'));
}
function check(staged) {
  const files = (staged ? git('diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z') : git('ls-files', '-z', '--cached', '--others', '--exclude-standard')).toString().split('\0').filter(Boolean);
  const mine = words(), bad = [];
  for (const f of files) {
    if (!staged && !fs.existsSync(path.join(ROOT, f))) continue;
    const buf = staged ? git('show', ':' + f) : fs.readFileSync(path.join(ROOT, f));
    const vendor = /(^|\/)vendor\//.test(f) || f === 'package-lock.json';
    const binary = buf.subarray(0, 8000).includes(0), text = buf.toString(binary ? 'latin1' : 'utf8');
    const at = (i) => `${f}:${text.slice(0, i).split('\n').length}`;
    if (mine.some((r) => { r.lastIndex = 0; return r.test(f); })) bad.push(`${f}: a private word in the file name`);
    if (!vendor && !binary) for (const [what, re] of RULES) for (const m of text.matchAll(re)) if (what !== 'an email address' || !OK_MAIL.test(m[0])) bad.push(`${at(m.index)}: ${what}`);
    if (!vendor) for (const re of mine) for (const m of text.matchAll(re)) bad.push(`${at(m.index)}: a private word (${m[0].slice(0, 3)}…)`);
  }
  return { files: files.length, bad: [...new Set(bad)] };
}
module.exports = { check };
if (require.main === module) {
  const r = check(process.argv.includes('--staged'));
  if (r.bad.length) { console.error('Private information found, nothing was published:\n  ' + r.bad.slice(0, 40).join('\n  ')); process.exit(1); }
  console.log(`Leak check passed (${r.files} files).`);
}
