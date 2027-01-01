'use strict';
// The Remote tab of the chat list: the chats of your other computers, drawn like their own All tab (the list code of
// app.js is run on their data), and opened in a panel that is that computer's own chat page. They are never part of
// All, Active, Failed or Idle. Everything done to them here is sent to the computer they are on (engine/farcall.js).
const RemoteTab = (() => {
  if (window.HUB_REMOTE) return null; // a page already opened from another computer has no Remote tab of its own
  let list = [], busy = false, last = 0, open = null; // open: { m: computer id, s: chat id }
  const pick = { m: null, ids: new Set(), at: null }; // chats picked with Ctrl / Shift + click, on one computer at a time
  const pane = el('<div id="farPane" hidden><div class="far-h"><b></b><span></span></div></div>');
  $('app').appendChild(pane);
  const frames = {}; // one page per computer, kept so switching chats does not load it again

  const chats = () => list.reduce((n, m) => n + (m.sessions || []).filter((s) => !s.parentId && !s.archived).length, 0);
  async function load(force) {
    if (busy || DRAG.far || (!force && Date.now() - last < (VIEW.filter === 'remote' ? 7e3 : 55e3))) return;
    busy = true;
    try { const r = await hub.machinesChats(); if (Array.isArray(r) && !DRAG.far) { list = r; last = Date.now(); renderTree(); } } catch {} finally { busy = false; }
  }
  setInterval(() => load(false), 4e3); setTimeout(() => load(true), 2500);

  // Runs the list code of app.js on another computer's data. Ours is back before anything else runs: fn must not wait.
  function on(m, fn) {
    const mine = S, sel = cur, f = VIEW.filter, was = FAR.on, picked = [...MSEL];
    try {
      VIEW.filter = 'all'; FAR.on = true;
      S = Object.assign({}, mine, { sessions: m.sessions || [], projects: m.projects || [], sections: m.sections || [], sched: m.sched || [] });
      cur = open && open.m === m.id ? open.s : null;
      MSEL.clear(); if (pick.m === m.id) for (const id of pick.ids) MSEL.add(id);
      return fn();
    } finally { S = mine; cur = sel; VIEW.filter = f; FAR.on = was; MSEL.clear(); for (const id of picked) MSEL.add(id); }
  }
  function draw() {
    renderTree0(); // the filter chips, from this computer's chats
    let html = '';
    try {
      for (const m of list) {
        html += `<div class="far-m" data-far="${esc(m.id)}"><div class="far-pc${m.ok ? '' : ' down'}" title="${esc(m.ok ? 'Chats on ' + m.name : m.error || '')}">${ic('monitor', 13)}<span>${esc(m.name)}</span>${m.ok ? `<button data-farfolder title="Add a folder on ${esc(m.name)}">${ic('folderPlus', 14)}</button><button data-farnew title="New chat on ${esc(m.name)}">${ic('plus', 14, 2.2)}</button>` : ''}</div>`;
        if (!m.ok) { html += `<div class="empty-side">${esc(m.error || 'Not reachable.')}</div></div>`; continue; }
        const sid = DRAG.sid; if (DRAG.far !== m.id) DRAG.sid = null; // only the list it is dragged in shows an extra place to drop it
        try { on(m, renderTree0); } finally { DRAG.sid = sid; }
        html += $('tree').innerHTML + '</div>';
      }
    } finally { findTwins(S.sessions); }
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

  // ---- what you do to a chat, a section or a folder there ----
  const inRemote = () => VIEW.filter === 'remote' && !$('search').value.trim();
  const pc = (t) => { const d = t.closest('.far-m'); return d && list.find((x) => x.id === d.dataset.far); };
  const chat = (m, id) => (m.sessions || []).find((x) => x.id === id);
  // Sends one call. Null when it did not work (and says why).
  async function call(m, ch, ...args) {
    const r = await hub.machinesDo(m.id, ch, args).catch((e) => ({ error: String(e.message || e) }));
    if (!r || r.error) { toast(`Did not work on ${m.name}\n` + ((r && r.error) || '')); return null; }
    return r;
  }
  // Several changes, one after the other; then its list is read again, also when one of them failed.
  async function act(m, ...steps) {
    let r = null;
    for (const [ch, ...args] of steps) { r = await call(m, ch, ...args); if (!r) break; }
    busy = false; await load(true); return r;
  }
  let making = false;
  async function newOn(m, projectId, sectionId) {
    if (making) return; making = true;
    try {
      // One that was opened and never used is taken again instead of piling up empty ones.
      const spare = (m.sessions || []).find((s) => !s.started && s.title === 'New session' && (s.kind || 'chat') === 'chat' && !s.archived && s.status === 'idle' && !(s.queue || []).length && !s.turns && (s.projectId || null) === (projectId || null) && (s.sectionId || null) === (sectionId || null));
      const r = spare ? { result: spare.id } : await act(m, ['session:new', { projectId: projectId || null, sectionId: sectionId || null }]);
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
  const section = async (m, ids) => { const n = await askText('Name the new section on ' + m.name); if (n) { unpick(); await act(m, ['section:add', n, ids || []]); } };
  // Browses the folders of that computer. An older Claude Hub there cannot list them: then the path is typed.
  async function addFolder(m) {
    const p = await pickFolder('Add a folder on ' + m.name, async (d) => { const r = await hub.machinesDo(m.id, 'fs:dirs', [d]).catch((e) => ({ error: String(e.message || e) })); return r && r.ok && r.result ? r.result : { error: (r && r.error) || 'No answer.' }; });
    if (!p) return null;
    const r = await act(m, ['project:add', p]), id = r && Array.isArray(r.result) && r.result[0];
    if (id) toast(`Folder added on ${m.name}\n${p}`);
    return id || null;
  }
  async function dropFolder(m, pid) {
    const p = (m.projects || []).find((x) => x.id === pid); if (!p || !await askHere('Confirm remove', { note: `“${p.name}” on ${m.name}. Files and chats stay.` })) return;
    await act(m, ['project:remove', pid]);
  }
  const folders = (m, now, set) => [...(m.projects || []).map((p) => [p.name, () => set(p.id), 'folder', { check: p.id === now }]), ...((m.projects || []).length ? [null] : []),
    ['Add another folder…', async () => { const id = await addFolder(m); if (id) await set(id); }, 'folderPlus'], ...(now ? [['No folder', () => set(null), 'x']] : [])];
  async function fork(m, sid, accountId) { const r = await act(m, ['session:fork', sid, { accountId }]); if (r && r.result) show(m.id, r.result); }
  async function exportFar(m, sid, steps) {
    const r = await call(m, 'chat:exportText', sid, { steps }); if (!r || !r.result) return;
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([r.result.md], { type: 'text/markdown' })); a.download = r.result.name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
  async function copyLastFar(m, sid) {
    const r = await call(m, 'events', sid); if (!r) return;
    const e = (r.result || []).filter((x) => x.k === 'text' && !x.parent).pop(); if (!e) return toast('Nothing to copy yet.');
    await navigator.clipboard.writeText(e.text); toast('Copied the last reply.');
  }
  async function remove(m, ids) {
    const s = chat(m, ids[0]);
    if (!await askHere(`Delete ${ids.length > 1 ? ids.length + ' chats' : 'chat'}`, { note: `On ${m.name}. This cannot be undone.` })) return;
    unpick(); const r = await act(m, ...ids.map((id) => ['session:delete', id]));
    if (r && open && ids.includes(open.s)) { close(); renderTree(); }
  }
  async function rename(m, s) { const n = await askText('Rename the chat', s.title || ''); if (n && n !== s.title) await act(m, ['session:rename', s.id, n]); }
  function unpick() { pick.m = null; pick.ids.clear(); }
  const toSection = (m, ids) => {
    const secs = m.sections || [], all = ids.map((id) => chat(m, id)).filter(Boolean), go = (id) => { unpick(); return act(m, ['section:move', ids, id]); };
    return [...secs.map((x) => [x.name, () => go(x.id), 'bookmark', { check: all.length > 0 && all.every((s) => s.sectionId === x.id) }]), ...(secs.length ? [null] : []),
      ['New section…', () => section(m, ids), 'plus'], ...(all.some((s) => s.sectionId) ? [['Take out of the section', () => go(null), 'x']] : [])];
  };
  function rowItems(m, s) {
    const live = s.kind !== 'subagent', accts = (m.accounts || []).filter((a) => a.signedIn), id = s.id, set = (p) => act(m, ['session:set', id, p]);
    const items = [['Rename', () => rename(m, s), 'edit'], [s.pinned ? 'Unpin' : 'Pin to top', () => set({ pinned: !s.pinned }), 'pin'],
      [s.priority ? 'Remove Unreal priority' : 'Priority for Unreal', () => set({ priority: !s.priority }), 'bolt'],
      ['Move to section', null, 'bookmark', { sub: toSection(m, [id]) }], ...(live ? [['Folder', null, 'folder', { sub: folders(m, s.projectId, (pid) => act(m, ['session:folder', id, pid])) }]] : []), null,
      ['Export as Markdown', () => exportFar(m, id, false), 'download'], ['Export with every step', () => exportFar(m, id, true), 'download'], ['Copy the last reply', () => copyLastFar(m, id), 'copy']];
    if (live && s.started) items.push(null,
      ['Fork', null, 'branch', { sub: [['Same account', () => fork(m, id, 'same'), 'branch'], ['Account with most quota', () => fork(m, id, 'auto'), 'bolt'], ...(accts.length ? [null] : []), ...accts.map((a) => [a.label, () => fork(m, id, a.id), '', { dot: a.color }])] }],
      ['Move to account', null, 'user', { disabled: s.status === 'running' || !accts.length, sub: accts.map((a) => [a.label, () => act(m, ['session:move', id, a.id]), '', { dot: a.color, check: a.id === s.accountId }]) }]);
    items.push(null, [s.archived ? 'Take out of the Archive' : 'Archive', () => act(m, ['sessions:archive', [id], !s.archived]), 'archive'], ['Delete', () => remove(m, [id]), 'trash', { danger: true }]);
    return items;
  }
  function manyItems(m, ids) {
    const all = ids.map((id) => chat(m, id)).filter(Boolean), pin = all.every((s) => s.pinned), arch = all.every((s) => s.archived), go = (...steps) => { unpick(); return act(m, ...steps); };
    return [{ h: `${ids.length} chats selected` }, ['Move to section', null, 'bookmark', { sub: toSection(m, ids) }], ['Folder', null, 'folder', { sub: folders(m, null, (pid) => go(...ids.map((id) => ['session:folder', id, pid]))) }],
      [pin ? 'Unpin' : 'Pin to top', () => go(...ids.map((id) => ['session:set', id, { pinned: !pin }])), 'pin'], [arch ? 'Take out of the Archive' : 'Archive', () => go(['sessions:archive', ids, !arch]), 'archive'], null,
      [`Delete ${ids.length} chats`, () => remove(m, ids), 'trash', { danger: true }], null, ['Clear the selection', () => { unpick(); renderTree(); }, 'x', { kbd: 'Esc' }]];
  }
  const secFolder = (m, x) => folders(m, x.folderId, (pid) => act(m, ['section:folder', x.id, pid]));
  function secMenu(m, x) {
    return [['New chat here', () => newOn(m, x.folderId, x.id), 'chat'], ['Rename section', async () => { const n = await askText('Rename the section', x.name); if (n && n !== x.name) await act(m, ['section:rename', x.id, n]); }, 'edit'],
      ['Folder', null, 'folder', { sub: secFolder(m, x) }], ['New section…', () => section(m), 'plus'], null, ['Remove section', () => act(m, ['section:remove', x.id]), 'trash', { danger: true }]];
  }
  const pcMenu = (m) => [['New chat', () => newOn(m), 'compose'], ['New section…', () => section(m), 'plus'], ['Add a folder…', () => addFolder(m), 'folderPlus'], null, ['Open its full window', () => hub.machinesOpen(m.id), 'ext']];

  // ---- the list: every click, menu and drag goes to the computer the row belongs to, never to this one ----
  const stop = (e) => { e.stopImmediatePropagation(); e.preventDefault(); };
  $('tree').addEventListener('click', (e) => {
    if (!inRemote()) return;
    if (e.target.closest('.far-link')) { e.stopImmediatePropagation(); $('btnComputers').click(); return; }
    if (e.target.closest('[data-kids]')) return; // folding works as usual
    const m = pc(e.target), b = e.target.closest('button,[data-pin]'), row = e.target.closest('.srow');
    if (!b && !row && !e.target.closest('[data-task]')) return; // section and folder headers fold
    stop(e); if (!m) return;
    if (b) {
      const d = b.dataset, r = b.getBoundingClientRect(), menu = (items) => popMenu(items, r.left, r.bottom + 4);
      if (d.farnew !== undefined) return newOn(m);
      if (d.farfolder !== undefined) return addFolder(m);
      if (d.addsec !== undefined) return section(m);
      if (d.uact) { const x = (m.sections || []).find((y) => y.id === b.closest('.usec').dataset.usec); return x && (d.uact === 'chat' ? newOn(m, x.folderId, x.id) : menu(secFolder(m, x))); }
      if (d.act === 'new') return newOn(m, b.closest('.proj').dataset.pid);
      if (d.act === 'rm') return dropFolder(m, b.closest('.proj').dataset.pid);
      if (d.selact) { const ids = [...pick.ids]; if (d.selact === 'clear') { unpick(); return renderTree(); } return menu(d.selact === 'move' ? toSection(m, ids) : manyItems(m, ids)); }
      if (d.pin !== undefined && row) { const s = chat(m, row.dataset.sid); return s && act(m, ['session:set', s.id, { pinned: !s.pinned }]); }
      return;
    }
    if (!row) return;
    const id = row.dataset.sid;
    if (e.ctrlKey || e.metaKey || e.shiftKey) {
      if (pick.m !== m.id) { unpick(); pick.m = m.id; }
      const rows = [...row.closest('.far-m').querySelectorAll('.srow:not(.dup)')].map((x) => x.dataset.sid), a = rows.indexOf(pick.at || (open && open.s)), z = rows.indexOf(id);
      if (e.shiftKey && a >= 0) for (let i = Math.min(a, z); i <= Math.max(a, z); i++) pick.ids.add(rows[i]);
      else if (!e.shiftKey && pick.ids.has(id)) pick.ids.delete(id); else pick.ids.add(id);
      if (!e.shiftKey) pick.at = id;
      return renderTree();
    }
    unpick(); pick.at = id; show(m.id, id);
  }, true);
  $('tree').addEventListener('contextmenu', (e) => {
    if (!inRemote()) return; stop(e);
    const m = pc(e.target); if (!m || !m.ok) return;
    const row = e.target.closest('.srow'), sec = e.target.closest('.usec'), pr = e.target.closest('.proj'), s = row && chat(m, row.dataset.sid), x = sec && (m.sections || []).find((y) => y.id === sec.dataset.usec);
    const many = s && pick.m === m.id && pick.ids.size > 1 && pick.ids.has(s.id);
    popMenu(many ? manyItems(m, [...pick.ids]) : s ? rowItems(m, s) : x ? secMenu(m, x) : pr ? [['New chat here', () => newOn(m, pr.dataset.pid), 'chat'], ['Remove from the list', () => dropFolder(m, pr.dataset.pid), 'trash', { danger: true }]] : pcMenu(m), e.clientX, e.clientY, row || undefined);
  }, true);
  $('tree').addEventListener('dblclick', (e) => {
    if (!inRemote()) return; stop(e);
    const m = pc(e.target), row = e.target.closest('.srow'), s = m && row && !e.target.closest('button,[data-pin],[data-kids]') && chat(m, row.dataset.sid); if (s) rename(m, s);
  }, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && pick.ids.size && inRemote() && !document.querySelector('.wmenu') && $('askModal').hidden) { unpick(); renderTree(); } });

  // Drag works as in your own list: before or after another chat, onto a section, a folder or Pinned; sections and folders
  // among themselves. app.js marks the place (it only looks at the page); a drop on another computer's list is not one.
  const DROP = { usecHdr: '.usec', proj: '.proj' };
  $('tree').addEventListener('dragstart', (e) => {
    if (!inRemote()) return;
    const m = pc(e.target), row = e.target.closest('.srow'), h = !row && e.target.closest('.usec[draggable],.proj[draggable]');
    e.stopImmediatePropagation(); if (!m || !(h || (row && row.matches('[draggable]')))) return e.preventDefault();
    DRAG.far = m.id; e.dataTransfer.effectAllowed = 'move';
    if (h) { if (h.dataset.usec) DRAG.usecHdr = h.dataset.usec; else DRAG.proj = h.dataset.pid; h.classList.add('dragging'); e.dataTransfer.setData('text/plain', h.dataset.usec || h.dataset.pid); return; }
    DRAG.sid = row.dataset.sid; DRAG.from = row.dataset.pid || ''; DRAG.usec = row.dataset.usec || '';
    DRAG.sids = pick.m === m.id && pick.ids.size > 1 && pick.ids.has(DRAG.sid) ? [...pick.ids] : [DRAG.sid];
    e.dataTransfer.setData('text/plain', DRAG.sid); row.classList.add('dragging');
    if (!row.closest('.far-m').querySelector('.sec.loose')) setTimeout(renderTree, 0);
  }, true);
  $('tree').addEventListener('dragover', (e) => {
    if (!DRAG.far) return; const m = pc(e.target);
    if (!m || m.id !== DRAG.far) { clearDrop(); e.stopImmediatePropagation(); return; }
    if (DRAG.usecHdr || DRAG.proj) return; // app.js draws the line between two sections or folders
    e.stopImmediatePropagation(); clearDrop();
    const sp = dropSpot(e), t = !sp && dropTarget(e); if (!sp && !t) return;
    e.preventDefault(); e.dataTransfer.dropEffect = 'move';
    if (sp) sp.el.classList.add(sp.after ? 'dropafter' : 'dropbefore'); else t.el.classList.add('droptgt');
  }, true);
  $('tree').addEventListener('drop', (e) => {
    if (!DRAG.far) return; stop(e);
    const m = pc(e.target), d = Object.assign({}, DRAG), sp = d.sid && dropSpot(e), t = d.sid && !sp && dropTarget(e);
    Object.assign(DRAG, { far: null, sid: null, sids: null, usecHdr: null, proj: null }); clearDrop();
    if (!m || m.id !== d.far) return;
    for (const k of ['usecHdr', 'proj']) if (d[k]) {
      const to = e.target.closest(DROP[k]), key = k === 'proj' ? 'pid' : 'usec'; if (!to || to.dataset[key] === d[k]) return;
      const b = to.getBoundingClientRect(), ids = (k === 'proj' ? m.projects : m.sections).map((x) => x.id).filter((x) => x !== d[k]);
      ids.splice(ids.indexOf(to.dataset[key]) + (e.clientY > b.top + b.height / 2 ? 1 : 0), 0, d[k]);
      return act(m, [k === 'proj' ? 'project:order' : 'section:order', ids]);
    }
    if (sp || t) { const steps = place(m, d, sp, t); unpick(); if (steps.length) return act(m, ...steps); }
  }, true);
  $('tree').addEventListener('dragend', () => { DRAG.far = null; }, true); // app.js clears the rest
  // A drag given up with Esc after the list was drawn again reports no end. The mouse only moves again once it is over.
  document.addEventListener('mousemove', () => { if (!DRAG.far) return; Object.assign(DRAG, { far: null, sid: null, sids: null, usecHdr: null, proj: null }); clearDrop(); renderTree(); });
  // The calls that put the dragged chats where they were dropped. sp: next to a chat; t: onto a section or folder.
  function place(m, d, sp, t) {
    return on(m, () => {
      const ids = d.sids, one = ids.length < 2, steps = [], to = sp || t;
      const pinned = (x) => { for (let y = x, n = 0; y && n < 20; y = sess(y.parentId), n++) if (y.pinned) return true; return false; };
      const intoPin = !!(sp && pinned(sess(sp.sid)) && !sp.usec);
      for (const id of ids) {
        const s = sess(id); if (!s) continue;
        if (intoPin !== !!s.pinned && !to.usec) steps.push(['session:set', id, { pinned: intoPin }]);
      }
      if (!intoPin) {
        const move = ids.filter((id) => sess(id) && secOf(sess(id)) !== (to.usec || '')); if (move.length) steps.push(['section:move', move, to.usec || null]);
        if (!to.usec && (t || VIEW.group === 'folder')) for (const id of ids) { const s = sess(id); if (s && (s.projectId || '') !== (to.pid || '')) steps.push(['session:folder', id, to.pid || null]); }
      }
      if (sp && one) {
        const order = sortChats(S.sessions.filter((x) => x.kind !== 'subagent'), true).map((x) => x.id).filter((id) => id !== d.sid), map = {};
        order.splice(order.indexOf(sp.sid) + (sp.after ? 1 : 0), 0, d.sid); order.forEach((id, n) => { map[id] = n; });
        if (VIEW.sort !== 'manual') { VIEW.sort = 'manual'; localStorage.setItem('treeView', JSON.stringify(Object.assign({}, VIEW, { filter: 'remote' }))); toast('Chats now stay in the order you give them.\nThe sort button above the list changes that.'); }
        steps.push(['session:order', map]);
      }
      return steps;
    });
  }
  $('treeFilters').addEventListener('click', (e) => { const b = e.target.closest('[data-tf]'); if (!b) return; if (b.dataset.tf === 'remote') load(true); else { unpick(); close(); } });

  return { draw, close, chats, load, create };
})();
