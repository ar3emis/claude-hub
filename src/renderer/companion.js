'use strict';
const $ = (id) => document.getElementById(id), orb = $('orb'), bub = $('say');
let state = '', name = '', stream = null, opening = false, out = null, next = 0, live = new Set(), hide = null, over = false, drag = null;
const LISTEN = ['listening', 'hearing', 'thinking', 'speaking', 'loading', 'dictating', 'waiting'];

function bubble(text, cls, ms) { clearTimeout(hide); bub.textContent = text; bub.className = 'on ' + (cls || ''); hide = setTimeout(() => { bub.className = cls || ''; }, ms || Math.max(3500, text.length * 70)); }
comp.on('ui', show); comp.onUi((m) => { if (['off', 'muted', 'loading', 'error'].includes(m.state) || m.error || state === 'error') show(m); }); // the Hub's own news: switched off, no microphone, no quota
function show(m) {
  const was = state; state = m.state; name = m.name; document.body.dataset.s = state;
  orb.title = `${name}: ${state === 'muted' ? 'not listening. Click to let ' + name + ' listen' : 'click to switch the microphone off'}`;
  if (m.you) bubble(m.you, m.live ? 'you live' : 'you'); if (m.her) bubble(m.her);
  if (m.error && was !== 'error') bubble(m.error, '', 9000);
  if (state === 'waiting' && was !== 'waiting') { orb.title = `${name}: not listening, ${m.who || 'another app'} has the microphone`; bubble(`Waiting: ${m.who || 'another app'} has the microphone`, 'you', 2200); }
  if (state === 'muted' && was !== 'muted') bubble('Microphone off', 'you', 1800); else if (was === 'muted' && state !== 'muted') bubble('Listening', 'you', 1800);
  LISTEN.includes(state) || /^Microphone/.test(m.error || '') ? mic() : close();
}
comp.on('skip', () => { if (bub.classList.contains('you')) { clearTimeout(hide); hide = setTimeout(() => { bub.className = 'you'; }, 900); } }); // not meant for her
comp.on('mic', () => { close(); mic(); }); // no sound arrives any more

// ---------- microphone: the one picked for dictation, else the Windows default ----------
let retry = null;
// Straight from the microphone, not through an AudioContext: that one runs on the loudspeaker's clock, and a loudspeaker
// that sleeps or changes made her deaf (2026-12-28).
async function listen(s) {
  const read = new MediaStreamTrackProcessor({ track: s.getAudioTracks()[0] }).readable.getReader(); let to16 = null, rate = 0, out = [], n = 0;
  try {
    for (;;) {
      const { value: d, done } = await read.read(); if (done || stream !== s) break;
      const f = new Float32Array(d.numberOfFrames); d.copyTo(f, { planeIndex: 0, format: 'f32-planar' }); if (d.sampleRate !== rate) to16 = resampler(rate = d.sampleRate); d.close();
      const x = to16(f); out.push(x); n += x.length; if (n < 512) continue;
      const o = new Int16Array(n); let pk = 0, i = 0; for (const p of out) for (const v of p) { const c = Math.max(-1, Math.min(1, v)); o[i++] = c * 32767; pk = Math.max(pk, Math.abs(c)); } out = []; n = 0;
      comp.chunk(o.buffer); if (state !== 'speaking') orb.style.setProperty('--l', Math.min(1, pk * 3).toFixed(2));
    }
  } catch (e) { if (stream === s) { comp.mic(e.message || String(e)); close(); clearTimeout(retry); retry = setTimeout(mic, 2000); } }
  try { read.cancel(); } catch {}
}
// Any rate to 16 kHz: low-pass (windowed sinc) and pick, piece by piece without seams.
function resampler(rate) {
  if (rate === 16000) return (x) => x; const step = rate / 16000, H = Math.ceil(12 * step), fc = 0.94 / step; let hist = new Float32Array(2 * H), at = H;
  const cache = new Map(), taps = (fr) => { const k = Math.round(fr * 64); let t = cache.get(k); if (!t) { t = new Float32Array(2 * H); let sum = 0; for (let j = 0; j < 2 * H; j++) { const d = j - H + 1 - k / 64, w = 0.5 + 0.5 * Math.cos(Math.PI * Math.max(-1, Math.min(1, d / H))), a = Math.PI * fc * d; t[j] = w * (Math.abs(a) < 1e-6 ? 1 : Math.sin(a) / a); sum += t[j]; } for (let j = 0; j < 2 * H; j++) t[j] /= sum; cache.set(k, t); } return t; };
  return (x) => {
    const b = new Float32Array(hist.length + x.length); b.set(hist); b.set(x, hist.length); const o = [];
    while (Math.floor(at) + H < b.length) { const i = Math.floor(at), t = taps(at - i); let v = 0; for (let j = 0; j < 2 * H; j++) v += b[i - H + 1 + j] * t[j]; o.push(v); at += step; }
    const cut = Math.max(0, Math.floor(at) - H); hist = b.slice(cut); at -= cut; return o;
  };
}
async function mic() {
  if (stream || opening) return; opening = true; clearTimeout(retry);
  const base = { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }, id = localStorage.getItem('micId');
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: id ? Object.assign({ deviceId: { exact: id } }, base) : base }).catch((e) => { if (!id) throw e; return navigator.mediaDevices.getUserMedia({ audio: base }); });
    stream.getAudioTracks()[0].onended = () => { close(); mic(); };
    listen(stream); comp.mic('');
  } catch (e) { comp.mic(e.message || String(e)); retry = setTimeout(mic, 8000); }
  opening = false; if (!LISTEN.includes(state) && state !== 'error') close();
}
function close() { clearTimeout(retry); if (stream) stream.getTracks().forEach((t) => { t.onended = null; t.stop(); }); stream = null; orb.style.setProperty('--l', 0); }
const again = () => { if (stream) { close(); mic(); } };
navigator.mediaDevices.addEventListener('devicechange', () => { if (!live.size) drop(); clearTimeout(again.t); again.t = setTimeout(again, 800); });
window.addEventListener('storage', (e) => { if (e.key === 'micId') again(); });

