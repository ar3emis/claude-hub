'use strict';
// The Remote tab of the chat list: the chats of your other computers, drawn like their own All tab (the list code of
// app.js is run on their data), and opened in a panel that is that computer's own chat page. They are never part of
// All, Active, Failed or Idle.
const RemoteTab = (() => {
  if (window.HUB_REMOTE) return null; // a page already opened from another computer has no Remote tab of its own
  let list = [], busy = false, last = 0, open = null; // open: { m: computer id, s: chat id }
  const pane = el('<div id="farPane" hidden><div class="far-h"><b></b><span></span></div></div>');
  $('app').appendChild(pane);
  const frames = {}; // one page per computer, kept so switching chats does not load it again

  const chats = () => list.reduce((n, m) => n + (m.sessions || []).filter((s) => !s.parentId && !s.archived).length, 0);
  async function load(force) {
    if (busy || (!force && Date.now() - last < (VIEW.filter === 'remote' ? 7e3 : 55e3))) return;
    busy = true;
    try { const r = await hub.machinesChats(); if (Array.isArray(r)) { list = r; last = Date.now(); renderTree(); } } catch {} finally { busy = false; }
  }
  setInterval(() => load(false), 4e3); setTimeout(() => load(true), 2500);

  // Their data in place of ours while app.js draws the list; ours is back before anything else runs.
  function draw() {
    renderTree0(); // the filter chips, from this computer's chats
    const mine = S, sel = cur, f = VIEW.filter;
    let html = '';
    try {
      VIEW.filter = 'all'; FAR.on = true;
      for (const m of list) {
        html += `<div class="far-pc${m.ok ? '' : ' down'}" title="${esc(m.ok ? 'Chats on ' + m.name : m.error || '')}">${ic('monitor', 13)}<span>${esc(m.name)}</span></div>`;
        if (!m.ok) { html += `<div class="empty-side">${esc(m.error || 'Not reachable.')}</div>`; continue; }
        S = Object.assign({}, mine, { sessions: m.sessions, projects: m.projects, sections: m.sections, sched: m.sched });
        cur = open && open.m === m.id ? open.s : null;
        renderTree0();
        html += $('tree').innerHTML;
      }
    } finally { S = mine; cur = sel; VIEW.filter = f; FAR.on = false; findTwins(mine.sessions); }
    if (!list.length) html = '<div class="empty-side">No other computer is linked yet.<br><button class="far-link">Link a computer</button></div>';
    $('tree').classList.add('far');
    keepScroll($('tree'), () => { $('tree').innerHTML = html; });
  }

  function show(mid, sid) {
    const m = list.find((x) => x.id === mid); if (!m) return;
    const s = (m.sessions || []).find((x) => x.id === sid);
    open = { m: mid, s: sid };
    pane.querySelector('b').textContent = (s && s.title) || 'Chat'; pane.querySelector('span').textContent = 'on ' + m.name;
    let fr = frames[mid];
    if (!fr) {
      fr = frames[mid] = document.createElement('iframe');
      fr.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads');
      fr.setAttribute('allow', 'clipboard-read; clipboard-write');
      pane.appendChild(fr);
      hub.machinesFrame(mid).then((u) => { if (u) fr.src = `${u.url}?embed=1&chat=${encodeURIComponent(open.s)}#k=${u.key}`; });
      fr.onload = () => { fr.dataset.ready = '1'; if (open && open.m === mid) fr.contentWindow.postMessage({ hubOpen: open.s }, '*'); };
    } else if (fr.dataset.ready) fr.contentWindow.postMessage({ hubOpen: sid }, '*');
    for (const [k, v] of Object.entries(frames)) v.hidden = k !== mid;
    pane.hidden = false;
    renderTree();
  }
  function close() { if (!open && pane.hidden) return; open = null; pane.hidden = true; }

  // In the Remote tab a row opens the panel; everything that would change this computer's list is left out.
  const inRemote = () => VIEW.filter === 'remote' && !$('search').value.trim();
  $('tree').addEventListener('click', (e) => {
    if (!inRemote()) return;
    if (e.target.closest('.far-link')) { e.stopImmediatePropagation(); $('btnComputers').click(); return; }
    if (e.target.closest('[data-kids]')) return; // folding works as usual
    const row = e.target.closest('.srow');
    if (!row && !e.target.closest('button,[data-pin],[data-task]')) return; // section and folder headers fold
    e.stopImmediatePropagation(); e.preventDefault();
    if (!row || e.target.closest('button,[data-pin]')) return;
    const m = list.find((x) => (x.sessions || []).some((s) => s.id === row.dataset.sid));
    if (m) show(m.id, row.dataset.sid);
  }, true);
  for (const t of ['contextmenu', 'dblclick', 'dragstart', 'drop']) $('tree').addEventListener(t, (e) => { if (inRemote()) { e.stopImmediatePropagation(); e.preventDefault(); } }, true);
  $('treeFilters').addEventListener('click', (e) => { const b = e.target.closest('[data-tf]'); if (!b) return; if (b.dataset.tf === 'remote') load(true); else close(); });

  return { draw, close, chats, load };
})();
