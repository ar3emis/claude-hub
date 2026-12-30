'use strict';
// Small state files that are written again and again (what is typed, how far a chat's output was read, which programs run).
// They are written in the background, the newest text only: writing them in place held the whole app up for seconds
// whenever the disk was busy (2026-12-30). flush() writes what is still open at once, when the app closes.
const fs = require('fs'), fsp = fs.promises;
const files = new Map(); // path -> { text: newest, open: not on disk yet, busy }

async function work(f, x) {
  x.busy = true;
  while (x.open) {
    const text = x.text; x.open = false; x.now = text;
    try {
      await fsp.writeFile(f + '.tmp', text); if (files.get(f) !== x) break;
      for (let i = 0; ; i++) { try { await fsp.rename(f + '.tmp', f); break; } catch (e) { if (i >= 5 || e.code === 'ENOENT') throw e; await new Promise((r) => setTimeout(r, 100 * (i + 1))); } }
    } catch { /* the next save tries again; its folder may be gone */ }
    x.now = null;
  }
  x.busy = false;
}
function save(f, text) { let x = files.get(f); if (!x) files.set(f, x = {}); x.text = text; x.open = true; if (!x.busy) work(f, x); return true; }
const peek = (f) => { const x = files.get(f); return x ? x.text : null; }; // the newest text, on disk or not
function drop(f) { files.delete(f); }
function flush() { for (const [f, x] of files) if (x.open || x.now != null) { try { fs.writeFileSync(f + '.end', x.text); fs.renameSync(f + '.end', f); x.open = false; } catch {} } }
module.exports = { save, peek, drop, flush };
