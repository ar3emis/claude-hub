'use strict';
// Voice dictation: the window records the mic (16 kHz PCM), this module turns it into text.
// Parakeet v3 on the processor does all of it when it is installed: live text about three times a second and a final text at
// once, whatever the graphics card is doing (2026-12-23: with Unreal running, Whisper took 10 to 78 s a phrase on the GPU
// and the weak small.en text was what stayed). Without it, or when it fails, two Whisper workers do it:
//  - "quick": small.en on the CPU. Live text while you speak and a first text for every phrase. It does not touch the
//    GPU, so it stays fast while Unreal, Blender or a render keeps the graphics card busy.
//  - "careful": large-v3-turbo on the GPU. Re-reads each phrase and replaces the quick text when it is done.
// Stopping never waits on a busy GPU: after a short grace the text you already see is final.
const { spawn } = require('child_process');
const EventEmitter = require('events');
const fs = require('fs');
const path = require('path');
const os = require('os');

const RATE = 16000;
const IDLE_UNLOAD_MS = 12 * 60 * 60 * 1000; // loaded when the Hub starts and kept: the mic answers at once
const CAREFUL_GRACE_MS = 1500; // after stop: wait this long for the careful pass once every phrase has its quick text
const STOP_DEADLINE_MS = 5000; // after stop: final no later than this, whatever is still running...
const SLOW_WAIT_MS = 120e3; // ...unless a phrase has no text at all yet: then wait for it this long (the PC is busy), never drop it
const WARM_AFTER_MS = 3 * 60e3; // a worker idle this long gets a tiny warm-up job when you reach for the mic
const script = (n) => path.join(__dirname, '..', 'voice', n).replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
const WORKER = script('whisper_worker.py'), PARAKEET = script('parakeet_worker.py');

// The speech models are part of the Hub's install (beside the app, not in a download cache that cleaners empty).
const BUILT_IN = process.resourcesPath ? path.join(process.resourcesPath, '..', '..', 'speech-models') : '';
const modelsDir = () => [process.env.HUB_MODELS_DIR, BUILT_IN, path.join(process.env.LOCALAPPDATA || '', 'Programs', 'claude-hub', 'speech-models')].find((d) => d && fs.existsSync(path.join(d, 'large-v3-turbo', 'model.bin')));

const parakeetDir = () => (process.env.HUB_VOICE_ENGINE === 'whisper' ? '' : [process.env.HUB_MODELS_DIR, BUILT_IN, path.join(process.env.LOCALAPPDATA || '', 'Programs', 'claude-hub', 'speech-models')].filter(Boolean).map((d) => path.join(d, 'parakeet-v3')).find((d) => ['encoder.int8.onnx', 'decoder.int8.onnx', 'joiner.int8.onnx', 'tokens.txt', 'bpe.vocab'].every((n) => fs.existsSync(path.join(d, n)))) || '');

// A Python that has the package (faster-whisper, or sherpa-onnx for Parakeet). Never rely on PATH alone: the app inherits Explorer's environment,
// where "python" can be the Microsoft Store stub or another interpreter without the packages.
function findPython(pkg = 'faster_whisper') {
  if (process.env.HUB_PYTHON) return process.env.HUB_PYTHON;
  const la = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  for (const v of ['311', '312', '310', '313']) {
    for (const dir of [path.join(la, 'Programs', 'Python', `Python${v}`), path.join('C:\\Program Files', `Python${v}`), path.join('C:\\', `Python${v}`)]) {
      const exe = path.join(dir, 'python.exe');
      if (!fs.existsSync(exe)) continue;
      const sitePkgs = [path.join(dir, 'Lib', 'site-packages'), path.join(process.env.APPDATA || '', 'Python', `Python${v}`, 'site-packages')];
      if (sitePkgs.some((d) => fs.existsSync(path.join(d, pkg)))) return exe;
    }
  }
  return pkg === 'faster_whisper' ? 'python' : null;
}
const LOG = path.join(process.env.CLAUDEHUB_DATA || path.join(process.env.APPDATA || os.homedir(), 'ClaudeHub'), 'voice.log');
function log(line) { try { fs.mkdirSync(path.dirname(LOG), { recursive: true }); fs.appendFileSync(LOG, `[${new Date().toISOString()}] ${line}\n`); } catch {} }

