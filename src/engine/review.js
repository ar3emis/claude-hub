'use strict';
// Review gallery: every video and image your sessions produced, grouped by session, for viewing inside the hub.
// Media paths are mined from the tail of each Claude Code transcript (all hub accounts plus the desktop's own
// session folder). Only files that still exist and are recent are kept. Results are cached per transcript.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const store = require('./store');

const VID = new Set(['.mp4', '.mov', '.webm', '.mkv', '.m4v']);
const IMG = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp']);
const EXT = [...VID, ...IMG].map((e) => e.slice(1)).join('|');
const RX = new RegExp(`(?<![A-Za-z])[A-Za-z]:[\\\\/][^"<>|*?\\r\\n\\t]{3,260}?\\.(?:${EXT})(?![A-Za-z0-9])`, 'gi');
const SKIP = /(\\Saved\\(Logs|Crashes|Autosaves)|\\Intermediate\\|\\node_modules\\|\\\.git\\|__pycache__|\\Content\\|\\Binaries\\|\\DerivedDataCache\\|\\thumbs\\|workboard\\review|\\\.claude[^\\]*\\(projects|plugins|cache)|\\AppData\\Local\\Temp\\claude\\|\\ShaderDebugInfo\\|thumbnail|favicon|\bicons?\b|\\ClaudeHub\\thumbs)/i;
const TAIL = 6 * 1024 * 1024;
const HEAD = 96 * 1024;
const MAX_PER_SESSION = 300;
const CACHE_FILE = path.join(store.DIR, 'review-cache.json');

