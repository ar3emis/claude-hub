'use strict';
const $ = (id) => document.getElementById(id), log = $('log'), box = $('text');
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
let last = 0;
function add(r) {
  if (r.at < last) return; last = r.at; $('empty').hidden = true;
  const atEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 60;
  let e;
  if (r.who === 'shown') {
    e = el('div', 'shown'); const top = el('div', 'top'); top.append(el('span', '', r.title || ''));
    if (r.text) { const c = el('button', '', 'Copy'); c.onclick = () => { panel.copy(r.text); c.textContent = 'Copied'; setTimeout(() => { c.textContent = 'Copy'; }, 1500); }; top.append(c); }
    e.append(top);
    if (r.image) { const img = el('img'); img.src = r.image; img.onload = () => e.scrollIntoView({ block: 'nearest' }); e.append(img); }
    const body = el('div', 'body'); body.innerHTML = md(r.text); e.append(body);
  } else e = el('div', r.who === 'you' ? 'you' : 'her', r.text);
  log.append(e);
  if (r.who === 'shown') e.scrollIntoView({ block: 'start' }); else if (atEnd || r.who === 'you') log.scrollTop = log.scrollHeight;
}
log.addEventListener('click', (e) => { const a = e.target.closest('a'); if (a) { e.preventDefault(); panel.open(a.href); } });
$('form').addEventListener('submit', (e) => { e.preventDefault(); const t = box.value.trim(); if (t) panel.type(t); box.value = ''; });
box.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('form').requestSubmit(); } });
window.addEventListener('keydown', (e) => { if (e.key === 'Escape') panel.close(); });
$('x').onclick = () => panel.close();
const named = (n) => { $('name').textContent = n; box.placeholder = `Type to ${n}, Enter sends`; };
panel.onName(named);
const early = []; let ready = false;
panel.onRow((r) => (ready ? add(r) : early.push(r)));
panel.get().then((x) => { named(x.name); x.rows.forEach(add); ready = true; early.forEach((r) => { if (!x.rows.some((y) => y.at === r.at && y.text === r.text)) add(r); }); });
