'use strict';
// Local-only. A Review search hit is never evidence of ownership.
const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const day = 86400000;
const media = /\.(png|jpe?g|webp|gif|mov|mp4|mkv|m4v|webm)$/i;
const preserve = /final|deliver|publish|approved|master|export|release|upload|backup|recover|autosave|checkpoint|original|source|keep|archive|restore|\.bak\b/i;
const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
const norm = p => path.resolve(p).toLowerCase();
const inside = (base, p) => {
  const rel = path.relative(base, p);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel);
};
function directory(dir) {
  for (let p = dir; p !== path.dirname(p); p = path.dirname(p)) {
    if (!fs.lstatSync(p).isDirectory()) throw Error('Unsafe directory');
  }
}
function identity(p) {
  directory(path.dirname(p));
  const st = fs.lstatSync(p, { bigint: true });
  if (!st.isFile() || st.nlink !== 1n || !st.size || !st.ino) throw Error('Unsafe file');
  return { stamp: [st.dev, st.ino, st.birthtimeNs, st.mtimeNs, st.size].join('/'),
    change: String(st.ctimeNs), size: Number(st.size), time: Number(st.mtimeMs), born: Number(st.birthtimeMs) };
}
function files(dir) {
  try { directory(dir); return fs.readdirSync(dir); }
  catch (e) { if (e.code === 'ENOENT') return []; throw e; }
}
function busy(s) {
  return !s || s.status !== 'idle' || !s.autoDone || s.interrupted || s.recovering || s.bgPending ||
    s.paused || s.asking || s.queue?.length || s.mirror || s.userStopped;
}
function blocked(store, runner, pt, slot, workCount) {
  if (!slot || !Object.hasOwn(slot,'holder') || !pt.snapAt || Date.now() - pt.snapAt > 10000) return 'Waiting for fresh job and slot status.';
  if (runner.quitting || slot.paused || runner.procs.size || pt.list().length || workCount || slot.holder || slot.userHold ||
      store.state.sessions.some(s => s.status === 'running' || s.recovering || s.interrupted || s.queue?.length))
    return 'Review only while jobs or Unreal reservations are active.';
  return '';
}
function create(store, review, check, refresh = async () => {}) {
  const base = store.DIR, vault = path.join(base, 'media-quarantine');
  const sheets = path.join(base, 'manager', 'sheets'), images = path.join(base, 'images');
  const temps = [...new Set([path.join(base, 'disposable'), ...(store === require('./store') ? require('./tempstore').bases() : [])])], sessions = path.join(base, 'sessions');
  const videos = path.join(base, 'videos'), roots = [sheets, images, store.SCRATCH, videos, ...temps];
  let shown = new Map(), locked = false;
  function allowed(p) {
    return path.isAbsolute(p) && path.resolve(p) === p && media.test(p) &&
      !/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]|[ .][\\/]/.test(p) &&
      !p.slice(path.parse(p).root.length).includes(':') && roots.some(r => inside(r, p));
  }
  function held() {
    const rows = [];
    for (const file of files(vault)) {
      const key = path.basename(file, '.json');
      if (!uuid.test(key) || file !== key + '.json') continue;
      try {
        const journal = path.join(vault, file);
        const j = identity(journal);
        const row = JSON.parse(fs.readFileSync(journal, 'utf8'));
        const payload = path.join(vault, key + '.held');
        const meta = identity(payload);
        if (!allowed(row.path) || meta.stamp !== row.stamp || meta.size !== row.size) continue;
        rows.push({ ...row, ...meta, key, held:true, journalStamp:j.stamp, journalChange:j.change });
      } catch {} // Never move an unverified payload. Preserve the journal for recovery.
    }
    return rows;
  }
  function historyStamp() {
    return files(sessions).filter(n => n.endsWith('.jsonl')).sort().map(n => {
      const st = fs.lstatSync(path.join(sessions,n),{bigint:true});
      return [n,st.ino,st.size,st.ctimeNs,st.mtimeNs].join('/');
    }).join('|');
  }
  async function catalog(heldRow = null) {
    const protectedPaths = new Set(Object.keys(store.state.settings.reviewed || {}).map(norm));
    const mentions = new Set(), found = new Map();
    const byId = new Map(store.state.sessions.map(s => [s.id, s]));
    const last = review.last();
    for (const group of last?.groups || []) for (const i of group.items || [])
      if (i.final || i.reviewed) protectedPaths.add(norm(i.path));
    const add = (p, reason, sid, start, end) => {
      if (!allowed(p)) return;
      const key = norm(p), old = found.get(key);
      if (old && sid && old.sid !== sid) protectedPaths.add(key);
      found.set(key, { path:p, reason, sid, start, end });
    };
    let sheetFiles = [];
    try { sheetFiles = files(sheets); } catch {} // Skip unsafe roots.
    // Reconstruct the missing original from independent generator/session rules.
    if (heldRow && path.dirname(heldRow.path) === sheets) sheetFiles.push(path.basename(heldRow.path));
    for (const name of sheetFiles) {
      const match = name.match(/_(\d{13})\.jpg$/i);
      if (match) add(path.join(sheets,name), 'Hub video contact sheet', null, +match[1], +match[1]+300000);
    }
    // Read all persisted Hub turns, including older deliveries outside the Review date filter.
    for (const name of files(sessions)) {
      const sid = path.basename(name, '.jsonl');
      if (name !== sid + '.jsonl' || !uuid.test(sid)) continue;
      const file = path.join(sessions,name);
      if (!fs.lstatSync(file).isFile()) throw Error('Unsafe session log');
      const tools = new Map();
      const lines = (await fs.promises.readFile(file, 'utf8')).split('\n');
      for (const line of lines) {
        if (!line.trim()) continue;
        const e = JSON.parse(line);
        if (['text','result','user','auto'].includes(e.k)) {
          const text = String(e.text || '').toLowerCase();
          for (const m of text.matchAll(/[^\\/\r\n"'<>*?|\x60]+?\.(?:png|jpe?g|gif|webp|mp4|mov|webm|mkv|m4v)\b/g)) mentions.add(m[0].trim());
        }
        if (e.k === 'tool') tools.set(e.id,e);
        if (e.k !== 'toolres' || e.isError !== false || !tools.has(e.id)) continue;
        const t = tools.get(e.id);
        if (!t.t || !e.t || t.t > e.t) continue;
        if (t.name === 'mcp__hub__generate_image' && !t.input?.save_to && /^Saved: /.test(e.text)) {
          for (const p of e.text.slice(7).split(/\r?\n/)) {
            if (!path.isAbsolute(p) || !inside(images,p)) break;
            add(path.resolve(p),'Hub image generation',sid,t.t,e.t);
          }
        }
        if (['Bash','PowerShell'].includes(t.name) && !t.input?.run_in_background) {
          const cmd = (t.input?.command || '').trim();
          if (!/^ffmpeg(?:\.exe)?\s/i.test(cmd) || /[;&|\r\n<>$%\x60]/.test(cmd) || !/\s-i\s/.test(cmd)) continue;
          const match = cmd.match(/\s(?:"([^"]+)"|'([^']+)'|([^\s"']+))$/);
          const p = match && (match[1] || match[2] || match[3]);
          if (p && path.isAbsolute(p) && [store.SCRATCH,videos,...temps].some(r => inside(r,p)))
            add(path.resolve(p),'Hub FFmpeg output',sid,t.t,e.t);
        }
      }
    }
    for (const s of byId.values()) {
      if (!s.disposable || !uuid.test(s.id)) continue;
      for (const temp of temps) {
      const dir = path.join(temp,s.id,'media');
      let names;
      try { names = files(dir); } catch { continue; } // A junction cannot contribute candidates.
      if (heldRow && path.dirname(heldRow.path) === dir) names.push(path.basename(heldRow.path));
      for (const name of names) add(path.join(dir,name),'Chat media staging folder',s.id);
      }
    }
    const rows = [];
    for (const [key,row] of found) {
      const s = byId.get(row.sid), p = row.path;
      const ownerRoot = roots.find(r => inside(r,p));
      const rel = path.relative(ownerRoot,p);
      if (preserve.test(rel) || protectedPaths.has(key) || row.sid && busy(s)) continue;
      if ([...mentions].some(m => m.endsWith(path.basename(key)))) continue;
      try {
        if (heldRow && (row.path !== heldRow.path || row.sid !== heldRow.sid || row.reason !== heldRow.reason ||
            row.start !== heldRow.start || row.end !== heldRow.end)) continue;
        const meta = heldRow || identity(p);
        if (Math.max(meta.time,meta.born,s?.turnEndAt || 0) > Date.now()-7*day) continue;
        if (row.start && (meta.born < row.start-2000 || meta.born > row.end+2000 || meta.time > row.end+2000)) continue;
        let keep = false;
        for (let d = path.dirname(p); norm(d) === norm(ownerRoot) || inside(ownerRoot,d); d = path.dirname(d)) {
          if (files(d).some(n => /^(README_KEEP|KEEP|\.keep)(\.|$)/i.test(n))) { keep = true; break; }
          if (norm(d) === norm(ownerRoot)) break;
        }
        if (keep) continue;
        rows.push({ ...row,...meta,title:s?.title || 'Hub Manager' });
      } catch {} // Missing, replaced, linked or inaccessible.
    }
    return rows;
  }
  async function scan() {
    if (locked) throw Error('Cleanup already in progress');
    let candidates = [], warning = '';
    try { candidates = await catalog(); }
    catch { warning = 'Could not verify all session records. Working files are protected. Quarantine remains available.'; }
    const rows = [...candidates, ...held()].sort((a,b) => b.time-a.time);
    shown = new Map(rows.map(r => [randomUUID(),r]));
    return { warning, blocked:check(), items:[...shown].map(([id,r]) => ({ id,path:r.path,size:r.size,time:r.time,
      reason:r.reason,title:r.title,held:!!r.held })) };
  }
  async function apply(ids, restore, confirm) {
    if (locked || !Array.isArray(ids) || !ids.length || ids.length > 100 || new Set(ids).size !== ids.length) throw Error('Select 1–100 items');
    const rows = ids.map(id => shown.get(id));
    if (rows.some(r => !r || !!r.held !== restore)) throw Error('Review again');
    locked = true;
    try {
      const reason = check();
      if (reason) throw Error(reason);
      if (!await confirm(rows,restore)) return {cancelled:true};
      const current = new Map((restore ? held() : await catalog()).map(r => [r.key || r.path,r]));
      const result = { changed:0, skipped:[] };
      for (const r of rows) {
        try {
          const fresh = current.get(r.key || r.path);
          if (!fresh || fresh.path !== r.path || fresh.stamp !== r.stamp || !restore && fresh.sid !== r.sid) throw Error('Status changed');
          const reason = check();
          if (reason) throw Error(reason);
          if (!fs.existsSync(vault)) fs.mkdirSync(vault);
          directory(vault);
          const key = r.key || randomUUID(), journal = path.join(vault,key+'.json');
          const payload = path.join(vault,key+'.held');
          const [src,dst] = restore ? [payload,r.path] : [r.path,payload];
          directory(path.dirname(dst));
          if (identity(src).stamp !== r.stamp || fs.existsSync(dst)) throw Error('File changed or destination occupied');
          if (!restore) fs.writeFileSync(journal,JSON.stringify({...r,heldAt:Date.now()}),{flag:'wx',flush:true});
          // Link first, never replace. A crash leaves at least one intact copy.
          fs.linkSync(src,dst);
          try { fs.unlinkSync(src); }
          catch (e) { fs.unlinkSync(dst); throw e; }
          if (restore) { try { fs.unlinkSync(journal); } catch {} }
          result.changed++;
        } catch(e) { result.skipped.push(path.basename(r.path)+' — '+e.message); }
      }
      shown.clear();
      return result;
    } finally { locked = false; }
  }
  async function purge(ids, confirm) {
    if (locked || !Array.isArray(ids) || !ids.length || ids.length > 5 || new Set(ids).size !== ids.length)
      throw Error('Select 1–5 quarantined files');
    const rows = Array.from(ids, id => shown.get(id));
    if (rows.some(r => !r?.held || !r.reason || !r.stamp)) throw Error('Select only reviewed quarantine items');
    locked = true;
    shown.clear(); // A cancelled or failed confirmation cannot be replayed.
    const result = { changed:0, bytes:0, skipped:[] };
    try {
      const reason = check();
      if (reason) throw Error(reason);
      const details = rows.map(r => ({path:r.path, size:r.size, payload:path.join(vault,r.key+'.held')}));
      if (await confirm(details) !== true) return {cancelled:true};
      for (const row of rows) {
        try {
          const validate = () => {
            const reason = check();
            if (reason) throw Error(reason);
            const current = held().find(x => x.key === row.key);
            if (!current || JSON.stringify(current) !== JSON.stringify(row) ||
                !Number.isSafeInteger(row.heldAt) || row.heldAt < Math.max(row.born,row.time) || row.heldAt > Date.now())
              throw Error('Quarantine record or file changed');
            directory(path.dirname(row.path));
            if (fs.lstatSync(row.path,{throwIfNoEntry:false})) throw Error('Original path occupied');
            const owner = store.state.sessions.find(s => s.id === row.sid);
            if (row.sid && (busy(owner) || owner.turnEndAt > Date.now()-7*day ||
                (row.reason === 'Chat media staging folder' && !owner.disposable))) throw Error('Session changed');
            if (Object.keys(store.state.settings.reviewed || {}).some(p => norm(p) === norm(row.path)) ||
                review.last()?.groups?.some(g => g.items?.some(i => (i.final || i.reviewed) && norm(i.path) === norm(row.path))))
              throw Error('Reviewed or delivered file');
            for (let d = path.dirname(row.path); d !== path.dirname(d); d = path.dirname(d)) {
              if (files(d).some(n => /^(README_KEEP|KEEP|\.keep)(\.|$)/i.test(n))) throw Error('Keep marker found');
              if (roots.some(r => norm(r) === norm(d))) break;
            }
          };
          validate();
          const leftover = await require('./purgeHandle')(vault,row,async () => {
            const history = historyStamp();
            if (!(await catalog(row)).length) throw Error('Cannot verify ownership or working status');
            await refresh();
            if (history !== historyStamp()) throw Error('Chat history changed');
            validate();
          });
          result.changed++;
          result.bytes += row.size;
          if (leftover) result.skipped.push('Empty quarantine record retained for '+path.basename(row.path));
        } catch (e) { result.skipped.push(path.basename(row.path)+' — '+e.message); }
      }
      return result;
    } finally { locked = false; }
  }
  return { scan, apply, purge };
}
module.exports = { create, blocked };
