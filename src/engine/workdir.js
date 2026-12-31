'use strict';
// A chat's working folder can be moved to another drive, deleted, or sit on a drive that is not connected. Windows then
// refuses to start anything in it and blames the program ("spawn claude.exe ENOENT"), so the chat looked broken.
// Before a turn starts: a folder that now sits at the same place on exactly one other drive is followed there, with every
// chat, project and schedule that used it. Otherwise the turn runs in the Hub's own folder and is told what is missing.
const fs = require('fs');
const path = require('path');
const store = require('./store');

const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const clean = (p) => path.resolve(p).replace(/(?<=[^:\\/])[\\/]+$/, '');
const wanted = (s) => { const p = store.project(s.projectId); return s.cwd || (p && p.path) || store.SCRATCH; };
const soon = (p, d) => { let t; return Promise.race([p, new Promise((r) => { t = setTimeout(r, 4000, d); })]).finally(() => clearTimeout(t)); };
const F = {
  rootOf: (p) => path.parse(p).root,
  roots: () => (process.platform === 'win32' ? [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map((c) => c + ':\\') : []),
};

// The folder a turn really starts in; it always exists.
function cwdOf(s) {
  const w = wanted(s); if (isDir(w)) return w;
  fs.mkdirSync(store.SCRATCH, { recursive: true }); return store.SCRATCH;
}
// The same place on the other drives. An empty folder is no match.
async function find(from) {
  const root = F.rootOf(from), rel = path.relative(root, from); if (!rel) return [];
  const at = await Promise.all(F.roots().filter((r) => r.toLowerCase() !== root.toLowerCase()).map((r) => {
    const p = path.join(r, rel); return soon(fs.promises.readdir(p).then((l) => (l.length ? p : null), () => null), null);
  }));
  return at.filter(Boolean);
}
// Everything filed under the old place follows, except what still exists there or did not arrive at the new one.
function relocate(from, to) {
  let a = clean(from), b = clean(to); // the highest folder that went along: M:\Work\x -> D:\Work\x means M:\Work moved
  for (;;) { const x = path.dirname(a), y = path.dirname(b); if (x === a || y === b || x === F.rootOf(a) || clean(x) === clean(F.rootOf(a)) || fs.existsSync(x) || !isDir(y)) break; a = x; b = y; }
  const low = a.toLowerCase(), moved = new Map();
  const map = (p) => {
    if (!p || typeof p !== 'string') return p;
    if (moved.has(p)) return moved.get(p);
    const c = clean(p), l = c.toLowerCase(); let n = p;
    if ((l === low || l.startsWith(low + path.sep)) && !fs.existsSync(c)) { const t = b + c.slice(a.length); if (isDir(t)) n = t; }
    moved.set(p, n); return n;
  };
  const hit = [];
  for (const p of store.state.projects) p.path = map(p.path);
  for (const s of store.state.sessions) {
    const n = map(s.cwd), was = s.cwd;
    if (n !== was) { s.cwd = n; hit.push(s); }
    if (s.folderDir) s.folderDir = map(s.folderDir);
    if (s.addDirs) s.addDirs = s.addDirs.map(map);
    if (n !== was && s.started) s.folderNote = `[Claude Hub: this chat's working folder moved from ${was} to ${n}. You now work in the new one. Paths from earlier in this conversation that start with the old folder belong under the new one; check that a file is there before relying on it, and tell the user about anything that did not arrive.]\n\n`;
  }
  try { require('./scheduler').mapFolders(map); } catch {}
  for (const [x, y] of moved) if (x !== y) carryMemory(x, y);
  store.save(); return hit;
}
// Claude keeps conversations and notes in a folder named after the working folder.
const nameFor = (cwd) => path.resolve(cwd).replace(/[^a-zA-Z0-9]/g, '-');
function carryMemory(from, to) {
  for (const c of new Set(store.state.accounts.map((x) => x.configDir).filter(Boolean))) {
    const src = path.join(c, 'projects', nameFor(from), 'memory'), dst = path.join(c, 'projects', nameFor(to), 'memory');
    try { if (fs.readdirSync(src).length) fs.cpSync(src, dst, { recursive: true, force: false }); } catch {}
  }
}
// Claude only resumes a conversation it finds under the folder it starts in: put it there too (one file, two names).
function carryTalk(configDir, id, found, cwd) {
  if (!found || !id) return false;
  const dst = path.join(configDir, 'projects', nameFor(cwd), id + '.jsonl');
  if (fs.existsSync(dst) || path.resolve(found).toLowerCase() === dst.toLowerCase()) return false;
  try { fs.mkdirSync(path.dirname(dst), { recursive: true }); try { fs.linkSync(found, dst); } catch { fs.copyFileSync(found, dst); } return true; } catch { return false; }
}

// Before a turn. Returns what the turn has to be told ('' normally); say(text) shows a note in the chat.
async function ensure(s, say) {
  const w = wanted(s);
  if (w !== store.SCRATCH && !isDir(w)) {
    const root = F.rootOf(w), drive = fs.existsSync(root), at = await find(w);
    // A missing drive may come back, and a folder like it elsewhere may be a backup: only followed when the drive is here.
    if (drive && at.length === 1) {
      if (!s.cwd) s.cwd = w;
      relocate(w, at[0]); delete s.folderGone;
      say(`The folder of this chat moved: ${w} is now ${s.cwd}. The chat works there from now on.`);
    } else if (s.folderGone !== w) {
      s.folderGone = w; store.save();
      const why = drive ? `The folder ${w} no longer exists` : `The drive ${root} is not connected, so the folder ${w} is not available`;
      const like = at.length ? ` There is a folder like it at ${at.join(' and ')}.` : '';
      say(`${why}.${like} The chat goes on without it.`);
      return `[Claude Hub: ${why}.${like} It was this chat's working folder; you run in ${store.SCRATCH} for now. Do not recreate the folder or redo its work: find out where the files are (the user may say so), use full paths there, and tell the user plainly what is missing.]\n\n`;
    }
  } else if (s.folderGone) delete s.folderGone;
  const n = s.folderNote || ''; delete s.folderNote; return n;
}

module.exports = Object.assign(F, { ensure, cwdOf, find, relocate, carryTalk, nameFor });
