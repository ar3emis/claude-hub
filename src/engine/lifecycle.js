'use strict';
const fs = require('fs');
const path = require('path');
const MIN = 60000;

function outcome(code, gotResult, resultError, stopped) {
  const failed = code !== 0 || !gotResult || !!resultError;
  return { ok: !failed && !stopped, errored: failed && !stopped };
}

// Ended from outside: no answer and nothing said about why. Windows gives -1 for Stop-Process and 1 for taskkill /F;
// Claude Code itself always prints a reason when it fails.
function killedOutside(code, gotResult, errText) {
  if (gotResult || code === 0) return false;
  if (code === null || code === -1 || code === 4294967295) return true;
  return code === 1 && !String(errText || '').replace(/^\s*(Warning:|\[).*$/gmi, '').trim();
}

// A stale process snapshot cannot authorize deletion, release or replay.
function workers(pt, sid, now = Date.now()) {
  if (!pt.file || !pt.snapAt || now - pt.snapAt > 10000) return null;
  return pt.live('hub:' + sid);
}

// After a Hub restart: which processes of a chat are worth waiting for before it continues. Its own open Unreal editor (and
// the helpers that live as long as the editor) is a tool the chat goes on using, not a job that ends (2026-12-22: chats that
// held the Unreal slot waited for their own editor for good and blocked the queue).
const EDITOR = /^(UnrealEditor(-Win64-\w+)?|ShaderCompileWorker|CrashReportClient(Editor)?|UnrealTraceServer|zenserver|EpicWebHelper|LiveCodingConsole)(\.exe)?$/i;
const resumeBlockers = (live) => (live ? live.filter((x) => !EDITOR.test(x.name || '')) : null);

function diskFailure(tail, since) {
  for (const line of tail.split(/\r?\n/).reverse()) {
    const match = line.match(/^\[(\d{4})\.(\d\d)\.(\d\d)-(\d\d)\.(\d\d)\.(\d\d):(\d{3})\].*Error writing to file: ([a-z]:[\\/].*?) \(112:/i);
    if (!match) continue;
    const [, y, m, d, h, min, sec, ms, file] = match;
    const at = Date.UTC(+y, m - 1, +d, +h, +min, +sec, +ms);
    if (at >= Date.parse(since)) return { at, file };
  }
  return null;
}

function canRelease(h, slot, live, now) {
  const current = slot && slot.holder;
  if (!current || !live || slot.userHold || slot.paused || current.external ||
      current.owner !== h.owner || current.project !== h.project || current.since !== h.since ||
      (current.pid || null) !== h.uePid || !Array.isArray(current.members) ||
      current.members.length !== 1 || current.members[0].owner !== h.owner || current.members[0].job) return false;
  if (live.some(x => x.pid !== h.uePid)) return false;
  if (!h.ueOpen) return !h.uePid && !live.length;
  const w = h.wd;
  return h.mode === 'gui' && h.procs.length === 1 && h.procs[0].gui && h.procs[0].pid === h.uePid && w && w.pid === h.uePid &&
    now - Date.parse(w.at) >= 0 && now - Date.parse(w.at) < 3 * MIN &&
    !w.rendering && w.script === false && w.progress === false && w.logQuietMin >= 5 &&
    !/you are (using|working)/i.test(w.why || '');
}

// Unreal that a chat's own script opened while the chat was idle and that nobody uses: may the next project have it?
// slot-admin looks once more for a render or files being written before it closes anything.
function canPassOn(h, slot, now) {
  const c = slot && slot.holder, w = h.wd, m = (c && c.members) || [];
  return !!(c && w) && !slot.userHold && !slot.paused && !c.external && c.owner === h.owner && c.since === h.since &&
    m.length === 1 && m[0].owner === h.owner && h.procs.length === 1 && h.procs[0].pid === h.uePid && w.pid === h.uePid &&
    now - Date.parse(w.at) < 3 * MIN && !w.rendering && w.logQuietMin >= 5 && !/you are (using|working)/i.test(w.why || '');
}

// Only opt-in disposable files. Never traverse a project, a junction or a symlink.
function scratch(base, sid) {
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(sid)) return null;
  return path.join(base, 'disposable', sid);
}
function prepare(base, sid) {
  const dir = scratch(base, sid);
  if (!dir) return null;
  for (const p of [path.dirname(dir), dir]) {
    if (!fs.existsSync(p)) fs.mkdirSync(p);
    if (!fs.lstatSync(p).isDirectory()) return null;
  }
  return dir;
}
// base: the data folder, or a list of folders that hold one folder per chat (tempstore.bases()): then true = none is left.
function cleanup(base, s, live, slot, now = Date.now()) {
  if (Array.isArray(base)) {
    const dirs = scratch('.', s.id) ? base.map((b) => path.join(b, s.id)).filter((d) => fs.existsSync(d)) : [];
    let all = true; for (const d of dirs) if (!cleanup(null, s, live, slot, now, d)) all = false;
    return all;
  }
  const given = arguments[5];
  const cutoff = now - 24 * 60 * MIN;
  if (!live || live.length || slot || !s.disposable || !s.autoDone || !s.turnEndAt ||
      s.turnEndAt > cutoff || s.status !== 'idle' || s.bgPending || s.interrupted ||
      s.paused || s.userStopped || s.asking || s.queue?.length) return false;
  const dir = given || scratch(base, s.id);
  if (!dir || !fs.lstatSync(path.dirname(dir)).isDirectory()) return false;
  const entries = [];
  function collect(p, depth) {
    // Media and recovery materials always require separate review. Keep the media
    // directory even when empty so a quarantined file can return to its exact path.
    if (/^(media|\.keep|README_KEEP(?:\..*)?)$|final|deliver|backup|checkpoint|recover|autosave|\.bak\b|\.(?:png|jpe?g|gif|webp|tiff?|avif|bmp|exr|heic|svg|psd|mp4|mov|mkv|avi|m4v|webm|mxf|mpg|mpeg|wmv|m2ts)$/i.test(path.basename(p))) return false;
    const st = fs.lstatSync(p);
    if (depth > 16 || st.mtimeMs > cutoff || (!st.isFile() && !st.isDirectory()) ||
        (st.isFile() && st.nlink !== 1) || entries.length >= 500) return false;
    entries.push([p, st]);
    return !st.isDirectory() || fs.readdirSync(p).every(name => collect(path.join(p, name), depth + 1));
  }
  if (!collect(dir, 0)) return false;
  for (const [p, st] of entries.reverse()) {
    const cur = fs.lstatSync(p);
    if (cur.ino !== st.ino || cur.dev !== st.dev || cur.isSymbolicLink()) return false;
    if (st.isDirectory()) fs.rmdirSync(p);
    else if (cur.mtimeMs === st.mtimeMs && cur.nlink === 1) fs.unlinkSync(p);
    else return false;
  }
  return true;
}
module.exports = { resumeBlockers, killedOutside, outcome, workers, diskFailure, canRelease, canPassOn, prepare, cleanup };
