'use strict';
// The one folder for everything temporary (asked 2026-12-23: chats had filled every drive with work folders nobody removed).
//   <root>\hub\<chat id>       a chat's working files (CLAUDEHUB_TEMP), with tmp\ inside as its TEMP and TMP
//   <root>\cache\...           downloads that tools keep (pip, Hugging Face, Torch); not npm and uv, which MCP servers start from
//   <root>\<project>\...       what chats put there themselves
// When it is full, the folders not used for longest go first; nothing is ever moved to another drive instead.
const fs = require('fs'), path = require('path'), os = require('os');
const store = require('./store');
const GB = 1024 ** 3, H = 3600e3, MARK = '.claude-temp';
const REAL = path.join(process.env.APPDATA || os.homedir(), 'ClaudeHub');
const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const settings = () => (store.state && store.state.settings) || {};
const isDir = (p) => { try { return fs.lstatSync(p).isDirectory(); } catch { return false; } }; // a junction does not count

// The folder from Settings, else ClaudeTemp on drive D when that is a large drive of its own. Null: the Hub's data folder is used.
function wanted() {
  if (process.env.CLAUDEHUB_TEMPROOT) return path.resolve(process.env.CLAUDEHUB_TEMPROOT);
  const set = settings().tempDir; if (set && path.isAbsolute(set)) return path.resolve(set);
  if (process.platform !== 'win32' || path.resolve(store.DIR) !== path.resolve(REAL) || /^d:/i.test(process.env.SystemDrive || 'C:')) return null; // tests stay in their own folder
  try { const s = fs.statfsSync('D:\\'); return s.blocks * s.bsize > 200 * GB ? 'D:\\ClaudeTemp' : null; } catch { return null; }
}
// Found in order once, a folder is not checked again on every call: on a slow disk each check held up the whole Hub for seconds.
const GOOD = new Set();
function root() {
  const r = wanted(); if (!r || path.dirname(r) === r) return null; // never a whole drive
  if (GOOD.has(r)) { fs.promises.access(path.join(r, MARK)).catch(() => GOOD.delete(r)); return r; }
  try {
    if (!isDir(r)) fs.mkdirSync(r, { recursive: true });
    if (!fs.existsSync(path.join(r, MARK))) {
      const has = fs.readdirSync(r); if (has.length && !/claude.?temp/i.test(path.basename(r))) return null; // someone's own folder: never cleaned, so never used
      fs.writeFileSync(path.join(r, MARK), 'Claude Hub keeps temporary files here and removes the oldest ones when the folder is full.\n');
    }
    GOOD.add(r); return r;
  } catch { return null; }
}
const old = () => path.join(store.DIR, 'disposable');
const base = () => { const r = root(); return r ? path.join(r, 'hub') : old(); };
const bases = () => [...new Set([base(), old()])];

// A chat's folder, made when needed. Falls back to the data folder when the drive is not there.
function forChat(sid) {
  if (!UUID.test(sid)) return null;
  for (const b of bases()) {
    const dir = path.join(b, sid), t = path.join(dir, 'tmp');
    if (GOOD.has(t)) { fs.promises.mkdir(t, { recursive: true }).catch(() => GOOD.delete(t)); return dir; } // it may have been cleaned up since
    try { fs.mkdirSync(t, { recursive: true }); if (isDir(b) && isDir(dir) && isDir(t)) { GOOD.add(t); return dir; } } catch {}
  }
  return null;
}
// Its files from before this folder existed, still there until they are cleaned.
function earlier(sid, dir) { const o = path.join(old(), sid); return dir && o !== dir && isDir(o) ? o : null; }
function env(dir, have = process.env) {
  if (!dir) return {};
  const t = path.join(dir, 'tmp'), e = { CLAUDEHUB_TEMP: dir, TEMP: t, TMP: t, TMPDIR: t }, r = root();
  if (r) for (const [k, d] of Object.entries({ PIP_CACHE_DIR: 'pip', HF_HUB_CACHE: 'huggingface', TORCH_HOME: 'torch' })) if (!have[k] && !(k === 'HF_HUB_CACHE' && have.HF_HOME)) e[k] = path.join(r, 'cache', d);
  return e;
}
function rule(dir, before) {
  const r = root();
  return `\nEverything temporary goes in ${r ? `one folder: ${r}` : 'CLAUDEHUB_TEMP'}. CLAUDEHUB_TEMP (${dir}) is this chat's own part of it, and TEMP and TMP already point there. Put every script, draft, render, test video, image, frame, export draft, cache, download, build output and work copy there, CueTwin and Remotion scratch and test or scratch Unreal projects too, without exceptions.` +
    ' Never create tmp, work, scratch, check, docs or render folders in the root of a drive, and put nothing temporary on another drive, also not when space is short: delete your own old files instead.' +
    ' Working images and videos go in its media subfolder for manual review. Finished deliverables, source, checkpoints, recovery files and only copies go in their project folder, because files here that are old or not in use are archived and removed automatically. Cleaning up is your job: before you end a finished task, delete the useless and intermediate files you made, wherever they are, project folders too (test renders, frames, stills, drafts, superseded images and videos, caches, work copies). Keep the finished deliverables, source, project files and anything you did not make or are unsure about, and say how much space you freed. The Hub empties this chat\'s folder after it ends with ALL DONE (media a day later).' +
    (before ? ` Files this chat made earlier are still in ${before}.` : '');
}

