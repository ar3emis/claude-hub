// Check (or use) agent_send outside the Hub: node scripts/canvas-agent-check.js [--wait <minutes>] [--port <devtools port>]
// Default is check only: which Unreal Canvas agent chat the editor's panel shows and whether a request could be
// delivered now. Nothing is sent. Stubs the Hub's state modules, so it never reads or writes the Hub's state.
'use strict';
const path = require('path');
const E = path.join(__dirname, '..', 'src', 'engine') + path.sep;
const stubs = { store: { state: { sessions: [] } }, review: { roots: () => [] }, proctrack: { procs: new Map(), snap: async () => {} }, slots: { raw: () => ({}) } };
for (const [n, v] of Object.entries(stubs)) { const f = require.resolve(E + n + '.js'); require.cache[f] = { id: f, filename: f, loaded: true, exports: v }; }
const agents = require(E + 'agents.js');

const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
(async () => {
  const end = Date.now() + (+arg('--wait') || 0) * 60e3;
  let r;
  for (;;) {
    r = await agents.send({ check: true, port: arg('--port') });
    // Editor still starting (no Canvas page yet): keep checking until --wait runs out.
    if (r.ok || Date.now() >= end || /no-debug-port/.test(r.code || '')) break;
    await new Promise((res) => setTimeout(res, 15000));
  }
  console.log(JSON.stringify(r, null, 1));
  process.exit(r.ok ? 0 : 1);
})();
