'use strict';
// Starting a program takes Windows up to 20 seconds when a disk is overloaded, and everything else in the process stands
// still meanwhile: the window said "Not responding" (2026-12-30). So small helper programs are started from a thread of
// their own. Same call as child_process.execFile, only nothing is returned; opts.input is written to the program's input.
const cp = require('child_process');
const CODE = `
const { parentPort } = require('worker_threads'), cp = require('child_process');
parentPort.on('message', ({ id, file, args, opts }) => {
  const done = (e, out, err) => parentPort.postMessage({ id, out: String(out || ''), err: String(err || ''), e: e && { message: e.message, code: e.code, killed: e.killed, signal: e.signal } });
  try { const input = opts.input; delete opts.input; const p = cp.execFile(file, args, opts, done); if (p.stdin) { p.stdin.on('error', () => {}); p.stdin.end(input == null ? '' : input); } } catch (e) { done(e); }
});`;
let worker = null, broken = false, n = 0; const open = new Map();

function here(j) { const o = Object.assign({}, j.opts), input = o.input; delete o.input; const p = cp.execFile(j.file, j.args, o, j.cb); if (p && p.stdin) { p.stdin.on('error', () => {}); p.stdin.end(input == null ? '' : input); } }
function lost() { worker = null; const l = [...open.values()]; open.clear(); for (const j of l) j.cb(Object.assign(new Error('the helper thread ended'), { code: -1 }), '', ''); }
function thread() {
  if (worker || broken) return worker;
  try {
    const { Worker } = require('worker_threads'); const w = worker = new Worker(CODE, { eval: true });
    w.on('message', (m) => { const j = open.get(m.id); open.delete(m.id); if (!open.size) w.unref(); if (j) j.cb(m.e ? Object.assign(new Error(m.e.message), m.e) : null, m.out, m.err); });
    w.on('error', () => { broken = true; if (worker === w) lost(); }); w.on('exit', () => { if (worker === w) lost(); });
    w.unref();
  } catch { broken = true; worker = null; }
  return worker;
}
function execFile(file, args, opts, cb) {
  if (typeof opts === 'function') { cb = opts; opts = {}; }
  const j = { file, args: args || [], opts: Object.assign({ windowsHide: true }, opts, { env: Object.assign({}, (opts && opts.env) || process.env) }), cb: cb || (() => {}) }, w = thread();
  if (!w) return here(j);
  const id = ++n; open.set(id, j); w.ref();
  try { w.postMessage({ id, file, args: j.args, opts: j.opts }); } catch { open.delete(id); here(j); }
}
module.exports = { execFile };
