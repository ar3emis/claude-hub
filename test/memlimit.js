'use strict';
// No limit on how many chats work at once. And the memory watch warns under the RAM floor and over the graphics limit, not again and again. Offline.
const os = require('os'), path = require('path'), fs = require('fs'), assert = require('assert');
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-memlimit-'));
process.env.CLAUDEHUB_DATA = D;
const store = require('../src/engine/store'), runner = require('../src/engine/runner'), mw = require('../src/engine/memwatch');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  store.state.accounts.push({ id: 'a', label: 'a', color: '#fff', configDir: path.join(D, 'acct'), enabled: true, signedIn: true, cooldownUntil: 0, usage: { five: { pct: 0 }, week: { pct: 0 }, scoped: {} } });
  runner.scheduleUsage = () => {};
  store.state.settings.maxChats = 2; // an old setting: no longer a limit
  const mk = (t) => { const s = runner.createSession({ modelMode: 'sonnet', title: t }); Object.assign(s, { titleManual: true, autoTitled: true, cwd: D, started: true }); return s; };
  const started = [], ends = {};
  runner.spawnTurn = (s, acc, prompt) => { started.push(s.title); runner.procs.set(s.id, { pid: 1 }); return new Promise((r) => { ends[s.title] = () => { runner.procs.delete(s.id); r({ ok: true }); }; }); };
  const names = 'ABCDEFGHIJ'.split('');
  for (const s of names.map(mk)) runner.send(s.id, 'go', { auto: true, by: 'Schedule' });
  await wait(400); assert.deepStrictEqual(started.sort(), names, 'every chat starts, however many are working');
  for (const k of Object.keys(ends)) ends[k]();

  // memory watch
  const st = {}, o = { ramFloorGb: 10, vramWarnPct: 93 }, V = (pct) => ({ usedGb: 1, totalGb: 16, pct });
  let r = mw.judge(st, { freeGb: 20, totalGb: 64, vram: V(50) }, o, 0); assert.strictEqual(r.notes.length, 0);
  r = mw.judge(st, { freeGb: 9.5, totalGb: 64, vram: V(94) }, o, 1000); assert.strictEqual(r.notes.length, 2, 'warns for both'); assert.ok(r.lowRam && r.highVram);
  r = mw.judge(st, { freeGb: 9, totalGb: 64, vram: V(95) }, o, 60e3); assert.strictEqual(r.notes.length, 0, 'not again a minute later');
  r = mw.judge(st, { freeGb: 9, totalGb: 64, vram: V(95) }, o, 11 * 60e3); assert.strictEqual(r.notes.length, 2, 'again after ten minutes');
  r = mw.judge(st, { freeGb: 10.5, totalGb: 64, vram: V(91) }, o, 12 * 60e3); r = mw.judge(st, { freeGb: 9.9, totalGb: 64, vram: V(94) }, o, 13 * 60e3);
  assert.strictEqual(r.notes.length, 0, 'hovering around the limit does not warn again');
  r = mw.judge(st, { freeGb: 13, totalGb: 64, vram: V(80) }, o, 14 * 60e3); r = mw.judge(st, { freeGb: 9, totalGb: 64, vram: null }, o, 15 * 60e3);
  assert.strictEqual(r.notes.length, 1, 'after a clear recovery it warns again; no graphics card is fine');
  assert.strictEqual(mw.judge({}, { freeGb: 11, totalGb: 64, vram: V(93) }, {}, 0).notes.length, 0, 'defaults: 10 GB and over 93%');
  const live = await mw.read(); assert.ok(live.freeGb > 0 && live.totalGb >= live.freeGb);
  fs.rmSync(D, { recursive: true, force: true });
  console.log('MEMLIMIT OK'); process.exit(0);
})().catch((e) => { console.error('MEMLIMIT FAILED', e); process.exit(1); });
