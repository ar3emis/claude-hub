'use strict';
// The model list follows what Anthropic offers (2026-12-22): the Hub asks the Models API with the login of a signed-in account at
// start and every 3 hours, keeps the answer on disk (so it works offline), and rebuilds the model box from it. A new Opus / Sonnet /
// Haiku / Fable shows up as the "latest" of its family by itself, the earlier ones go under "More models (older versions)".
const fs = require('fs');
const path = require('path');
const store = require('./store');
const router = require('./router');
const usage = require('./usage');

const FILE = () => path.join(store.DIR, 'models-cache.json');
let rev = 0; let timer = null; let emit = () => {};
const FAMILIES = ['fable', 'opus', 'sonnet', 'haiku']; // mythos is a restricted program model: not offered

// claude-opus-5-6 -> { fam: 'opus', v: [5, 6] }; claude-haiku-4-5-20251001 -> { fam: 'haiku', v: [4, 5] }
function parse(id) {
  const m = /^claude-(fable|opus|sonnet|haiku)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(String(id || ''));
  return m ? { fam: m[1], v: [+m[2], m[3] != null ? +m[3] : 0] } : null;
}
const cmp = (a, b) => b.v[0] - a.v[0] || b.v[1] - a.v[1];
const nice = (fam, v) => `${fam[0].toUpperCase()}${fam.slice(1)} ${v[0]}${v[1] ? '.' + v[1] : ''}`;

// ids -> catalog (newest of each family first, the rest flagged old)
function build(ids) {
  const items = [...new Set(ids)].map((id) => { const p = parse(id); return p && { id, tier: p.fam, v: p.v, name: nice(p.fam, p.v) }; }).filter(Boolean);
  const out = [];
  for (const fam of FAMILIES) {
    const l = items.filter((x) => x.tier === fam).sort(cmp);
    l.forEach((x, i) => out.push({ id: x.id, tier: x.tier, name: x.name, old: i > 0 }));
  }
  return out;
}
function apply(ids) {
  const cat = build(ids);
  if (!FAMILIES.every((f) => cat.some((x) => x.tier === f && !x.old))) return false; // an incomplete answer never replaces a good list
  router.setCatalog(cat); rev++; emit();
  return true;
}
function load() { try { const j = JSON.parse(fs.readFileSync(FILE(), 'utf8')); if (Array.isArray(j.ids)) apply(j.ids); } catch {} }

async function refresh() {
  for (const a of store.state.accounts.filter((x) => x.signedIn && x.enabled !== false)) {
    const c = usage.readCreds(a); if (!c || !c.accessToken) continue;
    try {
      const res = await fetch('https://api.anthropic.com/v1/models?limit=100', { headers: { Authorization: `Bearer ${c.accessToken}`, 'anthropic-version': '2023-06-01', 'anthropic-beta': 'oauth-2025-04-20', 'User-Agent': 'claude-cli/2.1.302 (external, cli)', 'x-app': 'cli' }, signal: AbortSignal.timeout(20000) });
      if (!res.ok) continue;
      const d = await res.json(); const ids = (d.data || []).map((m) => m.id);
      if (apply(ids)) { try { fs.writeFileSync(FILE(), JSON.stringify({ at: Date.now(), ids })); } catch {} return true; }
    } catch {}
  }
  return false;
}
// A CLI older than a new model warns about it; headless runs never update themselves, so the Hub does it daily.
function updateCli() {
  const env = Object.assign({}, process.env);
  for (const k of Object.keys(env)) if (/^(CLAUDECODE|CLAUDE_CODE_|ANTHROPIC_|DISABLE_AUTOUPDATER)/.test(k)) delete env[k];
  require('child_process').execFile(require('./claude').CLAUDE, ['update'], { env, windowsHide: true, timeout: 300000 }, () => {});
}
function start(onChange) {
  emit = onChange || emit; load();
  if (timer) return;
  setTimeout(() => refresh().catch(() => {}), 8000);
  if (!process.env.CLAUDEHUB_SELFTEST) { setTimeout(updateCli, 90e3); setInterval(updateCli, 24 * 3600e3).unref(); }
  timer = setInterval(() => refresh().catch(() => {}), 3 * 3600e3); timer.unref();
}
module.exports = { start, refresh, build, parse, get rev() { return rev; } };
