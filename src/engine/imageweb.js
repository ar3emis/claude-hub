'use strict';
// Second route for GPT pictures: the ChatGPT website inside Wisp (the user's own browser, already signed in there).
// Everything happens in a background tab that Wisp opens for agents: no window comes to the front, nothing is typed
// on the desktop. Each Wisp profile can hold a different ChatGPT account; they are tried in turn.
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const DATA = process.env.WISP_DATA_DIR || path.join(process.env.APPDATA || '', 'Wisp');
const INFO = path.join(DATA, 'api.json');
const EXES = [process.env.WISP_EXE, path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Wisp', 'Wisp.exe'), path.join(process.env.LOCALAPPDATA || '', 'Programs', 'wisp', 'Wisp.exe')].filter(Boolean);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readInfo = () => { try { return JSON.parse(fs.readFileSync(INFO, 'utf8')); } catch { return null; } };
const installed = () => !process.env.CLAUDEHUB_NO_WISP && (!!readInfo() || EXES.some((p) => fs.existsSync(p))); // self-tests set CLAUDEHUB_NO_WISP: they never touch the real browser

function post(info, body, timeout = 120000) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port: info.port, path: '/rpc', method: 'POST', timeout, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), Authorization: 'Bearer ' + info.token } }, (res) => {
      let buf = ''; res.on('data', (c) => (buf += c)); res.on('end', () => { try { resolve(JSON.parse(buf)); } catch { reject(new Error('bad response from Wisp')); } });
    });
    req.on('timeout', () => req.destroy(new Error('Wisp did not answer in time')));
    req.on('error', reject);
    req.end(data);
  });
}
async function connect() {
  if (process.env.CLAUDEHUB_NO_WISP) throw new Error('Wisp is switched off for this run.');
  let info = readInfo();
  const alive = async (i) => { if (!i) return false; try { return !!(await post(i, { method: 'status' }, 3000)).result; } catch { return false; } };
  if (await alive(info)) return info;
  const exe = EXES.find((p) => fs.existsSync(p));
  if (!exe) throw new Error('Wisp is not installed, so the ChatGPT website cannot be used for pictures.');
  spawn(exe, ['--hidden'], { detached: true, stdio: 'ignore', windowsHide: true }).unref(); // background start: no window
  for (let i = 0; i < 60; i++) { await sleep(500); info = readInfo(); if (await alive(info)) return info; }
  throw new Error('Started Wisp but it did not answer.');
}
async function rpc(method, params, timeout) {
  const info = await connect();
  const r = await post(info, { method, params: params || {} }, timeout);
  if (r.error) throw new Error(String(r.error));
  return r.result;
}
const ev = async (tab, code, timeout) => (await rpc('eval', { tab, code, timeout: timeout || 20000 }, (timeout || 20000) + 10000)).result;

