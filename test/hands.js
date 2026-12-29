'use strict';
// Offline: the voice companion's hands (mcp/hands.py) answer, say plainly what is wrong, and only look here: nothing is pressed.
const { spawn } = require('child_process'), path = require('path'), assert = require('assert');
const py = process.platform === 'win32' && require('../src/engine/voice').findPython('comtypes');
if (!py) { console.log('HANDS OK (skipped: no comtypes here)'); process.exit(0); }
const p = spawn(py, ['-u', path.join(__dirname, '..', 'src', 'mcp', 'hands.py')], { windowsHide: true, env: Object.assign({}, process.env, { PYTHONDONTWRITEBYTECODE: '1' }) });
let b = '', n = 0, err = ''; const wait = {}; p.stderr.on('data', (d) => { err += d; });
p.stdout.on('data', (d) => { b += d; let i; while ((i = b.indexOf('\n')) >= 0) { const m = JSON.parse(b.slice(0, i)); b = b.slice(i + 1); wait[m.id](m.result); } });
const ask = (method, params) => new Promise((r) => { wait[++n] = r; p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n'); }), tool = (name, a) => ask('tools/call', { name, arguments: a || {} });
setTimeout(() => { console.log('FAIL timeout ' + err.slice(-400)); p.kill(); process.exit(1); }, 50000).unref();
(async () => {
  await ask('initialize', {}); const t = (await ask('tools/list', {})).tools; assert.deepStrictEqual(t.map((x) => x.name), ['open', 'look', 'do', 'mouse']); assert.ok(/LAST CHOICE/.test(t[3].description));
  const l = await tool('look'); assert.ok(!l.isError && Array.isArray(JSON.parse(l.content[0].text)));
  for (const [name, a] of [['look', { window: 'no window is called this 4711' }], ['do', { window: 'no window is called this 4711', steps: [{ press: 'x' }] }], ['mouse', { window: 'no window is called this 4711', steps: [] }]]) { const r = await tool(name, a); assert.ok(r.isError && /no window matches/.test(r.content[0].text)); }
  console.log('HANDS OK'); p.kill(); process.exit(0);
})().catch((e) => { console.log('FAIL', e, err.slice(-400)); p.kill(); process.exit(1); });
