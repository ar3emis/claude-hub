'use strict';
// Windows gets slow and then hangs when its own drive is full (2026-12-17: drive C had 3.7 of 885 GB left). The Hub
// says so in time instead of letting the PC run into it.
const fs = require('fs');
const LOW = 20, CRITICAL = 8; // GB
function free(drive) { try { const s = fs.statfsSync(drive); return Math.round((s.bavail * s.bsize) / 1e8) / 10; } catch { return null; } }
let last = 0, lastGb = Infinity;
function check(notify, o = {}) {
  const drive = (process.env.SystemDrive || 'C:') + '\\'; const gb = o.gb != null ? o.gb : free(drive); if (gb == null || gb >= LOW) { last = 0; return null; }
  const again = gb < CRITICAL ? 3 : 12; // hours
  if (Date.now() - last < again * 3600e3 && !(gb < CRITICAL && lastGb >= CRITICAL)) return null;
  last = Date.now(); lastGb = gb;
  const n = { title: `Drive ${drive[0]} is almost full: ${gb} GB left`, body: gb < CRITICAL ? 'Windows can freeze when its drive is full. Free some space soon.' : 'Free some space before Windows gets slow.', kind: 'warn' };
  notify(n); return n;
}
function start(notify) { setTimeout(() => check(notify), 60e3); setInterval(() => check(notify), 15 * 60e3); }
module.exports = { start, check, free };
