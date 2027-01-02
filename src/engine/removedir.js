'use strict';
// Claude Code never lets a chat remove a folder that sits directly on a drive, not even an empty one (a safety check
// no permission setting turns off), so stray folders stayed there for good. The Hub removes a folder for the chat
// (asked 2027-01-02). An empty folder goes at once, one with files goes to the Recycle Bin, and the folders Windows,
// your profile, the Hub and your projects live in are refused.
const fs = require('fs'), path = require('path'), os = require('os');

const SYSTEM = /^(windows|program files( \(x86\))?|programdata|users|\$recycle\.bin|system volume information|recovery|boot|perflogs|msocache|\$winreagent)$/i;
const low = (p) => path.resolve(p).replace(/[\\/]+$/, '').toLowerCase();
const within = (a, b) => a === b || a.startsWith(b + path.sep);

// Why it must not go, or ''. keep: folders that may neither be removed nor be inside what is removed.
function refused(dir, keep) {
  if (!dir || !path.isAbsolute(dir)) return 'give the full path of the folder';
  const p = path.resolve(dir), root = path.parse(p).root;
  if (low(p) === low(root)) return 'that is a whole drive';
  if (p.startsWith('\\\\')) return 'network folders are not removed this way';
  const first = p.slice(root.length).split(path.sep)[0];
  if (SYSTEM.test(first) && !within(low(p), low(os.tmpdir()))) { // your own profile's insides are yours
    if (!within(low(p), low(os.homedir())) || low(p) === low(os.homedir())) return 'Windows needs that folder';
  }
  const hit = keep.filter(Boolean).find((k) => within(low(k), low(p)));
  return hit ? `it holds ${hit}, which is in use` : '';
}

async function remove(a, { keep = [], trash } = {}) {
  const dir = String((a && a.path) || '').trim(), why = refused(dir, [os.homedir(), ...keep]);
  if (why) return { error: `not removed: ${why}` };
  const p = path.resolve(dir);
  let st; try { st = fs.lstatSync(p); } catch { return { error: 'not removed: there is no such folder' }; }
  try {
    if (st.isSymbolicLink()) { fs.rmdirSync(p); return { ok: true, removed: p, note: 'it was a link: only the link went, what it pointed to stays' }; }
    if (!st.isDirectory()) return { error: 'not removed: that is a file, not a folder' };
    if (!fs.readdirSync(p).length) { fs.rmdirSync(p); return { ok: true, removed: p, note: 'it was empty' }; }
    if (a.permanent === true) { await fs.promises.rm(p, { recursive: true }); return { ok: true, removed: p, note: 'deleted for good with its files' }; }
    await trash(p);
    return { ok: true, removed: p, note: 'moved to the Recycle Bin with its files' };
  } catch (e) { return { error: `not removed: ${e.message}` }; }
}
module.exports = { remove, refused };
