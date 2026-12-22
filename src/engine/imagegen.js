'use strict';
// GPT image generation for every chat. Runs the Codex app's own CLI hidden with the ChatGPT sign-in the Codex
// app already holds (nothing is typed, no key is stored here) and copies the picture to a folder chats can read.
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn, execFile } = require('child_process');

const HOME = os.homedir();
const LOCAL = process.env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local');
const ROAMING = process.env.APPDATA || path.join(HOME, 'AppData', 'Roaming');
const CODEX_HOME = process.env.CODEX_HOME || path.join(HOME, '.codex');
const IMG = /\.(png|jpe?g|webp)$/i;
const isFile = (p) => { try { return !!p && fs.statSync(p).isFile(); } catch { return false; } };

function newest(dir, file) {
  let best = null, bestT = 0;
  try { for (const d of fs.readdirSync(dir)) { const p = path.join(dir, d, file); try { const t = fs.statSync(p).mtimeMs; if (t > bestT) { best = p; bestT = t; } } catch {} } } catch {}
  return best;
}
// The Codex desktop app keeps the newest CLI under bin\<hash>\; the npm package is usually too old for images.
function findCodex() {
  return [process.env.CLAUDEHUB_CODEX, newest(path.join(LOCAL, 'OpenAI', 'Codex', 'bin'), 'codex.exe'), path.join(LOCAL, 'OpenAI', 'Codex', 'bin', 'codex.exe'),
    path.join(ROAMING, 'npm', 'node_modules', '@openai', 'codex', 'node_modules', '@openai', 'codex-win32-x64', 'vendor', 'x86_64-pc-windows-msvc', 'codex', 'codex.exe')].find(isFile) || null;
}
const PROVEN = 'gpt-5.6-sol'; // pictures have been made with this one on this PC
function models() {
  for (const f of ['models_cache.json', 'ollama-launch-models.json']) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(CODEX_HOME, f), 'utf8'));
      const all = (j.models || j).filter((m) => m.slug && /^gpt-/.test(m.slug) && !m.slug.includes(':'));
      const list = all.filter((m) => m.visibility !== 'hide' || m.slug === PROVEN).sort((x, y) => (x.priority ?? 99) - (y.priority ?? 99)).map((m) => ({ id: m.slug, name: m.display_name || m.slug }));
      if (list.length) { const i = list.findIndex((m) => m.id === PROVEN); if (i > 0) list.unshift(list.splice(i, 1)[0]); return list; }
    } catch {}
  }
  return [{ id: PROVEN, name: 'GPT-5.6-Sol' }];
}
// Servers in the user's Codex config: each is switched off for the picture run, or every picture would also
// start their Blender, Unreal and other tool servers.
function codexServers() {
  const names = new Set();
  try { for (const m of fs.readFileSync(path.join(CODEX_HOME, 'config.toml'), 'utf8').matchAll(/^\s*\[mcp_servers\.("([^"]+)"|[A-Za-z0-9_-]+)\]\s*$/gm)) names.add(m[2] || m[1]); } catch {}
  return [...names];
}
function signedIn() { // only whether a ChatGPT sign-in is there; the tokens themselves are never read out
  try { const j = JSON.parse(fs.readFileSync(path.join(CODEX_HOME, 'auth.json'), 'utf8')); return !!(j && j.tokens && (j.tokens.access_token || j.tokens.refresh_token)); } catch { return false; }
}
let last = null; // the last result, for Settings
function status(settings) {
  const exe = findCodex(), ms = models(), want = settings && settings.imageModel;
  return { installed: !!exe, signedIn: signedIn(), models: ms, model: ms.some((m) => m.id === want) ? want : ms[0].id, on: !(settings && settings.imageGen === false), last, limit: limit && Date.now() < limit.until ? limit : null,
    route: ['codex', 'web', 'gemini'].includes(settings && settings.imageRoute) ? settings.imageRoute : 'auto', other: require('./imageother').status(), web: require('./imageweb').status() };
}

const SIZES = { square: 'square, 1024x1024', landscape: 'landscape 3:2, 1536x1024', portrait: 'portrait 2:3, 1024x1536', wide: 'wide 16:9 (use the closest size you support, landscape)', tall: 'tall 9:16 (use the closest size you support, portrait)' };
const slug = (t) => String(t || 'image').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'image';
const pad = (n) => String(n).padStart(2, '0');
function reason(raw) { // a plain sentence for the usual failures
  const t = String(raw || '').replace(/\s+/g, ' ').trim();
  const until = /try again (?:at|in) ([^.]+?)(\.|$)/i.exec(t);
  if (/usage limit|rate limit|quota/i.test(t)) return 'The ChatGPT account has reached its usage limit' + (until ? ` (try again ${/ in /i.test(until[0]) ? 'in' : 'at'} ${until[1].trim()})` : '') + '.';
  if (/401|unauthori[sz]ed|not logged in|login|sign in/i.test(t)) return 'The Codex app is not signed in to ChatGPT: open the Codex app and sign in, then try again.';
  if (/content policy|safety|not allowed|refus/i.test(t)) return 'GPT declined this picture: ' + t.slice(0, 240);
  return t.slice(0, 300) || 'no picture came back';
}

let limit = null; // { msg, until }: set when ChatGPT says the usage limit is reached; asked again after 30 minutes at most
function noteLimit(raw, msg) {
  if (!/usage limit/i.test(String(raw))) return;
  const m = /try again at ([A-Za-z]{3,9}) (\d{1,2})(?:st|nd|rd|th)?,? (\d{4}) (\d{1,2}):(\d{2}) ?([AP]M)/i.exec(String(raw));
  let until = Date.now() + 30 * 60e3;
  if (m) { const t = Date.parse(`${m[1]} ${m[2]}, ${m[3]} ${m[4]}:${m[5]} ${m[6]}`); if (t) until = Math.min(until, t); }
  limit = { msg, until, resets: m ? `${m[1]} ${m[2]}, ${m[4]}:${m[5]} ${m[6]}` : '' };
}
let active = 0; const waiting = [];
function slot() { return new Promise((res) => { const go = () => { active++; res(() => { active--; const n = waiting.shift(); if (n) n(); }); }; if (active < 2) go(); else waiting.push(go); }); }

// Where the picture goes: the file or folder the chat named, else the Hub's own pictures folder. items: [{ src } | { buf, ext }]
function place(o, prompt, items) {
  const d = new Date(), stamp = `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  let dir, base;
  const want = o.saveTo ? String(o.saveTo) : '';
  if (want && IMG.test(want)) { dir = path.dirname(want); base = path.basename(want).replace(IMG, ''); }
  else if (want) { dir = want; base = `${slug(o.name || prompt)}-${stamp}`; }
  else { dir = path.join(o.outRoot || path.join(require('./store').DIR, 'images'), `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`); base = `${slug(o.name || prompt)}-${stamp}`; }
  fs.mkdirSync(dir, { recursive: true });
  return items.map((it, i) => {
    let dst = path.join(dir, base + (items.length > 1 ? `-${i + 1}` : '') + (it.ext || path.extname(it.src)).toLowerCase());
    if (isFile(dst) && !(want && IMG.test(want))) dst = dst.replace(/(\.\w+)$/, `-${Date.now() % 100000}$1`); // never overwrite unless the chat named the file itself
    if (it.buf) fs.writeFileSync(dst, it.buf); else fs.copyFileSync(it.src, dst);
    return dst;
  });
}

// o: { prompt, images?: [absolute paths], size?: square|landscape|portrait|wide|tall|free text, saveTo?: file or folder, name?, model?,
//      route?: auto|codex|web, profiles?: [Wisp profile names], outRoot?, timeoutMs? }
// auto: the Codex app first; when that cannot make it (usage limit, not installed, not signed in, too slow), the ChatGPT
// website in Wisp, where each profile may hold another ChatGPT account.
async function generate(o) {
  o = o || {};
  const prompt = String(o.prompt || '').trim();
  if (!prompt) throw new Error('Give a prompt: what the picture should show.');
  if (prompt.length > 6000) throw new Error('The prompt is too long (6000 characters at most).');
  const refs = (Array.isArray(o.images) ? o.images : o.images ? [o.images] : []).map(String).filter(Boolean);
  if (refs.length > 4) throw new Error('At most 4 reference images.');
  for (const r of refs) { if (!path.isAbsolute(r) || !isFile(r)) throw new Error(`Reference image not found (give a full path): ${r}`); if (!IMG.test(r)) throw new Error(`Reference images must be PNG, JPG or WEBP: ${r}`); }
  if (o.saveTo && !path.isAbsolute(String(o.saveTo))) throw new Error('save_to must be a full path.');
  const route = ['codex', 'web', 'gemini'].includes(o.route) ? o.route : 'auto';
  const web = require('./imageweb');
  const other = require('./imageother');
  const t0 = Date.now(); let first = null;
  // Gemini (the Antigravity app's CLI and its generate_image tool): chosen directly, or tried in auto after the Codex app.
  const viaOther = async (id) => {
    const r = await other[id](o, prompt, refs);
    const files = place(o, prompt, r.items);
    last = { at: Date.now(), ok: true, files, seconds: Math.round((Date.now() - t0) / 1000), via: 'Gemini (Antigravity)' };
    return { ok: true, files, model: r.model, seconds: last.seconds, note: first ? `The Codex app could not make it (${first.message}), so it came from ${last.via}.` : '' };
  };
  if (route === 'gemini') { try { return await viaOther(route); } catch (e) { last = { at: Date.now(), ok: false, error: e.message }; throw e; } }
  if (route !== 'web') {
    // Every GPT account in the Accounts panel in turn (the Codex app's own sign-in when none was added).
    const ext = require('./extaccounts');
    const gpts = ext.ofProvider('codex').filter((a) => ext.usable(a));
    for (const a of gpts.length ? gpts : [null]) {
      try { return await viaCodex(Object.assign({}, o, a && a.home ? { codexHome: a.home } : {}), prompt, refs); }
      catch (e) { if (e.final) throw e; if (a && /usage limit|rate limit|quota/i.test(String(e.raw || e.message))) ext.cool(a.id, Date.now() + 60 * 60e3, e.message); first = first ? new Error(first.message + ' ' + e.message) : e; }
    }
    if (route === 'codex') throw first;
    const os2 = other.status();
    for (const id of ['gemini']) if (os2[id].ready) { try { return await viaOther(id); } catch (e) { first = new Error(`${first.message} Gemini: ${e.message}`); } }
    if (!web.installed()) throw first;
  }
  try {
    const sizeText = o.size ? (SIZES[String(o.size).toLowerCase()] || String(o.size).slice(0, 80)) : '';
    const r = await web.generate({ prompt, images: refs, sizeText, profiles: o.profiles, timeoutMs: o.timeoutMs, log: o.log });
    const files = place(o, prompt, [{ buf: r.buf, ext: r.ext }]);
    last = { at: Date.now(), ok: true, files, seconds: Math.round((Date.now() - t0) / 1000), via: `ChatGPT website, Wisp profile ${r.profile}` };
    return { ok: true, files, model: `the ChatGPT website (Wisp profile ${r.profile})`, seconds: last.seconds, note: first ? `The Codex app could not make it (${first.message}), so it came from the ChatGPT website.` : '' };
  } catch (e2) {
    const msg = first ? `${first.message} The ChatGPT website did not work either: ${e2.message}` : String(e2.message || e2);
    last = { at: Date.now(), ok: false, error: msg };
    throw new Error(msg);
  }
}

async function viaCodex(o, prompt, refs) {
  const CH = o.codexHome || CODEX_HOME; // the GPT account (its Codex home) that makes this picture
  if (!o.codexHome && limit && Date.now() < limit.until && !o.force) throw new Error(limit.msg);
  const exe = findCodex();
  if (!exe) throw new Error('GPT images need the Codex app (it holds the ChatGPT sign-in). It is not installed on this PC.');
  const release = await slot();
  const started = Date.now();
  try {
    const work = path.join(os.tmpdir(), 'claudehub-img'); fs.mkdirSync(work, { recursive: true });
    const toml = (v) => JSON.stringify(v);
    const off = CH !== CODEX_HOME ? [] : codexServers().flatMap((n) => ['-c', `mcp_servers.${/^[A-Za-z0-9_-]+$/.test(n) ? n : toml(n)}.enabled=false`]);
    const model = o.model || models()[0].id;
    const sys = 'You make pictures here and nothing else. For every request use your built-in image generation tool (image_gen) and make exactly one image unless the request asks for more. When reference images are attached, keep what the request says to keep and change only what it asks. Do not write, move, read or run anything. Afterwards reply with one short sentence about the picture.';
    const args = ['exec', ...off, '--json', '--skip-git-repo-check', '-s', 'read-only', '-C', work,
      // GPT through the ChatGPT sign-in, whatever the default provider in the user's config.toml is.
      '-c', 'model_providers.hub_chatgpt.name="OpenAI"', '-c', 'model_providers.hub_chatgpt.requires_openai_auth=true',
      '-c', 'model_providers.hub_chatgpt.wire_api="responses"', '-c', 'model_provider="hub_chatgpt"',
      '-c', 'notify=[]', '-c', 'features.plugins=false', '-c', 'features.apps=false',
      '--disable', 'shell_tool', '--disable', 'unified_exec', '--disable', 'apps', '--disable', 'plugins',
      '--disable', 'computer_use', '--disable', 'browser_use', '--disable', 'in_app_browser', '--disable', 'memories',
      '-c', `developer_instructions=${toml(sys)}`,
      ...refs.flatMap((r) => ['-i', r]),
      '-m', model, '-'];
    const size = o.size ? (SIZES[String(o.size).toLowerCase()] || String(o.size).slice(0, 80)) : '';
    const ask = `Make this picture with image_gen.${size ? `\nSize: ${size}.` : ''}${refs.length ? `\n${refs.length} reference image${refs.length > 1 ? 's are' : ' is'} attached.` : ''}\n\n${prompt}`;
    const r = await new Promise((resolve) => {
      let thread = null, text = '', err = '', buf = '', done = false, errOut = '';
      const pre = process.env.CLAUDEHUB_CODEX_PRE ? JSON.parse(process.env.CLAUDEHUB_CODEX_PRE) : []; // self-tests: a script that stands in for codex.exe
      const p = spawn(exe, [...pre, ...args], { windowsHide: true, cwd: work, env: Object.assign({}, process.env, { CODEX_HOME: CH }) });
      const finish = () => { if (done) return; done = true; clearTimeout(timer); resolve({ thread, text, err: err || (thread ? '' : errOut.slice(-600)) }); };
      const timer = setTimeout(() => { err = err || 'GPT took too long (no picture after ' + Math.round((o.timeoutMs || 420000) / 60000) + ' minutes).'; try { execFile('taskkill', ['/pid', String(p.pid), '/T', '/F'], { windowsHide: true }, () => {}); } catch {} finish(); }, o.timeoutMs || 420000);
      p.stdout.on('data', (d) => {
        buf += d; let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!line) continue;
          let ev; try { ev = JSON.parse(line); } catch { continue; }
          if (ev.type === 'thread.started' && ev.thread_id) thread = ev.thread_id;
          else if (ev.item && ev.item.type === 'agent_message' && ev.item.text && ev.type === 'item.completed') text = ev.item.text;
          else if (ev.type === 'turn.failed' || (ev.type === 'error' && !/^Reconnecting/.test(ev.message || ''))) err = String((ev.error && ev.error.message) || ev.message || 'error');
        }
      });
      p.stderr.on('data', (d) => { errOut = (errOut + d).slice(-4000); });
      p.on('error', (e) => { err = err || e.message; finish(); });
      p.on('close', finish);
      try { p.stdin.end(ask); } catch {}
    });
    // The pictures Codex saved for this run.
    let made = [];
    if (r.thread) {
      const dir = path.join(CH, 'generated_images', String(r.thread).replace(/[^\w-]/g, ''));
      try { made = fs.readdirSync(dir).filter((f) => IMG.test(f)).map((f) => ({ f: path.join(dir, f), t: ((st) => Math.max(st.mtimeMs, st.birthtimeMs))(fs.statSync(path.join(dir, f))) })).filter((x) => x.t >= started - 2000).sort((a, b) => a.t - b.t).slice(-4).map((x) => x.f); } catch {}
    }
    if (!made.length) { const msg = reason(r.err || r.text); if (!o.codexHome) noteLimit(r.err || r.text, msg); throw Object.assign(new Error(msg), { raw: r.err || r.text, final: /^GPT declined/.test(msg) }); } // a refusal is the same on every route
    if (!o.codexHome) limit = null;
    const files = place(o, prompt, made.map((src) => ({ src })));
    last = { at: Date.now(), ok: true, files, seconds: Math.round((Date.now() - started) / 1000), via: 'Codex app' };
    return { ok: true, files, model, seconds: last.seconds, note: String(r.text || '').slice(0, 400) };
  } catch (e) {
    last = { at: Date.now(), ok: false, error: String(e.message || e) };
    throw e;
  } finally { release(); }
}

module.exports = { generate, status, findCodex, models };