// ---------- her voice ----------
// The way to the loudspeaker is opened for each thing she says and closed when she is silent. One kept open for hours went
// dead when the loudspeaker changed: it looked as if it played, and nothing was heard (2026-12-30).
let guard = null, more = false, idle = null; // more: the sentence is still being spoken
const drop = () => { clearTimeout(idle); const o = out; out = null; if (o && o.state !== 'closed') o.close().catch(() => {}); };
const ended = () => { clearTimeout(guard); clearTimeout(idle); if (live.size) drop(); else idle = setTimeout(() => { if (!live.size && !more) drop(); }, 3000); live.clear(); next = 0; comp.played(); };
comp.on('play', (m) => {
  clearTimeout(idle); more = m.more; if (!m.pcm) { if (!live.size) ended(); return; }
  if (!out || out.state === 'closed') { const o = out = new AudioContext({ latencyHint: 'interactive', sampleRate: m.rate }); o.onerror = () => { if (out === o) { out = null; ended(); } }; } if (out.state === 'suspended') out.resume();
  const raw = Uint8Array.from(atob(m.pcm), (c) => c.charCodeAt(0)), pcm = new Int16Array(raw.buffer), b = out.createBuffer(1, pcm.length, m.rate), d = b.getChannelData(0);
  for (let i = 0; i < pcm.length; i++) d[i] = pcm[i] / 32768;
  const s = out.createBufferSource(); s.buffer = b; s.connect(out.destination); next = Math.round(Math.max(next, out.currentTime + (live.size ? 0.02 : 0.05)) * m.rate) / m.rate; s.start(next); // whole samples: no click where two pieces meet
  next += b.duration;
  live.add(s); s.onended = () => { if (live.delete(s) && !live.size && !more) ended(); };
  clearTimeout(guard); guard = setTimeout(ended, (next - out.currentTime) * 1000 + 2500); // a loudspeaker that vanished never says it is done
});
comp.on('hush', () => { clearTimeout(guard); for (const s of live) { s.onended = null; try { s.stop(); } catch {} } live.clear(); next = 0; idle = setTimeout(() => { if (!live.size) drop(); }, 3000); });
comp.on('renew', () => { if (!live.size) drop(); });

// ---------- the orb: click = microphone on or off, drag = move, right click = menu ----------
document.addEventListener('mousemove', (e) => {
  if (drag) { const dx = e.screenX - drag.x, dy = e.screenY - drag.y; if (drag.moved || Math.hypot(dx, dy) > 5) { drag.moved = true; comp.move(drag.wx + dx, drag.wy + dy); } return; }
  const h = e.target === orb || (e.target === bub && bub.classList.contains('on')); if (h !== over) { over = h; comp.over(h); }
});
orb.addEventListener('mousedown', (e) => { if (e.button === 0) drag = { x: e.screenX, y: e.screenY, wx: window.screenX, wy: window.screenY }; });
window.addEventListener('mouseup', (e) => { const d = drag; drag = null; if (!d) return; if (d.moved) comp.move(d.wx + e.screenX - d.x, d.wy + e.screenY - d.y, true); else comp.click(); });
orb.addEventListener('contextmenu', (e) => { e.preventDefault(); comp.menu(); });
document.addEventListener('mouseleave', () => { if (!drag && over) { over = false; comp.over(false); } });
bub.addEventListener('click', () => comp.chat()); // what was said, in full, and a box to type in
comp.hello();
