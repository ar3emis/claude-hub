'use strict';
// The Remote tab starts and organises chats on the other computer, never on this one. The tab's own script runs against a
// stand-in page; the calls go over HTTP to a stand-in hub.
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert'), http = require('http');
const farcall = require('../src/engine/farcall');
const src = (f) => fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');
(async () => {
  const calls = [];
  const far = [{ id: 'f1', name: 'Films', folderId: 'p1' }], chats = [{ id: 'c1', title: 'Cut', status: 'idle', started: true }];
  const srv = http.createServer((q, r) => { let b = ''; q.on('data', (d) => (b += d)).on('end', () => {
    if (q.headers['x-hub-key'] !== 'k') { r.writeHead(401); return r.end(); }
    const m = JSON.parse(b); calls.push([m.ch, ...m.args]); let result = true;
    if (m.ch === 'session:new') { result = 'n' + chats.length; chats.push({ id: result, title: 'New session', status: 'idle', started: false, projectId: m.args[0].projectId, sectionId: m.args[0].sectionId }); }
    r.end(JSON.stringify({ result })); }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const pc = { id: 'm1', url: `http://127.0.0.1:${srv.address().port}/`, key: 'k' };
  assert.ok((await farcall.call(pc, 'account:logout', [])).error && !calls.length, 'only the listed calls');
  assert.match((await farcall.call(Object.assign({}, pc, { key: 'x' }), 'session:new', [{}])).error, /key was changed/);
  assert.ok((await farcall.call(null, 'session:new', [])).error);
  assert.match((await farcall.call(Object.assign({}, pc, { url: 'http://127.0.0.1:1/' }), 'session:new', [{}])).error, /Not reachable/);

  const node = () => ({ hidden: false, value: '', dataset: {}, on: {}, classList: { add() {} }, appendChild(x) { return x; }, setAttribute() {}, textContent: '', innerHTML: '',
    querySelector() { return node(); }, getBoundingClientRect: () => ({ left: 0, bottom: 0 }), addEventListener(t, f) { (this.on[t] = this.on[t] || []).push(f); }, contentWindow: { postMessage() {} } });
  const els = {}; const $ = (id) => (els[id] = els[id] || node());
  const W = { window: {}, $, el: node, document: { createElement: node }, VIEW: { filter: 'remote' }, FAR: {}, S: { sessions: [] }, cur: null, renderTree() {}, esc: String, ic: () => '', setInterval() {}, setTimeout() {}, console, encodeURIComponent,
    toasts: [], toast: (t) => W.toasts.push(t), menu: null, popMenu: (i) => { W.menu = i; }, askText: async () => 'Named', confirm: () => true,
    hub: { machinesChats: async () => [{ id: 'm1', name: 'PC', ok: true, sessions: chats.slice(), sections: far, projects: [] }], machinesFrame: async () => null, machinesDo: (id, ch, args) => farcall.call(id === 'm1' ? pc : null, ch, args) } };
  vm.createContext(W); vm.runInContext(src('renderer/remote-tab.js') + '\nthis.T = RemoteTab;', W);
  await W.T.load(true); const settle = () => new Promise((r) => setTimeout(r, 150));
  assert.strictEqual(W.T.create(), true); await settle();
  assert.deepStrictEqual(calls.splice(0), [['session:new', { projectId: null, sectionId: null }]], 'New chat goes to the other computer');
  W.T.create(); await settle(); assert.deepStrictEqual(calls.splice(0), [], 'the unused one is taken again');
  const hit = (map) => ({ closest: (q) => map[q] || null }), ev = (t) => ({ target: t, preventDefault() {}, stopImmediatePropagation() {}, clientX: 0, clientY: 0 });
  const fire = (t, map) => $('tree').on[t][0](ev(hit(Object.assign({ '.far-m': { dataset: { far: 'm1' } } }, map))));
  fire('click', { '[data-farnew],[data-addsec],[data-uact="chat"],.proj [data-act="new"]': { dataset: { uact: 'chat' }, closest: () => ({ dataset: { usec: 'f1' } }) } }); await settle();
  assert.deepStrictEqual(calls.splice(0), [['session:new', { projectId: 'p1', sectionId: 'f1' }]], 'in a section: its folder too');
  fire('contextmenu', { '.srow': { dataset: { sid: 'c1' } } });
  const pick = (n, l = W.menu) => l.find((x) => x && x[0] === n);
  await pick('Rename')[1](); await pick('Pin to top')[1](); await pick('Films', pick('Move to section')[3].sub)[1](); await pick('Archive')[1](); await pick('Delete')[1]();
  assert.deepStrictEqual(calls.splice(0), [['session:rename', 'c1', 'Named'], ['session:set', 'c1', { pinned: true }], ['section:move', ['c1'], 'f1'], ['sessions:archive', ['c1'], true], ['session:delete', 'c1']]);
  W.VIEW.filter = 'all'; assert.strictEqual(W.T.create(), false, 'other tabs start chats here'); assert.deepStrictEqual(W.toasts, []);
  assert.ok(/hostOnly: new Set\([^)]*'machines:do'/.test(src('main.js')), 'not from another computer'); assert.strictEqual(require('../src/api-map').machinesDo.inv, 'machines:do');
  console.log('REMOTETAB OK'); process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
