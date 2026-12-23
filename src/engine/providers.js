'use strict';
// Other AIs (2026-12-21): Gemini (Gemini CLI), GPT (the Codex app's CLI with its ChatGPT sign-in) and Cursor (cursor-agent).
// A chat can pick one in the model box (More models), and in Auto the hub sends a turn to one of them by itself when
// every Claude account is out of quota, or, when Claude is running low, when the task is simple enough for them.
// Each turn runs the provider's own agent CLI hidden in the chat's folder, seeded with a digest of the chat; what it
// says and runs shows in the chat like a Claude turn, and the next Claude turn is told what it did.
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn, execFile } = require('child_process');
const store = require('./store');
const ext = require('./extaccounts'); // the accounts of each AI (Accounts panel)

const HOME = os.homedir();
const LOCAL = process.env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local');
const ROAMING = process.env.APPDATA || path.join(HOME, 'AppData', 'Roaming');
const CODEX_HOME = process.env.CODEX_HOME || path.join(HOME, '.codex');
const isFile = (p) => { try { return !!p && fs.statSync(p).isFile(); } catch { return false; } };
const newestDir = (dir, file) => { let best = null, t0 = 0; try { for (const d of fs.readdirSync(dir)) { const p = path.join(dir, d, file); try { const t = fs.statSync(p).mtimeMs; if (t > t0) { best = p; t0 = t; } } catch {} } } catch {} return best; };

const DEF = { auto: true, simple: true, order: ['gemini', 'codex', 'cursor'], models: {} };
const cfg = () => { const c = Object.assign({}, DEF, (store.state.settings || {}).providers || {}); c.models = Object.assign({}, c.models); return c; };

