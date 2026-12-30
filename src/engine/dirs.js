'use strict';
// The folders inside a folder, for choosing one from another of your computers. No path: the drives (or / elsewhere).
const fs = require('fs'), path = require('path'), os = require('os');
const HIDE = /^(\$|\.)|^(System Volume Information|Recovery|PerfLogs|Config\.Msi|Documents and Settings)$/i;
async function list(p) {
  if (!p) {
    const home = os.homedir(), top = [{ name: 'Home (' + path.basename(home) + ')', path: home }];
    if (process.platform !== 'win32') return { path: '', parent: null, dirs: [...top, { name: '/', path: '/' }] };
    const up = await Promise.all([...'CDEFGHIJKLMNOPQRSTUVWXYZAB'].map((c) => fs.promises.access(c + ':\\').then(() => ({ name: c + ':', path: c + ':\\' }), () => null)));
    return { path: '', parent: null, dirs: top.concat(up.filter(Boolean)) };
  }
  p = path.resolve(String(p));
  try {
    const all = await fs.promises.readdir(p, { withFileTypes: true });
    const dirs = all.filter((e) => e.isDirectory() && !HIDE.test(e.name)).map((e) => ({ name: e.name, path: path.join(p, e.name) })).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
    const up = path.dirname(p); return { path: p, parent: up === p ? '' : up, dirs: dirs.slice(0, 2000) };
  } catch (e) { return { error: e.code === 'ENOENT' ? 'There is no folder ' + p : e.code === 'ENOTDIR' ? p + ' is a file.' : 'Cannot open ' + p }; }
}
module.exports = { list };
