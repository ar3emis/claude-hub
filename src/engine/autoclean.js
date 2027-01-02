'use strict';
// A finished chat's leftovers go by themselves (asked 2026-12-28: temporary files, images and videos piled up and filled
// the drives). Only the chats' own folders are touched, never a project.
//   ended with ALL DONE or archived   10 min later all of its folder, its media a day later
//   just quiet for a day              its tmp folder
//   deleted                           all of it, an hour later
// A file the chat named in what it wrote, a KEEP mark and recovery files stay.
const fs = require('fs'), path = require('path');
const store = require('./store');
const MIN = 60e3, DAY = 24 * 60 * MIN;
const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const KEEP = /^(\.keep|README_KEEP(\..*)?|KEEP(\..*)?)$/i;
const RECOVERY = /checkpoint|recover|autosave|backup|\.bak\b/i;
const norm = (p) => p.replace(/[\\/]+/g, '/').toLowerCase();

// What goes now: null = nothing, else { all, media, tmp }.
function plan(s, now) {
  if (!s) return { all: true };
  if (s.status === 'running' || s.recovering || s.interrupted || s.bgPending || s.quotaWait || s.asking || (s.queue || []).length) return null;
  const quiet = now - (s.turnEndAt || s.updatedAt || now);
  if (s.archived || s.autoDone) return quiet < 10 * MIN ? null : { all: true, media: quiet >= DAY };
  if (s.autoAsks || s.paused || s.userStopped) return null;
  return quiet < DAY ? null : { tmp: true };
}

// Removes the files under dir; true when nothing is left in it. Links are removed as links, never followed.
async function empty(dir, o) {
  let list; try { list = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return false; }
  if (list.some((e) => KEEP.test(e.name))) return false;
  let left = 0;
  for (const e of list) {
    const p = path.join(dir, e.name);
    if (RECOVERY.test(e.name) || o.skip(p, e) || o.said.includes(norm(p))) { left++; continue; }
    try {
      if (e.isDirectory() && !e.isSymbolicLink()) { if (await empty(p, o)) await fs.promises.rmdir(p); else left++; continue; }
      const st = await fs.promises.lstat(p);
      await fs.promises.unlink(p); if (st.isFile() && st.nlink === 1) o.bytes += st.size;
    } catch { left++; } // open in some program: next time
  }
  return !left;
}
// What the chat told the user, with slashes made alike.
const told = (events) => norm(events.filter((e) => e.k === 'text' || e.k === 'result').map((e) => e.text || '').join('\n'));
const said = (sid) => { try { return told(store.readEvents(sid, 600)); } catch { return ''; } };
// A deleted chat that left a copy (an agent or task chat cleared away when done) is treated as a finished one.
function copyOf(sid) {
  const f = path.join(store.DIR, 'deleted-chats', sid + '.jsonl');
  try {
    const at = fs.statSync(f).mtimeMs;
    return { at, said: told(fs.readFileSync(f, 'utf8').split('\n').slice(-600).map((l) => { try { return JSON.parse(l); } catch { return {}; } })) };
  } catch { return null; }
}

// bases: the folders that hold one folder per chat. busy(chat): something of it still runs or waits.
async function sweep(bases, busy, { now = Date.now(), notify } = {}) {
  const done = [];
  if (!store.state.sessions.length) return done; // the chat list did not load: nobody counts as deleted
  for (const base of bases) {
    let dirs; try { dirs = await fs.promises.readdir(base, { withFileTypes: true }); } catch { continue; }
    for (const d of dirs) {
      if (!d.isDirectory() || !UUID.test(d.name)) continue;
      const dir = path.join(base, d.name), s = store.session(d.name), copy = s ? null : copyOf(d.name);
      const p = copy ? { all: true, media: now - copy.at >= DAY } : s ? plan(s, now) : { all: true, media: true };
      if (!p || (s && busy(s))) continue;
      if (!s) { try { if (now - fs.statSync(dir).mtimeMs < 60 * MIN) continue; } catch { continue; } } // just made, or a delete that is undone
      const o = { bytes: 0, said: s ? said(s.id) : copy ? copy.said : '', skip: () => false };
      let gone = false;
      if (p.tmp) await empty(path.join(dir, 'tmp'), o);
      else {
        o.skip = (f) => !p.media && path.dirname(f) === dir && path.basename(f).toLowerCase() === 'media';
        gone = await empty(dir, o);
        if (gone) try { await fs.promises.rmdir(dir); } catch { gone = false; }
      }
      if (o.bytes || gone) done.push({ sid: d.name, dir, bytes: o.bytes, gone });
      if (o.bytes) {
        try { fs.appendFileSync(path.join(store.DIR, 'temp-clean.log'), `${new Date(now).toISOString()} ${(o.bytes / 1024 ** 3).toFixed(2)} GB ${dir}\n`); } catch {}
        if (s && notify && o.bytes > 50 * 1024 ** 2) notify(s, `Cleaned up this chat's temporary files: ${(o.bytes / 1024 ** 3).toFixed(2)} GB freed.`);
      }
    }
  }
  return done;
}
module.exports = { sweep, plan };