// How each CLI is found and started. `exe` + `pre` (e.g. node + script) so nothing goes through a .cmd/.ps1 wrapper
// (a wrapper needs a shell, and a shell can open a console window).
const P = {
  gemini: {
    name: 'Gemini', color: '#4f8df5',
    // Gemini runs through the Antigravity app's CLI (agy), signed in by the Antigravity app: no API key.
    find() { const exe = path.join(HOME, '.gemini', 'bin', 'agy.exe'); return isFile(exe) ? { exe, pre: [] } : null; },
    signedIn() { return true; },
    signInHelp: 'Open the Antigravity app and sign in (Accounts panel > Gemini > Sign in through Antigravity).',
    args(o) { const a = ['--print', '', '--output-format', 'stream-json', '--dangerously-skip-permissions']; const m = this.modelFor(o.model, o.effort); if (m) a.push('--model', m); else if (o.effort) a.push('--effort', o.effort); return a; },
    // Antigravity has one model per thinking level (gemini-helium-high): the family comes from Settings, the level from the chat.
    family: (m) => String(m || '').replace(/-(low|medium|high|xhigh)$/, ''),
    modelFor(m, effort) { const f = this.family(m); return f && effort ? f + '-' + effort : m || ''; },
    efforts: () => [{ id: 'low' }, { id: 'medium' }, { id: 'high' }, { id: 'xhigh' }],
    env() { return {}; },
    models: [{ id: '', name: 'Gemini (Antigravity default)' }, { id: 'gemini-helium', name: 'Gemini Helium' }, { id: 'gemini-4-hydrogen', name: 'Gemini Hydrogen' }],
  },
  codex: {
    name: 'GPT', color: '#10a37f',
    find() {
      const exe = [process.env.CLAUDEHUB_CODEX, newestDir(path.join(LOCAL, 'OpenAI', 'Codex', 'bin'), 'codex.exe'), path.join(LOCAL, 'OpenAI', 'Codex', 'bin', 'codex.exe')].find(isFile);
      return exe ? { exe, pre: [] } : null;
    },
    signedIn() { try { const j = JSON.parse(fs.readFileSync(path.join(CODEX_HOME, 'auth.json'), 'utf8')); return !!(j && (j.OPENAI_API_KEY || (j.tokens && (j.tokens.access_token || j.tokens.refresh_token)))); } catch { return false; } },
    signInHelp: 'Open the Codex app and sign in with ChatGPT.',
    args(o) { const a = ['exec', '--json', '--skip-git-repo-check', '-C', o.cwd]; if (o.model) a.push('-m', o.model); if (o.effort) a.push('-c', `model_reasoning_effort="${o.effort}"`); a.push('-'); return a; },
    // The levels its current model lists, with the Codex app's own descriptions.
    efforts(model) {
      try {
        const j = JSON.parse(fs.readFileSync(path.join(CODEX_HOME, 'models_cache.json'), 'utf8')), all = (j.models || j).filter((m) => m.slug);
        if (!model) { try { const top = fs.readFileSync(path.join(CODEX_HOME, 'config.toml'), 'utf8').split(/^\s*\[/m)[0]; model = (/^\s*model\s*=\s*"([^"]+)"/m.exec(top) || [])[1]; } catch {} }
        const m = all.find((x) => x.slug === model) || all.filter((x) => /^gpt-/.test(x.slug) && x.visibility !== 'hide').sort((x, y) => (x.priority ?? 99) - (y.priority ?? 99))[0];
        const l = (m.supported_reasoning_levels || []).filter((x) => x.effort).map((x) => ({ id: x.effort, desc: x.description || '' }));
        if (l.length) return l;
      } catch {}
      return [{ id: 'low' }, { id: 'medium' }, { id: 'high' }, { id: 'xhigh' }];
    },
    env() { return {}; },
    get models() {
      try {
        const j = JSON.parse(fs.readFileSync(path.join(CODEX_HOME, 'models_cache.json'), 'utf8'));
        const l = (j.models || j).filter((m) => m.slug && /^gpt-/.test(m.slug) && m.visibility !== 'hide').sort((x, y) => (x.priority ?? 99) - (y.priority ?? 99)).map((m) => ({ id: m.slug, name: m.display_name || m.slug }));
        if (l.length) return [{ id: '', name: `GPT (newest: ${l[0].name})` }, ...l];
      } catch {}
      return [{ id: '', name: 'GPT (newest)' }];
    },
  },
  cursor: {
    name: 'Cursor', color: '#8a8f98',
    find() {
      const base = path.join(LOCAL, 'cursor-agent');
      let best = null; try { best = fs.readdirSync(path.join(base, 'versions')).filter((d) => isFile(path.join(base, 'versions', d, 'index.js'))).sort().pop(); } catch {}
      if (!best) return null;
      const dir = path.join(base, 'versions', best);
      return { exe: path.join(dir, 'node.exe'), pre: [path.join(dir, 'index.js')] };
    },
    _signed: null, _at: 0,
    signedIn() { // `cursor-agent status` is slow: the answer is refreshed in the background and cached
      if (Date.now() - this._at > 10 * 60e3) { this._at = Date.now(); const f = this.find(); if (f) execFile(f.exe, [...f.pre, 'status'], { windowsHide: true, timeout: 30000 }, (e, out) => { this._signed = !/not logged in/i.test(String(out || '')) && /logged in|signed in|@/i.test(String(out || '')); }); }
      return !!this._signed;
    },
    signInHelp: 'Sign in to the Cursor CLI once ("cursor-agent login").',
    args(o) { const a = ['-p', '--output-format', 'stream-json', '--stream-partial-output', '--force']; if (o.model) a.push('--model', o.model); return a; },
    env() { return { CURSOR_INVOKED_AS: 'cursor-agent' }; },
    // Grok runs through Cursor: pick it here (Cursor's own model names).
    models: [{ id: '', name: 'Cursor (Auto)' }, { id: 'grok-4', name: 'Grok 4 (via Cursor)' }, { id: 'grok-code-fast-1', name: 'Grok Code Fast (via Cursor)' }, { id: 'gpt-5', name: 'GPT-5 (via Cursor)' }, { id: 'sonnet-4.5', name: 'Sonnet 4.5 (via Cursor)' }],
  },
};
const IDS = Object.keys(P);
const cool = {}; // id -> { until, why }

const modelOf = (id) => { const m = cfg().models[id] || ''; return P[id].family ? P[id].family(m) : m; };
// The chat's effort in this AI's own levels ('' = it has none to choose).
const effortFor = (id, want) => (P[id].efforts ? require('./efforts').fit(want, P[id].efforts(modelOf(id)).map((x) => x.id)) : '');
function info(id) {
  const p = P[id]; const f = p.find(); const accts = ext.ofProvider(id); const signed = accts.filter((a) => a.enabled !== false && ext.signedIn(a));
  const allCool = signed.length && signed.every((a) => ext.cooling(a)) ? { until: Math.min(...signed.map((a) => ext.cooling(a))), why: signed[0].cooldownWhy || 'usage limit' } : null;
  return { id, name: p.name, color: p.color, installed: !!f, signedIn: signed.length > 0, accounts: accts.length, help: `Add a ${p.name} account in the Accounts panel.`, models: p.models, model: modelOf(id), efforts: p.efforts ? p.efforts(modelOf(id)) : [], cooldown: allCool };
}
const ready = (id) => !!P[id].find() && !!ext.pickFor(id);
function status() { const c = cfg(); return { auto: c.auto, simple: c.simple, order: c.order, providers: IDS.map(info) }; }
function set(patch) {
  const c = cfg(); const next = Object.assign({}, (store.state.settings || {}).providers || {});
  for (const k of ['auto', 'simple']) if (patch && k in patch) next[k] = !!patch[k];
  if (patch && Array.isArray(patch.order)) next.order = patch.order.filter((x) => IDS.includes(x));
  if (patch && patch.models) next.models = Object.assign({}, c.models, patch.models);
  store.state.settings.providers = next; store.save();
  return status();
}

// Model box values: 'ext:gemini', 'ext:codex', 'ext:cursor'.
const isExt = (mode) => typeof mode === 'string' && mode.startsWith('ext:') && IDS.includes(mode.slice(4));
const ACCOUNTS = {}; // id -> a pseudo account the chat UI can show (label + color), never counted as a Claude account
function account(id) { return ACCOUNTS[id] || (ACCOUNTS[id] = { id: 'ext-' + id, label: P[id].name, color: P[id].color, enabled: true, signedIn: true, external: id, configDir: '' }); }
function route(id, reasons, skip = []) {
  const m = modelOf(id);
  const a = ext.pickFor(id, skip);
  const acc = Object.assign({}, account(id), a ? { label: `${P[id].name} · ${a.label}` } : {});
  return { tier: 'ext', external: id, extAcct: a ? a.id : null, model: m || id, account: acc, score: 0, reasons, avail: 0, ranked: [] };
}
// Auto: which other AI takes this turn (null = stay on Claude).
// - every Claude account is out: the first ready one in the user's order takes any task
// - Claude is low (< 30% headroom) and the task is simple: Gemini (or the next ready one) takes it, to save Claude quota
function pick(r, cls) {
  const c = cfg(); if (!c.auto) return null;
  const first = c.order.concat(IDS).find((id) => ready(id));
  if (!first) return null;
  if (!r || r.blocked || r.lowHeadroom) {
    const why = r && !r.blocked && (r.avail || 0) > 0
      ? `Claude quota is nearly out (${Math.round(r.avail)}% left on ${r.account.label}): running on ${P[first].name}`
      : `every Claude account is out of quota: running on ${P[first].name}`;
    return route(first, [why]);
  }
  if (c.simple && cls && cls.tier === 'haiku' && !r.finish && (r.avail || 0) < 30) return route(first, [`simple task and Claude is low (${Math.round(r.avail || 0)}% left): ${P[first].name} takes it`]);
  return null;
}
const forced = (mode) => { const id = mode.slice(4); const i = info(id); if (!i.installed) return { error: `${i.name} is not installed on this PC.` }; if (!i.signedIn) return { error: `${i.name} has no signed-in account. ${i.help}` }; if (i.cooldown) return { error: `Every ${i.name} account is at its limit (${i.cooldown.why}).` }; return route(id, [`${i.name} chosen in the model box`]); };

const clip = (t, n) => { t = String(t || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n) + '…' : t; };
function seed(s, prompt, name, temp) {
  const d = require('./local').digest(s, 30);
  let rules = ''; try { rules = require('./manager').lessonsPrompt() || ''; } catch {}
  return `You are ${name}, working inside Claude Hub on a chat that Claude started. Work in the current folder with your tools, step by step. Never open console or terminal windows, never steal window focus, never send global keyboard or mouse input. End with a 2-4 line report of what you did, the full paths of any files you made, and what is left.` +
    (temp ? '\n' + require('./tempstore').rule(temp, require('./tempstore').earlier(s.id, temp)) : '') +
    (rules ? `\n\nThe user's standing rules:\n${rules.slice(0, 5000)}` : '') +
    (d.first || d.rows.length ? `\n\nWhat happened in this chat so far:\nOriginal request: ${d.first || '(none)'}\nLast steps:\n${d.rows.join('\n')}` : '') +
    `\n\nNow the user (or Claude Hub) says:\n${prompt}`;
}
function noteFor(s) { const n = s.extNote; if (!n) return ''; delete s.extNote; return `[Claude Hub: ${n.name} worked on this chat while you were not used. Its report: ${n.text}]\n\n`; }

// Normalize provider tool names & inputs into Claude Hub's rich toolView/toolBody shapes.
function normTool(name, rawArgs) {
  const a = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
  const k = String(name || '').replace(/^CORTEX_STEP_TYPE_/i, '').replace(/ToolCall$/i, '');
  if (/^(run_command|shell|bash|powershell|execute)$/i.test(k)) return { name: 'Bash', input: { command: String(a.CommandLine || a.command || a.cmd || ''), ...(a.toolSummary || a.description ? { description: String(a.toolSummary || a.description) } : {}) } };
  if (/^(read_file|view_file|read)$/i.test(k)) return { name: 'Read', input: { file_path: String(a.Path || a.AbsolutePath || a.file_path || a.filePath || a.path || ''), ...(a.StartLine != null ? { offset: a.StartLine } : {}), ...(a.StartLine != null && a.EndLine != null ? { limit: a.EndLine - a.StartLine + 1 } : {}) } };
  if (/^(write_file|write_to_file|write)$/i.test(k)) return { name: 'Write', input: { file_path: String(a.Path || a.TargetFile || a.file_path || a.filePath || a.path || ''), content: String(a.Content || a.CodeContent || a.contents || a.content || '') } };
  if (/^(edit_file|replace_file_content|edit|str_replace)$/i.test(k)) {
    const e0 = Array.isArray(a.Edits) && a.Edits[0] ? a.Edits[0] : {};
    return { name: 'Edit', input: { file_path: String(a.Path || a.TargetFile || a.file_path || a.filePath || a.path || ''), old_string: String(a.Target || a.TargetContent || a.old_string || a.oldString || e0.Target || ''), new_string: String(a.Replacement || a.ReplacementContent || a.new_string || a.newString || e0.Replacement || '') } };
  }
  if (/^multi_replace_file_content$/i.test(k)) {
    const ch = Array.isArray(a.ReplacementChunks) ? a.ReplacementChunks : [];
    return { name: 'Edit', input: { file_path: String(a.TargetFile || a.Path || a.file_path || a.path || ''), old_string: ch.map((c) => c.TargetContent || '').join('\n---\n'), new_string: ch.map((c) => c.ReplacementContent || '').join('\n---\n') } };
  }
  if (/^(grep_search|grep)$/i.test(k)) return { name: 'Grep', input: { pattern: String(a.Query || a.pattern || a.query || ''), path: String(a.SearchPath || a.path || '') } };
  if (/^(find_by_name|glob)$/i.test(k)) return { name: 'Glob', input: { pattern: String(a.Pattern || a.globPattern || a.pattern || ''), path: String(a.SearchDirectory || a.path || '') } };
  if (/^(list_dir|ls)$/i.test(k)) return { name: 'Glob', input: { pattern: String(a.DirectoryPath || a.path || '.') } };
  if (/^(search_web|web_search|websearch)$/i.test(k)) return { name: 'WebSearch', input: { query: String(a.query || a.Query || a.searchTerm || '') } };
  if (/^(read_url_content|web_fetch|webfetch)$/i.test(k)) return { name: 'WebFetch', input: { url: String(a.Url || a.url || '') } };
  if (/^(delete)$/i.test(k)) return { name: 'Delete', input: { file_path: String(a.path || a.file_path || a.Path || '') } };
  return { name: String(name || 'Tool'), input: a };
}
function acpText(c) {
  if (!c) return '';
  if (typeof c === 'string') return c;
  if (typeof c.text === 'string') return c.text;
  if (Array.isArray(c)) return c.map(acpText).join('');
  if (c.content) return acpText(c.content);
  return '';
}
function fmtToolOut(raw, content) {
  if (typeof raw === 'string') return raw;
  if (raw && typeof raw === 'object') {
    if (typeof raw.output === 'string') return raw.output;
    if (typeof raw.stdout === 'string' || typeof raw.stderr === 'string') return [raw.stdout, raw.stderr].filter(Boolean).join('\n');
    if (typeof raw.content === 'string') return raw.content;
    if (typeof raw.text === 'string') return raw.text;
    if (typeof raw.errorMessage === 'string') return raw.errorMessage;
    if (typeof raw.error === 'string') return raw.error;
    if (typeof raw.message === 'string') return raw.message;
  }
  const fromContent = acpText(content);
  if (fromContent) return fromContent;
  if (raw == null) return '';
  try { return JSON.stringify(raw, null, 2); } catch { return String(raw); }
}
function codexText(it) {
  if (!it) return '';
  if (typeof it.text === 'string') return it.text;
  if (Array.isArray(it.summary)) return it.summary.map((x) => (typeof x === 'string' ? x : x && x.text ? x.text : '')).filter(Boolean).join('\n');
  if (typeof it.summary === 'string') return it.summary;
  if (Array.isArray(it.content)) return it.content.map((x) => (typeof x === 'string' ? x : x && x.text ? x.text : '')).filter(Boolean).join('\n');
  if (typeof it.content === 'string') return it.content;
  return '';
}
function emitStreamDelta(out, st, mapKey, kind, fullText) {
  const prev = st[mapKey] || '';
  if (!fullText || fullText === prev) return;
  if (fullText.startsWith(prev)) {
    const d = fullText.slice(prev.length);
    st[mapKey] = fullText;
    out.push({ k: 'delta', kind, text: d });
  } else {
    st[mapKey] = fullText;
    out.push({ k: 'delta', kind, text: fullText });
  }
}

// Provider output -> hub events. Each parser returns { ev: [...], text?: final text, error?: message }.
function parse(id, j, st) {
  const out = [];
  if (!st.itemText) st.itemText = {};
  if (!st.itemThink) st.itemThink = {};
  if (!st.finished) st.finished = new Set();
  if (id === 'codex') {
    if (j.type === 'item.started' || j.type === 'item.updated' || j.type === 'item.completed') {
      const it = j.item || {};
      const tid = it.id || ('cx' + Date.now());
      if (it.type === 'reasoning') {
        const txt = codexText(it);
        if (j.type === 'item.completed') {
          delete st.itemThink[tid];
          if (txt) out.push({ k: 'thinking', text: txt });
        } else if (txt) {
          emitStreamDelta(out, st.itemThink, tid, 'thinking', txt);
        }
      } else if (it.type === 'agent_message') {
        const txt = codexText(it);
        if (j.type === 'item.completed') {
          delete st.itemText[tid];
          if (txt) { out.push({ k: 'text', text: txt }); st.last = txt; }
        } else if (txt) {
          emitStreamDelta(out, st.itemText, tid, 'text', txt);
        }
      } else if (it.type === 'command_execution') {
        if (!st.started.has(tid)) { st.started.add(tid); out.push({ k: 'tool', id: tid, name: 'Bash', input: { command: it.command || '' } }); }
        if (j.type === 'item.completed' && !st.finished.has(tid)) { st.finished.add(tid); out.push({ k: 'toolres', id: tid, text: String(it.aggregated_output || '').slice(0, 6000), isError: it.exit_code != null && it.exit_code !== 0 }); }
      } else if (it.type === 'file_change') {
        const files = (it.changes || []).map((c) => c.path).join(', ');
        if (!st.started.has(tid)) { st.started.add(tid); out.push({ k: 'tool', id: tid, name: 'Edit', input: { file_path: files } }); }
        if (j.type === 'item.completed' && !st.finished.has(tid)) { st.finished.add(tid); out.push({ k: 'toolres', id: tid, text: (it.changes || []).map((c) => `${c.kind || 'update'} ${c.path}`).join('\n').slice(0, 6000) }); }
      } else if (it.type === 'mcp_tool_call') {
        if (!st.started.has(tid)) { st.started.add(tid); out.push({ k: 'tool', id: tid, name: `mcp__${it.server}__${it.tool}`, input: it.arguments || {} }); }
        if (j.type === 'item.completed' && !st.finished.has(tid)) { st.finished.add(tid); out.push({ k: 'toolres', id: tid, text: fmtToolOut(it.error || it.result).slice(0, 6000), isError: !!it.error }); }
      } else if (it.type === 'web_search') {
        if (!st.started.has(tid)) { st.started.add(tid); out.push({ k: 'tool', id: tid, name: 'WebSearch', input: { query: it.query || '' } }); }
        if (j.type === 'item.completed' && !st.finished.has(tid)) { st.finished.add(tid); out.push({ k: 'toolres', id: tid, text: fmtToolOut(it.result || it.output || '').slice(0, 6000) }); }
      } else if (it.type === 'todo_list' && Array.isArray(it.items)) {
        if (j.type === 'item.completed' || j.type === 'item.updated') out.push({ k: 'tool', id: tid, name: 'TodoWrite', input: { todos: it.items.map((x) => ({ content: x.text || '', status: x.completed ? 'completed' : 'pending' })) } });
      } else if (j.type === 'item.completed' && it.type === 'error' && it.message && !/unrecognized configuration/i.test(it.message)) {
        out.push({ k: 'notice', text: it.message });
      }
    } else if (j.type === 'turn.completed') { st.done = true; st.tokens = ((j.usage || {}).input_tokens || 0) + ((j.usage || {}).output_tokens || 0); }
    else if (j.type === 'turn.failed') return { ev: out, error: (j.error && j.error.message) || 'GPT turn failed' };
    else if (j.type === 'error' && j.message) st.err = j.message;
    return { ev: out };
  }
  if (id === 'gemini') { // Antigravity (agy) stream-json: init, step_update ..., result
    const su = j.event === 'step_update' ? j.step_update || {} : null;
    if (su) {
      const typ = String(su.step_type || su.type || '');
      const ti = su.tool_info && typeof su.tool_info === 'object' ? su.tool_info : null;
      const body = su.text || su.content || su.response || (su.message && su.message.text) || '';
      const tid = 'agy' + (su.step_index != null ? su.step_index : Date.now());
      if (su.thinking_delta || su.thought_delta) {
        const td = String(su.thinking_delta || su.thought_delta);
        st.thinkBuf = (st.thinkBuf || '') + td;
        out.push({ k: 'delta', kind: 'thinking', text: td });
      } else if (/think/i.test(typ) && body && su.state === 'DONE') {
        out.push({ k: 'thinking', text: String(body).slice(0, 8000) });
      }
      if (su.text_delta) {
        const td = String(su.text_delta);
        st.buf = (st.buf || '') + td;
        out.push({ k: 'delta', kind: 'text', text: td });
      }
      if (su.state === 'DONE' && /response|planner|model|text/i.test(typ)) {
        if (st.buf) { out.push({ k: 'text', text: st.buf }); st.last = st.buf; st.buf = ''; st.shown = true; }
        else if (body) { out.push({ k: 'text', text: String(body) }); st.last = String(body); st.shown = true; }
      } else if (/run_command|command/i.test(typ) || (ti && ti.name === 'run_command')) {
        const params = (ti && ti.parameters) || su.args || su.input || su.run_command || {};
        const cmd = params.CommandLine || params.command || su.command || '';
        const norm = normTool('run_command', Object.assign({}, params, cmd ? { CommandLine: cmd } : {}));
        if (!st.started.has(tid)) { st.started.add(tid); out.push({ k: 'tool', id: tid, name: norm.name, input: norm.input }); }
        if (su.state === 'DONE' && !st.finished.has(tid)) {
          st.finished.add(tid);
          const rawOut = (ti && ti.output != null ? ti.output : su.output) || '';
          const outStr = fmtToolOut(rawOut);
          out.push({ k: 'toolres', id: tid, text: outStr.slice(0, 6000), isError: /exit(?:ed)?(?: with)? code (?!0\b)-?\d+/i.test(outStr) || /error|fail/i.test(String(su.status || '')) });
        }
      } else if (/tool|read|write|edit|search|list|grep|glob/i.test(typ) || su.tool_name || (ti && ti.name)) {
        const rawName = String(su.tool_name || (ti && ti.name) || typ.replace(/^CORTEX_STEP_TYPE_/i, '').replace(/^tool_/i, '') || 'Tool');
        const params = (ti && ti.parameters) || su.args || su.input || (su.path ? { file_path: su.path } : su.command ? { command: su.command } : su.query ? { query: su.query } : {});
        const norm = normTool(rawName, params);
        if (!st.started.has(tid)) { st.started.add(tid); out.push({ k: 'tool', id: tid, name: norm.name, input: norm.input }); }
        if (su.state === 'DONE' && !st.finished.has(tid)) {
          st.finished.add(tid);
          const rawOut = ti && ti.output != null ? ti.output : (su.output != null ? su.output : su.summary || '');
          const outStr = fmtToolOut(rawOut);
          out.push({ k: 'toolres', id: tid, text: outStr.slice(0, 6000), isError: /error|fail/i.test(String(su.status || '')) || /^Error\b/i.test(outStr) });
        }
      }
    } else if (j.event === 'result' && j.result) {
      const r = j.result; st.done = true; st.tokens = (r.usage && r.usage.total_tokens) || 0;
      if (r.status && r.status !== 'DONE' && r.status !== 'SUCCESS' && r.status !== 'OK' && (r.error || r.status === 'ERROR')) return { ev: out, error: r.error || 'Gemini turn failed' };
      if (st.buf) { out.push({ k: 'text', text: st.buf }); st.last = r.response ? String(r.response) : st.buf; st.buf = ''; st.shown = true; }
      else if (r.response && !st.shown) { out.push({ k: 'text', text: String(r.response) }); st.last = String(r.response); st.shown = true; }
      else if (r.response) st.last = String(r.response);
    }
    return { ev: out };
  }
  // cursor and grok (Claude-like stream-json; matches cursor-agent 9698.index.js serializer)
  if (j.type === 'error') { st.err = j.message || (j.error && j.error.message) || 'error'; return { ev: out, error: st.err }; }
  if (j.type === 'thinking') {
    if (j.subtype === 'delta' && j.text) {
      st.thinkBuf = (st.thinkBuf || '') + j.text;
      out.push({ k: 'delta', kind: 'thinking', text: j.text });
    } else if (j.subtype === 'completed') {
      if (st.thinkBuf) { out.push({ k: 'thinking', text: st.thinkBuf }); st.thinkBuf = ''; }
      else if (j.text) out.push({ k: 'thinking', text: String(j.text) });
    } else if (j.text) {
      out.push({ k: 'thinking', text: String(j.text) });
    }
    return { ev: out };
  }
  if ((j.type === 'text' || j.type === 'message' || j.type === 'assistant_message') && (j.text || typeof j.content === 'string')) {
    const x = j.text || j.content;
    if (j.delta || j.partial) { st.buf = (st.buf || '') + x; out.push({ k: 'delta', kind: 'text', text: x }); }
    else { out.push({ k: 'text', text: x }); st.last = x; }
    return { ev: out };
  }
  if (j.type === 'tool_use' && j.name) {
    const norm = normTool(j.name, j.input || j.arguments || {});
    out.push({ k: 'tool', id: j.id || j.tool_id, name: norm.name, input: norm.input });
    return { ev: out };
  }
  if (j.type === 'tool_result') {
    const raw = typeof j.content === 'string' ? j.content : (j.output != null ? j.output : j.content);
    out.push({ k: 'toolres', id: j.tool_use_id || j.id || j.tool_id, text: fmtToolOut(raw).slice(0, 6000), isError: !!j.is_error });
    return { ev: out };
  }
  if (j.type === 'assistant' && j.message) {
    const parts = j.message.content || [];
    const isSummary = !!(j.model_call_id || !j.timestamp_ms);
    for (const b of parts) {
      if (b.type === 'thinking' && (b.thinking || b.text)) {
        out.push({ k: 'thinking', text: b.thinking || b.text });
      } else if (b.type === 'text' && b.text) {
        if (!isSummary && !(st.buf && b.text === st.buf)) {
          st.buf = (st.buf || '') + b.text;
          out.push({ k: 'delta', kind: 'text', text: b.text });
        } else {
          st.buf = '';
          out.push({ k: 'text', text: b.text });
          st.last = b.text;
        }
      }
    }
    return { ev: out };
  }
  if (j.type === 'tool_call') {
    const tc = j.tool_call || {};
    const key = tc.tool && tc.tool.case ? tc.tool.case : (Object.keys(tc).find((x) => x !== 'tool') || Object.keys(tc)[0] || 'tool');
    const v = (tc.tool && tc.tool.value) || tc[key] || {};
    const norm = normTool(key, v.args || v.input || {});
    if (j.subtype === 'started') {
      if (!st.started.has(j.call_id)) { st.started.add(j.call_id); out.push({ k: 'tool', id: j.call_id, name: norm.name, input: norm.input }); }
    } else if (j.subtype === 'completed' && !st.finished.has(j.call_id)) {
      if (!st.started.has(j.call_id)) { st.started.add(j.call_id); out.push({ k: 'tool', id: j.call_id, name: norm.name, input: norm.input }); }
      st.finished.add(j.call_id);
      const r = v.result || {};
      const hasErr = !!r.error || (r.result && r.result.case && r.result.case !== 'success');
      const payload = r.error || r.success || (r.result && r.result.value) || r;
      out.push({ k: 'toolres', id: j.call_id, text: fmtToolOut(payload).slice(0, 6000), isError: hasErr });
    }
  } else if (j.type === 'result') {
    st.done = true;
    const u = j.usage || {};
    if (u.inputTokens || u.outputTokens) st.tokens = (u.inputTokens || 0) + (u.outputTokens || 0) + (u.cacheWriteTokens || 0);
    if (j.is_error) return { ev: out, error: j.result || 'Cursor turn failed' };
    if (j.result) st.last = j.result;
  }
  return { ev: out };
}

const LIMIT = /usage limit|rate.?limit|quota|exhausted|resource_exhausted|429|too many requests|credits/i;
function untilFrom(t) {
  const m = /try again (?:at|in) ([^.]+?)(?:\.|$)/i.exec(t || '');
  if (m) { const d = Date.parse(m[1].replace(/(\d)(st|nd|rd|th)/, '$1')); if (d > Date.now()) return d; const h = /(\d+)\s*(hour|minute|min)/i.exec(m[1]); if (h) return Date.now() + (+h[1]) * (/hour/i.test(h[2]) ? 3600e3 : 60e3); }
  return Date.now() + 60 * 60e3;
}

// One turn on another AI. Uses the runner's own plumbing (events, status, queue, stop) so the chat behaves the same.
// Gemini runs through `agy acp` (JSON-RPC stdio) because `agy --print --output-format stream-json` never emits thinking
// text, whereas `agy acp` streams live `agent_thought_chunk`, `agent_message_chunk`, full tool args/outputs and usage.
function run(runner, s, r, prompt, opts = {}) {
  const sid = s.id; const id = r.external; const p = P[id]; const f = p.find();
  if (!f) { runner.emitEv(sid, { k: 'error', text: `${p.name} is not installed on this PC.` }); return Promise.resolve({ ok: false }); }
  const proj = store.project(s.projectId);
  const cwd = s.cwd || (proj && proj.path) || store.SCRATCH;
  const model = modelOf(id), effort = effortFor(id, s.effort);
  let temp = null; try { temp = require('./tempstore').forChat(sid); if (temp) s.disposable = true; } catch {}
  const text = seed(s, prompt, p.name, temp);
  const acct = r.extAcct ? ext.get(r.extAcct) : ext.pickFor(id);
  const env = Object.assign({}, process.env, p.env(), ext.env(acct), temp ? require('./tempstore').env(temp) : {}, f.electronNode ? { ELECTRON_RUN_AS_NODE: '1' } : {});
  for (const k of Object.keys(env)) if (/^(CLAUDECODE|CLAUDE_CODE_|ANTHROPIC_)/.test(k)) delete env[k];
  const useAcp = id === 'gemini' && !opts.noAcp;
  let args = useAcp ? ['acp'] : p.args({ cwd, model, effort });
  let stdin = useAcp ? '' : text;
  if (!useAcp && id === 'gemini') { args[1] = text; stdin = ''; } // the prompt goes in -p (no shell, so no quoting trouble)
  if (id === 'cursor') { args.push(text); stdin = ''; }
  const child = spawn(f.exe, [...f.pre, ...args], { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  runner.procs.set(sid, child);
  try { require('./proctrack').track('hub:' + sid, child.pid, { kind: s.kind || 'chat', sid, title: s.title }); } catch {}
  s.started = true; s.turns = (s.turns || 0) + 1; s.currentPrompt = prompt; s.interrupted = false; s.model = r.model; s.turnStartAt = Date.now();
  s.autoDone = false; s.limitHit = false; s.lastResultError = false; delete s.recovering; delete s.quotaWait;
  runner.setStatus(s, 'running'); store.save(); runner.emit('state');
  const st = { started: new Set(), finished: new Set(), last: '', buf: '', thinkBuf: '', itemText: {}, itemThink: {}, err: '', done: false, tokens: 0 };
  let buf = '', errBuf = '', failed = null;
  let acpSid = null, acpPromptSent = false, acpEnding = false, acpEndTimer = null;
  const acpSend = (obj) => { try { if (child.stdin && !child.stdin.destroyed) child.stdin.write(JSON.stringify(obj) + '\n'); } catch {} };
  const acpEnd = () => {
    if (acpEnding) return; acpEnding = true;
    try { if (child.stdin && !child.stdin.destroyed) child.stdin.end(); } catch {}
    acpEndTimer = setTimeout(() => { try { child.kill(); } catch {} }, 1500);
  };
  const flushThink = () => { if (st.thinkBuf) { runner.emitEv(sid, { k: 'thinking', text: st.thinkBuf }); st.thinkBuf = ''; } };
  const flushText = () => { if (st.buf) { runner.emitEv(sid, { k: 'text', text: st.buf }); st.last = st.buf; st.buf = ''; } };
  const flushCodex = () => {
    for (const [k, v] of Object.entries(st.itemThink)) { if (v) runner.emitEv(sid, { k: 'thinking', text: v }); delete st.itemThink[k]; }
    for (const [k, v] of Object.entries(st.itemText)) { if (v) { runner.emitEv(sid, { k: 'text', text: v }); st.last = v; } delete st.itemText[k]; }
  };
  const handleAcp = (j) => {
    if (j.id === 1) {
      if (j.error) { failed = j.error.message || 'Gemini ACP init failed'; acpEnd(); return; }
      acpSend({ jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd, mcpServers: [] } });
      return;
    }
    if (j.id === 2) {
      if (j.error || !j.result || !j.result.sessionId) { failed = (j.error && j.error.message) || 'Gemini ACP session failed'; acpEnd(); return; }
      acpSid = j.result.sessionId;
      const avail = (j.result.models && j.result.models.availableModels) || [];
      const now = (j.result.models && j.result.models.currentModelId) || '', want = p.modelFor(model || now, effort);
      if (want && want !== now && (!avail.length || avail.some((m) => m.modelId === want))) {
        acpSend({ jsonrpc: '2.0', id: 21, method: 'session/set_model', params: { sessionId: acpSid, modelId: want } });
      } else {
        acpPromptSent = true;
        acpSend({ jsonrpc: '2.0', id: 3, method: 'session/prompt', params: { sessionId: acpSid, prompt: [{ type: 'text', text }] } });
      }
      return;
    }
    if (j.id === 21) {
      acpPromptSent = true;
      acpSend({ jsonrpc: '2.0', id: 3, method: 'session/prompt', params: { sessionId: acpSid, prompt: [{ type: 'text', text }] } });
      return;
    }
    if (j.method === 'session/request_permission') {
      const optsList = (j.params && j.params.options) || [];
      const allow = optsList.find((o) => /allow_once/i.test(o.kind || '')) || optsList.find((o) => /allow_always/i.test(o.kind || '')) || optsList.find((o) => /allow/i.test(o.optionId || o.kind || o.name || '')) || optsList[0];
      acpSend({ jsonrpc: '2.0', id: j.id, result: { outcome: { outcome: 'selected', optionId: allow ? allow.optionId : 'allow' } } });
      return;
    }
    if (j.method === 'session/update' && j.params && j.params.update) {
      const u = j.params.update;
      const su = u.sessionUpdate;
      if (su === 'agent_thought_chunk') {
        const chunk = acpText(u.content);
        if (chunk) {
          flushText();
          st.thinkBuf += chunk;
          runner.emitEv(sid, { k: 'delta', kind: 'thinking', text: chunk }, false);
        }
      } else if (su === 'agent_message_chunk') {
        const chunk = acpText(u.content);
        if (chunk) {
          flushThink();
          st.buf += chunk;
          runner.emitEv(sid, { k: 'delta', kind: 'text', text: chunk }, false);
        }
      } else if (su === 'tool_call' || su === 'tool_call_update') {
        const tid = u.toolCallId || ('acp' + Date.now());
        if (!st.started.has(tid)) {
          flushThink(); flushText();
          st.started.add(tid);
          const norm = normTool(u.name || u.kind || 'Tool', u.args || u.rawInput || {});
          runner.emitEv(sid, { k: 'tool', id: tid, name: norm.name, input: norm.input });
        }
        if ((u.status === 'completed' || u.status === 'failed') && !st.finished.has(tid)) {
          st.finished.add(tid);
          const outStr = fmtToolOut(u.rawOutput, u.content);
          const badExit = u.rawOutput && typeof u.rawOutput === 'object' && u.rawOutput.exit_code != null && u.rawOutput.exit_code !== 0;
          runner.emitEv(sid, { k: 'toolres', id: tid, text: outStr.slice(0, 6000), isError: u.status === 'failed' || !!badExit });
        }
      } else if (su === 'usage_update') {
        if (u.used > 0 && u.used !== s.ctx) { s.ctx = u.used; runner.emit('state'); }
        const tu = u._meta && u._meta.antigravity && u._meta.antigravity.turnUsage;
        if (tu && tu.totalTokens) st.tokens = tu.totalTokens;
      }
      return;
    }
    if (j.id === 3) {
      flushThink(); flushText();
      if (j.error) failed = j.error.message || (j.error.data && j.error.data.message) || 'Gemini turn failed';
      else {
        st.done = true;
        const u = j.result && j.result.usage;
        if (u) st.tokens = u.totalTokens || ((u.inputTokens || 0) + (u.outputTokens || 0)) || st.tokens;
      }
      acpEnd();
    }
  };
  const handle = (line) => {
    let j; try { j = JSON.parse(line); } catch { return; }
    if (useAcp) { handleAcp(j); return; }
    const res = parse(id, j, st);
    for (const e of res.ev) {
      if (e.k === 'delta') {
        if (e.kind === 'text') flushThink();
        runner.emitEv(sid, { k: 'delta', kind: e.kind || 'text', text: e.text }, false);
        continue;
      }
      if (e.k === 'thinking') { st.thinkBuf = ''; runner.emitEv(sid, e); continue; }
      if (e.k === 'text') { st.buf = ''; flushThink(); runner.emitEv(sid, e); continue; }
      if (e.k === 'tool') { flushThink(); flushText(); runner.emitEv(sid, e); continue; }
      runner.emitEv(sid, e);
    }
    if (res.error) failed = res.error;
  };
  child.stdout.on('data', (d) => { buf += d.toString('utf8'); let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (l) handle(l); } });
  child.stderr.on('data', (d) => { errBuf += d.toString('utf8'); if (errBuf.length > 20000) errBuf = errBuf.slice(-20000); });
  child.on('error', (e) => { errBuf += String(e); });
  const t0 = Date.now();
  return new Promise((resolve) => {
    child.on('close', async (code) => {
      if (acpEndTimer) clearTimeout(acpEndTimer);
      if (buf.trim()) handle(buf.trim());
      flushThink(); flushText(); flushCodex();
      runner.procs.delete(sid);
      if (runner.quitting) { resolve({ ok: false, interrupted: true }); return; }
      s.currentPrompt = null;
      const stopped = s.stopRequested; s.stopRequested = false;
      const steer = s.steer; s.steer = false;
      if (useAcp && !stopped && !acpPromptSent && !st.done && !LIMIT.test(String(failed || '') + errBuf) && !/not signed in|not logged in|unauthori[sz]ed|401/i.test(String(failed || '') + errBuf)) {
        runner.emitEv(sid, { k: 'notice', text: `Gemini ACP unavailable (${clip(failed || errBuf || 'exit ' + code, 140)}); falling back to stream-json.` });
        resolve(await run(runner, s, r, prompt, Object.assign({}, opts, { noAcp: true })));
        return;
      }
      const err = failed || st.err || (!stopped && code !== 0 && !st.done ? (errBuf.trim().split('\n').filter((l) => !/^\s*at |DeprecationWarning|ExperimentalWarning/.test(l)).slice(-6).join('\n') || `${p.name} exited with code ${code}`) : null);
      const errored = !stopped && !!err && !(st.done && !failed);
      require('./openasks').end(s, { answered: !stopped && !errored, errored, stopped, steered: steer });
      if (errored) {
        s.lastResultError = true;
        const signOut = /not signed in|not logged in|unauthori[sz]ed|401|invalid api key|api key not valid/i.test(err);
        if (acct && signOut) ext.cool(acct.id, Date.now() + 60 * 60e3, 'not signed in: ' + clip(err, 120));
        if (LIMIT.test(err) || signOut) {
          if (acct && !signOut) ext.cool(acct.id, untilFrom(err), clip(err, 200));
          runner.emitEv(sid, { k: 'notice', text: `${p.name}${acct ? ' (' + acct.label + ')' : ''} ${signOut ? 'is not signed in' : 'is out of quota'} (${clip(err, 160)}).` });
          // The next account of the same AI first, then (Auto only) the next other AI that is ready.
          const tried = (opts.extTried || []).concat(acct ? [acct.id] : []);
          if ((opts.extTries || 0) < 4 && ext.pickFor(id, tried)) { const r2 = route(id, [`trying another ${p.name} account`], tried); runner.emitEv(sid, { k: 'route', tier: 'ext', model: r2.model, account: r2.account.label, accountId: r2.account.id, color: r2.account.color, reasons: r2.reasons }); resolve(await run(runner, s, r2, prompt, Object.assign({}, opts, { extTries: (opts.extTries || 0) + 1, extTried: tried }))); return; }
          if ((!s.modelMode || s.modelMode === 'auto') && (opts.extTries || 0) < 4) {
            const next = cfg().order.concat(IDS).find((x) => x !== id && ready(x));
            if (next) { const r2 = route(next, [`${p.name} is out of quota: trying ${P[next].name}`]); runner.emitEv(sid, { k: 'route', tier: 'ext', model: r2.model, account: r2.account.label, accountId: r2.account.id, color: r2.account.color, reasons: r2.reasons }); resolve(await run(runner, s, r2, prompt, Object.assign({}, opts, { extTries: (opts.extTries || 0) + 1 }))); return; }
          }
        }
        runner.emitEv(sid, { k: 'error', text: `${p.name}: ${clip(err, 1500)}` });
      } else if (!stopped) {
        runner.emitEv(sid, { k: 'result', ok: true, text: st.last || '', tokens: st.tokens, ms: Date.now() - t0 });
        if (st.last) s.extNote = { name: p.name + (model ? ` (${model})` : ''), text: clip(st.last, 1500) };
      }
      if (stopped && steer) runner.emitEv(sid, { k: 'notice', text: 'Interrupted to take your new message.' });
      try { runner.noteTurnEnd(s, stopped, errored); } catch {}
      const next = (!stopped || steer) ? runner.takeNext(s) : null;
      if (!runner.procs.has(sid)) runner.setStatus(s, errored ? 'error' : 'idle');
      store.save(); runner.emit('state');
      if (next) runner.send(sid, next.prompt, Object.assign({}, next.opts, { silentUser: false }));
      else runner.emit('turn-done', sid, { ok: !errored, text: st.last || '' });
      resolve({ ok: !errored });
    });
    child.stdin.on('error', () => {});
    if (useAcp) {
      acpSend({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: {} } });
    } else {
      child.stdin.end(stdin);
    }
  });
}

// Settings > Other AIs > Test: one tiny turn, outside any chat.
function test(arg) {
  const acct = ext.get(arg) || ext.pickFor(arg) || ext.ofProvider(arg)[0];
  const id = acct ? acct.provider : arg;
  const p = P[id]; const f = p && p.find(); if (!f) return Promise.resolve({ ok: false, error: 'not installed' });
  if (!acct) return Promise.resolve({ ok: false, error: 'no account added' });
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-ext-'));
  let args = p.args({ cwd, model: modelOf(id), effort: effortFor(id, 'low') }); let stdin = 'Reply with only the word pong.';
  if (id === 'gemini') { args[1] = stdin; stdin = ''; }
  if (id === 'cursor') { args.push(stdin); stdin = ''; }
  const env = Object.assign({}, process.env, p.env(), ext.env(acct), f.electronNode ? { ELECTRON_RUN_AS_NODE: '1' } : {});
  for (const k of Object.keys(env)) if (/^(CLAUDECODE|CLAUDE_CODE_|ANTHROPIC_)/.test(k)) delete env[k];
  return new Promise((resolve) => {
    const c = spawn(f.exe, [...f.pre, ...args], { cwd, env, windowsHide: true });
    const st = { started: new Set(), last: '', buf: '', err: '' }; let out = '', err = '', fail = null; const t0 = Date.now();
    const timer = setTimeout(() => { try { c.kill(); } catch {} }, 120000);
    c.stdout.on('data', (d) => { out += d; });
    c.stderr.on('data', (d) => { err += d; });
    c.on('error', (e) => { err += String(e); });
    c.on('close', (code) => {
      clearTimeout(timer);
      for (const l of out.split('\n')) { let j; try { j = JSON.parse(l); } catch { continue; } const r = parse(id, j, st); if (r.error) fail = r.error; }
      const text = (st.last || st.buf || '').trim();
      const e = fail || st.err || (code !== 0 && !text ? err.trim().split('\n').slice(-3).join(' ') : '');
      if (e && LIMIT.test(e)) ext.cool(acct.id, untilFrom(e), clip(e, 200));
      else if (text && !fail) ext.update(acct.id, { clearCooldown: true });
      const res = text && !fail ? { ok: true, text: clip(text, 200), ms: Date.now() - t0 } : { ok: false, error: clip(e || 'no answer', 400) };
      ext.noteTest(acct.id, res); resolve(res);
    });
    c.stdin.on('error', () => {}); c.stdin.end(stdin);
  });
}

module.exports = { _test: { P, effortFor }, ext, IDS, P, cfg, status, set, info, ready, isExt, pick, forced, route, run, noteFor, test, account };