let cache = null;
function loadCache() { if (!cache) { try { cache = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')); } catch { cache = {}; } } return cache; }
let saveT = null;
// About 20 MB: written at most twice a minute and without holding up the window.
function saveCache() { if (!saveT) saveT = setTimeout(() => { saveT = null; fsp.writeFile(CACHE_FILE, JSON.stringify(cache)).catch(() => {}); }, 30e3); saveT.unref && saveT.unref(); }

const kindOf = (p) => { const e = path.extname(p).toLowerCase(); return VID.has(e) ? 'video' : IMG.has(e) ? 'image' : null; };
const isMedia = (p) => !!kindOf(p);

async function readSlice(file, start, len) {
  const fh = await fsp.open(file, 'r');
  try { const b = Buffer.alloc(len); const { bytesRead } = await fh.read(b, 0, len, start); return b.subarray(0, bytesRead).toString('utf8'); } finally { await fh.close(); }
}

// Title for a transcript: the hub's own title if it ran here, else the summary line or the first thing the user asked.
function titleFrom(head) {
  let first = '';
  for (const line of head.split('\n')) {
    if (!line.trim()) continue;
    let j; try { j = JSON.parse(line); } catch { continue; }
    if (j.type === 'summary' && j.summary) return j.summary;
    if (!first && j.type === 'user' && j.message) {
      const c = j.message.content;
      const t = typeof c === 'string' ? c : Array.isArray(c) ? (c.find((x) => x.type === 'text') || {}).text : '';
      if (t && !/^<|^Caveat:|command-name/.test(t.trim())) first = t.trim();
    }
  }
  return first.replace(/\s+/g, ' ').slice(0, 90);
}

// A real prompt from the user (not a tool result, reminder, command echo or background notification): starts a new turn.
function userText(j) {
  if (j.type !== 'user' || !j.message || j.isMeta || j.isSidechain) return null;
  const c = j.message.content;
  let t = null;
  if (typeof c === 'string') t = c;
  else if (Array.isArray(c)) { if (c.some((x) => x.type === 'tool_result')) return null; const x = c.find((y) => y.type === 'text'); t = x ? x.text : null; }
  if (t == null || /^\s*<(command|local-command|system-reminder|task-notification|bash-|user-memory)/.test(t) || /^Caveat:/.test(t)) return null;
  return t;
}
function pathsIn(text) {
  const out = [];
  for (const m of text.matchAll(RX)) { let q = m[0]; if (/%[0-9a-f]{2}/i.test(q) && /file:\/{2,3}$/i.test(text.slice(Math.max(0, m.index - 8), m.index))) { try { q = decodeURIComponent(q); } catch {} } const p = q.replace(/[\\/]+/g, '\\'); if (!SKIP.test(p)) out.push(p); }
  return out;
}

// What a transcript produced. "finals" are the files Claude named to the user in its own messages;
// everything else it touched along the way (frames, test renders, contact sheets) is a working file.
// The whole transcript is read once, then only what was appended since (transcripts only grow). Before 2026-12-11
// only the last 6 MB was read, so long chats (80-570 MB) lost every image and video made before their last hours.
const CHUNK = 3 * 1024 * 1024; // 2026-12-21: 16 MB chunks held the main thread for seconds at a time
const MAX_PATHS = 4000;
async function mine(file, st, opts = {}) {
  const c = loadCache();
  // v7 (2026-12-21): a final is a file named in the turn's closing report (text after the turn's last tool call), not
  // every path Claude mentioned along the way: progress notes between tool calls name drafts, frames and test renders.
  const key = 'v7|' + file;
  let r = c[key];
  if (r && r.size === st.size && r.mtime === Math.floor(st.mtimeMs)) return r;
  if (!r || st.size < r.off) r = { off: 0, size: 0, mtime: 0, all: [], fin: [], cur: [], finals: [], turn: 0, cwd: '', named: '', title: '' };
  const all = new Set(r.all); const finals = new Map((r.fin || []).map((f) => [f.p.toLowerCase(), f]));
  let cur = r.cur || []; // paths named since the turn's last tool call: the closing report so far
  const commit = () => { for (const f of cur) finals.set(f.p.toLowerCase(), f); cur = []; };
  if (!r.off) {
    const head = await readSlice(file, 0, Math.min(HEAD, st.size));
    const card = /\\?"task\\?":\s*\\?"((?:[^"\\]|\\.){4,160}?)\\?"/.exec(head);
    r.title = (/Workboard worker/.test(head.slice(0, 4000)) && card ? card[1].replace(/\\+"/g, '"') : '') || titleFrom(head);
  }
  let off = r.off;
  while (off < st.size) {
    const len = Math.min(CHUNK, st.size - off);
    const text = await readSlice(file, off, len);
    const lastNl = text.lastIndexOf('\n');
    if (lastNl < 0 && off + len < st.size) { off += len; continue; } // one giant line: skip it
    const body = lastNl < 0 ? text : text.slice(0, lastNl);
    for (const line of body.split('\n')) {
      if (!line || line.length < 20) continue;
      if (line.includes('"cwd"')) { const m = /"cwd":"((?:[^"\\]|\\.)*)"/.exec(line); if (m) { try { r.cwd = JSON.parse(`"${m[1]}"`); } catch {} } }
      if (line.includes('-title"')) { const m = /"type":"(?:custom-title|ai-title)"[^\n]*?"(?:customTitle|aiTitle|title)":"((?:[^"\\]|\\.)*)"/.exec(line); if (m) { try { r.named = JSON.parse(`"${m[1]}"`); } catch {} } }
      const media = /\.(?:mp4|mov|webm|mkv|m4v|png|jpe?g|gif|webp)/i.test(line);
      const maybeUser = line.startsWith('{"') && line.includes('"type":"user"');
      const maybeTool = !media && line.includes('"type":"tool_use"') && line.includes('"type":"assistant"') && !line.includes('"isSidechain":true');
      if (maybeTool) { cur = []; continue; } // Claude went on working: what it named before was a progress note
      if (!media && !maybeUser) continue;
      if (media) for (const p of pathsIn(line.replace(/\\\\/g, '\\'))) { all.delete(p); all.add(p); }
      let j; try { j = JSON.parse(line); } catch { continue; }
      if (userText(j) != null) { commit(); r.turn++; continue; }
      if (opts.sub) continue; // a subagent's own messages are not handed to you; its files are working files
      if (j.type === 'assistant' && !j.isSidechain && j.message && Array.isArray(j.message.content)) {
        for (const b of j.message.content) {
          if (b.type === 'tool_use') cur = [];
          else if (b.type === 'text' && b.text) for (const p of pathsIn(b.text)) cur.push({ p, turn: r.turn, t: Date.parse(j.timestamp) || 0 });
        }
      }
    }
    off += lastNl < 0 ? len : lastNl + 1;
    await new Promise((res) => setImmediate(res)); // keep the window responsive while a big transcript is read
  }
  // The turn still open (or the last one) counts with what its closing report has named so far.
  const view = new Map(finals); for (const f of cur) view.set(f.p.toLowerCase(), f);
  for (const f of view.values()) all.add(f.p);
  let arr = [...all]; if (arr.length > MAX_PATHS) arr = arr.slice(-MAX_PATHS); // newest mentions are last
  Object.assign(r, { off, size: st.size, mtime: Math.floor(st.mtimeMs), all: arr, fin: [...finals.values()].slice(-MAX_PATHS), cur, finals: [...view.values()].slice(-MAX_PATHS) });
  r.title = r.named || r.title;
  for (const k of Object.keys(c)) if (k !== key && k.endsWith('|' + file)) delete c[k]; // older versions' entries
  c[key] = r; saveCache();
  return r;
}

