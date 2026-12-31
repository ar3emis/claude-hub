#!/usr/bin/env node
'use strict';
// Sends a render (or any long job) to another of your computers and brings the results back. Plain Node, no packages.
//   node farm.js status
//   node farm.js run [--pc name] --root <folder> [--send path]... [--exclude name]... --out <folder>
//                    [--ram GB] [--vram GB] [--name text] -- <blender|unreal|ffmpeg|python|node>[:version] args...
//   node farm.js fetch <job id> --out <folder> [--pc name]     (after an interruption; the job goes on over there)
//   node farm.js cancel <job id> [--pc name]
// In the arguments {root} is the sent folder over there and {out} is where results must be written; full paths under
// --root are turned into {root} by themselves. Exit 0 done, 1 the job failed, 2 wrong use, 3 no computer to use now.
const fs = require('fs'), path = require('path'), os = require('os'), http = require('http'), crypto = require('crypto');
const { pipeline } = require('stream/promises');
const fsp = fs.promises;
const DATA = process.env.CLAUDEHUB_DATA || path.join(process.env.APPDATA || path.join(os.homedir(), '.config'), 'ClaudeHub');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const gb = (n) => (n / 1024 ** 3).toFixed(2) + ' GB';
class Stop extends Error { constructor(m, code) { super(m); this.code = code; } }

