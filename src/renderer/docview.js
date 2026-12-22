'use strict';
// PDF and Word files read in the side pane (2026-12-17). Drawn here, page by page, with pdf.js and docx-preview (both in
// vendor/, Apache-2.0 / MIT), so it looks the same in the app and on the phone. Nothing inside a document runs, and its
// links open in the browser like every other link.
(() => {
  const V = { pdf: null, word: null, run: 0, zoom: 1, live: null };
  const base = new URL('.', document.currentScript.src).href;
  const script = (src) => new Promise((ok, no) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => no(new Error('could not load ' + src)); document.head.appendChild(s); });
  async function bytes(r) {
    if (window.HUB_REMOTE) { const x = await fetch(docUrl(r.abs)); if (!x.ok) throw new Error('The file could not be read (' + x.status + ').'); return new Uint8Array(await x.arrayBuffer()); }
    const x = await hub.docBytes(r.abs, r.sid); if (!x || x.error) throw new Error((x && x.error) || 'The file could not be read.');
    return new Uint8Array(x.data);
  }
  function openLink(e) { const a = e.target.closest && e.target.closest('a[href]'); if (!a) return; e.preventDefault(); e.stopPropagation(); const h = a.getAttribute('href') || ''; if (/^(https?:|mailto:)/i.test(h)) hub.linkOpen(h); else if (h[0] === '#') { const t = (a.getRootNode().getElementById || (() => null)).call(a.getRootNode(), h.slice(1)); if (t) t.scrollIntoView({ block: 'start' }); } }

  // ---- PDF
  async function lib() {
    if (V.pdf) return V.pdf;
    const L = await import(base + 'vendor/pdfjs/pdf.min.mjs');
    L.GlobalWorkerOptions.workerSrc = base + 'vendor/pdfjs/pdf.worker.min.mjs';
    try { L.GlobalWorkerOptions.workerPort = new Worker(base + 'vendor/pdfjs/pdf.worker.min.mjs', { type: 'module' }); } catch {}
    return (V.pdf = L);
  }
  async function pdf(box, data, mine, info) {
    const L = await lib();
    const task = L.getDocument({ data, wasmUrl: base + 'vendor/pdfjs/wasm/', standardFontDataUrl: base + 'vendor/pdfjs/standard_fonts/', cMapUrl: base + 'vendor/pdfjs/cmaps/', cMapPacked: true, useWorkerFetch: false, enableXfa: false, isEvalSupported: false }); const doc = await task.promise; const drop = () => { Promise.resolve(task.destroy()).catch(() => {}); };
    if (!mine()) { drop(); return; }
    const first = await doc.getPage(1); const v1 = first.getViewport({ scale: 1 });
    info(`${doc.numPages} page${doc.numPages > 1 ? 's' : ''}`);
    const pages = []; const list = document.createElement('div'); list.className = 'pv-pages'; box.replaceChildren(list);
    for (let n = 1; n <= doc.numPages; n++) { const d = document.createElement('div'); d.className = 'pv-page'; d.dataset.n = n; list.appendChild(d); pages.push({ n, d, w: v1.width, h: v1.height, at: 0 }); }
    const width = () => Math.max(200, Math.floor((box.clientWidth - 26) * V.zoom)); // 12 px each side, and 2 for a pane whose width is not a whole pixel
    const size = (p) => { const w = width(); p.d.style.width = w + 'px'; p.d.style.height = Math.round(w * p.h / p.w) + 'px'; };
    async function draw(p) {
      const w = Math.round(width()); if (p.at === w || p.busy) return; p.busy = true;
      try {
        const page = p.n === 1 ? first : await doc.getPage(p.n); const u = page.getViewport({ scale: 1 }); p.w = u.width; p.h = u.height; size(p);
        const vp = page.getViewport({ scale: w / u.width }); const dpr = Math.min(3, window.devicePixelRatio || 1);
        const c = document.createElement('canvas'); c.width = Math.floor(vp.width * dpr); c.height = Math.floor(vp.height * dpr);
        await page.render({ canvas: c, viewport: vp, transform: dpr === 1 ? null : [dpr, 0, 0, dpr, 0, 0] }).promise;
        if (!mine()) return;
        const tl = document.createElement('div'); tl.className = 'pv-text'; p.d.style.setProperty('--total-scale-factor', vp.scale); p.d.style.setProperty('--scale-factor', vp.scale);
        p.d.replaceChildren(c, tl); p.at = w; p.d.classList.add('on');
        await new L.TextLayer({ textContentSource: page.streamTextContent(), container: tl, viewport: vp }).render().catch((e) => console.warn('pdf text: ' + (e && e.message)));
        for (const a of await page.getAnnotations().catch(() => [])) {
          if (a.subtype !== 'Link' || !/^(https?:|mailto:)/i.test(a.url || '')) continue;
          const m = vp.transform, at = (x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]; const [x1, y1] = at(a.rect[0], a.rect[1]), [x2, y2] = at(a.rect[2], a.rect[3]); const e = document.createElement('a'); e.className = 'pv-link'; e.href = a.url; e.title = a.url;
          e.style.cssText = `left:${Math.min(x1, x2)}px;top:${Math.min(y1, y2)}px;width:${Math.abs(x2 - x1)}px;height:${Math.abs(y2 - y1)}px`; p.d.appendChild(e);
        }
      } catch (e) { if (mine()) { p.d.textContent = 'This page could not be drawn: ' + (e.message || e); p.d.classList.add('bad'); p.at = w; } }
      finally { p.busy = false; }
    }
    const near = new Set();
    const io = new IntersectionObserver((es) => es.forEach((e) => { const p = pages[+e.target.dataset.n - 1]; if (e.isIntersecting) { near.add(p); draw(p); } else { near.delete(p); if (p.at && pages.length > 12) { p.d.replaceChildren(); p.at = 0; p.d.classList.remove('on'); } } }), { root: box, rootMargin: '900px 0px' });
    pages.forEach((p) => { size(p); io.observe(p.d); });
    const fit = () => { const k = box.scrollHeight ? box.scrollTop / box.scrollHeight : 0; pages.forEach(size); box.scrollTop = k * box.scrollHeight; near.forEach(draw); };
    return { fit, end: () => { io.disconnect(); drop(); } };
  }

  // ---- Word
  async function word(box, data, mine, info) {
    if (!V.word) { if (!window.JSZip) await script(base + 'vendor/docx/jszip.min.js'); await script(base + 'vendor/docx/docx-preview.min.js'); V.word = window.docx; }
    const host = document.createElement('div'); host.className = 'pv-word'; const root = host.attachShadow({ mode: 'open' }); // its styles stay inside, the app's stay out
    const css = document.createElement('style'); css.textContent = ':host{display:block}.docx-wrapper{background:none!important;padding:0!important;display:block!important}.docx-wrapper>section.docx{box-shadow:0 1px 8px rgba(0,0,0,.35)!important;margin:0 auto 14px!important;background:#fff;color:#000}img{max-width:100%}';
    const styles = document.createElement('div'), body = document.createElement('div'); root.append(styles, css, body); root.addEventListener('click', openLink);
    await V.word.renderAsync(new Blob([data]), body, styles, { inWrapper: true, breakPages: true, ignoreLastRenderedPageBreak: false, useBase64URL: true, renderHeaders: true, renderFooters: true, renderFootnotes: true, experimental: true });
    if (!mine()) return;
    box.replaceChildren(host);
    const ps = [...body.querySelectorAll('section.docx')]; info(ps.length ? `${ps.length} page${ps.length > 1 ? 's' : ''}` : '');
    const full = Math.max(1, ...ps.map((p) => p.offsetWidth));
    const fit = () => { body.style.zoom = Math.min(2.5, Math.max(0.2, ((box.clientWidth - 26) / full) * V.zoom)); };
    fit(); return { fit, end: () => {} };
  }

  // r: { abs, name, ext, size, sid }. The pane (head + empty body) is already there.
  async function show(r, box, info) {
    const id = ++V.run; const mine = () => id === V.run && box.isConnected;
    if (V.live) { V.live.end(); V.live = null; } if (V.ro) V.ro.disconnect();
    V.zoom = 1; box.classList.add('pv'); box.innerHTML = '<div class="pv-wait">Opening…</div>';
    try {
      const data = await bytes(r); if (!mine()) return;
      const live = await (r.ext === 'pdf' ? pdf : word)(box, data, mine, info); if (!live) return; if (!mine()) { live.end(); return; }
      V.live = live; let t; let w = box.clientWidth;
      V.ro = new ResizeObserver(() => { if (Math.abs(box.clientWidth - w) < 3) return; clearTimeout(t); t = setTimeout(() => { w = box.clientWidth; if (mine()) live.fit(); }, 120); }); V.ro.observe(box);
      box.dataset.ready = '1';
    } catch (e) {
      if (!mine()) return; const m = String((e && e.message) || e);
      box.innerHTML = `<div class="pv-wait">${esc(/password/i.test(m) ? 'This PDF has a password. Open it in its app.' : 'It could not be shown here: ' + m)}<br><button class="pv-open" data-d="open">Open in its app</button></div>`;
    }
  }
  function zoom(d) { if (!V.live) return; V.zoom = d === 0 ? 1 : Math.min(4, Math.max(0.5, +(V.zoom * (d > 0 ? 1.2 : 1 / 1.2)).toFixed(3))); V.live.fit(); return V.zoom; }
  function close() { V.run++; if (V.live) { V.live.end(); V.live = null; } if (V.ro) V.ro.disconnect(); }
  document.addEventListener('wheel', (e) => { if (e.ctrlKey && V.live && e.target.closest && e.target.closest('.rp-body.pv')) { e.preventDefault(); zoom(e.deltaY < 0 ? 1 : -1); } }, { passive: false });
  window.docView = { show, zoom, close, can: (n) => /\.(pdf|docx)$/i.test(n) };
})();