const THERE = new Set(); // account folders seen on disk: they do not go away again, and roots() is asked for all the time
function roots() {
  const seen = new Set(); const out = [];
  const add = (dir, label, color, id) => { const k = dir.toLowerCase(); if (seen.has(k) || (!THERE.has(k) && !fs.existsSync(path.join(dir, 'projects')))) return; THERE.add(k); seen.add(k); out.push({ dir, label, color, id }); };
  for (const a of store.state.accounts) add(a.configDir, a.label, a.color, a.id);
  add(path.join(os.homedir(), '.claude'), 'Claude desktop', '#8a877f', null);
  return out;
}
const decodeProj = (sub) => sub.replace(/^([A-Za-z])--/, '$1:\\').replace(/-/g, '\\');

const KNOWN = new Map(); // transcript id -> where it lives, so its chat can be continued in the hub
// Numbered frames of an image sequence (00179.png, shot_0042.jpg): listed after everything else.
const FRAME = /^(?:.*[_\-. ])?\d{3,}\.(?:png|jpe?g|webp)$/i;
const PREVIEW = /(^|[_\-. ])(preview|proxy|draft|lowres|low)([_\-. ]|$)/i;
// Plainly not a deliverable, even when named in a report (Review media > Working & references).
const DRAFT_DIR = /\\(disposable|claude-?temp|drafts?|wip|work|working|tmp|temp|frames?|stills?|previews?|checks?|tests?|contact[_ -]?sheets?|refs?|references?|scratch|intermediates?)\\|\\ClaudeHub\\pastes\\|\\AppData\\Local\\Temp\\/i;
const DRAFT_NAME = /(^|[_\-. ])(draft|preview|proxy|test|check|frame|still|contact|contactsheet|sheet|thumb|ref|reference|lowres|wip|probe|debug|compare|comparison|scratch)s?([_\-. \d]|$)/i;
// Same deliverable in another version or quality: Foo_v14_4K.mp4, Foo_v15_4K.mp4 and Foo_v15_1080p_preview.mp4 share a key.
const vkey = (n) => n.toLowerCase().replace(/\.[^.]+$/, '').replace(PREVIEW, '$1').replace(/[_\-. ]?(\d{3,4}p|[248]k|v?\d+)(?=[_\-. ]|$)/g, '').replace(/[_\-. ]+$/, '');
const better = (a, b) => (a.turn !== b.turn ? a.turn > b.turn : PREVIEW.test(a.name) !== PREVIEW.test(b.name) ? !PREVIEW.test(a.name) : a.mtime > b.mtime);

