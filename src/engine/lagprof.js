'use strict';
// Freeze tracing (2026-12-21). The main process keeps a low-rate CPU sampling profile of the last minute. When the
// main thread was blocked for more than 3 s, that minute's profile is saved to <data>\lag-profiles (the 8 newest are
// kept) together with a one-line summary of the functions that used the time, so a freeze points at its cause.
// The window's own long stalls (over 1.5 s) are written to the same log by the page.
const fs = require('fs');
const path = require('path');
const inspector = require('inspector');

let session = null, dir = null, log = () => {}, lagSeen = 0, windowStart = 0;
const post = (m, p) => new Promise((res, rej) => session.post(m, p || {}, (e, r) => (e ? rej(e) : res(r))));

function summary(profile) {
  const nodes = new Map(profile.nodes.map((n) => [n.id, n]));
  const self = new Map();
  const dt = profile.timeDeltas || []; const samples = profile.samples || [];
  for (let i = 0; i < samples.length; i++) { const n = nodes.get(samples[i]); if (!n) continue; const f = n.callFrame; const k = `${f.functionName || '(anon)'} ${path.basename(f.url || '')}:${f.lineNumber + 1}`; self.set(k, (self.get(k) || 0) + (dt[i] || 0)); }
  return [...self.entries()].filter(([k]) => !/^\((idle|program|garbage collector)\)/.test(k)).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, us]) => `${k} ${(us / 1000).toFixed(0)}ms`).join(' | ');
}
async function cycle() {
  try {
    const { profile } = await post('Profiler.stop');
    if (lagSeen > windowStart) {
      fs.mkdirSync(dir, { recursive: true });
      const f = path.join(dir, `lag-${new Date().toISOString().replace(/[:.]/g, '-')}.cpuprofile`);
      fs.writeFile(f, JSON.stringify(profile), () => {});
      log('lag profile: ' + summary(profile) + ' -> ' + path.basename(f));
      try { const old = fs.readdirSync(dir).filter((x) => x.endsWith('.cpuprofile')).sort(); for (const x of old.slice(0, Math.max(0, old.length - 8))) fs.unlinkSync(path.join(dir, x)); } catch {}
    }
  } catch {}
  try { windowStart = Date.now(); await post('Profiler.start'); } catch {}
}
function start(dataDir, logFn) {
  if (session) return;
  dir = path.join(dataDir, 'lag-profiles'); log = logFn || log;
  try {
    session = new inspector.Session(); session.connect();
    post('Profiler.enable').then(() => post('Profiler.setSamplingInterval', { interval: 5000 })).then(() => { windowStart = Date.now(); return post('Profiler.start'); }).catch(() => {});
    setInterval(cycle, 60e3).unref();
  } catch (e) { log('lag profiler unavailable: ' + e.message); }
}
// Called by the lag watcher: the profile of this minute is kept when it is cycled.
function noteLag() { lagSeen = Date.now(); }
module.exports = { start, noteLag };
