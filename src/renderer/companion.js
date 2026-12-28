'use strict';
const $ = (id) => document.getElementById(id), orb = $('orb'), bub = $('say');
let state = '', name = '', stream = null, ac = null, proc = null, opening = false, out = null, next = 0, live = new Set(), hide = null, over = false, drag = null;
const LISTEN = ['listening', 'hearing', 'thinking', 'speaking', 'loading', 'dictating'];

function bubble(text, cls, ms) { clearTimeout(hide); bub.textContent = text; bub.className = 'on ' + (cls || ''); hide = setTimeout(() => { bub.className = cls || ''; }, ms || Math.max(3500, text.length * 70)); }
comp.onUi((m) => {
  const was = state; state = m.state; name = m.name; document.body.dataset.s = state;
  orb.title = `${name}: ${state === 'muted' ? 'not listening. Click to let ' + name + ' listen' : 'click to switch the microphone off'}`;
  if (m.you) bubble(m.you, 'you'); if (m.her) bubble(m.her);
  if (m.error && was !== 'error') bubble(m.error, '', 9000);
  if (state === 'muted' && was !== 'muted') bubble('Microphone off', 'you', 1800); else if (was === 'muted' && state !== 'muted') bubble('Listening', 'you', 1800);
  LISTEN.includes(state) || /^Microphone/.test(m.error || '') ? mic() : close();
});

// ---------- microphone: the one picked for dictation, else the Windows default ----------
let retry = null;
async function mic() {
  if (stream || opening) return; opening = true; clearTimeout(retry);
  const base = { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }, id = localStorage.getItem('micId');
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: id ? Object.assign({ deviceId: { exact: id } }, base) : base }).catch((e) => { if (!id) throw e; return navigator.mediaDevices.getUserMedia({ audio: base }); });
    stream.getAudioTracks()[0].onended = () => { close(); mic(); };
    ac = new AudioContext({ sampleRate: 16000 }); proc = ac.createScriptProcessor(512, 1, 1);
    proc.onaudioprocess = (e) => {
      const f = e.inputBuffer.getChannelData(0), o = new Int16Array(f.length); let pk = 0;
      for (let i = 0; i < f.length; i++) { const v = Math.max(-1, Math.min(1, f[i])); o[i] = v * 32767; pk = Math.max(pk, Math.abs(v)); }
      comp.chunk(o.buffer); if (state !== 'speaking') orb.style.setProperty('--l', Math.min(1, pk * 3).toFixed(2));
    };
    ac.createMediaStreamSource(stream).connect(proc); proc.connect(ac.destination); comp.mic('');
  } catch (e) { comp.mic(e.message || String(e)); retry = setTimeout(mic, 8000); }
  opening = false; if (!LISTEN.includes(state) && state !== 'error') close();
}
function close() { clearTimeout(retry); try { proc && proc.disconnect(); ac && ac.close(); } catch {} if (stream) stream.getTracks().forEach((t) => { t.onended = null; t.stop(); }); stream = ac = proc = null; orb.style.setProperty('--l', 0); }
const again = () => { if (stream) { close(); mic(); } };
navigator.mediaDevices.addEventListener('devicechange', () => { clearTimeout(again.t); again.t = setTimeout(again, 800); });
window.addEventListener('storage', (e) => { if (e.key === 'micId') again(); });

// ---------- her voice ----------
comp.onPlay((m) => {
  if (!out) out = new AudioContext(); if (out.state === 'suspended') out.resume();
  const raw = Uint8Array.from(atob(m.pcm), (c) => c.charCodeAt(0)), pcm = new Int16Array(raw.buffer), b = out.createBuffer(1, pcm.length, m.rate), d = b.getChannelData(0);
  for (let i = 0; i < pcm.length; i++) d[i] = pcm[i] / 32768;
  const s = out.createBufferSource(); s.buffer = b; s.connect(out.destination); next = Math.max(next, out.currentTime + 0.02); s.start(next); next += b.duration;
  live.add(s); s.onended = () => { if (live.delete(s) && !live.size) comp.played(); };
});
comp.onHush(() => { for (const s of live) { s.onended = null; try { s.stop(); } catch {} } live.clear(); next = 0; });

// ---------- the orb: click = microphone on or off, drag = move, right click = menu ----------
document.addEventListener('mousemove', (e) => {
  if (drag) { const dx = e.screenX - drag.x, dy = e.screenY - drag.y; if (drag.moved || Math.hypot(dx, dy) > 5) { drag.moved = true; comp.move(drag.wx + dx, drag.wy + dy); } return; }
  const h = e.target === orb; if (h !== over) { over = h; comp.over(h); }
});
orb.addEventListener('mousedown', (e) => { if (e.button === 0) drag = { x: e.screenX, y: e.screenY, wx: window.screenX, wy: window.screenY }; });
window.addEventListener('mouseup', (e) => { const d = drag; drag = null; if (!d) return; if (d.moved) comp.move(d.wx + e.screenX - d.x, d.wy + e.screenY - d.y, true); else comp.click(); });
orb.addEventListener('contextmenu', (e) => { e.preventDefault(); comp.menu(); });
document.addEventListener('mouseleave', () => { if (!drag && over) { over = false; comp.over(false); } });
comp.hello();