const SCANS = new Map(); // one scan at a time for each period: a second asker gets the same answer
function scan({ days = 14 } = {}) {
  if (!SCANS.has(days)) SCANS.set(days, scanNow(days).finally(() => SCANS.delete(days)));
  return SCANS.get(days);
}
async function scanNow(days) {
  const cutoff = Date.now() - days * 86400e3;
  const bySession = new Map(store.state.sessions.filter((s) => s.cliSessionId).map((s) => [s.cliSessionId, s]));
  const reviewed = store.state.settings.reviewed || {};
  const raw = [];
  for (const r of roots()) {
    let subs = []; try { subs = await fsp.readdir(path.join(r.dir, 'projects')); } catch {}
    for (const sub of subs) {
      let files = []; try { files = (await fsp.readdir(path.join(r.dir, 'projects', sub))).filter((f) => f.endsWith('.jsonl')); } catch {}
      for (const f of files) {
        const full = path.join(r.dir, 'projects', sub, f);
        let st; try { st = await fsp.stat(full); } catch { continue; }
        if (st.mtimeMs < cutoff) continue;
        let m; try { m = await mine(full, st); } catch { continue; }
        // Its subagents (Task / Agent tool) keep their own transcripts beside it; what they made belongs to this chat.
        const sd = path.join(r.dir, 'projects', sub, f.replace(/\.jsonl$/, ''), 'subagents');
        let subs2 = []; try { subs2 = (await fsp.readdir(sd)).filter((x) => x.endsWith('.jsonl')); } catch {}
        if (subs2.length) {
          const extra = new Set();
          for (const x of subs2) { const sf = path.join(sd, x); let ss; try { ss = await fsp.stat(sf); } catch { continue; } if (ss.mtimeMs < cutoff) continue; try { for (const p of (await mine(sf, ss, { sub: true })).all) extra.add(p); } catch {} }
          if (extra.size) { const seenP = new Set(m.all.map((p) => p.toLowerCase())); m = Object.assign({}, m, { all: [...[...extra].filter((p) => !seenP.has(p.toLowerCase())), ...m.all] }); }
        }
        if (!m.all || !m.all.length) continue;
        raw.push({ r, sub, f, full, st, m });
      }
    }
  }
  // The same conversation can sit under two accounts (a chat moved to another account keeps a copy of its
  // transcript, and both copies can keep growing): show it once, under the newest copy, with what every copy
  // handed over. Turn numbers differ between copies, so merged finals are ordered by when they were handed over.
  const byId = new Map();
  for (const x of raw) { const a = byId.get(x.f) || []; a.push(x); byId.set(x.f, a); }
  for (const [, copies] of byId) {
    if (copies.length < 2) continue;
    copies.sort((a, b) => b.st.mtimeMs - a.st.mtimeMs);
    const keep = copies[0]; const all = new Set(); const fin = new Map();
    for (const c of copies) {
      for (const p of c.m.all) all.add(p);
      for (const q of c.m.finals) { const k = q.p.toLowerCase(); const t = q.t || 0; const o = fin.get(k); if (!o || t > o.turn) fin.set(k, { p: q.p, t, turn: t }); }
    }
    keep.m = Object.assign({}, keep.m, { all: [...all], finals: [...fin.values()] });
    for (const c of copies.slice(1)) raw.splice(raw.indexOf(c), 1);
  }
  // Each file belongs to one session: the one that handed it over as a final, else the newest that touched it.
  const owner = new Map();
  for (const x of raw) {
    const fin = new Set(x.m.finals.map((q) => q.p.toLowerCase()));
    for (const p of x.m.all) {
      const k = p.toLowerCase(); const o = owner.get(k); const isFin = fin.has(k);
      if (!o || (isFin && !o.fin) || (isFin === o.fin && x.st.mtimeMs > o.t)) owner.set(k, { x, fin: isFin, t: x.st.mtimeMs });
    }
  }
  const groups = [];
  // Look every file up once, 16 at a time, and remember the answer for a few minutes: media often sits on slow hard disks.
  const want = []; for (const x of raw) { for (const p of x.m.all) { const k = p.toLowerCase(); if (owner.get(k).x === x) want.push(p); } for (const q of x.m.finals) want.push(q.p); }
  const ST = await statMany(want);
  for (const x of raw) {
    const { r, sub, f, m } = x;
    const turnOf = new Map(m.finals.map((q) => [q.p.toLowerCase(), q.turn]));
    const items = [];
    const seenNorm = new Set();
    for (const p of m.all) {
      const np = p.replace(/[\\/]+/g, '\\');
      const k = np.toLowerCase();
      if (seenNorm.has(k)) continue;
      seenNorm.add(k);
      if (owner.get(k) && owner.get(k).x !== x) continue;
      const s = ST.get(k); if (!s) continue;
      if (!s.file || s.size < 10000 || s.mtimeMs < cutoff) continue;
      // Final = a file Claude handed to you by name in a turn's closing report, unless it is plainly a draft (a drafts or
      // temp folder, a frame, a preview or test render, a contact sheet, a picture you pasted). Everything else is a working file.
      const draft = DRAFT_DIR.test(np) || DRAFT_NAME.test(path.basename(np)) || FRAME.test(path.basename(np));
      items.push({ path: np, name: path.basename(np), kind: kindOf(np), size: s.size, mtime: s.mtimeMs, reviewed: !!reviewed[k], final: turnOf.has(k) && !draft, named: turnOf.has(k), turn: turnOf.get(k) || 0, frame: FRAME.test(path.basename(np)) });
    }
    // Files Claude handed over by name that are gone (deleted, renamed, or a render that never finished).
    // Only real paths, and only ones handed over after every file that is still there (the latest result is gone).
    const lastTurn = Math.max(0, ...m.finals.filter((q) => ST.get(q.p.toLowerCase())).map((q) => q.turn || 0));
    const missing = m.finals.filter((q) => !ST.get(q.p.toLowerCase()) && kindOf(q.p) && (q.turn || 0) >= lastTurn && /^[a-z]:[\\/][^`'"<>|*?\n]+$/i.test(q.p) && !/\.\.|\d-\d{3,}/.test(path.basename(q.p)))
      .map((q) => q.p).filter((p, i, a) => a.indexOf(p) === i).slice(-3);
    if (!items.length && !missing.length) continue;
    // An older version handed over in an earlier turn (v14 after v15 exists) is no longer the final.
    const newest = new Map();
    for (const i of items) if (i.final) { const v = vkey(i.name) + '|' + i.kind; const n = newest.get(v); if (!n || better(i, n)) newest.set(v, i); }
    for (const i of items) if (i.final) { const n = newest.get(vkey(i.name) + '|' + i.kind); if (n !== i && (n.turn > i.turn || (PREVIEW.test(i.name) && !PREVIEW.test(n.name)))) { i.final = false; i.superseded = true; } }
    items.sort((a, b) => (b.final - a.final) || (a.frame - b.frame) || ((b.kind === 'video') - (a.kind === 'video')) || (b.mtime - a.mtime));
    const cli = f.replace(/\.jsonl$/, '');
    const hub = bySession.get(cli);
    KNOWN.set(cli, { file: x.full, accountId: r.id, cwd: m.cwd || decodeProj(sub), title: m.title });
    const finals = items.filter((i) => i.final);
    const vids = items.filter((i) => i.kind === 'video');
    // When a final was handed over or a new video was recorded counts: fresh intermediate videos float the session to the top.
    const handedAt = new Map(m.finals.map((q) => [q.p.toLowerCase(), q.t || 0]));
    for (const i of finals) i.handed = handedAt.get(i.path.toLowerCase()) || 0;
    const recentPool = finals.length || vids.length ? [...finals, ...vids] : items;
    groups.push({
      id: cli, title: (hub && hub.title) || m.title || decodeProj(sub), hubSession: hub ? hub.id : null,
      account: r.label, color: r.color, folder: m.cwd || decodeProj(sub),
      updated: Math.max(0, ...recentPool.map((i) => Math.max(i.mtime, i.handed || 0))), finals: finals.length, videos: vids.length,
      items: items.slice(0, MAX_PER_SESSION), more: Math.max(0, items.length - MAX_PER_SESSION), missing,
    });
  }
  groups.sort((a, b) => (!!(b.finals || b.videos) - !!(a.finals || a.videos)) || (b.updated - a.updated));
  const res = { groups, scannedAt: Date.now(), days };
  LAST = res; try { await fsp.writeFile(LAST_FILE, JSON.stringify(res)); } catch {}
  return res;
}
// The last scan, so the Review page opens at once while a fresh scan runs.
let LAST = null;
const LAST_FILE = path.join(path.dirname(CACHE_FILE), 'review-last.json');
function last() { if (!LAST) { try { LAST = JSON.parse(fs.readFileSync(LAST_FILE, 'utf8')); } catch {} } return LAST; }
const STATC = new Map(); // path -> { at, v }
async function statMany(paths) {
  const out = new Map(); const now = Date.now(); const todo = [];
  for (const p of paths) { const k = p.toLowerCase(); if (out.has(k)) continue; const c = STATC.get(k); if (c && now - c.at < 5 * 60e3) out.set(k, c.v); else { out.set(k, null); todo.push(p); } }
  let i = 0;
  const run = async () => { while (i < todo.length) { const p = todo[i++]; let v = null; try { const st = await fsp.stat(p); v = { file: st.isFile(), size: st.size, mtimeMs: st.mtimeMs }; } catch {} const k = p.toLowerCase(); STATC.set(k, { at: Date.now(), v }); out.set(k, v); } };
  await Promise.all(Array.from({ length: 16 }, run));
  if (STATC.size > 50000) STATC.clear();
  return out;
}

// A Claude Code transcript as hub chat events, so a session started elsewhere (desktop app, Workboard) reads the same here.
async function transcriptEvents(file, tail = TAIL) {
  const st = await fsp.stat(file);
  const text = await readSlice(file, Math.max(0, st.size - tail), Math.min(tail, st.size));
  const lines = text.split('\n'); if (st.size > tail) lines.shift();
  const ev = parseLines(lines);
  const out = ev.slice(-2500); out.model = ev.model; return out;
}

// CLI transcript lines -> hub events (user / text / tool / toolres). Shared by the gallery adopt and the live slot view.
function parseLines(lines) {
  const ev = [];
  for (const line of lines) {
    let j; try { j = JSON.parse(line); } catch { continue; }
    if (j.isSidechain) continue;
    if (j.type === 'assistant' && j.message && j.message.model && !/synthetic/.test(j.message.model)) ev.model = j.message.model;
    const t = j.timestamp ? Date.parse(j.timestamp) : undefined;
    const ut = userText(j);
    if (ut != null) { const tx = ut.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim(); const au = require('./autonote').classify(tx); ev.push(au ? { k: 'auto', by: au.by, text: tx, t } : { k: 'user', text: tx, t }); continue; }
    const c = j.message && j.message.content;
    if (j.type === 'assistant' && Array.isArray(c)) {
      for (const b of c) {
        if (b.type === 'text' && b.text) ev.push({ k: 'text', text: b.text, t });
        else if (b.type === 'tool_use') ev.push({ k: 'tool', id: b.id, name: b.name, input: b.input, t });
      }
    } else if (j.type === 'user' && Array.isArray(c)) {
      for (const b of c) if (b.type === 'tool_result') {
        const out = typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? b.content.filter((x) => x.type === 'text').map((x) => x.text).join('\n') : '';
        ev.push({ k: 'toolres', id: b.tool_use_id, text: out.slice(0, 5000), isError: !!b.is_error, t });
      }
    }
  }
  return ev;
}

// Continue a session from the gallery: reuse its hub chat, or adopt the transcript as a new hub chat on the same account.
async function adopt(id, runner) {
  const have = store.state.sessions.find((s) => s.cliSessionId === id);
  if (have) return have.id;
  const k = KNOWN.get(id); if (!k) throw new Error('Scan the gallery again, then retry.');
  const acct = (k.accountId && store.account(k.accountId)) || store.state.accounts.find((a) => a.configDir.toLowerCase() === path.join(os.homedir(), '.claude').toLowerCase());
  if (!acct) throw new Error('No account holds this transcript.');
  const s = runner.createSession({ title: (k.title || 'Session').slice(0, 70), accountMode: 'auto', cwd: k.cwd && fs.existsSync(k.cwd) ? k.cwd : null });
  Object.assign(s, { started: true, cliSessionId: id, accountId: acct.id, titleManual: true, adopted: true, desktopId: id });
  const evs = await transcriptEvents(k.file);
  for (const e of evs) store.appendEvent(s.id, e);
  store.appendEvent(s.id, { k: 'notice', text: `Continued here from ${acct.label}'s session. Anything you send now goes to the same conversation, with its full context.` });
  s.turns = evs.filter((e) => e.k === 'user').length;
  const tier = /fable/i.test(evs.model || '') ? 'fable' : /opus/i.test(evs.model || '') ? 'opus' : /sonnet/i.test(evs.model || '') ? 'sonnet' : null;
  if (tier) s.modelMode = tier; // feedback on a deliverable keeps the model that made it
  store.save(); runner.emit('state');
  return s.id;
}

function setReviewed(paths, on) {
  const r = (store.state.settings.reviewed = store.state.settings.reviewed || {});
  for (const p of [].concat(paths)) { const k = String(p).toLowerCase(); if (on) r[k] = Date.now(); else delete r[k]; }
  // keep the list bounded
  const keys = Object.keys(r); if (keys.length > 20000) keys.sort((a, b) => r[a] - r[b]).slice(0, keys.length - 20000).forEach((k) => delete r[k]);
  store.save();
}

const remember = (id, info) => KNOWN.set(id, info);
module.exports = { last, parseLines, transcriptEvents, scan, setReviewed, isMedia, kindOf, adopt, remember, roots, titleFrom, readSlice };
