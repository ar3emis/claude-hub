'use strict';
// The voice companion, the Hub's side: settings, which account and model she thinks with, the list of chats she can refer
// to, and what she does in chats. Hearing, thinking and speaking run in a process of their own (companion-host.js), so
// she stays quick while the Hub is busy.
const EventEmitter = require('events');
const crypto = require('crypto'), fs = require('fs'), path = require('path');
const store = require('./store');
const { VOICES, FINE } = require('./companion-host');

const FILE = path.join(store.DIR, 'companion.json'), NOTES = path.join(store.DIR, 'companion-notes.md'), PROFILE = path.join(store.DIR, 'companion-voice.json');
const WATCH = path.join(store.DIR, 'companion-watch.json'); // chats she wrote to and has not reported on yet; survives a restart
const OUTBOX = path.join(store.DIR, 'companion', 'outbox'); // orders for chats given while the Hub did not answer
const LOG = path.join(store.DIR, 'companion.log');
const unpacked = (...p) => path.join(__dirname, '..', ...p).replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
const DEFAULTS = { on: false, muted: false, name: 'Iris', voice: 'savannah', speed: 1, model: 'sonnet', onlyMe: true, yields: true, hotkey: 'Ctrl+Alt+V' };
const FIRST = ['wisp'], HANDS = ['Bash', 'PowerShell', 'Read', 'Write', 'Edit', 'Glob', 'Grep'];
const log = (l, at) => { try { if (fs.existsSync(LOG) && fs.statSync(LOG).size > 1e6) fs.renameSync(LOG, LOG + '.old'); fs.appendFileSync(LOG, `${at || new Date().toISOString()} ${l}\n`); } catch {} };
const speech = () => [process.env.HUB_MODELS_DIR, process.resourcesPath ? path.join(process.resourcesPath, '..', '..', 'speech-models') : '', path.join(process.env.LOCALAPPDATA || '', 'Programs', 'claude-hub', 'speech-models')].filter(Boolean);
const having = (dir, files) => speech().map((d) => path.join(d, dir)).find((d) => files.every((n) => fs.existsSync(path.join(d, n)))) || '';
const modelsDir = () => having('companion', ['silero_vad.onnx', 'speaker.onnx', 'smart-turn.onnx', 'phonon/model.q8.gguf', 'phonon/voices/delia.safetensors']);
const parakeet = () => having('parakeet-v3', ['encoder.int8.onnx', 'decoder.int8.onnx', 'joiner.int8.onnx', 'tokens.txt', 'bpe.vocab']);

