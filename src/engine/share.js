'use strict';
// One conversation, one file. Each Claude account has its own folder of conversations, and a chat that moves between
// accounts (or that also exists in the Claude desktop app) needs its conversation in several of them. These used to be
// full copies: a 1.3 GB conversation was written again at the end of every turn, 100 to 290 GB a day on 2026-12-12..17,
// the drive ran full, and the older copies made a working chat look idle. Now every folder gets a hard link to the same
// file: no bytes are written, all of them are always current, and it takes no extra space. Claude Code appends to the
// file in place, so the link stays whole. Where a link is impossible (another drive) it is still a copy.
const fs = require('fs');
const path = require('path');
const fsp = fs.promises;

const stat = (f) => { try { return fs.statSync(f, { bigint: true }); } catch { return null; } };
function same(a, b) { const x = stat(a), y = stat(b); return !!(x && y && x.ino !== 0n && x.ino === y.ino && x.dev === y.dev); }

async function piece(fh, pos, buf, n) { let got = 0; while (got < n) { const r = await fh.read(buf, got, n - got, pos + got); if (!r.bytesRead) break; got += r.bytesRead; } return got; }
// Is everything in `old` also at the start of `cur`? Conversations only grow, so an older copy normally is. full: every
// byte; otherwise the start and the last 64 KB of the old one (its lines carry unique ids, so that settles it).
async function within(old, cur, full) {
  const a = stat(old), b = stat(cur); if (!a || !b || a.size > b.size) return false;
  const size = Number(a.size); if (!size) return true;
  const step = full ? 4 << 20 : 64 << 10; const A = Buffer.allocUnsafe(step), B = Buffer.allocUnsafe(step);
  let x, y;
  try {
    x = await fsp.open(old, 'r'); y = await fsp.open(cur, 'r');
    const at = full ? null : [0, Math.max(0, size - step)];
    for (let i = 0, pos = 0; full ? pos < size : i < at.length; i++, pos += step) {
      const p = full ? pos : at[i], n = Math.min(step, size - p);
      if ((await piece(x, p, A, n)) !== n || (await piece(y, p, B, n)) !== n || !A.subarray(0, n).equals(B.subarray(0, n))) return false;
    }
    return true;
  } catch { return false; } finally { if (x) await x.close().catch(() => {}); if (y) await y.close().catch(() => {}); }
}
let N = 0;
// Make dst the same conversation file as src. Returns 'same' | 'link' | 'copy'. Whatever was at dst is replaced.
async function share(src, dst) {
  if (path.resolve(src).toLowerCase() === path.resolve(dst).toLowerCase() || same(src, dst)) return 'same';
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  const tmp = `${dst}.${process.pid}-${++N}.tmp`; let how = 'link';
  try { fs.linkSync(src, tmp); } catch { how = 'copy'; await fsp.copyFile(src, tmp); }
  try { fs.renameSync(tmp, dst); } catch (e) { try { fs.unlinkSync(tmp); } catch {} throw e; }
  return how;
}

// Older copies of conversations that already exist are turned into links to the newest one, only when every byte of
// the older copy is also in the newest. roots: the accounts' folders; busy(id) keeps a running conversation out of it.
async function dedupe(roots, busy = () => false, log = () => {}) {
  const by = new Map(); const out = { links: 0, freed: 0, kept: 0 };
  for (const r of roots) {
    let subs = []; try { subs = await fsp.readdir(path.join(r, 'projects')); } catch { continue; }
    for (const d of subs) {
      let fl = []; try { fl = await fsp.readdir(path.join(r, 'projects', d)); } catch { continue; }
      for (const n of fl) if (/^[0-9a-f-]{36}\.jsonl$/i.test(n)) { const f = path.join(r, 'projects', d, n); by.set(n, [...(by.get(n) || []), f]); }
    }
  }
  for (const [n, list] of by) {
    if (list.length < 2) continue; const id = n.slice(0, -6);
    const l = list.map((f) => ({ f, s: stat(f) })).filter((x) => x.s).sort((a, b) => (a.s.size === b.s.size ? (a.s.mtimeMs > b.s.mtimeMs ? -1 : 1) : a.s.size > b.s.size ? -1 : 1));
    const cur = l[0]; if (!cur) continue;
    for (const x of l.slice(1)) {
      if (x.s.ino === cur.s.ino && x.s.dev === cur.s.dev) continue;
      if (x.s.dev !== cur.s.dev || busy(id)) { out.kept++; continue; }
      if (!(await within(x.f, cur.f, true))) { out.kept++; continue; } // it holds something of its own: left alone
      const now = stat(x.f); if (busy(id) || !now || now.size !== x.s.size || now.mtimeMs !== x.s.mtimeMs) { out.kept++; continue; } // written to meanwhile
      try { if ((await share(cur.f, x.f)) === 'link') { out.links++; out.freed += Number(x.s.size); } } catch { out.kept++; }
    }
  }
  if (out.links) log(`${out.links} older copies of conversations now share one file; ${(out.freed / 1e9).toFixed(1)} GB freed`);
  return out;
}

// The newest copy of a conversation among the accounts' folders.
function newest(files) { let best = null, t = -1; for (const f of files) { const s = stat(f); if (s && Number(s.mtimeMs) > t) { t = Number(s.mtimeMs); best = f; } } return best; }

module.exports = { share, same, within, dedupe, newest };