// ---------- size limit ----------
function limitGb() {
  const n = +settings().tempMaxGb; if (n > 0) return n;
  try { const s = fs.statfsSync(root()); return Math.round(Math.min(300, (s.blocks * s.bsize) / GB / 4)); } catch { return 200; }
}
const rest = () => new Promise((r) => setTimeout(r, 15));
// Size and last change of a folder. Links are counted as nothing and never followed.
async function measure(dir) {
  let bytes = 0, newest = 0, n = 0, keep = false, slow = 0; const todo = [dir];
  while (todo.length) {
    const d = todo.pop(); let list; try { list = await fs.promises.readdir(d, { withFileTypes: true }); } catch { continue; }
    for (const e of list) {
      const p = path.join(d, e.name); if (e.isSymbolicLink()) continue;
      if (/^(README_KEEP|KEEP|\.keep)(\.|$)/i.test(e.name)) keep = true;
      if (e.isDirectory()) { todo.push(p); continue; }
      const t0 = Date.now(); let st = null; try { st = await fs.promises.lstat(p); } catch {}
      if (Date.now() - t0 > 250 && ++slow > 10) throw new Error('the disk is too busy to measure folders now'); // the next round tries again
      try { bytes += st.size; newest = Math.max(newest, st.mtimeMs, st.birthtimeMs); } catch {}
      if (++n % 400 === 0) await rest();
    }
  }
  if (!newest) { try { newest = fs.statSync(dir).mtimeMs; } catch {} }
  return { dir, bytes, newest, keep };
}
function units(r) {
  const kids = (d) => { try { return fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(d, e.name)); } catch { return []; } };
  return [...kids(path.join(r, 'hub')), ...kids(path.join(r, 'cache')), ...kids(r).filter((d) => !/^(hub|cache|farm)$/i.test(path.basename(d)))];
}
let state = { at: 0, bytes: 0 }, busy = null;
// inUse(chat id) tells whether a chat still works. Removes what is oldest until the folder is well under its limit, and the
// TEMP folder of chats that have been quiet for three days.
function trim(inUse, o = {}) { return busy || (busy = sweep(inUse, o).finally(() => { busy = null; })); }
async function sweep(inUse, { now = Date.now(), max = limitGb() * GB } = {}) {
  const r = root(); if (!r) return null; const removed = [];
  const rm = async (d) => { try { await fs.promises.rm(d, { recursive: true, force: true, maxRetries: 2 }); } catch {} return !fs.existsSync(d); }; // removes links, not what they point to
  const list = [];
  for (const d of units(r)) {
    const chat = path.dirname(d) === path.join(r, 'hub') ? path.basename(d) : null;
    const u = await measure(d); u.used = u.keep || !!(chat && inUse(chat)) || now - u.newest < 24 * H;
    if (chat && !u.keep && !inUse(chat) && now - u.newest > 72 * H) { const t = path.join(d, 'tmp'); if (isDir(t)) { const m = await measure(t); if (await rm(t)) { u.bytes -= m.bytes; if (m.bytes) removed.push({ dir: t, bytes: m.bytes }); } } }
    list.push(u);
  }
  let total = list.reduce((n, u) => n + u.bytes, 0);
  try { const s = fs.statfsSync(r), free = s.bavail * s.bsize, want = Math.min(150 * GB, s.blocks * s.bsize / 20); if (free < want && max > 1 * GB) max = Math.min(max, Math.max(0, total - (want - free))); } catch {} // the drive itself is nearly full
  if (total > max) for (const u of list.filter((x) => !x.used).sort((a, b) => a.newest - b.newest)) {
    if (total <= max * 0.8) break;
    const chat = path.dirname(u.dir) === path.join(r, 'hub') ? path.basename(u.dir) : null; if (chat && inUse(chat)) continue; // it may have started meanwhile
    if (await rm(u.dir)) { total -= u.bytes; removed.push({ dir: u.dir, bytes: u.bytes }); }
  }
  state = { at: now, bytes: total };
  if (removed.length) { try { fs.appendFileSync(path.join(store.DIR, 'temp-clean.log'), removed.map((x) => `${new Date(now).toISOString()} ${(x.bytes / GB).toFixed(2)} GB ${x.dir}`).join('\n') + '\n'); } catch {} }
  return { bytes: total, removed, over: total > max };
}
function info() { const r = root(); return { dir: r || old(), own: !!r, limit: r ? limitGb() : 0, gb: state.at ? Math.round(state.bytes / GB * 10) / 10 : null }; }
module.exports = { root, base, bases, old, forChat, earlier, env, rule, trim, info, limitGb };