function machines() {
  const link = /^(https?:\/\/[^/#]+)\/?#?k=([0-9a-f]{64})/i.exec(process.env.CLAUDEHUB_FARM_LINK || '');
  if (link) return [{ name: 'linked', url: link[1] + '/', key: link[2] }];
  try { return JSON.parse(fs.readFileSync(path.join(DATA, 'state.json'), 'utf8')).settings.machines || []; } catch { return []; }
}
// One request. `file` is streamed as the body, `to` receives the answer.
function call(pc, method, route, { json, file, size, to, timeout = 120000 } = {}) {
  return new Promise((res, rej) => {
    const data = json ? Buffer.from(JSON.stringify(json)) : null;
    const req = http.request(pc.url + route, { method, headers: Object.assign({ 'x-hub-key': pc.key }, data ? { 'content-type': 'application/json', 'content-length': data.length } : file ? { 'content-length': size } : {}) }, (r) => {
      if (to && r.statusCode === 200) return pipeline(r, fs.createWriteStream(to)).then(() => res({}), rej);
      const parts = []; r.on('data', (d) => parts.push(d)); r.on('error', rej);
      r.on('end', () => {
        const text = Buffer.concat(parts).toString('utf8'); let v = null; try { v = JSON.parse(text); } catch {}
        if (r.statusCode === 200 && v) return res(v);
        rej(new Stop(r.statusCode === 401 ? 'The key was changed on that computer: paste its new link in Computers.' : (v && v.error) || (r.statusCode === 404 ? `${pc.name} has an older Claude Hub without render jobs: update it there.` : `${pc.name} answered ${r.statusCode}`), r.statusCode === 403 ? 3 : 1));
      });
    });
    req.setTimeout(timeout, () => req.destroy(new Error('no answer')));
    req.on('error', rej);
    if (file) pipeline(fs.createReadStream(file, { end: Math.max(0, size - 1) }), req).catch(rej); else req.end(data || undefined);
  });
}
async function choose(want) {
  const list = machines().filter((m) => !want || m.name.toLowerCase() === want.toLowerCase());
  if (!list.length) throw new Stop(want ? `No linked computer is called ${want}.` : 'No other computer is linked (Claude Hub > Computers).', 3);
  const seen = await Promise.all(list.map(async (pc) => { try { return { pc, info: await call(pc, 'GET', 'farm/info', { timeout: 8000 }) }; } catch (e) { return { pc, error: e instanceof Stop ? e.message : 'not reachable: is it on, with Claude Hub open and Tailscale connected?' }; } }));
  const up = seen.filter((x) => x.info && x.info.lend);
  up.sort((a, b) => a.info.jobs.length - b.info.jobs.length);
  return { seen, best: up[0] };
}
async function pick(want) {
  const { seen, best } = await choose(want);
  if (best) return best;
  throw new Stop(seen.map((x) => `${x.pc.name}: ${x.error || 'does not lend its power'}`).join('\n'), 3);
}

// Folders that are remade on the other side, or are of no use there.
const SKIP = ['.git', 'node_modules', '__pycache__', 'Intermediate', 'Saved', 'DerivedDataCache', '.vs'];
async function walk(root, rel, skip, list) {
  const p = path.join(root, rel), st = await fsp.stat(p);
  if (st.isFile()) { list.push({ p: rel.replace(/\\/g, '/'), size: st.size, mtime: st.mtimeMs }); return; }
  if (!st.isDirectory()) return;
  for (const n of await fsp.readdir(p)) if (!skip.has(n) && !/\.blend\d+$|\.hubpart$/i.test(n)) await walk(root, path.join(rel, n), skip, list);
}
// A file read once is not read again while its size and time stand.
async function hashes(root, list) {
  const file = path.join(DATA, 'farm-hashes.json'); let c = {}; try { c = JSON.parse(await fsp.readFile(file, 'utf8')); } catch {}
  for (const f of list) {
    const full = path.join(root, f.p), k = `${full}|${f.size}|${f.mtime}`;
    if (!c[k]) { const h = crypto.createHash('sha256'); for await (const d of fs.createReadStream(full)) h.update(d); c[k] = h.digest('hex'); }
    f.sha = c[k];
  }
  const keys = Object.keys(c); for (const k of keys.slice(0, Math.max(0, keys.length - 20000))) delete c[k];
  try { await fsp.mkdir(DATA, { recursive: true }); await fsp.writeFile(file, JSON.stringify(c)); } catch {}
}

// Brings results over while the job runs (a file is taken once it stops changing), and all of them at the end.
async function follow(pc, id, out, { drop = true, say = console.log, pause = 3000 } = {}) {
  await fsp.mkdir(out, { recursive: true });
  const got = new Map(), seen = new Map(); let lost = 0, line = '', last = '';
  for (;;) {
    let j;
    try { j = await call(pc, 'GET', `farm/job/${id}`, { timeout: 30000 }); lost = 0; }
    catch (e) {
      if (e instanceof Stop) throw e;
      if (++lost > 100) throw new Stop(`${pc.name} stopped answering. The job goes on there: node farm.js fetch ${id} --out "${out}"`, 3);
      await sleep(pause); continue;
    }
    const ended = j.state === 'done' || j.state === 'failed';
    for (const f of j.outputs) {
      const mark = `${f.size}|${f.mtime}`, still = seen.get(f.p) === mark; seen.set(f.p, mark);
      if (got.get(f.p) === mark || !(ended || (still && f.size > 0))) continue;
      const dst = path.resolve(out, f.p); if (!dst.startsWith(path.resolve(out) + path.sep)) continue;
      await fsp.mkdir(path.dirname(dst), { recursive: true });
      try {
        await call(pc, 'GET', `farm/job/${id}/file?p=${encodeURIComponent(f.p)}`, { to: dst + '.hubpart' });
        if ((await fsp.stat(dst + '.hubpart')).size !== f.size && ended) throw new Error('short file');
        await fsp.rename(dst + '.hubpart', dst); got.set(f.p, mark);
      } catch (e) { await fsp.rm(dst + '.hubpart', { force: true }); if (ended) throw new Stop(`Could not bring back ${f.p}: ${e.message}. Try: node farm.js fetch ${id} --out "${out}"`, 1); }
    }
    const tailLine = (j.log || j.err || '').trim().split(/\r?\n/).pop() || '';
    const now = `${j.state}${j.why ? ' (' + j.why + ')' : ''} · ${got.size} file(s) here${tailLine ? ' · ' + tailLine.slice(0, 160) : ''}`;
    if (j.state !== last || (now !== line && Date.now() % 30000 < pause)) { say(now); line = now; last = j.state; }
    if (!ended) { await sleep(pause); continue; }
    if (j.state === 'failed') { say([j.why, j.log, j.err].filter(Boolean).join('\n').slice(-4000)); return 1; }
    say(`Done on ${pc.name}: ${got.size} file(s) in ${path.resolve(out)}`);
    if (drop) await call(pc, 'DELETE', `farm/job/${id}?drop=1`).catch(() => {});
    return 0;
  }
}

function parse(argv) {
  const cut = argv.indexOf('--'), head = cut < 0 ? argv : argv.slice(0, cut), o = { send: [], exclude: [], rest: cut < 0 ? [] : argv.slice(cut + 1), words: [] };
  for (let i = 0; i < head.length; i++) {
    const m = /^--(pc|root|send|exclude|out|ram|vram|name)$/.exec(head[i]);
    if (!m) { o.words.push(head[i]); continue; }
    if (head[i + 1] === undefined) throw new Stop(head[i] + ' needs a value', 2);
    if (Array.isArray(o[m[1]])) o[m[1]].push(head[++i]); else o[m[1]] = head[++i];
  }
  return o;
}
async function run(o, say = console.log, more = {}) {
  if (!o.rest.length || !o.out) throw new Stop('use: node farm.js run --root <folder> --out <folder> -- blender -b {root}/file.blend -o {out}/frame_ -a', 2);
  const { pc, info } = await pick(o.pc);
  const root = path.resolve(o.root || '.');
  const files = [];
  if (o.root) {
    const skip = new Set([...SKIP, ...o.exclude]);
    const outRel = path.relative(root, path.resolve(o.out)); if (outRel && !outRel.startsWith('..') && !path.isAbsolute(outRel)) skip.add(outRel.split(path.sep)[0]); // results are not sent back and forth
    for (const s of o.send.length ? o.send : ['.']) {
      const rel = path.relative(root, path.resolve(root, s)); if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Stop(`${s} is outside --root`, 2);
      await walk(root, rel, skip, files);
    }
    say(`Checking ${files.length} file(s), ${gb(files.reduce((n, f) => n + f.size, 0))} ...`);
    await hashes(root, files);
  }
  const workspace = (path.basename(root).replace(/[^\w.-]+/g, '-').replace(/^[.-]+/, '').slice(0, 40) || 'ws') + '-' + crypto.createHash('sha1').update(os.hostname() + '|' + root.toLowerCase()).digest('hex').slice(0, 10);
  if (o.root) {
    let s;
    for (let i = 0; (s = await call(pc, 'POST', 'farm/sync', { json: { workspace, files: files.map(({ p, size, sha }) => ({ p, size, sha })) }, timeout: 600000 })).busy; i++) { if (!i) say(`Waiting: a job on ${pc.name} is still using this project.`); await sleep(5000); }
    const need = new Set(s.missing), send = files.filter((f) => need.has(f.p)), total = send.reduce((n, f) => n + f.size, 0);
    say(`Sending ${send.length} changed file(s), ${gb(total)}, to ${pc.name}.`);
    let done = 0, shown = Date.now();
    for (const f of send) {
      await call(pc, 'PUT', `farm/file?ws=${workspace}&p=${encodeURIComponent(f.p)}&sha=${f.sha}`, { file: path.join(root, f.p), size: f.size, timeout: 600000 });
      done += f.size; if (Date.now() - shown > 30000) { shown = Date.now(); say(`sent ${gb(done)} of ${gb(total)}`); }
    }
  }
  const low = root.toLowerCase().replace(/\\/g, '/');
  const there = (a) => { if (!o.root) return a; const s = a.replace(/\\/g, '/'), i = s.toLowerCase().indexOf(low); return i < 0 ? a : s.slice(0, i) + '{root}' + s.slice(i + low.length); };
  const [program, ...args] = o.rest;
  const { id } = await call(pc, 'POST', `farm/job?from=${encodeURIComponent(os.hostname())}`, { json: { workspace, program, args: args.map(there), name: o.name, ram: +o.ram || 0, vram: +o.vram || 0 } });
  say(`Job ${id} on ${pc.name} (${info.gpus.map((g) => g.name).join(', ') || info.cpu}). If this is interrupted: node farm.js fetch ${id} --out "${path.resolve(o.out)}" --pc ${pc.name}`);
  return follow(pc, id, o.out, { say, ...more });
}

async function main(argv) {
  const [cmd, ...rest] = argv, o = parse(rest);
  if (cmd === 'status') {
    const { seen } = await choose(o.pc);
    if (!seen.length) throw new Stop('No other computer is linked (Claude Hub > Computers).', 3);
    for (const { pc, info: i, error } of seen) console.log(error ? `${pc.name}: ${error}` : `${pc.name}: ${i.lend ? 'ready' : 'does not lend its power'} · ${i.gpus.map((g) => `${g.name} ${g.freeGb}/${g.totalGb} GB free`).join(', ') || 'no NVIDIA card'} · RAM ${i.freeRamGb}/${i.ramGb} GB free · disk ${i.diskFreeGb} GB free · ${i.tools.join(', ')} · ${i.jobs.length ? i.jobs.map((j) => `job ${j.id} ${j.state}: ${j.name}`).join('; ') : 'idle'}`);
    return seen.some((x) => x.info && x.info.lend) ? 0 : 3;
  }
  if (cmd === 'run') return run(o);
  if ((cmd === 'fetch' || cmd === 'cancel') && o.words[0]) {
    const { pc } = await pick(o.pc);
    if (cmd === 'cancel') { await call(pc, 'DELETE', `farm/job/${o.words[0]}`); console.log('Cancelled.'); return 0; }
    if (!o.out) throw new Stop('--out is needed', 2);
    return follow(pc, o.words[0], o.out);
  }
  throw new Stop('use: node farm.js status | run | fetch <id> | cancel <id>', 2);
}
if (require.main === module) main(process.argv.slice(2)).then((c) => { process.exitCode = c; }, (e) => { console.error(e.message || e); process.exitCode = e.code && Number.isInteger(e.code) ? e.code : 1; });
module.exports = { main, run, parse, follow };
