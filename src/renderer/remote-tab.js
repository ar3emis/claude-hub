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
        html += `<div class="far-m" data-far="${esc(m.id)}"><div class="far-pc${m.ok ? '' : ' down'}" title="${esc(m.ok ? 'Chats on ' + m.name : m.error || '')}">${ic('monitor', 13)}<span>${esc(m.name)}</span>${m.ok ? `<button data-farnew title="New chat on ${esc(m.name)}">${ic('plus', 14, 2.2)}</button>` : ''}</div>`;
        if (!m.ok) { html += `<div class="empty-side">${esc(m.error || 'Not reachable.')}</div></div>`; continue; }
        S = Object.assign({}, mine, { sessions: m.sessions, projects: m.projects, sections: m.sections, sched: m.sched });
        cur = open && open.m === m.id ? open.s : null;
        renderTree0();
        html += $('tree').innerHTML + '</div>';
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

  // A change on the other computer: sent there, then its list is read again. Null when it did not work (and says why).
  async function act(m, ch, ...args) {
    const r = await hub.machinesDo(m.id, ch, args).catch((e) => ({ error: String(e.message || e) }));
    if (!r || r.error) { toast(`Did not work on ${m.name}\n` + ((r && r.error) || '')); return null; }
    busy = false; await load(true);
    return r;
  }
  let making = false;
  async function newOn(m, projectId, sectionId) {
    if (making) return; making = true;
    try {
      // One that was opened and never used is taken again instead of piling up empty ones.
      const spare = (m.sessions || []).find((s) => !s.started && s.title === 'New session' && (s.kind || 'chat') === 'chat' && !s.archived && s.status === 'idle' && !(s.queue || []).length && !s.turns && (s.projectId || null) === (projectId || null) && (s.sectionId || null) === (sectionId || null));
      const r = spare ? { result: spare.id } : await act(m, 'session:new', { projectId: projectId || null, sectionId: sectionId || null });
      if (r && r.result) show(m.id, r.result);
    } finally { making = false; }
  }
  // The New chat button and Ctrl N while this tab is open. False: not here, start one on this computer.
  function create() {
    if (!inRemote()) return false;
    const up = list.filter((m) => m.ok), m = (open && up.find((x) => x.id === open.m)) || (up.length === 1 && up[0]);
    if (!up.length) return false;
    if (m) { newOn(m); return true; }
    const b = $('btnNew').getBoundingClientRect();
    popMenu([{ h: 'New chat on' }, ...up.map((x) => [x.name, () => newOn(x), 'monitor'])], b.left, b.bottom + 4);
    return true;
  }
  const section = async (m, sids) => { const n = await askText('Name the new section on ' + m.name); if (n) await act(m, 'section:add', n, sids || []); };
  function rowItems(m, s) {
    const secs = m.sections || [];
    return [['Rename', async () => { const n = await askText('Rename the chat', s.title || ''); if (n && n !== s.title) await act(m, 'session:rename', s.id, n); }, 'edit'],
      [s.pinned ? 'Unpin' : 'Pin to top', () => act(m, 'session:set', s.id, { pinned: !s.pinned }), 'pin'],
      ['Move to section', null, 'bookmark', { sub: [...secs.map((x) => [x.name, () => act(m, 'section:move', [s.id], x.id), 'bookmark', { check: s.sectionId === x.id }]), ...(secs.length ? [null] : []),
        ['New section…', () => section(m, [s.id]), 'plus'], ...(s.sectionId ? [['Take out of the section', () => act(m, 'section:move', [s.id], null), 'x']] : [])] }],
      null, [s.archived ? 'Take out of the Archive' : 'Archive', () => act(m, 'sessions:archive', [s.id], !s.archived), 'archive'],
      ['Delete', async () => { if (!confirm(`Delete “${s.title || 'chat'}” on ${m.name}? This cannot be undone.`)) return; if (await act(m, 'session:delete', s.id) && open && open.s === s.id) { close(); renderTree(); } }, 'trash', { danger: true }]];
  }
  function secItemsFar(m, x) {
    return [['New chat here', () => newOn(m, x.folderId, x.id), 'chat'], ['Rename section', async () => { const n = await askText('Rename the section', x.name); if (n && n !== x.name) await act(m, 'section:rename', x.id, n); }, 'edit'],
      ['New section…', () => section(m), 'plus'], null, ['Remove section', () => act(m, 'section:remove', x.id), 'trash', { danger: true }]];
  }
  const pc = (t) => { const d = t.closest('.far-m'); return d && list.find((x) => x.id === d.dataset.far); };

  // In the Remote tab a row opens the panel, and every change goes to the computer the row belongs to, never to this one.
  const inRemote = () => VIEW.filter === 'remote' && !$('search').value.trim();
  $('tree').addEventListener('click', (e) => {
    if (!inRemote()) return;
    if (e.target.closest('.far-link')) { e.stopImmediatePropagation(); $('btnComputers').click(); return; }
    if (e.target.closest('[data-kids]')) return; // folding works as usual
    const at = pc(e.target), nb = e.target.closest('[data-farnew],[data-addsec],[data-uact="chat"],.proj [data-act="new"]');
    if (nb && at) {
      e.stopImmediatePropagation(); e.preventDefault();
      if (nb.dataset.addsec !== undefined) return section(at);
      if (nb.dataset.uact) { const x = (at.sections || []).find((y) => y.id === nb.closest('.usec').dataset.usec); return x && newOn(at, x.folderId, x.id); }
      return newOn(at, nb.dataset.act ? nb.closest('.proj').dataset.pid : null);
    }
    const row = e.target.closest('.srow');
    if (!row && !e.target.closest('button,[data-pin],[data-task]')) return; // section and folder headers fold
    e.stopImmediatePropagation(); e.preventDefault();
    if (!row || e.target.closest('button,[data-pin]')) return;
    const m = at;
    if (m) show(m.id, row.dataset.sid);
  }, true);
  $('tree').addEventListener('contextmenu', (e) => {
    if (!inRemote()) return;
    e.stopImmediatePropagation(); e.preventDefault();
    const m = pc(e.target); if (!m || !m.ok) return;
    const row = e.target.closest('.srow'), sec = e.target.closest('.usec'), s = row && m.sessions.find((x) => x.id === row.dataset.sid), x = sec && (m.sections || []).find((y) => y.id === sec.dataset.usec);
    popMenu(s ? rowItems(m, s) : x ? secItemsFar(m, x) : [['New chat', () => newOn(m), 'compose'], ['New section…', () => section(m), 'plus']], e.clientX, e.clientY, row || undefined);
  }, true);
  for (const t of ['dblclick', 'dragstart', 'drop']) $('tree').addEventListener(t, (e) => { if (inRemote()) { e.stopImmediatePropagation(); e.preventDefault(); } }, true);
  $('treeFilters').addEventListener('click', (e) => { const b = e.target.closest('[data-tf]'); if (!b) return; if (b.dataset.tf === 'remote') load(true); else close(); });

  return { draw, close, chats, load, create };
})();