function wav(pcm) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8); h.write('fmt ', 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(RATE, 24);
  h.writeUInt32LE(RATE * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

// One Python process with one model. Jobs run one at a time, phrases before live reads; only the newest live read is kept.
class Worker extends EventEmitter {
  constructor(name, env) { super(); this.name = name; this.env = env; this.p = null; this.ready = false; this.busy = null; this.queue = []; this.buf = ''; this.crashes = 0; this.unloading = false; this.dead = false; this.cpu = false; }
  start() {
    if (this.p || this.dead) return;
    this.ready = false; this.unloading = false;
    const py = this.fast ? findPython('sherpa_onnx') || 'python' : findPython(), file = this.fast ? PARAKEET : WORKER;
    const env = Object.assign({}, process.env, { PYTHONIOENCODING: 'utf-8', HF_HUB_OFFLINE: '1' }, this.env);
    if (this.fast) env.HUB_PARAKEET_DIR = this.fast;
    if (this.cpu) env.HUB_WHISPER_DEVICE = 'cpu';
    const md = modelsDir(); if (md) env.HUB_MODELS_DIR = md;
    log(`start ${this.name}: ${py} ${file}${env.HUB_WHISPER_DEVICE === 'cpu' ? ' (cpu)' : ''}`);
    let p;
    try { p = spawn(py, ['-u', file], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env }); }
    catch (e) { log(`${this.name} spawn failed: ${e.message}`); this.dead = true; this.emit('fatal', `Could not start Python for voice: ${e.message}`); return; }
    this.p = p; let err = '';
    // Above Unreal and renders (Normal / BelowNormal): on 2026-12-18 a 2 s phrase took 58 s while Unreal was busy.
    try { os.setPriority(p.pid, os.constants.priority.PRIORITY_ABOVE_NORMAL); } catch {}
    p.stdout.on('data', (d) => {
      if (this.p !== p) return;
      this.buf += d.toString('utf8');
      let i;
      while ((i = this.buf.indexOf('\n')) >= 0) {
        const l = this.buf.slice(0, i).trim(); this.buf = this.buf.slice(i + 1);
        if (!l) continue;
        let m; try { m = JSON.parse(l); } catch { log(`${this.name} stdout: ${l}`); continue; }
        if (m.ready) { this.gpu = /^cuda/.test(m.device); this.ready = true; this.crashes = 0; log(`${this.name} ready ${m.model} on ${m.device}`); this.emit('ready', m); this.flush(); continue; }
        if (m.error && m.id == null) { log(`${this.name} error: ${m.error}`); continue; }
        const job = this.busy; this.busy = null;
        if (job && job.id === m.id) { this.lastDone = Date.now(); this.lastMs = Date.now() - job.t1; log(`${this.name} ${job.kind} ${job.secs.toFixed(1)}s audio: ${Date.now() - job.t1} ms`); this.emit('result', job, m); }
        this.flush();
      }
    });
    p.stderr.on('data', (d) => { const t = d.toString('utf8'); err = (err + t).slice(-4000); log(`${this.name} stderr: ${t.trim()}`); });
    p.on('error', (e) => { log(`${this.name} process error: ${e.message}`); if (this.p === p) { this.p = null; this.dead = true; this.emit('fatal', `Could not start Python for voice (${py}): ${e.message}`); } });
    p.on('close', (code) => {
      log(`${this.name} exit ${code}${this.unloading ? ' (unloaded)' : ''}`);
      if (this.p !== p) return;
      const wasReady = this.ready;
      this.p = null; this.ready = false; this.buf = '';
      if (this.busy) { this.queue.unshift(this.busy); this.busy = null; } // retry the job it was working on
      if (this.unloading) return;
      this.crashes++;
      if (this.crashes >= 2 || (!wasReady && !this.cpu && /cuda|cudnn|cublas|gpu/i.test(err))) this.cpu = true;
      if (this.crashes <= 3) { setTimeout(() => this.start(), 300); return; }
      this.dead = true;
      const tail = err.split('\n').map((x) => x.trim()).filter(Boolean).slice(-2).join(' ');
      this.emit('fatal', `Speech model failed to load (exit ${code}). ${tail} — details in ${LOG}`);
    });
  }
  add(job) {
    if (job.kind === 'partial') this.queue = this.queue.filter((j) => j.kind !== 'partial'); // only the newest live read matters
    this.queue.push(job); this.start(); this.flush();
  }
  has(kind) { return (this.busy && this.busy.kind === kind) || this.queue.some((j) => j.kind === kind); }
  idle() { return !this.busy && !this.queue.length; }
  drop(pred) { this.queue = this.queue.filter((j) => !pred(j)); }
  flush() {
    if (!this.ready || this.busy || !this.p) return;
    let k = this.queue.findIndex((j) => j.kind === 'seg'); if (k < 0) k = this.queue.length - 1;
    if (k < 0) return;
    const job = this.queue.splice(k, 1)[0];
    job.t1 = Date.now(); this.busy = job;
    this.p.stdin.write(JSON.stringify({ id: job.id, wav: job.file, final: job.kind === 'seg' && this.name === 'careful' }) + '\n');
  }
  // force: also one that has been stuck on a job for 2 minutes (it held its memory for good and was never idle).
  unload(force) {
    if (force && this.p && this.busy && Date.now() - this.busy.t1 > 120e3) { this.busy = null; this.queue = []; }
    if (this.p && !this.unloading && this.idle()) { this.unloading = true; try { this.p.stdin.end(); } catch {} const p = this.p; setTimeout(() => { try { p.kill(); } catch {} }, 1500); return true; }
    return false;
  }
}

class Voice extends EventEmitter {
  constructor() {
    super();
    // Not in %TEMP%: a cleaner (Windows' own or a scheduled one) deleted that folder while the hub was running (2026-12-17),
    // every phrase then failed to save and the dictation hung. The folder is also re-created before every write.
    this.dir = path.join(path.dirname(LOG), 'voice-tmp');
    try { fs.mkdirSync(this.dir, { recursive: true }); for (const f of fs.readdirSync(this.dir)) if (/^u\d+\.wav$/.test(f)) fs.unlinkSync(path.join(this.dir, f)); } catch {}
    this.chunks = []; this.bytes = 0; this.recording = false; this.seq = 0; this.timer = null; this.idle = null; this.files = new Map();
    this.careful = new Worker('careful', {});
    this.quick = new Worker('quick', { HUB_WHISPER_DEVICE: 'cpu', HUB_WHISPER_MODEL: process.env.HUB_WHISPER_QUICK || 'small.en', HUB_WHISPER_THREADS: '6' });
    this.useFast(findPython('sherpa_onnx') ? parakeetDir() : '');
    for (const w of [this.careful, this.quick]) {
      w.on('result', (job, m) => this.onResult(w, job, m));
      w.on('ready', (m) => { w.readyAt = Date.now(); if (w === this.careful || w.fast) this.emit('status', { state: 'ready', model: m.model, device: m.device }); this.armUnload(); });
    }
    this.careful.on('fatal', (msg) => { this.careful.queue = []; if (this.quick.dead) this.emit('error', msg); else this.maybeFinal(); });
    this.quick.on('fatal', () => {
      if (this.fast) { log('Parakeet failed: Whisper takes over'); this.useFast(''); this.quick.dead = this.careful.dead = false; this.quick.crashes = 0; this.quick.start(); this.careful.start(); return; } // what waits in the queue is read by Whisper
      this.quick.queue = []; this.maybeFinal(); }); // without it, the careful worker does everything as before
  }
  // One worker for everything (Parakeet), or the two Whisper ones.
  useFast(dir) { this.fast = this.quick.fast = dir; if (dir) this.careful.dead = true; }
  get active() { return this.recording; }
  // The accurate model on the graphics card reads live when it is loaded and keeping up (0.7 s for 14 s of speech, measured);
  // the small CPU model takes over while the card is busy (a render, Unreal) or the big one is still loading.
  get gpuLive() { const c = this.careful; return !c.dead && c.ready && c.gpu && !((c.lastMs || 0) > 2500 && Date.now() - c.lastDone < 30e3) && !(c.busy && Date.now() - c.busy.t1 > 2500); }
  get live() { return this.gpuLive || this.quick.dead ? this.careful : this.quick; } // who reads the phrase being spoken
  prewarm() { this.quick.start(); this.careful.start(); }

  ensureWorker() {
    clearTimeout(this.idle);
    if (!this.careful.ready && !this.quick.ready && !this.careful.dead) this.emit('status', { state: 'loading' });
    this.quick.start(); this.careful.start();
    this.warm();
    clearTimeout(this.loadGuard); // never an endless "loading": say what is wrong
    this.loadGuard = setTimeout(() => { if (this.recording && !this.careful.ready && !this.quick.ready) this.emit('error', `The speech model did not load in 60 seconds. Details in ${LOG}`); }, 60e3);
  }
  // A model that sat idle for a while (Windows moved it out of memory, or Unreal took the graphics card) is slow on its
  // first job: give it a half-second of silence now, so it is awake by the time your first phrase arrives.
  warm() {
    for (const w of [this.quick, this.careful]) {
      if (w.dead || !w.ready || !w.idle() || Date.now() - (w.lastDone || w.readyAt || 0) < WARM_AFTER_MS) continue;
      const file = this.writeWav('w' + w.name, Buffer.alloc(RATE)); if (!file) continue;
      w.lastDone = Date.now(); w.add({ id: ++this.seq, file, kind: 'warm', secs: 0.5 }); log(`${w.name} warm-up`);
    }
  }
  armUnload() {
    clearTimeout(this.idle);
    if (this.recording || !this.careful.idle() || !this.quick.idle()) return;
    this.idle = setTimeout(() => this.unload(), IDLE_UNLOAD_MS);
  }
  // Each phrase is read by both workers: the quick text shows at once, the careful one replaces it when it arrives.
  writeWav(id, pcm) {
    const data = wav(pcm);
    for (const dir of [this.dir, path.join(os.tmpdir(), 'claudehub-voice')]) {
      try { fs.mkdirSync(dir, { recursive: true }); const f = path.join(dir, `u${id}.wav`); fs.writeFileSync(f, data); return f; }
      catch (e) { log(`could not write a phrase to ${dir}: ${e.message}`); }
    }
    return null;
  }
  enqueue(pcm, kind, idx) {
    const id = ++this.seq;
    const file = this.writeWav(id, pcm);
    if (!file) return null;
    const base = { id, file, kind, idx, gen: this.gen, start: this.commitAt, end: this.commitAt + pcm.length, secs: pcm.length / (RATE * 2) };
    const to = kind === 'seg' ? (this.gpuLive ? [this.careful] : [this.quick, this.careful].filter((w) => !w.dead)) : [this.live];
    this.files.set(file, to.length);
    for (const w of to) w.add(Object.assign({}, base));
    return file;
  }
  release(file) { const n = (this.files.get(file) || 1) - 1; if (n <= 0) { this.files.delete(file); try { fs.unlinkSync(file); } catch {} } else this.files.set(file, n); }
  text() { return this.parts.map((x) => x.text).concat(this.recording ? [this.tailText] : []).filter(Boolean).join(' ').replace(/\s+/g, ' ').trim(); }
  onResult(w, job, m) {
    if (job.kind === 'warm') { try { fs.unlinkSync(job.file); } catch {} this.armUnload(); return; }
    this.release(job.file);
    if (job.gen === this.gen && this.parts) {
      const t = (m.text || '').trim();
      if (m.error) log(`${w.name} job error: ${m.error}`);
      else if (job.kind === 'seg') {
        const p = this.parts[job.idx];
        if (p && w === this.careful) { p.text = t; p.careful = true; p.quick = true; }
        else if (p && !p.careful) { if (t || !p.text) p.text = t; p.quick = true; }
        if (this.recording || this.stopping) this.emit('partial', this.text());
      } else if (this.recording && job.start === this.commitAt) { this.tailText = t; this.tailEnd = job.end; this.emit('partial', this.text()); }
      this.maybeFinal();
    }
    this.armUnload();
  }
  // Final once every phrase has its careful text; or, after a short grace, once each has at least its quick text;
  // and in any case a few seconds after stop, with the text that is on screen.
  maybeFinal(force) {
    if (this.recording || !this.stopping) return;
    const all = (k) => this.parts.every((x) => x[k]);
    const since = Date.now() - this.stopAt;
    const carefulGone = this.careful.dead;
    if (!force && !all('careful') && !(all('quick') && (since >= CAREFUL_GRACE_MS || carefulGone))) return;
    // The deadline never throws words away: a phrase with no text yet keeps the dictation open (up to 2 min).
    if (force === 'deadline' && since < SLOW_WAIT_MS && this.parts.some((x) => !x.text && !x.quick && !x.careful) && !(this.quick.dead && this.careful.dead)) {
      if (!this.slowSaid) { this.slowSaid = true; log('deadline: a phrase has no text yet, still waiting'); this.emit('status', { state: 'slow' }); }
      clearTimeout(this.finalTimer); this.finalTimer = setTimeout(() => this.maybeFinal('deadline'), 2000); return;
    }
    this.stopping = false; clearTimeout(this.finalTimer);
    const why = all('careful') ? 'careful' : all('quick') ? (this.fast ? 'parakeet' : 'quick text (careful pass still busy)') : 'deadline: text on screen';
    log(`final after ${since} ms: ${why}`);
    // Jobs of this dictation that have not started yet are no longer needed.
    const g = this.gen; for (const w of [this.quick, this.careful]) { const gone = w.queue.filter((j) => j.gen === g); w.drop((j) => j.gen === g); gone.forEach((j) => this.release(j.file)); }
    this.emit('final', this.text());
  }
  // Close the current phrase and send it for its passes. Its live text shows until a pass returns.
  commit(final) {
    const all = Buffer.concat(this.chunks); this.chunks = [all];
    const tail = all.subarray(this.commitAt);
    const startAt = this.commitAt;
    this.commitAt = all.length;
    const keep = final ? tail.length >= RATE * 2 * 0.3 && (this.tailVoiced || this.tailText) : this.tailVoiced;
    if (keep) {
      // On stop, a live text that already covers the phrase up to where speech ended counts as its quick text.
      const spokenEnd = all.length - Math.round(this.silentMs * 32);
      const covered = final && this.tailText && (this.tailEnd || 0) >= spokenEnd - RATE * 2 * 0.25;
      this.parts.push({ text: this.tailText, quick: !!covered, careful: false });
      const save = this.commitAt; this.commitAt = startAt; const sent = this.enqueue(Buffer.from(tail), 'seg', this.parts.length - 1); this.commitAt = save;
      if (!sent) { const pt = this.parts[this.parts.length - 1]; pt.quick = true; pt.careful = true; } // nothing to wait for: keep the live text of this phrase
    }
    this.tailText = ''; this.tailEnd = 0; this.tailVoiced = false; this.voicedMs = 0;
  }
  tick() { try { this.tick0(); } catch (e) { log(`tick error: ${e.message}`); } }
  tick0() {
    if (!this.recording) return;
    const tailSec = (this.bytes - this.commitAt) / (RATE * 2);
    // Longer phrases give Parakeet the context it needs, and a pause to think is not the end of a sentence.
    if (this.fast ? this.tailVoiced && ((this.silentMs >= 900 && tailSec >= 8) || (tailSec >= 16 && this.silentMs >= 300) || tailSec >= 26) : this.tailVoiced && ((this.silentMs >= 550 && tailSec >= 1) || (tailSec >= 20 && this.silentMs >= 200) || tailSec >= 28)) return this.commit(false);
    if (this.tailVoiced && tailSec >= 0.5 && !this.live.has('partial') && this.silentMs < 1500 && this.bytes > (this.partialAt || 0)) {
      const all = Buffer.concat(this.chunks); this.chunks = [all];
      this.partialAt = this.bytes; this.enqueue(Buffer.from(all.subarray(this.commitAt)), 'partial');
    }
  }
  start() {
    this.emit('begin'); this.gen = (this.gen || 0) + 1;
    for (const w of [this.quick, this.careful]) { const old = w.queue; w.queue = []; old.forEach((j) => this.release(j.file)); }
    this.chunks = []; this.bytes = 0; this.commitAt = 0; this.parts = []; this.tailText = ''; this.tailEnd = 0; this.tailVoiced = false;
    this.partialAt = 0; this.voicedMs = 0; this.silentMs = 0; this.floor = 300; this.recording = true; this.stopping = false;
    this.quick.dead = false; this.careful.dead = !!this.fast; // a new dictation tries a failed worker again
    this.ensureWorker();
    clearInterval(this.timer);
    this.timer = setInterval(() => this.tick(), 150);
  }
  push(b) {
    if (!this.recording) return;
    this.chunks.push(b); this.bytes += b.length;
    // Speech or silence, from the loudness of this block against the room's noise floor.
    const n = b.length >> 1; let sum = 0;
    for (let i = 0; i < n; i++) { const v = b.readInt16LE(i * 2); sum += v * v; }
    const rms = Math.sqrt(sum / Math.max(1, n)); const ms = n / 16;
    if (rms < this.floor * 1.5) this.floor = this.floor * 0.9 + rms * 0.1; else this.floor = Math.min(this.floor * 1.01, 3000);
    if (rms > Math.max(500, this.floor * 3)) { this.voicedMs += ms; this.silentMs = 0; if (this.voicedMs >= 120) this.tailVoiced = true; }
    else this.silentMs += ms;
  }
  stop() {
    if (!this.recording) return;
    clearInterval(this.timer);
    try { this.commit(true); } catch (e) { log(`commit on stop failed: ${e.message}`); }
    try { const all = Buffer.concat(this.chunks); if (all.length > RATE * 2) fs.writeFileSync(path.join(path.dirname(LOG), 'voice-last.wav'), wav(all)); } catch {} // the whole recording stays on disk until the next dictation
    this.recording = false; this.stopping = true; this.stopAt = Date.now(); this.emit('end', this.bytes > RATE * 2 * 5 ? path.join(path.dirname(LOG), 'voice-last.wav') : null);
    for (const w of [this.quick, this.careful]) { const gone = w.queue.filter((j) => j.kind === 'partial'); w.drop((j) => j.kind === 'partial'); gone.forEach((j) => this.release(j.file)); }
    clearTimeout(this.finalTimer);
    this.graceTimer = setTimeout(() => this.maybeFinal(), CAREFUL_GRACE_MS + 50);
    this.slowSaid = false; this.finalTimer = setTimeout(() => this.maybeFinal('deadline'), STOP_DEADLINE_MS);
    this.maybeFinal();
  }
  // Finish now with the text on screen (the window's "stop waiting").
  finishNow() { if (this.stopping) this.maybeFinal(true); }
  cancel() {
    if (this.recording) this.emit('end', null); this.gen = (this.gen || 0) + 1; this.recording = false; this.stopping = false; clearInterval(this.timer); clearTimeout(this.finalTimer); clearTimeout(this.graceTimer);
    this.chunks = []; this.parts = [];
    for (const w of [this.quick, this.careful]) { const old = w.queue; w.queue = []; old.forEach((j) => this.release(j.file)); }
  }
  // Loaded and unused, the speech models hold several GB. When memory is short and the mic has not been used for a while
  // they go; the next press of the mic loads them again.
  spare(freeGb) {
    const used = Math.max(...[this.quick, this.careful].map((w) => w.lastDone || w.readyAt || 0));
    if (freeGb < 10 && !this.recording && used && Date.now() - used > 10 * 60e3 && (this.quick.p || this.careful.p)) {
      const done = [this.quick, this.careful].filter((w) => w.unload(true)).map((w) => w.name);
      if (done.length) log(`unloaded ${done.join(' and ')}: only ${freeGb.toFixed(1)} GB of RAM free`);
    }
  }
  unload() { if (this.recording) return; this.quick.unload(); this.careful.unload(); }
}

module.exports = Object.assign(new Voice(), { findPython });
