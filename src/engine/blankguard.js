'use strict';
// A window that stays empty is loaded again. After an update, with a busy computer, the page sometimes never loaded and the
// window showed only its background colour until the app was restarted by hand (2026-12-24).
const DRAWN = "document.documentElement.dataset.drawn === '1'"; // set by the first drawing of the chat list

function guard(win, log, { every = 20e3, answer = 10e3, tries = 4 } = {}) {
  const wc = win.webContents; let n = 0, timer = null;
  const drawn = () => new Promise((resolve) => {
    const late = setTimeout(() => resolve(false), answer); // a page that never loaded does not answer
    Promise.resolve().then(() => wc.executeJavaScript(DRAWN)).then((v) => { clearTimeout(late); resolve(!!v); }, () => { clearTimeout(late); resolve(false); });
  });
  const look = async () => {
    if (win.isDestroyed()) return;
    if (await drawn()) { if (n) log('window drawn after loading it again'); return; }
    if (win.isDestroyed()) return;
    if (n >= tries) { log('window still empty; giving up'); return; }
    n++; log(`window empty: loading it again (${n})`);
    try { if (n > 1) wc.forcefullyCrashRenderer(); wc.reload(); } catch (e) { log('reload failed: ' + e.message); } // the second time with a new page process
    timer = setTimeout(look, every);
  };
  timer = setTimeout(look, every);
  wc.on('did-fail-load', (_e, code, why, url, main) => { if (main !== false) log(`window did not load: ${why} (${code})`); });
  return () => clearTimeout(timer);
}
module.exports = { guard, DRAWN };