class Companion extends EventEmitter {
  constructor() {
    super();
    let c = {}; try { c = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch {}
    this.cfg = Object.assign({}, DEFAULTS, c); if (!VOICES.some((v) => v[0] === this.cfg.voice)) { this.cfg.voice = DEFAULTS.voice; this.cfg.speed = DEFAULTS.speed; } // a voice of the earlier speech model
    if (!this.cfg.fine && having('zonos3', ['zonos3-server.exe', 'backbone-ptq.gguf', 'zac-keep2.gguf', 'steer.gguf'])) { if (!FINE.includes(this.cfg.voice)) this.cfg.voice = DEFAULTS.voice; this.cfg.fine = true; try { fs.writeFileSync(FILE, JSON.stringify(this.cfg, null, 1)); } catch {} } // once, when the more natural voices arrive; an older one chosen after that stays
    this.key = crypto.randomBytes(24).toString('hex');
    this.recent = []; this.watch = new Map(); this.problem = ''; this.host = null; this.at = { state: 'off', error: '', learned: 0 }; this.chats = '';
  }
  init(runner) {
    this.runner = runner; const voice = require('./voice');
    try { for (const [id, at] of JSON.parse(fs.readFileSync(WATCH, 'utf8'))) if (Date.now() - at < 24 * 3600e3) this.watch.set(id, { at, told: Date.now(), n: 0 }); } catch {}
    runner.on('ev', (sid, e) => { if (e.k === 'text' && !e.parent && this.watch.has(sid)) this.progress(sid, String(e.text || '')); });
    voice.on('begin', () => { clearTimeout(this.release); this.tell({ t: 'hold', on: true }); });
    voice.on('end', (file) => { clearTimeout(this.release); this.release = setTimeout(() => this.tell({ t: 'hold', on: false, learn: file || undefined }), 400); });
    runner.on('turn-done', (sid, r) => {
      if (!this.unwatch(sid)) return;
      const s = store.session(sid); if (!s) return;
      this.tell({ t: 'event', text: `[event] The chat "${s.title}" that you wrote to has ${r.ok ? 'finished its turn' : 'stopped with an error'}. The end of its answer:\n${String(r.text || '').slice(-900)}\n\nTell the user the outcome in one short sentence.` });
    });
    if (this.cfg.on) this.start();
  }
  set(patch) {
    const was = Object.assign({}, this.cfg);
    for (const k of Object.keys(DEFAULTS)) if (k in patch && typeof patch[k] === typeof DEFAULTS[k]) this.cfg[k] = patch[k];
    this.cfg.name = String(this.cfg.name).replace(/[^\p{L}\p{N} '-]/gu, '').trim().slice(0, 24) || DEFAULTS.name; this.cfg.speed = Math.min(1.6, Math.max(0.7, +this.cfg.speed || 1));
    if (Array.isArray(patch.pos)) this.cfg.pos = patch.pos.slice(0, 2).map(Number);
    if (Array.isArray(patch.panel)) this.cfg.panel = patch.panel.slice(0, 4).map(Number);
    try { fs.writeFileSync(FILE + '.tmp', JSON.stringify(this.cfg, null, 1)); fs.renameSync(FILE + '.tmp', FILE); } catch (e) { log('settings not saved: ' + e.message); }
    if (this.cfg.muted !== was.muted) clearTimeout(this.wake);
    if (this.cfg.on !== was.on) { if (this.cfg.on) this.start(); else this.stop(); }
    else if (this.cfg.on) { this.tell({ t: 'cfg', cfg: this.cfg }); if (this.cfg.name !== was.name || this.cfg.model !== was.model) this.brains(); }
    this.emit('cfg', this.cfg); this.ui(); return this.info();
  }

  // ---------- her process ----------
  spawn(env) { return require('electron').utilityProcess.fork(path.join(__dirname, 'companion-host.js'), [], { serviceName: 'Claude Hub voice', stdio: 'ignore', env }); }
  start() {
    if (!this.runner || this.host) return; // the Hub is still starting: init() goes on from here
    const dir = modelsDir(), ears = parakeet(), python = require('./voice').findPython('sherpa_onnx');
    this.problem = !dir || !ears || !python ? 'The voice models are missing. Run "node scripts/hub.js voice" in the source folder, then switch it on again.' : '';
    if (this.problem) { this.emit('cfg', this.cfg); return this.ui(); }
    fs.mkdirSync(path.join(store.DIR, 'companion'), { recursive: true });
    const o = { dir: store.DIR, python, voice: unpacked('voice'), sample: path.join(store.DIR, 'voice-last.wav'), env: { HUB_COMPANION_DIR: dir, HUB_SPEECH_DIR: path.dirname(dir), HUB_COMPANION_PROFILE: PROFILE, HUB_PARAKEET_DIR: ears, HUB_COMPANION_EXE: process.execPath, HUB_COMPANION_NAME: this.cfg.name, CLAUDEHUB_DATA: store.DIR } };
    const h = this.host = this.spawn(Object.assign({}, process.env, { HUB_COMPANION: JSON.stringify(o) })); this.chats = ''; this.alive = Date.now();
    h.on('message', (m) => { if (this.host === h) this.from(m); });
    h.on('exit', (code) => { if (this.host !== h) return; this.host = null; log(`her process ended (${code})`); this.at.state = 'loading'; this.ui(); this.again = setTimeout(() => { if (this.cfg.on) this.start(); }, 1500); });
    this.context(); this.brains(); this.tell({ t: 'cfg', cfg: this.cfg }); this.emit('host');
    clearInterval(this.tick); let n = 0; this.tick = setInterval(() => { this.context(); this.asks(); this.outbox(); if (++n % 200 === 0) this.brains(); }, 1500); if (this.tick.unref) this.tick.unref();
    this.emit('cfg', this.cfg); this.ui();
  }
  stop() { clearInterval(this.tick); clearTimeout(this.wake); clearTimeout(this.again); const h = this.host; this.host = null; if (h) { try { h.postMessage({ t: 'quit' }); } catch {} setTimeout(() => { try { h.kill(); } catch {} }, 3000).unref(); } this.problem = ''; this.at = { state: 'off', error: '', learned: this.at.learned }; this.ui(); }
  tell(m, ports) { if (this.host) try { this.host.postMessage(m, ports); } catch (e) { log('not told: ' + e.message); } }
  from(m) {
    if (m.t === 'log') return log(m.line, m.at);
    if (m.t === 'state') { const was = this.at.state + this.at.error; this.at = { state: m.state, error: m.error, learned: m.learned }; if (was !== m.state + m.error) this.ui(); return; }
    if (m.t === 'note') return this.row(m.row);
    if (m.t === 'need') return this.brains();
  }
  row(r) { if (r.who === 'you') this.heardAt = Date.now(); this.recent.push(r); if (this.recent.length > 60) this.recent.shift(); this.emit('note', r); }
  typed(text) { text = String(text || '').trim().slice(0, 4000); if (!text || !this.cfg.on || !this.host) return false; this.tell({ t: 'typed', text }); return true; }
  // Her chat window: what she was asked to show, as text (markdown) or a picture from a file.
  show(a) {
    const text = String(a.text || '').slice(0, 100e3), r = { at: Date.now(), who: 'shown', title: String(a.title || '').slice(0, 120), text };
    if (a.image) {
      const f = String(a.image), type = { '.png': 'png', '.jpg': 'jpeg', '.jpeg': 'jpeg', '.gif': 'gif', '.webp': 'webp', '.bmp': 'bmp' }[path.extname(f).toLowerCase()];
      if (!type) return { error: 'only png, jpg, gif, webp or bmp pictures can be shown' };
      try { if (fs.statSync(f).size > 12e6) return { error: 'that picture is over 12 MB: make a smaller copy' }; r.image = `data:image/${type};base64,${fs.readFileSync(f).toString('base64')}`; } catch (e) { return { error: 'the picture could not be read: ' + e.message }; }
    }
    if (r.text || r.image) this.row(r);
    this.emit('panel'); return { ok: true, note: 'It is on the screen now. Do not read it out: say a few words at most.' };
  }
  state() { return !this.cfg.on ? 'off' : this.problem ? 'error' : this.cfg.muted ? 'muted' : this.host ? (this.at.state === 'off' ? 'loading' : this.at.state) : 'loading'; }
  info() { return { cfg: this.cfg, state: this.state(), error: this.problem || this.at.error, learned: this.at.learned, voices: VOICES, installed: !!modelsDir(), recent: this.recent.slice(-30) }; }
  ui() { this.emit('ui', { state: this.state(), name: this.cfg.name, error: this.problem || this.at.error }); }

  // ---------- chats she wrote to ----------
  watched(id) { this.watch.set(id, { at: Date.now(), told: Date.now(), n: 0 }); this.keepWatch(); }
  unwatch(id) { const had = this.watch.delete(id); if (had) this.keepWatch(); return had; }
  keepWatch() { try { fs.writeFileSync(WATCH, JSON.stringify([...this.watch].map(([id, w]) => [id, w.at]))); } catch {} }
  // While a chat works on what you asked her, you hear what it found so far, not silence (2026-12-28: a check took minutes
  // and nothing was said). The first news after 20 s, then at most every 4 minutes, three times
  // (every 45 s, five times, was heard as the same thing over and over: 2027-01-01).
  progress(sid, text) {
    const w = this.watch.get(sid), s = store.session(sid); if (!w || !s || text.trim().length < 20 || w.n >= 3 || Date.now() - w.told < (w.n ? 240e3 : 20e3)) return;
    w.told = Date.now(); w.n++; this.tell({ t: 'event', soft: true, text: `[event] The chat "${s.title}" is still working on what the user asked. What it wrote just now:\n${text.slice(-700)}\n\nTell the user what it found or does now in one short sentence, or reply - if that is nothing new.` });
  }
  asks() { for (const [id, w] of this.watch) { const s = store.session(id); if (!s) { this.unwatch(id); continue; } if (s.asking && w.asked !== s.asking.id) { w.asked = s.asking.id; this.tell({ t: 'event', text: `[event] The chat "${s.title}" that you wrote to waits for an answer from the user: ${String(s.asking.text || '').slice(0, 600)}\n\nAsk the user in one short sentence.` }); } } }

  // ---------- what she has to know ----------
  context() { // the chats, newest first, and the one that is open; sent when something changed
    const secs = store.state.sections || [], ui = require('./uistate').load(store.DIR), cur = ui && ui.place && store.session(ui.place.id);
    const rows = store.state.sessions.filter((s) => (s.kind || 'chat') === 'chat' && !s.parentId && !s.archived).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, 80)
      .map((s) => [s.id, `${s.id.slice(0, 8)} | ${s.title} | ${(secs.find((x) => x.id === s.sectionId) || {}).name || '-'} | ${s.asking ? 'waits for an answer' : s.status === 'running' ? 'working' : s.paused || s.userStopped ? 'stopped by the user' : s.status}`]);
    const place = cur ? `"${cur.title}" (${cur.id.slice(0, 8)})` : null, sig = JSON.stringify([rows, place]);
    if (sig !== this.chats) { this.chats = sig; this.tell({ t: 'chats', rows, place }); }
  }
  // Every account that can take her now, the best first: she changes over by herself when one stops answering.
  brains() {
    const router = require('./router'), list = []; let left = store.state.accounts.slice();
    while (left.length && list.length < 4) {
      let r = null; try { r = router.plan({ prompt: '', session: null, accounts: left, running: (this.runner && this.runner.running) || {}, forceTier: router.TIERS[this.cfg.model] ? this.cfg.model : 'sonnet' }); } catch (e) { log('no plan: ' + e.message); }
      if (!r || !r.account || r.blocked) break;
      list.push(this.spec(r)); left = left.filter((a) => a.id !== r.account.id);
    }
    if (!list.length) this.problem = 'No Claude account has quota left for the voice companion.'; else if (/quota left/.test(this.problem)) this.problem = '';
    if (!list.length) { clearTimeout(this.later); this.later = setTimeout(() => { if (this.cfg.on && this.host) this.brains(); }, 60e3); if (this.later.unref) this.later.unref(); }
    else this.tell({ t: 'brains', list });
    this.ui();
  }
  spec(r) {
    const claude = require('./claude'), dir = path.join(store.DIR, 'companion');
    const all = require('./tools').serversFor(r.account, dir), servers = {}; for (const [k, v] of Object.entries(all)) if (k !== 'windows-mcp') servers[k] = FIRST.includes(k) ? Object.assign({}, v, { alwaysLoad: true }) : v;
    const b = (this.runner && this.runner.bridge) || {}, host = this.runner && this.runner.hosting && require('./hosted');
    // Her own hands (mcp/hands.py) and not windows-mcp: that one moves the user's real mouse for every click, and said "failed"
    // for an app it had opened, so it was opened twice (2026-12-29).
    const py = require('./voice').findPython('comtypes'); if (py) servers.pc = { type: 'stdio', alwaysLoad: true, command: py, args: ['-u', unpacked('mcp', 'hands.py')], env: { PYTHONDONTWRITEBYTECODE: '1' } };
    servers.hub = { type: 'stdio', alwaysLoad: true, command: host ? host.EXE : process.execPath, args: [unpacked('mcp', 'companion-mcp.js')], env: { ELECTRON_RUN_AS_NODE: '1', HUB_PORT: String(b.port || ''), HUB_TOKEN: b.token || '', HUB_BRIDGE: path.join(store.DIR, 'bridge.json'), HUB_COMPANION_KEY: this.key, HUB_OUTBOX: OUTBOX } };
    const cfg = path.join(dir, `mcp-${r.account.id}.json`), text = JSON.stringify({ mcpServers: servers }); let old = ''; try { old = fs.readFileSync(cfg, 'utf8'); } catch {} if (old !== text) fs.writeFileSync(cfg, text);
    // Every app the user has connected, the command line and files: she does things herself (measured 2026-12-29: answers start
    // as quickly as without). The tools of single apps are looked up when needed, that halves what each sentence costs.
    const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--model', r.model, '--effort', 'low', '--system-prompt-file', path.join(dir, 'prompt.txt'), '--tools', HANDS.concat('ToolSearch').join(','), '--strict-mcp-config', '--mcp-config', cfg,
      '--allowedTools', HANDS.concat('ToolSearch', Object.keys(servers).map((n) => 'mcp__' + n)).join(','), '--disallowedTools', ['SendKeys', 'SendInput', 'mouse_event', 'keybd_event', 'SetCursorPos', 'pyautogui', 'SetForegroundWindow', 'AppActivate'].flatMap((x) => [`PowerShell(*${x}*)`, `Bash(*${x}*)`]).join(','), // never the user's mouse and keyboard behind their back
      '--setting-sources', '', '--no-session-persistence', '--disable-slash-commands'];
    return { id: r.account.id, label: r.account.label, model: r.model, cmd: claude.CLAUDE, args, cwd: dir, env: claude.envFor(r.account, { MAX_THINKING_TOKENS: '0', ENABLE_TOOL_SEARCH: 'true', BASH_DEFAULT_TIMEOUT_MS: '60000', BASH_MAX_TIMEOUT_MS: '110000' }) };
  }
  test() { this.tell({ t: 'test' }); return true; }
  forget() { if (this.host) this.tell({ t: 'forget' }); else { try { fs.unlinkSync(PROFILE); } catch {} } this.at.learned = 0; return true; }

  async outbox() {
    let l = []; try { l = fs.readdirSync(OUTBOX).filter((f) => f.endsWith('.json')).sort(); } catch { return; }
    for (const f of l) {
      const p = path.join(OUTBOX, f); let j = null; try { j = JSON.parse(fs.readFileSync(p, 'utf8')); fs.unlinkSync(p); } catch { continue; } // gone first: never twice
      if (!['hub_send', 'hub_new'].includes(j.op) || Date.now() - j.at > 24 * 3600e3) continue;
      let r; try { r = await this.op(this.key, j.op, j.args); } catch (e) { r = { error: e.message }; }
      log(`kept message delivered${r.error ? ', failed: ' + r.error : ''}`);
      this.tell({ t: 'event', text: r.error ? `[event] A message you kept for a chat could not be delivered (${r.error}): ${JSON.stringify(j.args).slice(0, 700)}\n\nTell the user in one short sentence.` : '[event] Claude Hub answers again and the message you kept has reached its chat. Tell the user in a few words.' });
    }
  }

  // ---------- her tools (mcp/companion-mcp.js, through the bridge) ----------
  async op(key, name, a = {}) {
    if (!this.cfg.on || key !== this.key) return { error: 'the voice companion is off' };
    const runner = this.runner, S = store.state;
    if (name === 'sleep') { const min = +a.minutes || 0; setTimeout(() => { this.set({ muted: true }); if (min > 0) { this.wake = setTimeout(() => this.set({ muted: false }), Math.min(min, 1440) * 60e3); } }, 3500); return { ok: true, note: 'The microphone goes off in a moment. Say goodbye in two or three words.' }; }
    if (name === 'show') return this.show(a);
    if (name === 'remember') { const t = String(a.note || '').replace(/\s+/g, ' ').trim().slice(0, 300); if (!t) return { error: 'nothing to remember' }; fs.appendFileSync(NOTES, `- ${t}\n`); return { ok: true }; }
    const row = (s) => ({ id: s.id.slice(0, 8), title: s.title, status: s.status, archived: s.archived || undefined, partOf: s.parentId ? (store.session(s.parentId) || {}).title : undefined });
    if (name === 'hub_find') { const q = String(a.search || '').toLowerCase(); return { chats: S.sessions.filter((s) => q && String(s.title || '').toLowerCase().includes(q)).sort((x, y) => (y.updatedAt || 0) - (x.updatedAt || 0)).slice(0, 15).map(row) }; }
    const find = (w) => { w = String(w || '').trim(); const l = S.sessions.filter((s) => w.length >= 8 && s.id.startsWith(w)); return l.length === 1 ? l[0] : ((t) => (t.length === 1 ? t[0] : null))(S.sessions.filter((s) => !s.archived && (s.title || '').toLowerCase() === w.toLowerCase())); };
    if (name === 'hub_new') {
      const text = String(a.text || '').trim(); if (!text) return { error: 'text is required' };
      const like = a.like && find(a.like), sec = (S.sections || []).find((x) => x.name.toLowerCase() === String(a.section || '').toLowerCase()), proj = store.project((like && like.projectId) || (sec && sec.folderId));
      const s = runner.createSession({ title: String(a.title || text).replace(/\s+/g, ' ').slice(0, 70), projectId: proj ? proj.id : null, sectionId: (sec && sec.id) || (like && like.sectionId) || undefined });
      s.titleManual = !!a.title; const out = await this.pass(s, text);
      if (a.section && !sec) out.note = `There is no section called "${a.section}", so it is in none. If the user wants that section: hub_move with create true.`;
      return out;
    }
    if (name === 'hub_move') {
      const want = String(a.section || '').replace(/\s+/g, ' ').trim().slice(0, 60), secs = (S.sections = S.sections || []);
      const list = (Array.isArray(a.chats) ? a.chats : [a.chats || a.chat]).filter(Boolean).map((w) => ({ w, s: find(w) }));
      const bad = list.filter((x) => !x.s || x.s.parentId || (x.s.kind || 'chat') !== 'chat').map((x) => x.w);
      if (!list.length || bad.length) return { error: `nothing was moved: no single chat matches ${bad.join(', ') || 'nothing'}. Use the id from the list, or hub_find. A task chat moves with the chat it belongs to.` };
      let sec = secs.find((x) => x.name.toLowerCase() === want.toLowerCase());
      if (want && !sec) {
        if (a.create !== true) return { error: `there is no section called "${want}". Sections: ${secs.map((x) => x.name).join(', ') || 'none yet'}. Pass create true if the user wants a new one.` };
        secs.push(sec = { id: store.uid(), name: want, folderId: null });
      }
      for (const { s } of list) { if (sec) s.sectionId = sec.id; else delete s.sectionId; s.archived = false; }
      store.save(); runner.emit('state');
      return { ok: true, section: sec ? sec.name : 'no section', moved: list.map((x) => x.s.title) };
    }
    if (name === 'hub_archive' || name === 'hub_delete') return this.putAway(name === 'hub_delete', a, find);
    const s = find(a.chat); if (!s) return { error: 'no single chat matches that: use the id from the list, or hub_find' };
    if (name === 'hub_open') { this.emit('open', s.id); return { ok: true }; }
    if (name === 'hub_stop') { this.unwatch(s.id); await runner.stop(s.id, { by: 'you' }); return { ok: true }; }
    if (name === 'hub_read') {
      const evs = store.readEvents(s.id, 2000).filter((e) => !e.parent && ['user', 'text', 'result', 'error', 'tool', 'notice'].includes(e.k)).slice(-Math.min(60, Math.max(1, +a.events || 12)));
      return Object.assign(row(s), { asking: s.asking ? s.asking.text : undefined, events: evs.map((e) => (e.k === 'tool' ? `tool ${e.name} ${String((e.input && e.input.description) || '').slice(0, 120)}` : `${e.k}: ${String(e.text || '').slice(-700)}`)) });
    }
    if (name === 'hub_send') { const text = String(a.text || '').trim(); if (!text) return { error: 'text is required' }; if (s.archived) return { error: 'that chat is archived' }; return this.pass(s, text); }
    return { error: 'unknown tool' };
  }
  // Archive chats, or delete them. Deleting takes two calls with the user saying something in between, never happens to a
  // chat with work or a question waiting, and leaves a copy in "deleted-chats" in the Hub's data folder.
  putAway(gone, a, find) {
    const list = [...new Set((Array.isArray(a.chats) ? a.chats : [a.chats || a.chat]).filter(Boolean))].map((w) => ({ w, s: find(w) }));
    const unknown = list.filter((x) => !x.s).map((x) => x.w);
    if (!list.length || unknown.length) return { error: `nothing was done: no single chat matches ${unknown.join(', ') || 'nothing'}. Use the id from the list, or hub_find.` };
    const S = store.state, runner = this.runner, back = !gone && a.back === true, ok = [], refused = [];
    const family = (id) => S.sessions.filter((x) => x.parentId === id).flatMap((x) => [...family(x.id), x]); // its task chats, the deepest first
    for (const { s } of list) {
      const all = [...family(s.id), s];
      const why = s.parentId ? 'it is a task of another chat' : s.role || s.manages ? 'it manages other chats' : back ? '' : all.some((x) => x.status === 'running' || (runner.running || {})[x.id]) ? 'it is working' : all.some((x) => (x.queue || []).length) ? 'a message is waiting in it' : all.some((x) => x.asking) ? 'it is asking the user something' : '';
      if (why) refused.push({ chat: s.title, why }); else ok.push(s);
    }
    const not = refused.length ? { refused } : {};
    if (!ok.length) return Object.assign({ error: 'nothing was done' }, not);
    if (!gone) {
      for (const s of ok) s.archived = !back;
      store.save(); runner.emit('state');
      return Object.assign({ ok: true, [back ? 'restored' : 'archived']: ok.map((s) => s.title) }, not);
    }
    const ids = ok.map((s) => s.id).sort().join(), d = this.doomed;
    if (a.confirmed !== true || !d || d.ids !== ids || Date.now() - d.at > 600e3 || !(this.heardAt > d.at)) {
      this.doomed = { ids, at: d && d.ids === ids && Date.now() - d.at <= 600e3 ? d.at : Date.now() };
      return Object.assign({ ok: true, deleted: [], wouldDelete: ok.map((s) => s.title), note: 'Nothing is deleted yet. Say which chats these are and ask the user for a yes. After the yes, call hub_delete with the same chats and confirmed true.' }, not);
    }
    this.doomed = null;
    const bin = path.join(store.DIR, 'deleted-chats'), done = [];
    for (const s of ok) {
      const all = [...family(s.id), s];
      try {
        fs.mkdirSync(bin, { recursive: true });
        for (const x of all) { fs.writeFileSync(path.join(bin, x.id + '.json'), JSON.stringify(x)); const log = path.join(store.DIR, 'sessions', x.id + '.jsonl'); if (fs.existsSync(log)) fs.copyFileSync(log, path.join(bin, x.id + '.jsonl')); }
      } catch (e) { refused.push({ chat: s.title, why: 'no copy could be kept: ' + e.message }); continue; }
      for (const x of all) { this.unwatch(x.id); runner.deleteSession(x.id); }
      done.push(s.title);
    }
    return Object.assign({ ok: done.length > 0, deleted: done }, refused.length ? { refused } : {});
  }
  async pass(s, text) {
    const r = await this.runner.sendNoWait(s.id, text, { now: true }); if (r.error) return { error: `not delivered: ${r.error}` };
    this.watched(s.id); return { ok: true, chat: s.title, id: s.id.slice(0, 8), delivery: r.queued ? 'after its current step' : 'now' };
  }
}
module.exports = Object.assign(new Companion(), { modelsDir, Companion, VOICES });
