'use strict';
// An empty window is loaded again until it draws; a drawn one is left alone.
const assert = require('assert'), { guard } = require('../src/engine/blankguard');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function fake(answer) {
  const w = { loads: 0, crashes: 0, isDestroyed: () => false };
  w.webContents = { on: () => {}, reload: () => { w.loads++; }, forcefullyCrashRenderer: () => { w.crashes++; }, executeJavaScript: () => answer(w) };
  return w;
}
(async () => {
  const o = { every: 20, answer: 20, tries: 3 };
  const ok = fake(async () => true); guard(ok, () => {}, o);
  const late = fake(async (w) => w.loads >= 1); guard(late, () => {}, o);
  const hung = fake(() => new Promise(() => {})); const said = []; guard(hung, (m) => said.push(m), o);
  await wait(400);
  assert.strictEqual(ok.loads, 0, 'a drawn window is left alone');
  assert.strictEqual(late.loads, 1, 'loaded once more, then left');
  assert.ok(hung.loads === 3 && hung.crashes === 2 && /giving up/.test(said.at(-1)), 'a page that never answers gets a new process, a few times only');
  console.log('BLANKGUARD OK'); process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