// What is known about each Wisp profile's ChatGPT account: { state: ok|limit|signedOut, at, msg }
// Kept in the Hub's data folder, so a restart does not send a request to an account that is known to be out.
const KNOWN = () => path.join(require('./store').DIR, 'imageweb.json');
let known = null;
const load = () => { if (!known) { try { known = JSON.parse(fs.readFileSync(KNOWN(), 'utf8')) || {}; } catch { known = {}; } } return known; };
const note = (profile, state, msg) => {
  const k = { state, at: Date.now(), msg: msg || '' };
  if (state === 'limit') k.until = limitEnd(msg) || Date.now() + 3 * 3600e3; else if (state === 'signedOut') k.until = Date.now() + 3600e3;
  load()[profile] = k;
  try { fs.writeFileSync(KNOWN(), JSON.stringify(known)); } catch {}
};
// "more will be available on December 22" -> the start of that day; no date in the answer -> null (3 hours are used)
function limitEnd(msg) {
  const m = /\b(?:on|at|after)\s+((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+\d{1,2})/i.exec(String(msg || ''));
  if (!m) return null;
  const now = new Date(); let d = new Date(`${m[1].replace('.', '')}, ${now.getFullYear()}`);
  if (isNaN(d)) return null;
  if (d.getTime() < now.getTime() - 86400e3) d = new Date(`${m[1].replace('.', '')}, ${now.getFullYear() + 1}`);
  return d.getTime() > now.getTime() ? Math.min(d.getTime(), now.getTime() + 31 * 86400e3) : null;
}
const usable = (p) => { const k = load()[p]; return !k || k.state === 'ok' || Date.now() > (k.until || 0); };

const COMPOSER = 'div.ProseMirror[contenteditable="true"]';
// One look at the page: is the picture there, is it still working, what did ChatGPT say.
const LOOK = `(() => {
  const vis = (e) => e && e.offsetParent !== null;
  const btn = [...document.querySelectorAll('button')].filter(vis).map((b) => (b.getAttribute('aria-label') || b.getAttribute('data-testid') || '').toLowerCase());
  const imgs = [...document.querySelectorAll('main img')].filter((i) => /^generated image/i.test(i.alt || '') && i.naturalWidth > 0);
  const main = (document.querySelector('main') || document.body).innerText.replace(/\\s+/g, ' ');
  const said = main.split(/ChatGPT said:/i).pop().replace(/(Is this conversation helpful so far\\?|ChatGPT can make mistakes\\.|Latest response|Check important info\\.).*$/i, '').trim();
  return { n: imgs.length, src: imgs.length ? imgs[imgs.length - 1].src : '', w: imgs.length ? imgs[imgs.length - 1].naturalWidth : 0, h: imgs.length ? imgs[imgs.length - 1].naturalHeight : 0,
    share: btn.some((b) => b.startsWith('share generated image')), stop: btn.some((b) => /stop/.test(b)), answered: /ChatGPT said:/i.test(main), said: said.slice(0, 400), url: location.href };
})()`;
const GRAB = `(async () => {
  const i = [...document.querySelectorAll('main img')].filter((x) => /^generated image/i.test(x.alt || '') && x.naturalWidth > 0).pop();
  const b = await (await fetch(i.src)).blob(); const u = new Uint8Array(await b.arrayBuffer()); let s = '';
  for (let k = 0; k < u.length; k += 32768) s += String.fromCharCode.apply(null, u.subarray(k, k + 32768));
  return { type: b.type, b64: btoa(s) };
})()`;

async function onProfile(profile, o, log) {
  let tab = null; const t0 = Date.now();
  const step = (m) => { if (log) log(`website picture [${profile}] ${Math.round((Date.now() - t0) / 1000)} s: ${m}`); };
  try {
    const t = await rpc('tabs.new', { url: 'https://chatgpt.com/', profile });
    tab = t.tab; step('tab ' + tab + ' open');
    // Signed in? The message box is there; a signed-out page shows "Log in" instead.
    let st = null;
    for (let i = 0; i < 12; i++) {
      st = await ev(tab, `(() => ({ box: !!document.querySelector('${COMPOSER}'), login: [...document.querySelectorAll('button,a')].some((b) => /^(log in|sign up)/i.test((b.textContent || '').trim())) }))()`);
      if (st.box || st.login) break; await sleep(1500);
    }
    if (!st || !st.box) { note(profile, 'signedOut', 'not signed in to ChatGPT'); return { skip: `${profile}: not signed in to ChatGPT` }; }
    const refs = o.images || [];
    if (refs.length) {
      await rpc('upload', { tab, paths: refs, selector: 'input[type="file"][multiple][accept="image/*"]' }).catch(() => rpc('upload', { tab, paths: refs }));
      // every reference shows as an attachment with its own "Remove <file>" button
      let n = 0;
      for (let i = 0; i < 30 && n < refs.length; i++) { await sleep(1000); n = await ev(tab, `[...document.querySelectorAll('form button, main button')].filter((b) => /^remove /i.test(b.getAttribute('aria-label') || '')).length`); }
      if (n < refs.length) throw Object.assign(new Error(`ChatGPT took ${n} of the ${refs.length} reference image${refs.length > 1 ? 's' : ''}.`), { final: true });
      step(n + ' reference image(s) attached');
    }
    const size = o.sizeText ? ` (${o.sizeText})` : '';
    const text = o.rawText || `Create an image${size}${refs.length ? `, using the attached image${refs.length > 1 ? 's' : ''} as reference` : ''}: ${String(o.prompt).replace(/\s*\n+\s*/g, ' ')}`; // one line: Enter would send it early
    await rpc('type', { tab, selector: COMPOSER, text });
    const typed = await ev(tab, `(document.querySelector('${COMPOSER}') || {}).innerText || ''`);
    if (String(typed).trim().length < Math.min(20, text.length)) return { skip: `${profile}: the request could not be typed into ChatGPT` };
    for (let i = 0; i < 40; i++) { // the Send button is off while a reference is still uploading
      const ok = await ev(tab, `(() => { const b = document.querySelector('button[aria-label="Send"], button[data-testid="send-button"]'); return !!b && !b.disabled; })()`);
      if (ok) break; await sleep(1000);
    }
    // ChatGPT ignores Send while a reference is still uploading: click, check that it left, and click again if not.
    const SENT = `(() => /^\\/c\\//.test(location.pathname) || /You said:/i.test((document.querySelector('main') || document.body).innerText))()`;
    let sent = false;
    for (let i = 0; i < 25 && !sent; i++) {
      await rpc('click', { tab, selector: 'button[aria-label="Send"], button[data-testid="send-button"]' }).catch(() => {});
      for (let k = 0; k < 3 && !sent; k++) { await sleep(800); sent = await ev(tab, SENT).catch(() => false); }
    }
    if (!sent) return { skip: `${profile}: ChatGPT did not take the request` };
    step('sent');
    if (o.sendOnly) return { sendOnly: true, profile }; // checks: attach, type and send, without asking for a picture
    // Wait for the picture (or for an answer without one).
    const deadline = Date.now() + (o.timeoutMs || 360000); let last = '', same = 0, quiet = 0, look = null;
    while (Date.now() < deadline) {
      await sleep(3000);
      look = await ev(tab, LOOK).catch(() => null); if (!look) continue;
      if (look.n && look.share && !look.stop) { same = look.src === last ? same + 1 : 0; last = look.src; if (same >= 1) break; continue; }
      if (look.answered && !look.n && !look.stop && look.said && !/creating image|getting started|generating|working on|almost|adding details|starting/i.test(look.said)) { quiet = look.said === last ? quiet + 1 : 0; last = look.said; if (quiet >= 3) break; } else quiet = 0;
    }
    if (!look || !look.n) {
      const said = (look && look.said) || '';
      if (/not enough usage|usage limit|limit|more will be available|try again (later|in|at|after)|upgrade/i.test(said)) { note(profile, 'limit', said.slice(0, 200)); return { skip: `${profile}: ${said.slice(0, 200)}` }; }
      if (said) throw Object.assign(new Error(`ChatGPT answered without a picture: ${said.slice(0, 300)}`), { final: true }); // a refusal: another account would say the same
      return { skip: `${profile}: no picture came back in time` };
    }
    step(`picture shown, ${look.w}x${look.h}`);
    const g = await ev(tab, GRAB, 60000);
    if (!g || !g.b64) return { skip: `${profile}: the picture could not be read from the page` };
    note(profile, 'ok');
    return { buf: Buffer.from(g.b64, 'base64'), ext: /jpe?g/.test(g.type) ? '.jpg' : /webp/.test(g.type) ? '.webp' : '.png', profile, chat: look.url };
  } finally {
    if (tab != null) await rpc('tabs.close', { tab }).catch(() => {}); // close what this run opened, nothing else
  }
}

let chain = Promise.resolve(); // one at a time: two pictures in one account's website at once confuse each other
// o: { prompt, images, sizeText, profiles?: [names] (default: every Wisp profile), timeoutMs }
function generate(o) {
  const run = chain.then(() => once(o), () => once(o));
  chain = run.catch(() => {});
  return run;
}
async function once(o) {
  const all = (await rpc('profiles.list')).map((p) => p.name);
  const want = (o.profiles && o.profiles.length ? o.profiles.filter((p) => all.includes(p)) : all);
  const order = want.filter(usable).concat(o.force ? want.filter((p) => !usable(p)) : []);
  const why = want.filter((p) => !usable(p)).map((p) => `${p}: ${load()[p].msg}`);
  for (const p of order) {
    const r = await onProfile(p, o, o.log);
    if (r.buf || r.sendOnly) return r;
    why.push(r.skip);
  }
  throw new Error(why.length ? `No ChatGPT account in Wisp could make it (${why.join('; ')}).` : 'No Wisp profile is signed in to ChatGPT.');
}
const status = () => ({ installed: installed(), profiles: Object.entries(load()).map(([name, k]) => ({ name, state: k.state !== 'ok' && Date.now() > (k.until || 0) ? 'unknown' : k.state, at: k.at, until: k.until || 0, msg: k.msg })) });

module.exports = { rpc, ev, generate, status, installed, _t: { limitEnd, note, usable } };
