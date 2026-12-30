'use strict';
// Pages of your other computers (Remote tab, Computers > Open) take this computer's colour theme. Set from here, inside the
// page, so that it also works when the other computer runs an older version. Kept in the page's own storage: the next time
// it has the right colours from its first paint.
const ok = (id) => /^[a-z][a-z0-9-]{1,30}$/.test(String(id || ''));
const script = (id) => `(() => { try { localStorage.setItem('theme', ${JSON.stringify(id)}); } catch (e) {} document.documentElement.dataset.theme = ${JSON.stringify(id)}; })()`;
const origin = (u) => { try { return new URL(u).origin; } catch { return null; } };
// frames: Electron's WebFrameMain objects. urls: the addresses of the linked computers; nothing else is touched.
function paint(frames, urls, id) {
  if (!ok(id)) return 0;
  const mine = new Set(urls.map(origin).filter(Boolean)); let n = 0;
  for (const f of frames) {
    try { if (!f || !mine.has(origin(f.url))) continue; n++; Promise.resolve(f.executeJavaScript(script(id))).catch(() => {}); } catch {} // a frame that just closed
  }
  return n;
}
module.exports = { paint, ok };
