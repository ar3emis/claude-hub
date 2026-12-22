'use strict';
// Share one set of Claude features (skills, agents, commands, plugins, CLAUDE.md, settings, MCP servers) across all accounts.
const fs = require('fs');
const path = require('path');
const store = require('./store');

const DIRS = ['skills', 'agents', 'commands', 'plugins'];
const FILES = ['CLAUDE.md', 'settings.json'];

function isLink(p) { try { return fs.lstatSync(p).isSymbolicLink(); } catch { return false; } }
function exists(p) { try { fs.lstatSync(p); return true; } catch { return false; } }

function syncAll(opts = {}) {
  const st = store.state;
  const master = store.account(st.settings.masterAccountId) || st.accounts[0];
  const report = [];
  for (const a of st.accounts) {
    if (a.id === master.id) continue;
    fs.mkdirSync(a.configDir, { recursive: true });
    for (const d of DIRS) {
      const src = path.join(master.configDir, d), dst = path.join(a.configDir, d);
      if (!exists(src)) continue;
      if (isLink(dst)) { report.push(`${a.label}: ${d} already linked`); continue; }
      if (exists(dst)) {
        const n = fs.readdirSync(dst).length;
        if (n > 0 && !opts.force) { report.push(`${a.label}: ${d} has its own content (${n}), left alone`); continue; }
        fs.renameSync(dst, dst + '.bak-' + Date.now());
      }
      try { fs.symlinkSync(src, dst, 'junction'); report.push(`${a.label}: linked ${d}`); } catch (e) { report.push(`${a.label}: ${d} failed (${e.code})`); }
    }
    for (const f of FILES) {
      const src = path.join(master.configDir, f), dst = path.join(a.configDir, f);
      if (!exists(src)) continue;
      if (exists(dst) && !opts.force) { report.push(`${a.label}: ${f} kept`); continue; }
      fs.copyFileSync(src, dst); report.push(`${a.label}: copied ${f}`);
    }
    // MCP servers live in .claude.json (user scope): merge only the mcpServers key.
    try {
      const sp = path.join(master.configDir, '.claude.json'), dp = path.join(a.configDir, '.claude.json');
      if (fs.existsSync(sp)) {
        const sj = JSON.parse(fs.readFileSync(sp, 'utf8'));
        const dj = fs.existsSync(dp) ? JSON.parse(fs.readFileSync(dp, 'utf8')) : {};
        const before = JSON.stringify(dj.mcpServers || {});
        dj.mcpServers = Object.assign({}, sj.mcpServers || {}, dj.mcpServers || {});
        if (JSON.stringify(dj.mcpServers) !== before) { fs.writeFileSync(dp, JSON.stringify(dj, null, 2)); report.push(`${a.label}: merged ${Object.keys(dj.mcpServers).length} MCP servers`); }
      }
    } catch (e) { report.push(`${a.label}: MCP merge skipped (${e.message})`); }
  }
  return report;
}

module.exports = { syncAll };
