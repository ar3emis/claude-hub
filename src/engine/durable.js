'use strict';
// JSON files that survive a crash or a power cut. A rename alone does not: Windows can keep the new name and lose the
// bytes, which leaves a file of zeros. So the bytes are flushed first, older copies are kept in backups/, and a file
// that cannot be read is put aside and replaced by the newest copy that can.
const fs = require('fs'), path = require('path');

const EVERY = +process.env.CLAUDEHUB_BACKUP_MS || 10 * 60e3, KEEP = 24, DAYS = 7;
const folder = (file) => path.join(path.dirname(file), 'backups');
const prefix = (file) => path.basename(file, '.json') + '.';
const copies = (file) => { try { return fs.readdirSync(folder(file)).filter((n) => n.startsWith(prefix(file)) && /^\d+\.json$/.test(n.slice(prefix(file).length))).sort().reverse(); } catch { return []; } };
const at = (file, name) => parseInt(name.slice(prefix(file).length), 10);

function put(file, data) {
  const tmp = file + '.tmp', fd = fs.openSync(tmp, 'w');
  try { fs.writeFileSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}

// The last KEEP copies, and the newest of each of the last DAYS days.
function prune(file, now) {
  const days = new Set();
  copies(file).forEach((n, i) => {
    const day = Math.floor(at(file, n) / 864e5), daily = !days.has(day) && now - at(file, n) < DAYS * 864e5;
    days.add(day);
    if (i >= KEEP && !daily) { try { fs.unlinkSync(path.join(folder(file), n)); } catch {} }
  });
}

function write(file, text) {
  put(file, text);
  try {
    const now = Date.now(), last = copies(file)[0];
    if (last && now - at(file, last) < EVERY && now >= at(file, last)) return;
    fs.mkdirSync(folder(file), { recursive: true });
    put(path.join(folder(file), prefix(file) + now + '.json'), text);
    prune(file, now);
  } catch {} // the file itself is saved; a missed copy is taken next time
}

// The parsed file, or null when there is nothing to start from. A file that is there but cannot be opened throws:
// starting empty would overwrite it.
function read(file) {
  const parse = (f) => { const j = JSON.parse(fs.readFileSync(f, 'utf8')); if (!j || typeof j !== 'object') throw new SyntaxError('not an object'); return j; };
  let bad = false;
  for (let i = 0; ; i++) {
    try { return parse(file); } catch (e) {
      if (e.code === 'ENOENT') break;
      if (!e.code) { bad = true; break; }
      if (i >= 20) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
  const older = copies(file).map((n) => path.join(folder(file), n));
  if (!bad && !older.length) return null; // never saved
  const note = (m) => { try { fs.appendFileSync(path.join(path.dirname(file), 'recovery.log'), `${new Date().toISOString()} ${path.basename(file)}: ${m}\n`); } catch {} };
  if (bad) { try { fs.renameSync(file, `${file}.damaged-${Date.now()}`); note('damaged, put aside'); } catch {} }
  for (const f of [file + '.tmp', ...older]) {
    try { const j = parse(f); put(file, fs.readFileSync(f)); note('restored from ' + path.basename(f)); return j; } catch {}
  }
  note('no readable copy');
  return null;
}

module.exports = { write, read, copies };
