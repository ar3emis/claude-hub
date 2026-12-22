'use strict';
// The user's own tool servers (Wisp browser, Tessera, Blender, Houdini, Unreal, Windows desktop ...) for every hub turn.
// Claude Code keeps user-scope MCP servers in ~/.claude.json, but only reads that file when CLAUDE_CONFIG_DIR is not set.
// Every hub account runs with its own CLAUDE_CONFIG_DIR, so the hub hands the servers over explicitly via --mcp-config.
const fs = require('fs');
const path = require('path');
const os = require('os');

const HOME = os.homedir();
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const norm = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

// Claude desktop extensions that are plain local MCP servers worth sharing (browser control lives in Wisp).
function desktopExtensions() {
  const out = {};
  const root = path.join(process.env.APPDATA || '', 'Claude', 'Claude Extensions');
  const exe = path.join(root, 'ant.dir.cursortouch.windows-mcp', '.venv', 'Scripts', 'windows-mcp.exe');
  if (fs.existsSync(exe)) out['windows-mcp'] = { type: 'stdio', command: exe, args: [], env: {} };
  return out;
}

let cache = null, cacheAt = 0;
function base() {
  if (cache && Date.now() - cacheAt < 30000) return cache;
  const j = readJson(path.join(HOME, '.claude.json')) || {};
  cache = { user: j.mcpServers || {}, projects: j.projects || {}, ext: desktopExtensions() };
  cacheAt = Date.now();
  return cache;
}

// All servers for a turn in folder `cwd` on `account`: desktop extensions < user scope < the folder's project scope < the account's own.
function serversFor(account, cwd) {
  const b = base();
  const proj = Object.entries(b.projects).find(([k]) => norm(k) === norm(cwd));
  const own = (readJson(path.join(account.configDir, '.claude.json')) || {}).mcpServers || {};
  const all = Object.assign({}, b.ext, b.user, (proj && proj[1].mcpServers) || {}, own);
  for (const k of Object.keys(all)) if (!all[k] || (!all[k].command && !all[k].url)) delete all[k];
  return all;
}

function describe(names) {
  if (!names.length) return '';
  const known = {
    wisp: 'Wisp, the user\'s own AI-first browser, already signed in to their sites (read pages, click, type, post) — use it for anything on the web',
    tessera: 'Tessera, the user\'s procedural 3D app (node graphs, renders, exports)',
    blender: 'the user\'s live Blender',
    houdini: 'the user\'s live Houdini',
    'ue-mcp': 'the user\'s open Unreal Editor project',
    'windows-mcp': 'the Windows desktop (apps, windows, files)',
  };
  return 'Tools on this computer: this session is connected to the user\'s own apps through MCP tools (mcp__<name>__*): ' +
    names.map((n) => (known[n] ? `${n} = ${known[n]}` : n)).join('; ') +
    '. When the user asks for something one of these apps can do, use its tools directly instead of saying you have no access. Follow the user\'s CLAUDE.md rules (never steal focus or send global input).' +
    '\n\nUnreal slot: when you need Unreal and the slot is busy (ue-guard.ps1 exit 3), never ask the user whether to wait or jump the queue, and never use unreal-slot.ps1 focus or pause other work for it. Always take your place in the queue and wait (ue-guard.ps1 ... -Wait <min>, calling again until you get the slot; do non-Unreal parts meanwhile), then start the Unreal work the moment the slot is yours, without stopping to check in. Likewise, do not stop to ask about routine operational choices that have an obvious default: pick it and keep going.';
}

module.exports = { serversFor, describe };
