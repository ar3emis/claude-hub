'use strict';
// Tool servers that start only when a chat uses them (see mcp/lazy-mcp.js). wrap() turns each server of a turn into the
// small stand-in; the hub's own server stays as it is, and so does anything that is not a local program.
const path = require('path'), crypto = require('crypto');

function wrap(servers, o) {
  const outp = {};
  for (const [name, sv] of Object.entries(servers || {})) {
    const local = sv && typeof sv.command === 'string' && sv.command && (!sv.type || sv.type === 'stdio');
    if (!local || name === 'hub' || (o.skip || []).includes(name)) { outp[name] = sv; continue; }
    const key = crypto.createHash('sha1').update(JSON.stringify([sv.command, sv.args || [], sv.env || {}, sv.cwd || ''])).digest('hex').slice(0, 12);
    const lazy = { name, command: sv.command, args: sv.args || [], env: sv.env || {}, cwd: sv.cwd || '', cache: path.join(o.cacheDir, `${name.replace(/[^\w.-]/g, '_')}-${key}.json`) };
    outp[name] = { type: 'stdio', command: o.exe, args: [o.script], env: { ELECTRON_RUN_AS_NODE: '1', HUB_LAZY: JSON.stringify(lazy) } };
  }
  return outp;
}
module.exports = { wrap };
