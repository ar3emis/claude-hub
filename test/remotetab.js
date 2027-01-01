'use strict';
// The Remote tab starts and organises chats on the other computer, never on this one. The tab's own script runs against a
// stand-in page; the calls go over HTTP to a stand-in hub.
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert'), http = require('http');
const farcall = require('../src/engine/farcall');
const src = (f) => fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');
(async () => {
  const calls = [];
  const far = [{ id: 'f1', name: 'Films', folderId: 'p1' }], chats = [{ id: 'c1', title: 'Cut', status: 'idle', started: true, sectionId: 'f1', updatedAt: 2 }, { id: 'c2', title: 'Two', status: 'idle', started: true, projectId: 'p1', updatedAt: 1 }];
  const dirs = require('../src/engine/dirs'), top = await dirs.list(''); assert.ok(top.dirs.length > 1); const here = await dirs.list(path.join(__dirname, '..'));
  assert.ok(here.dirs.some((d) => d.name === 'src') && !here.dirs.some((d) => d.name === '.git')); assert.match((await dirs.list(path.join(__dirname, 'nope'))).error, /no folder/); assert.match((await dirs.list(__filename)).error, /is a file/);
  const srv = http.createServer((q, r) => { let b = ''; q.on('data', (d) => (b += d)).on('end', () => {
    if (q.headers['x-hub-key'] !== 'k') { r.writeHead(401); return r.end(); }
    const m = JSON.parse(b); calls.push([m.ch, ...m.args]); let result = true;
    if (m.ch === 'session:new') { result = 'n' + chats.length; chats.push({ id: result, title: 'New session', status: 'idle', started: false, projectId: m.args[0].projectId, sectionId: m.args[0].sectionId }); }
    if (m.ch === 'session:fork') { result = 'fk'; chats.push({ id: 'fk', title: 'Fork: Cut', started: true, status: 'idle' }); } if (m.ch === 'project:add') result = ['p9'];
    r.end(JSON.stringify({ result })); }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const pc = { id: 'm1', url: `http://127.0.0.1:${srv.address().port}/`, key: 'k' };
  assert.ok((await farcall.call(pc, 'account:logout', [])).error && !calls.length, 'only the listed calls');
  assert.match((await farcall.call(Object.assign({}, pc, { key: 'x' }), 'session:new', [{}])).error, /key was changed/);
  assert.ok((await farcall.call(null, 'session:new', [])).error);
  assert.match((await farcall.call(Object.assign({}, pc, { url: 'http://127.0.0.1:1/' }), 'session:new', [{}])).error, /Not reachable/);

  const node = () => ({ hidden: false, value: '', dataset: {}, on: {}, classList: { add() {} }, appendChild(x) { return x; }, setAttribute() {}, textContent: '', innerHTML: '',
    querySelector() { return node(); }, querySelectorAll: () => [], getBoundingClientRect: () => ({ left: 0, bottom: 0 }), addEventListener(t, f) { (this.on[t] = this.on[t] || []).push(f); }, contentWindow: { postMessage() {} } });
  const els = {}; const $ = (id) => (els[id] = els[id] || node());
  const W = { window: {}, $, el: node, document: Object.assign(node(), { createElement: node }), VIEW: { filter: 'remote', group: 'folder', sort: 'recent' }, FAR: {}, DRAG: {}, MSEL: new Set(['mine']), clearDrop() {}, findTwins() {}, renderTree0() { W.drawn.push([W.id(), [...W.MSEL]]); }, drawn: [], keepScroll: (a, f) => f(), localStorage: { setItem() {} },
    sess: (id) => W.get().find((s) => s.id === id), secOf: (s) => s.sectionId || '', sortChats: (l) => l.slice().sort((a, b) => b.updatedAt - a.updatedAt), dropSpot: () => W.spot, dropTarget: () => W.target, pickFolder: async () => 'D:\\Films', renderTree() {}, esc: String, ic: () => '', setInterval() {}, setTimeout() {}, console, encodeURIComponent,
    toasts: [], toast: (t) => W.toasts.push(t), menu: null, popMenu: (i) => { W.menu = i; }, askText: async () => 'Named', confirm: () => true, askHere: async () => true,
    hub: { machinesChats: async () => [{ id: 'm1', name: 'PC', ok: true, sessions: chats.slice(), sections: far, projects: [{ id: 'p1', name: 'P' }, { id: 'p2', name: 'Q' }], accounts: [{ id: 'a1', label: 'A', signedIn: true }] }], machinesFrame: async () => null, machinesDo: (id, ch, args) => farcall.call(id === 'm1' ? pc : null, ch, args) } };
  vm.createContext(W); vm.runInContext("let S = { sessions: [{ id: 'mine' }] }, cur = 'mine'; this.get = () => S.sessions; this.id = () => cur;\n" + src('renderer/remote-tab.js') + '\nthis.T = RemoteTab;', W);
  await W.T.load(true); const settle = () => new Promise((r) => setTimeout(r, 150));
  assert.strictEqual(W.T.create(), true); await settle();
  assert.deepStrictEqual(calls.splice(0), [['session:new', { projectId: null, sectionId: null }]], 'New chat goes to the other computer');
  W.T.create(); await settle(); assert.deepStrictEqual(calls.splice(0), [], 'the unused one is taken again');
  const hit = (map) => ({ closest: (q) => map[q] || null }), ev = (t) => ({ target: t, preventDefault() {}, stopImmediatePropagation() {}, clientX: 0, clientY: 0 });
  const fire = (t, map) => $('tree').on[t][0](ev(hit(Object.assign({ '.far-m': { dataset: { far: 'm1' } } }, map))));
  const button = (data, up) => ({ dataset: data, getBoundingClientRect: () => ({}), closest: () => ({ dataset: up || {} }) });
  fire('click', { 'button,[data-pin]': button({ uact: 'chat' }, { usec: 'f1' }) }); await settle();
  assert.deepStrictEqual(calls.splice(0), [['session:new', { projectId: 'p1', sectionId: 'f1' }]], 'in a section: its folder too');
  fire('contextmenu', { '.srow': { dataset: { sid: 'c1' } } });
  const pick = (n, l = W.menu) => l.find((x) => x && x[0] === n);
  await pick('Rename')[1](); await pick('Pin to top')[1](); await pick('Films', pick('Move to section')[3].sub)[1](); await pick('Archive')[1](); await pick('Delete')[1]();
  assert.deepStrictEqual(calls.splice(0), [['session:rename', 'c1', 'Named'], ['session:set', 'c1', { pinned: true }], ['section:move', ['c1'], 'f1'], ['sessions:archive', ['c1'], true], ['session:delete', 'c1']]);
  fire('contextmenu', { '.srow': { dataset: { sid: 'c1' } } });
  await pick('Same account', pick('Fork')[3].sub)[1](); await pick('A', pick('Move to account')[3].sub)[1](); await pick('Q', pick('Folder')[3].sub)[1](); await pick('Priority for Unreal')[1]();
  assert.deepStrictEqual(calls.splice(0), [['session:fork', 'c1', { accountId: 'same' }], ['session:move', 'c1', 'a1'], ['session:folder', 'c1', 'p2'], ['session:set', 'c1', { priority: true }]]);
  fire('click', { 'button,[data-pin]': button({ farfolder: '' }) }); await settle(); assert.deepStrictEqual(calls.splice(0), [['project:add', 'D:\\Films']]); assert.match(W.toasts.pop(), /Folder added/);

  // Dragging: a chat into another folder, next to a chat of a section, two sections; and nothing from one computer to another.
  const row = (sid, more) => ({ dataset: Object.assign({ sid }, more), matches: () => true, classList: { add() {} }, closest: () => ({ querySelector: () => true, querySelectorAll: () => [{ dataset: { sid: 'c1' } }, { dataset: { sid: 'c2' } }] }) });
  const dnd = async (from, to, far = 'm1') => {
    const e = (map, f) => Object.assign(ev(hit(Object.assign({ '.far-m': { dataset: { far: f } } }, map))), { dataTransfer: { setData() {} }, clientY: 9 });
    $('tree').on.dragstart[0](e(from, 'm1')); await $('tree').on.drop[0](e(to, far)); return calls.splice(0);
  };
  W.spot = null; W.target = { pid: 'p2', usec: '' }; assert.deepStrictEqual(await dnd({ '.srow': row('c2') }, {}), [['session:folder', 'c2', 'p2']]);
  assert.deepStrictEqual(await dnd({ '.srow': row('c2') }, {}, 'm2'), [], 'not onto another computer');
  W.spot = { sid: 'c1', after: false, usec: 'f1', pid: '' };
  const put = await dnd({ '.srow': row('c2') }, {}); assert.deepStrictEqual(put[0], ['section:move', ['c2'], 'f1']); assert.strictEqual(put[1][0], 'session:order'); assert.ok(put[1][1].c2 === put[1][1].c1 - 1, 'just before it'); assert.strictEqual(put.length, 2);
  assert.ok(/stay in the order/.test(W.toasts.pop())); far.push({ id: 'f2', name: 'B' }); await W.T.load(true);
  const head = (id) => ({ dataset: { usec: id }, classList: { add() {} }, getBoundingClientRect: () => ({ top: 0, height: 4 }) });
  assert.deepStrictEqual(await dnd({ '.usec[draggable],.proj[draggable]': head('f1') }, { '.usec': head('f2') }), [['section:order', ['f2', 'f1']]]);

  // Two picked with Ctrl + click go together; this computer's own list and selection are untouched.
  for (const id of ['c1', 'c2']) { const e = ev(hit({ '.far-m': { dataset: { far: 'm1' } }, '.srow': row(id) })); e.ctrlKey = true; $('tree').on.click[0](e); }
  W.drawn.length = 0; W.T.draw(); assert.deepStrictEqual(W.drawn[1][1], ['c1', 'c2']); assert.deepStrictEqual([...W.MSEL], ['mine']); assert.strictEqual(W.id(), 'mine'); assert.strictEqual(W.get()[0].id, 'mine');
  fire('contextmenu', { '.srow': { dataset: { sid: 'c2' } } }); assert.strictEqual(W.menu[0].h, '2 chats selected'); await pick('Archive')[1](); assert.deepStrictEqual(calls.splice(0), [['sessions:archive', ['c1', 'c2'], true]]);
  W.VIEW.filter = 'all'; assert.strictEqual(W.T.create(), false, 'other tabs start chats here'); assert.deepStrictEqual(W.toasts, []);
  assert.ok(/hostOnly: new Set\([^)]*'machines:do'/.test(src('main.js')), 'not from another computer'); assert.strictEqual(require('../src/api-map').machinesDo.inv, 'machines:do');
  console.log('REMOTETAB OK'); process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
