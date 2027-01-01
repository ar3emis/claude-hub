'use strict';
// ui2.js: the slimmer shell and the daily-use features (2026-12-16). Loaded after app.js and shares its globals
// ($, S, cur, EV, hub, sess, openSession, ...). app.js calls the hooks this file puts on window, if they exist:
// homeHtml, ui2Sync, ui2Render, settingsRender, paletteOpen, sideToggle, rightClose, rightDoc.
(() => {
const B = document.body, LS = localStorage, REMOTE = !!window.HUB_REMOTE;
const lsGet = (k, d) => { const v = LS.getItem(k); return v == null ? d : v; };
const jget = (k, d) => { try { return JSON.parse(LS.getItem(k)) || d; } catch { return d; } };
const U = { right: null, fkey: '', fopen: new Set(), fc: null, stat: new Map(), reverted: new Set(), homeHtml: '', homeDown: false, homeTab: '', homeBelow: '', dg: {}, dgWant: '', att: '', pal: null, digest: null, ctxWarned: new Set(), promptCache: {} };
const st = () => S.settings || {};
const byRecent = (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0);
const docked = () => B.classList.contains('pane-dock');
const base = (p) => String(p).replace(/[\\/]+$/, '').split(/[\\/]/).pop();
const projOf = (s) => (s && S.projects.find((p) => p.id === s.projectId)) || null;

// ---------- look: density, docking, sidebar ----------
if (!REMOTE) B.classList.add('wco');
// Full screen has no buttons of Windows: the top bar shows its own, and the menu button works in every state.
if (!REMOTE && hub.winDo) {
  const set = (s) => { if (!s || s.error) return; B.classList.toggle('wco', !s.full); $('winBtns').hidden = !s.full; };
  $('btnApp').onclick = () => hub.winDo('menu'); $('btnWinMin').onclick = () => hub.winDo('min'); $('btnWinBack').onclick = () => hub.winDo('window').then(set);
  hub.onWin(set); hub.winDo('state').then(set);
} else if ($('btnApp')) $('btnApp').hidden = true;
function applyLook() {
  applyTheme(themeId());
  B.classList.toggle('dense', lsGet('density', 'compact') !== 'comfortable');
  B.classList.toggle('pane-dock', lsGet('paneDock', '0') === '1');
  $('slotDock').title = docked() ? 'Let it float over the chat' : 'Keep open beside the chat';
  $('slotDock').classList.toggle('on', docked());
}
// ---------- colour themes (colours live in theme.css; the choice is kept per window in localStorage) ----------
// [id, name, dark or light, sidebar, page, text, accent gradient] (the last four only paint the small previews in Settings)
const THEMES = [
  ['sky', 'Sky Green', 'dark', '#09151a', '#0d1a1f', '#ecf7f6', 'linear-gradient(135deg,#56c4f6,#42dba2)'],
  ['lagoon', 'Lagoon', 'dark', '#07130f', '#0b1a16', '#eaf8f1', 'linear-gradient(135deg,#34dca0,#35c4dc)'],
  ['ocean', 'Ocean', 'dark', '#08111d', '#0c1624', '#eaf2fc', 'linear-gradient(135deg,#5db0ff,#46dfd0)'],
  ['forest', 'Forest', 'dark', '#09130c', '#0e1a12', '#edf8ee', 'linear-gradient(135deg,#6edc8f,#bde86a)'],
  ['mint', 'Mint', 'light', '#e6f3f1', '#f2faf9', '#10302f', 'linear-gradient(135deg,#1aa6e2,#12b87a)'],
  ['classic', 'Classic', 'dark', '#121110', '#181715', '#f1efe9', 'linear-gradient(135deg,#ec926d,#d86c45)'],
];
const themeId = () => { const t = document.documentElement.dataset.theme; return THEMES.some((x) => x[0] === t) ? t : 'sky'; };
function applyTheme(id, save) {
  if (!THEMES.some((x) => x[0] === id)) id = 'sky';
  document.documentElement.dataset.theme = id; if (save) LS.setItem('theme', id);
  if (REMOTE) return; // a browser on another PC only recolours its own page, never this PC's title bar
  requestAnimationFrame(() => { const cs = getComputedStyle(document.documentElement); hub.uiTheme({ id, bg: cs.getPropertyValue('--bg').trim(), sym: cs.getPropertyValue('--tb-sym').trim() }).catch(() => {}); });
}
function sideToggle(force) {
  const off = typeof force === 'boolean' ? force : !B.classList.contains('side-off');
  B.classList.toggle('side-off', off); LS.setItem('sideOff', off ? '1' : '0'); $('btnSideShow').hidden = !off;
}
const setSideW = (w) => document.documentElement.style.setProperty('--sideW', Math.max(210, Math.min(520, Math.round(w))) + 'px');
if (+lsGet('sideW', 0)) setSideW(+lsGet('sideW', 0));
$('sideResizer').addEventListener('pointerdown', (e) => {
  e.preventDefault(); const r = $('sideResizer'); r.classList.add('drag'); r.setPointerCapture(e.pointerId);
  const mv = (ev) => setSideW(ev.clientX);
  const up = () => { r.classList.remove('drag'); r.removeEventListener('pointermove', mv); r.removeEventListener('pointerup', up); LS.setItem('sideW', String(Math.round($('side').getBoundingClientRect().width))); };
  r.addEventListener('pointermove', mv); r.addEventListener('pointerup', up);
});
$('sideResizer').addEventListener('dblclick', () => { document.documentElement.style.removeProperty('--sideW'); LS.removeItem('sideW'); });
$('slotDock').onclick = () => { LS.setItem('paneDock', docked() ? '0' : '1'); applyLook(); };
$('btnSideHide').onclick = () => sideToggle(true);
$('btnSideShow').onclick = () => sideToggle(false);
$('btnHome').onclick = () => goHome();
$('btnSettings').onclick = () => setView('settings');
$('btnPalette').onclick = () => paletteOpen();
$('btnFiles').onclick = () => (U.right === 'files' ? rightClose() : rightOpen('files'));
$('btnMore').onclick = (e) => { const r = e.currentTarget.getBoundingClientRect(); chatMenu(cur, r.left, r.bottom + 6); };
applyLook(); sideToggle(lsGet('sideOff', '0') === '1');
if (SL.open && !docked()) $('btnSlots').click(); // a floating panel does not come back on its own after a restart

// A floating panel (Unreal, Files, Accounts) closes when you click elsewhere or press Esc; a pinned one stays.
document.addEventListener('pointerdown', (e) => {
  const t = e.target; if (!t || !t.closest) return;
  if (!$('acctPanel').hidden && !t.closest('#acctDock')) $('acctToggle').click();
  if (docked() || t.closest('#slotPane, #rightPane, #topbar, .menu, .cm-back, #toasts, #lightbox, .dcard, a.fl')) return;
  if (U.right) rightClose();
  if (SL.open) $('btnSlots').click();
}, true);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (!$('palette').hidden) { e.preventDefault(); return palClose(); }
    if (CM.open || !$('askModal').hidden || !$('compModal').hidden || !$('lightbox').hidden) return;
    if (!$('acctPanel').hidden) return $('acctToggle').click();
    if (U.right) return rightClose();
    if (SL.open && !docked()) $('btnSlots').click();
  } else if (e.ctrlKey && e.key === ',') { e.preventDefault(); setView('settings'); }
  else if (e.key === 'F2' && cur && view === 'session' && !/^(INPUT|TEXTAREA|SELECT)$/.test((document.activeElement || {}).tagName || '')) { e.preventDefault(); renameHere(cur); }
});
const setView0 = window.setView;
window.setView = function (v) { setView0(v); if (v !== 'session') rightClose(); ui2Sync(); };

// ---------- small menus ----------
// A menu in the hub's own look (icons, shortcut hints, flyouts, danger colour). Items: [label, run, icon, opts] | null (line) | {h: 'Heading'};
// opts: kbd, danger, disabled, dot (account colour), check, sub (items of a flyout), keep (do not close on click).
let MENUS = [], MENU_ROW = null;
function closeMenus() {
  MENUS.forEach((m) => m.remove()); MENUS = [];
  if (MENU_ROW) { MENU_ROW.classList.remove('ctx'); MENU_ROW = null; }
  document.removeEventListener('pointerdown', menuAway, true); document.removeEventListener('keydown', menuKey, true); window.removeEventListener('blur', closeMenus);
}
const menuAway = (e) => { if (!e.target.closest('.wmenu')) closeMenus(); };
function menuKey(e) {
  const last = MENUS[MENUS.length - 1]; if (!last) return;
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (MENUS.length > 1) { MENUS.pop().remove(); } else closeMenus(); return; }
  const btns = [...last.querySelectorAll(':scope>button:not([disabled])')]; if (!btns.length) return;
  const cur2 = btns.findIndex((x) => x.classList.contains('kf'));
  const go = (n) => { btns.forEach((x) => x.classList.remove('kf')); btns[(n + btns.length) % btns.length].classList.add('kf'); };
  if (e.key === 'ArrowDown') { e.preventDefault(); go(cur2 + 1); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); go(cur2 < 0 ? btns.length - 1 : cur2 - 1); }
  else if (e.key === 'ArrowRight' && cur2 >= 0 && btns[cur2].classList.contains('has-sub')) { e.preventDefault(); btns[cur2].click(); }
  else if (e.key === 'ArrowLeft' && MENUS.length > 1) { e.preventDefault(); MENUS.pop().remove(); }
  else if (e.key === 'Enter' && cur2 >= 0) { e.preventDefault(); btns[cur2].click(); }
}
function menuPlace(m, x, y, flip) {
  const w = m.offsetWidth, h = m.offsetHeight;
  let l = x, t = y;
  if (l + w > innerWidth - 8) l = flip != null ? Math.max(6, flip - w) : innerWidth - w - 8;
  if (t + h > innerHeight - 8) t = Math.max(6, innerHeight - h - 8);
  m.style.left = Math.max(6, l) + 'px'; m.style.top = Math.max(6, t) + 'px';
}
function menuEl(items, level) {
  const m = el(`<div class="wmenu menu" role="menu" data-l="${level}">${items.map((it, n) => {
    if (!it) return '<hr>'; if (it.h) return `<div class="wm-h">${esc(it.h)}</div>`;
    const o = it[3] || {};
    const lead = o.dot ? `<i class="wm-dot" style="background:${esc(o.dot)}"></i>` : o.check ? `<span class="wm-ck">${ic('check', 14, 2.4)}</span>` : it[2] ? ic(it[2], 15) : '<span class="wm-sp"></span>';
    return `<button role="menuitem" data-n="${n}" class="${o.danger ? 'danger ' : ''}${o.sub ? 'has-sub' : ''}"${o.disabled ? ' disabled' : ''}>${lead}<span class="wl">${esc(it[0])}</span>${o.kbd ? `<span class="wk">${esc(o.kbd)}</span>` : ''}${o.sub ? `<span class="wm-ch">${ic('chevRight', 13)}</span>` : ''}</button>`;
  }).join('')}</div>`);
  const open = (btn) => {
    const it = items[+btn.dataset.n]; const o = (it && it[3]) || {};
    while (MENUS.length > level + 1) MENUS.pop().remove();
    if (!o.sub) return;
    const sm = menuEl(o.sub, level + 1); document.body.appendChild(sm); MENUS.push(sm);
    const r = btn.getBoundingClientRect(); menuPlace(sm, r.right - 4, r.top - 7, r.left + 4);
  };
  m.addEventListener('mouseover', (e) => {
    const b = e.target.closest('button'); if (!b || b.disabled) return;
    m.querySelectorAll('button.kf').forEach((x) => x.classList.remove('kf'));
    clearTimeout(m._t); m._t = setTimeout(() => open(b), b.classList.contains('has-sub') ? 90 : 0);
  });
  m.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b || b.disabled) return;
    const it = items[+b.dataset.n]; const o = (it && it[3]) || {};
    if (o.sub) { open(b); return; }
    if (!o.keep) closeMenus(); if (it[1]) it[1]();
  });
  return m;
}
function popMenu(items, x, y, row) {
  closeMenus();
  const m = menuEl(items, 0); document.body.appendChild(m); MENUS = [m]; menuPlace(m, x, y);
  if (row) { MENU_ROW = row; row.classList.add('ctx'); }
  setTimeout(() => { document.addEventListener('pointerdown', menuAway, true); document.addEventListener('keydown', menuKey, true); window.addEventListener('blur', closeMenus); }, 0);
}
// Every action of a chat, for the sidebar row's right-click menu and the "..." button above the chat.
function chatItems(sid) {
  const s = sess(sid); if (!s) return [];
  const live = s.kind !== 'subagent', started = !!s.started && live;
  const accts = S.accounts.filter((a) => a.signedIn);
  const items = [['Rename', () => renameHere(sid), 'edit', { kbd: 'F2' }], [s.pinned ? 'Unpin' : 'Pin to top', () => togglePin(sid), 'pin'],
    [s.priority ? 'Remove Unreal priority' : 'Priority for Unreal', () => { s.priority = !s.priority; renderTree(); hub.sessionSet(sid, { priority: s.priority }); }, 'bolt'], ['Move to section', null, 'bookmark', { sub: moveItems([sid]) }], ...(live ? [['Folder', null, 'folder', { sub: folderItems(s.projectId, (pid) => setChatFolder(sid, pid)) }]] : []), ...(secOf(s) ? [[`Remove from “${(SECS().find((x) => x.id === secOf(s)) || {}).name}”`, () => moveTo([sid], null), 'x']] : []), null,
    ['Files it changed', async () => { if (sid !== cur) await openSession(sid); rightOpen('files'); }, 'diff'], ['Export as Markdown', () => exportChat(sid, false), 'download'], ['Export with every step', () => exportChat(sid, true), 'download'], ['Copy the last reply', () => copyLast(sid), 'copy']];
  if (started) {
    items.push(null, ['Fork', null, 'branch', { sub: [['Same account', () => forkTo(sid, 'same'), 'branch'], ['Account with most quota', () => forkTo(sid, 'auto'), 'bolt'], accts.length ? null : undefined, ...accts.map((a) => [a.label, () => forkTo(sid, a.id), '', { dot: a.color }])].filter((x) => x !== undefined) }]);
    items.push(['Move to account', null, 'user', { disabled: s.status === 'running' || !accts.length, sub: accts.map((a) => [a.label, () => hub.sessionMove(sid, a.id), '', { dot: a.color, check: a.id === s.accountId }]) }]);
    items.push(['Save its first message as a template', () => templateFromChat(sid), 'template']);
  }
  const arch = !!rootOf(s).archived;
  items.push(null, [arch ? 'Take out of the Archive' : 'Archive', () => archiveChats([sid], !arch), 'archive'], ['Delete', () => deleteSoft(sid), 'trash', { danger: true }]);
  return items;
}
function chatMenu(sid, x, y, row) { popMenu(chatItems(sid), x, y, row); }
// ---------- sections: your own named groups in the chat list; several chats at once with Ctrl / Shift + click ----------
const rootIds = (sids) => [...new Set(sids.map((id) => sess(id)).filter(Boolean).map((s) => rootOf(s).id))];
const nChats = (n) => (n > 1 ? n + ' chats' : 'Chat');
function moveItems(sids) {
  const ids = rootIds(sids), secs = ids.map((id) => secOf(sess(id))), same = secs.length && secs.every((x) => x === secs[0]) ? secs[0] : null;
  const items = SECS().map((x) => [x.name, () => moveTo(ids, x.id), 'bookmark', { check: same === x.id }]);
  if (items.length) items.push(null);
  items.push(['New section…', () => newSection(ids), 'plus']);
  if (secs.some(Boolean)) items.push(['Take out of the section', () => moveTo(ids, null), 'x']);
  return items;
}
// Folders in the order they are useful: those of your sections, then those with chats (newest first), then the unused rest.
function folderGroups(now) {
  const last = {}; for (const s of S.sessions) if (s.projectId) last[s.projectId] = Math.max(last[s.projectId] || 1, s.updatedAt || s.createdAt || 1);
  const secOfP = {}; for (const x of SECS()) if (x.folderId) (secOfP[x.folderId] = secOfP[x.folderId] || []).push(x.name);
  const all = S.projects.filter((p) => !p.auto || last[p.id] || secOfP[p.id] || p.id === now), az = (a, b) => a.name.localeCompare(b.name);
  return { secOfP, sec: all.filter((p) => secOfP[p.id]).sort(az), used: all.filter((p) => !secOfP[p.id] && last[p.id]).sort((a, b) => last[b.id] - last[a.id]), rest: all.filter((p) => !secOfP[p.id] && !last[p.id]).sort(az) };
}
async function folderForget(pid) { // takes it off the list; files and chats stay
  const p = S.projects.find((x) => x.id === pid); if (!p) return; const r = await hub.projectRemove(pid); if (homeFolder === pid) homeFolder = null; await refreshState();
  const bar = el(`<div class="toast undobar"><span>Removed “${esc(p.name)}” from the list. Its files are untouched.</span><button>Undo</button></div>`), t = setTimeout(() => bar.remove(), 8000);
  bar.querySelector('button').onclick = async () => { clearTimeout(t); bar.remove(); await hub.projectRestore(r); await refreshState(); };
  $('toasts').prepend(bar);
}
// The folder choices for a section or a chat: your folders, a new one, or none.
function folderItems(now, set) {
  const p = S.projects.find((x) => x.id === now);
  const g = folderGroups(now), line = (x) => [x.name, () => set(x.id), 'folder', { check: x.id === now }];
  return [...g.sec.map(line), ...(g.sec.length && g.used.length ? [null] : []), ...g.used.map(line), ...(g.rest.length ? [['Not used yet', null, 'dots', { sub: g.rest.map(line) }]] : []), null,
    ['Choose another folder…', async () => { const before = new Set(S.projects.map((x) => x.id)), ids = await hub.projectAdd(); await refreshState(); const a = S.projects.find((x) => (ids || [])[0] === x.id) || S.projects.find((x) => !before.has(x.id)); if (a) set(a.id); }, 'folderPlus'],
    ...(p ? [['Open the folder', () => hub.projectOpen(now), 'ext'], ['No folder', () => set(null), 'x']] : [])];
}
async function setSecFolder(id, pid) { await hub.sectionFolder(id, pid); await refreshState(); const p = S.projects.find((x) => x.id === pid), x = SECS().find((y) => y.id === id); toast(p ? `New chats in ${x.name} now work in ${p.path}` : `${x.name} has no folder now.`); }
async function setChatFolder(sid, pid) { await hub.sessionFolder(sid, pid); await refreshState(); const p = S.projects.find((x) => x.id === pid); toast(p ? 'Folder: ' + p.name : 'No folder'); }
async function moveTo(sids, id) {
  const ids = rootIds(sids); if (!ids.length) return;
  ids.forEach((sid) => { const s = sess(sid); s.sectionId = id || null; s.archived = false; });
  if (id && collapsed.delete('u:' + id)) localStorage.setItem('collapsed', JSON.stringify([...collapsed]));
  MSEL.clear(); renderTree();
  await hub.sectionMove(ids, id || null); await refreshState();
  const x = SECS().find((y) => y.id === id); toast(`${nChats(ids.length)} ${x ? 'moved to ' + x.name : 'taken out of the section'}`);
}
async function newSection(sids) {
  const ids = rootIds(sids || []);
  const n = await askText(ids.length ? `Name the new section for ${ids.length > 1 ? 'these ' + ids.length + ' chats' : 'this chat'}` : 'Name the new section'); if (!n) return;
  const id = await hub.sectionAdd(n, ids); if (!id) return;
  MSEL.clear(); await refreshState();
  toast(`Section “${n}” made${ids.length ? ` with ${ids.length > 1 ? ids.length + ' chats' : 'the chat'}` : '. Drop chats onto it, or right-click chats → Move to section.'}`);
}
function secItems(id) {
  const x = SECS().find((y) => y.id === id); if (!x) return [];
  return [['Rename section', async () => { const n = await askText('Rename the section', x.name); if (n && n !== x.name) { x.name = n; renderTree(); await hub.sectionRename(id, n); await refreshState(); } }, 'edit'],
    ['New chat here', () => goHome(x.folderId, id), 'chat'], ['Folder', null, 'folder', { sub: folderItems(x.folderId, (pid) => setSecFolder(id, pid)) }],
    ['New section…', () => newSection([]), 'plus'], null,
    ['Remove section', async () => { await hub.sectionRemove(id); await refreshState(); toast(`Section “${x.name}” removed. Its chats are back in their folders.`); }, 'trash', { danger: true }]];
}
async function archiveChats(sids, on) {
  const ids = rootIds(sids); if (!ids.length) return;
  ids.forEach((id) => { sess(id).archived = on; }); MSEL.clear(); renderTree();
  await hub.sessionsArchive(ids, on); await refreshState();
  toast(on ? `${nChats(ids.length)} moved to the Archive at the bottom of the list. Nothing is deleted.` : `${nChats(ids.length)} back in the list.`);
}
function selItems(sids) {
  const ids = rootIds(sids), n = ids.length, allPin = ids.every((id) => sess(id).pinned), allArch = ids.every((id) => rootOf(sess(id)).archived);
  return [{ h: `${n} chats selected` }, ['Move to section', null, 'bookmark', { sub: moveItems(ids) }], ...(ids.some((id) => secOf(sess(id))) ? [['Remove from section', () => moveTo(ids, null), 'x']] : []),
    [allPin ? 'Unpin' : 'Pin to top', async () => { for (const id of ids) { sess(id).pinned = !allPin; await hub.sessionSet(id, { pinned: !allPin }); } MSEL.clear(); renderTree(); }, 'pin'],
    [allArch ? 'Take out of the Archive' : 'Archive', () => archiveChats(ids, !allArch), 'archive'], null,
    [`Delete ${n} chats`, () => { ids.forEach((id) => deleteSoft(id)); MSEL.clear(); renderTree(); }, 'trash', { danger: true }], null,
    ['Clear the selection', () => { MSEL.clear(); renderTree(); }, 'x', { kbd: 'Esc' }]];
}
async function exportChat(sid, steps) {
  if (REMOTE) {
    const r = await hub.chatExportText(sid, { steps }); if (!r || r.error) return toast('Export failed\n' + ((r && r.error) || ''));
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([r.md], { type: 'text/markdown' })); a.download = r.name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); return;
  }
  const r = await hub.chatExport(sid, { steps }); if (!r || r.canceled) return;
  if (r.error) return toast('Export failed\n' + r.error);
  notify({ title: 'Chat exported', body: r.path, kind: 'info', keep: false, ms: 5000 });
}
function copyLast(sid) {
  const evs = EV[sid] || []; let t = '';
  for (let i = evs.length - 1; i >= 0; i--) if (evs[i].k === 'text' && !evs[i].parent) { t = evs[i].text; break; }
  if (!t) return toast('Nothing to copy yet.');
  navigator.clipboard.writeText(t).then(() => toast('Copied the last reply.'));
}

// ---------- transcript: folded steps, copy, retry, fork from a message; home rows ----------
$('transcript').addEventListener('pointerdown', (e) => { if (e.target.closest('.home2')) U.homeDown = true; });
$('homeBelow').addEventListener('pointerdown', () => { U.homeDown = true; });
$('homeBelow').addEventListener('click', (e) => {
  const hb = e.target.closest('[data-h2]'); if (hb) { homeAct(hb); return; }
  const row = e.target.closest('.h2-row'); if (row && row.dataset.sid) openSession(row.dataset.sid);
});
window.addEventListener('pointerup', () => { if (U.homeDown) { U.homeDown = false; setTimeout(() => homeRefresh(), 0); } });
$('transcript').addEventListener('click', (e) => {
  const t = e.target;
  const h = t.closest('.acts-h'); if (h) { h.parentElement.classList.toggle('open'); return; }
  const cp = t.closest('.cpm');
  if (cp) { const m = cp.closest('.msg'); navigator.clipboard.writeText(m._t || m.querySelector('.md').innerText).then(() => { cp.lastChild.textContent = 'Copied'; setTimeout(() => (cp.lastChild.textContent = 'Copy'), 1400); }); return; }
  const rt = t.closest('.rty, .frk');
  if (rt && cur) { const m = rt.closest('.msg.user'); const all = [...$('transcript').querySelectorAll('.msg.user')]; const n = all.length - all.indexOf(m); if (rt.classList.contains('rty')) retryAt(cur, n); else forkAt(cur, n); return; }
  const hb = t.closest('[data-h2]'); if (hb) { homeAct(hb); return; }
  const row = t.closest('.h2-row'); if (row && row.dataset.sid) openSession(row.dataset.sid);
});
async function retryAt(sid, n) {
  let r;
  try { r = await hub.sessionRewind(sid, { n }); }
  catch (e) { return toast('Could not retry: ' + (e && e.message || e)); }
  if (!r || r.error) return toast((r && r.error) || 'Could not retry');
  delete EV[sid]; delete BUF[sid]; await refreshState(); if (cur === sid) await openSession(sid);
  const q = await hub.sessionSend(sid, r.text, cur === sid ? composerOpts() : null, 'now'); if (q && q.error) toast(q.error);
}
async function forkAt(sid, n) {
  let r;
  try { r = await hub.sessionForkAt(sid, { n }); }
  catch (e) { return toast('Fork failed\n' + (e && e.message || e)); }
  if (!r || r.error) return toast('Fork failed\n' + ((r && r.error) || ''));
  await refreshState(); putBack(r.id, r.text); await openSession(r.id); $('input').focus();
  notify({ title: 'Forked from that message', body: 'Edit it and send. The original chat is unchanged.' + (r.warn ? ' ' + r.warn : ''), kind: 'info', keep: false, ms: 4500 });
}

// ---------- unread: a chat that finished while you were not looking at it ----------
const UNREAD = new Set(jget('unread', []));
const saveUnread = () => LS.setItem('unread', JSON.stringify([...UNREAD].slice(-300)));
const watching = (sid) => sid === cur && view === 'session' && document.hasFocus() && !document.hidden;
let syncT = 0;
hub.onEvent((sid, ev) => {
  if (sid === cur && (ev.k === 'tool' || ev.k === 'toolres')) { clearTimeout(syncT); syncT = setTimeout(ui2Sync, 400); } // the Files count follows the edits as they happen
  if (ev.parent || (ev.k !== 'result' && ev.k !== 'error')) return;
  const s = sess(sid); if (!s || s.kind === 'subagent' || watching(sid) || UNREAD.has(sid)) return;
  UNREAD.add(sid); saveUnread(); delete U.dg[sid]; renderTree(); ui2Render();
});
function seen() { if (cur && UNREAD.has(cur) && watching(cur)) { UNREAD.delete(cur); saveUnread(); renderTree(); } }
window.addEventListener('focus', () => { seen(); presence(); });

// ---------- home: what needs you, what stopped, what is working, what finished ----------
const failed = (s) => s.status === 'error' || s.status === 'failed';
function homeGroups() {
  const top = S.sessions.filter((s) => s.kind !== 'subagent' && !DEL.has(s.id) && !rootOf(s).archived);
  const own = top.filter((s) => s.kind !== 'delegate');
  return {
    need: top.filter(needsYou).sort((a, b) => ((a.asking && a.asking.at) || 0) - ((b.asking && b.asking.at) || 0)),
    failed: own.filter((s) => failed(s) && !needsYou(s) && Date.now() - (s.updatedAt || 0) < 72 * 3600e3).sort(byRecent), // older failures stay in the sidebar only
    work: own.filter((s) => s.status === 'running').sort(byRecent),
    done: own.filter((s) => UNREAD.has(s.id) && s.status !== 'running' && !failed(s) && !needsYou(s)).sort(byRecent),
  };
}
const lineOf = (s) => LAST[s.id] || (U.dg[s.id] && (U.dg[s.id].err || U.dg[s.id].last)) || s.summary || '';
const hRow = (s, line, right) => `<div class="h2-row" data-sid="${s.id}"><span class="st ${needsYou(s) ? 'asking' : s.status}"><i></i></span><div class="h2-b"><div class="h2-n">${esc(s.title || 'Untitled')}${projOf(s) ? `<span class="h2-f">${esc(projOf(s).name)}</span>` : ''}</div>${line ? `<div class="h2-l">${esc(String(line).slice(0, 240))}</div>` : ''}</div>${right || ''}<span class="when">${ago(s.updatedAt || Date.now())}</span></div>`;
function askBtns(s) {
  const a = s.asking || {}; let o = [];
  if (a.kind === 'plan') o = [['Approve plan', 'Yes, go ahead with the plan.'], ['Keep planning', 'Not yet. Keep planning; I will say what to change.']];
  else if (a.kind === 'ask') o = (a.acts || []).map((x) => { const l = x.action ? (APP_ACT[x.action] || x.action.replace(/_/g, ' ')) : x.label; return [l, l]; });
  else o = (a.opts || []).map((l) => [l, l]);
  return o.filter((x) => x[0]).slice(0, 3).map(([l, v]) => `<button class="btn" data-h2="ans" data-sid="${s.id}" data-a="${esc(v)}" title="Reply “${esc(v)}” without opening the chat">${esc(l.length > 26 ? l.slice(0, 25) + '…' : l)}</button>`).join('');
}
const HTABS = { need: 'Needs you', bad: 'Stopped', away: 'Since you left', work: 'Working', done: 'Finished' };
// Home is two parts: the greeting (in the transcript, above the box) and, below the box, quick starts plus ONE list of
// what wants attention, chosen with small tabs (2026-12-16: the stacked lists made the new-chat page crowded).
function homeHtml(ready) {
  const g = homeGroups();
  const dig = U.digest ? U.digest.items.filter((d) => sess(d.sid) && sess(d.sid).status !== 'running' && !needsYou(sess(d.sid))) : [];
  const inDig = new Set(dig.map((d) => d.sid));
  const done = g.done.filter((s) => !inDig.has(s.id));
  wantLines([...g.failed, ...g.work, ...done].map((s) => s.id));
  const lists = { need: g.need, bad: g.failed, away: dig, work: g.work, done };
  const order = ['need', 'bad', 'away', 'work', 'done'].filter((k) => lists[k].length);
  const tab = order.includes(U.homeTab) ? U.homeTab : order[0] || '';
  const more = (n, max) => (n > max ? `<div class="h2-more">and ${n - max} more in the sidebar</div>` : '');
  let rows = '';
  if (tab === 'need') rows = g.need.slice(0, 8).map((s) => hRow(s, s.asking && s.asking.text, askBtns(s))).join('') + more(g.need.length, 8);
  else if (tab === 'bad') rows = g.failed.slice(0, 6).map((s) => hRow(s, lineOf(s) || 'It stopped before finishing.', `<button class="btn" data-h2="cont" data-sid="${s.id}">Continue</button>`)).join('') + more(g.failed.length, 6);
  else if (tab === 'away') rows = dig.slice(0, 12).map((d) => hRow(sess(d.sid), d.err || d.last || 'Finished.', `<span class="h2-m">${[d.turns ? d.turns + ' turn' + (d.turns > 1 ? 's' : '') : '', d.steps ? d.steps + ' step' + (d.steps > 1 ? 's' : '') : '', d.files ? d.files + ' file' + (d.files > 1 ? 's' : '') : ''].filter(Boolean).join(' · ')}</span>`)).join('') + more(dig.length, 12);
  else if (tab === 'work') rows = g.work.slice(0, 8).map((s) => hRow(s, lineOf(s) || 'Working…')).join('') + more(g.work.length, 8);
  else if (tab === 'done') rows = done.slice(0, 8).map((s) => hRow(s, lineOf(s))).join('') + more(done.length, 8);
  const away = U.digest ? ` · since ${esc(new Date(U.digest.since).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' }))}` : '';
  const tabs = order.map((k) => `<button class="h2-tab ${k}${k === tab ? ' on' : ''}" data-h2="tab" data-t="${k}"><i></i>${HTABS[k]}<b>${lists[k].length}</b></button>`).join('');
  const tail = tab === 'done' ? '<button class="h2-act" data-h2="readall">Mark all read</button>' : tab === 'away' ? `<span class="h2-since">${away.slice(3)}</span><button class="h2-act" data-h2="nodigest">Dismiss</button>` : '';
  const tpl = (st().templates || []).map((t, i) => `<button data-h2="tpl" data-n="${i}" title="${esc((t.text || '').slice(0, 300))}">${ic('template', 13)}${esc(t.name)}</button>`).join('');
  const stat = (cls, val, lbl, act, extra = '') => `<button class="h2-stat ${cls}${val ? ' has' : ''}" data-h2="${act}" ${extra}><i></i><b>${val}</b><span>${lbl}</span></button>`;
  const stats = `<div class="h2-stats">${stat('work', g.work.length, 'Working', 'tab', 'data-t="work"')}${stat('need', g.need.length, 'Needs you', 'tab', 'data-t="need"')}${stat('bad', g.failed.length, 'Stopped', 'tab', 'data-t="bad"')}${stat('acct', ready, `of ${S.accounts.length} ready`, 'acct')}</div>`;
  const head = `<div class="home2"><div class="h2-mark">${ic('spark', 24, 1.9)}</div><h1>${hour()}</h1><p>What should we work on?</p>${ready ? '' : '<button class="h2-warn" data-h2="acct">No account is ready. Open Accounts to sign in</button>'}</div>`;
  const below = stats + (tpl ? `<div class="h2-tpl">${tpl}</div>` : '') +
    (order.length ? `<div class="h2-att"><div class="h2-tabs">${tabs}<span class="sp"></span>${tail}</div><div class="h2-list">${rows}</div></div>` : `<div class="h2-calm">${ic('check', 15, 2.2)}All caught up. Nothing needs you right now.</div>`);
  U.homeHtml = head; U.homeBelow = below; return head;
}
function homeRefresh(force) {
  if (cur || view !== 'session' || U.homeDown) return;
  const prev = U.homeHtml + '\u0001' + U.homeBelow; const ready = S.accounts.filter((a) => a.signedIn && a.enabled && quotaLeft(a) > 1).length;
  const html = homeHtml(ready);
  if (!force && html + '\u0001' + U.homeBelow === prev && $('transcript').querySelector('.home2')) return;
  $('transcript').innerHTML = html; $('homeBelow').innerHTML = U.homeBelow;
}
// Last words of chats whose history this window has not loaded: asked from the main process, once per set.
function wantLines(ids) {
  const need = ids.filter((id) => !LAST[id] && !U.dg[id]); if (!need.length) return;
  const key = need.join(','); if (key === U.dgWant) return; U.dgWant = key;
  hub.digest({ ids: need }).then((list) => { (list || []).forEach((d) => (U.dg[d.sid] = d)); need.forEach((id) => (U.dg[id] = U.dg[id] || { last: '' })); homeRefresh(); }).catch(() => {});
}
async function homeAct(b) {
  const k = b.dataset.h2, sid = b.dataset.sid;
  if (k === 'ans' || k === 'cont') {
    b.disabled = true;
    const r = await hub.sessionSend(sid, k === 'cont' ? 'continue' : b.dataset.a, null, 'now');
    if (r && r.error) { b.disabled = false; return toast(r.error); }
    await refreshState(); homeRefresh(true);
  } else if (k === 'readall') { UNREAD.clear(); saveUnread(); renderTree(); homeRefresh(true); }
  else if (k === 'nodigest') { U.digest = null; homeRefresh(true); }
  else if (k === 'tab') { U.homeTab = b.dataset.t; homeRefresh(true); }
  else if (k === 'acct') $('acctToggle').click();
  else if (k === 'tpl') applyTemplate((st().templates || [])[+b.dataset.n]);
}
// "While you were away": what every chat did since you last touched this window, after 3 hours or more.
let lastSeen = +lsGet('lastSeen', Date.now()), seenSaved = 0;
function presence() {
  const now = Date.now();
  if (now - lastSeen > 3 * 3600e3) loadDigest(lastSeen);
  lastSeen = now; if (now - seenSaved > 30000) { seenSaved = now; LS.setItem('lastSeen', String(now)); }
}
async function loadDigest(since) {
  let list = []; try { list = (await hub.digest({ since })) || []; } catch {}
  list = list.filter((d) => d.turns || d.steps || d.err);
  if (!list.length) return;
  U.digest = { since, items: list }; homeRefresh(true);
  if (cur) notify({ title: 'While you were away', body: `${list.length} chat${list.length > 1 ? 's' : ''} worked. Home has the summary.`, kind: 'info', keep: false, ms: 5000 });
}
document.addEventListener('pointerdown', presence, true); document.addEventListener('keydown', presence, true);

// Taskbar badge and tray tooltip: how many chats need you.
function badge(n, color) {
  const c = document.createElement('canvas'); c.width = c.height = 32; const x = c.getContext('2d');
  x.fillStyle = color; x.beginPath(); x.arc(16, 16, 15, 0, 7); x.fill();
  if (n) { x.fillStyle = '#fff'; x.font = 'bold 20px "Segoe UI"'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(n > 9 ? '9+' : String(n), 16, 17); }
  return c.toDataURL();
}
function attention(g) {
  if (REMOTE) return;
  const a = { need: g.need.length, failed: g.failed.length, working: g.work.length, done: g.done.length };
  const key = JSON.stringify(a); if (key === U.att) return; U.att = key;
  a.badge = a.need ? badge(a.need, '#d97757') : a.failed ? badge(a.failed, '#d9534f') : a.done ? badge(0, '#4fae6f') : null;
  hub.uiAttention(a).catch(() => {});
}
function ctxWarn(s) {
  if (!s || !s.ctx || U.ctxWarned.has(s.id)) return; const pct = s.ctx / ctxMax(s); if (pct < 0.85) return;
  U.ctxWarned.add(s.id);
  notify({ title: 'Context almost full', body: `${s.title}: ${Math.round(pct * 100)}% used. Older messages get compacted soon; fork it or start a new chat for a fresh context.`, kind: 'info', sid: s.id, ms: 6000 });
}

// ---------- hooks app.js calls ----------
function ui2Sync() {
  const s = sess(cur), chat = !!s && view === 'session';
  $('btnMore').hidden = !chat;
  $('btnHome').classList.toggle('on', view === 'session' && !cur);
  const files = chat ? filesOf(cur) : [];
  $('btnFiles').hidden = !files.length && U.right !== 'files';
  $('filesCount').textContent = files.length ? String(files.length) : '';
  $('btnFiles').classList.toggle('on', U.right === 'files');
  if (U.right === 'files') filesRender();
  seen(); if (chat) ctxWarn(s);
}
function ui2Render() {
  for (const id of [...UNREAD]) if (!sess(id)) UNREAD.delete(id);
  const g = homeGroups(), n = g.need.length + g.failed.length;
  $('homeCount').textContent = n ? String(n) : '';
  attention(g); homeRefresh();
  S.sessions.forEach((s) => { if (s.status === 'running') ctxWarn(s); });
  const z = document.getElementById('setZoom'); if (z) z.textContent = Math.round((st().zoom || 1) * 100) + '%';
}

// ---------- right pane: the files a chat changed ----------
function rightOpen(what) {
  if (SL.open) $('btnSlots').click();
  docView.close(); $('rightPane').classList.remove('pv-pane');
  U.right = what; U.fkey = ''; $('rightPane').hidden = false; ui2Sync();
}
function rightClose() { if (!U.right) return; docView.close(); $('rightPane').classList.remove('pv-pane'); U.right = null; U.doc = null; $('rightPane').hidden = true; $('btnFiles').classList.remove('on'); $('btnFiles').hidden = !(cur && filesOf(cur).length); }
// One document read in the side pane (a click on a file link or chip in the chat).
function rightDoc(r, html, sid, pages) {
  if (SL.open) $('btnSlots').click();
  U.right = 'doc'; U.doc = { abs: r.abs, sid: sid || cur }; U.fkey = '';
  docView.close();
  const pane = $('rightPane'), files = cur ? filesOf(cur) : []; pane.classList.toggle('pv-pane', !!pages);
  const zoom = pages ? `<button class="icon sm" data-z="-1" title="Smaller (Ctrl+wheel)">${ic('minus', 14)}</button><button class="icon sm" data-z="1" title="Larger (Ctrl+wheel)">${ic('plus', 14)}</button>` : '';
  const meta = [r.ext.toUpperCase(), fmtSize(r.size)].filter(Boolean).join(' · ') + (r.truncated ? ' · first 300 KB' : '');
  pane.innerHTML = `<div class="rp-head">${files.length ? `<button class="icon sm rp-back" title="Back to the files this chat changed">${ic('chevLeft', 14)}</button>` : ic('file', 15)}<div class="rp-t" title="${esc(r.abs)}"><b>${esc(r.name)}</b><small>${esc(meta)}</small></div><span class="sp"></span>${zoom}<button class="icon sm" data-d="open" title="Open in its app">${ic('ext', 14)}</button><button class="icon sm" data-d="reveal" title="Show in folder">${ic('folder', 14)}</button><button class="icon sm" data-d="copy" title="Copy the path">${ic('copy', 14)}</button><button class="icon sm rp-dock${docked() ? ' on' : ''}" title="${docked() ? 'Let it float over the chat' : 'Keep open beside the chat'}">${ic('pin', 14)}</button><button class="icon sm rp-x" title="Close (Esc)">${ic('x', 14)}</button></div><div class="rp-body rp-doc">${html}</div>`;
  pane.hidden = false; pane.querySelector('.rp-body').scrollTop = 0;
  $('btnFiles').classList.remove('on'); $('btnFiles').hidden = !files.length;
}
function diffLines(a, b) {
  const A = a.split('\n'), Bn = b.split('\n'), out = [];
  let s = 0; while (s < A.length && s < Bn.length && A[s] === Bn[s]) s++;
  let ea = A.length, eb = Bn.length; while (ea > s && eb > s && A[ea - 1] === Bn[eb - 1]) { ea--; eb--; }
  for (let i = 0; i < s; i++) out.push(['c', A[i]]);
  const X = A.slice(s, ea), Y = Bn.slice(s, eb);
  if (X.length * Y.length > 160000) { X.forEach((l) => out.push(['d', l])); Y.forEach((l) => out.push(['a', l])); }
  else {
    const n = X.length, m = Y.length, T = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) T[i][j] = X[i] === Y[j] ? T[i + 1][j + 1] + 1 : Math.max(T[i + 1][j], T[i][j + 1]);
    let i = 0, j = 0;
    while (i < n && j < m) { if (X[i] === Y[j]) { out.push(['c', X[i]]); i++; j++; } else if (T[i + 1][j] >= T[i][j + 1]) out.push(['d', X[i++]]); else out.push(['a', Y[j++]]); }
    while (i < n) out.push(['d', X[i++]]); while (j < m) out.push(['a', Y[j++]]);
  }
  for (let i = ea; i < A.length; i++) out.push(['c', A[i]]);
  return out;
}
// Long runs of unchanged lines shrink to a marker; 3 lines of context stay around every change.
function diffHtml(rows) {
  const keep = new Uint8Array(rows.length);
  rows.forEach((r, i) => { if (r[0] !== 'c') for (let k = Math.max(0, i - 3); k <= Math.min(rows.length - 1, i + 3); k++) keep[k] = 1; });
  let html = '', gap = 0;
  const flush = () => { if (gap) { html += `<div class="g">⋯ ${gap} unchanged line${gap > 1 ? 's' : ''}</div>`; gap = 0; } };
  rows.forEach((r, i) => { if (!keep[i]) { gap++; return; } flush(); html += `<div class="${r[0]}">${r[0] === 'a' ? '+' : r[0] === 'd' ? '−' : ' '} ${esc(r[1]) || ' '}</div>`; });
  flush(); return html;
}
function filesOf(sid) {
  const evs = EV[sid]; if (!evs) return [];
  if (U.fc && U.fc.sid === sid && U.fc.n === evs.length) return U.fc.files;
  const res = {}; for (const e of evs) if (e.k === 'toolres') res[e.id] = e.ok !== false;
  const map = new Map();
  for (const e of evs) {
    if (e.k !== 'tool' || !/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(e.name) || res[e.id] === false) continue;
    const i = e.input || {}, p = i.file_path || i.notebook_path; if (!p) continue;
    let f = map.get(p.toLowerCase()); if (!f) map.set(p.toLowerCase(), (f = { path: p, edits: [], add: 0, del: 0 }));
    const push = (kind, o, n, idx) => {
      const key = e.id + ':' + idx; let d = U.stat.get(key);
      if (!d) { if (kind === 'edit') { const rows = diffLines(o, n); d = { add: rows.filter((r) => r[0] === 'a').length, del: rows.filter((r) => r[0] === 'd').length }; } else d = { add: n ? n.split('\n').length : 0, del: 0 }; U.stat.set(key, d); }
      f.add += d.add; f.del += d.del; f.edits.push({ id: e.id, idx, kind, old: o, new: n, t: e.t, key });
    };
    if (e.name === 'Edit') push('edit', String(i.old_string || ''), String(i.new_string || ''), 0);
    else if (e.name === 'MultiEdit') (i.edits || []).forEach((x, k) => push('edit', String(x.old_string || ''), String(x.new_string || ''), k));
    else if (e.name === 'Write') push('write', '', String(i.content || ''), 0);
    else push('cell', '', String(i.new_source || ''), 0);
  }
  const files = [...map.values()];
  U.fc = { sid, n: evs.length, files }; return files;
}
function relPath(p, s) { const pr = projOf(s); const root = ((s && s.cwd) || (pr && pr.path) || '').replace(/[\\/]+$/, ''); return root && p.toLowerCase().startsWith(root.toLowerCase() + p[root.length]) ? p.slice(root.length + 1) : p; }
function filesRender() {
  const pane = $('rightPane'), s = sess(cur), files = s ? filesOf(cur) : [];
  const key = cur + ':' + (EV[cur] ? EV[cur].length : 0) + ':' + U.reverted.size + ':' + [...U.fopen].join('|') + ':' + docked();
  if (key === U.fkey) return; U.fkey = key;
  const add = files.reduce((n, f) => n + f.add, 0), del = files.reduce((n, f) => n + f.del, 0);
  const top = pane.querySelector('.rp-body') ? pane.querySelector('.rp-body').scrollTop : 0;
  pane.innerHTML = `<div class="rp-head">${ic('diff', 15)}<b>Files changed</b><span class="rp-sum">${files.length ? `${files.length} file${files.length > 1 ? 's' : ''} · +${add} −${del}` : ''}</span><span class="sp"></span><button class="icon sm rp-dock${docked() ? ' on' : ''}" title="${docked() ? 'Let it float over the chat' : 'Keep open beside the chat'}">${ic('pin', 14)}</button><button class="icon sm rp-x" title="Close (Esc)">${ic('x', 14)}</button></div><div class="rp-body">${files.length ? files.map((f, n) => {
    const open = U.fopen.has(f.path);
    return `<div class="fc${open ? ' open' : ''}" data-n="${n}"><div class="fc-h" title="${esc(f.path)}"><span class="chev">${ic('chevRight', 12)}</span><span class="fn"><bdi>${esc(relPath(f.path, s))}</bdi></span><span class="fs"><span class="a">+${f.add}</span><span class="d">−${f.del}</span></span></div>${open ? `<div class="fc-b"><div class="fc-acts">${REMOTE ? '' : '<button class="btn ghost" data-f="open">Open</button><button class="btn ghost" data-f="reveal">Show in folder</button>'}<button class="btn ghost" data-f="copy">Copy path</button></div>${f.edits.map((ed, k) => `<div class="fc-e"><div class="fc-eh"><span>${ed.kind === 'write' ? 'Wrote the whole file' : ed.kind === 'cell' ? 'Notebook cell' : 'Edit ' + (k + 1)}${ed.t ? ' · ' + new Date(ed.t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''}</span>${ed.kind === 'edit' ? (U.reverted.has(ed.key) ? '<span class="fc-u">undone</span>' : `<button class="btn ghost" data-f="undo" data-k="${k}" title="Put the old text back in the file. Works while the new text is still in the file unchanged.">Undo this edit</button>`) : ''}</div><div class="dv">${ed.kind === 'edit' ? diffHtml(diffLines(ed.old, ed.new)) : diffHtml(ed.new.split('\n').slice(0, 400).map((l) => ['a', l])) + (ed.new.split('\n').length > 400 ? `<div class="g">⋯ ${ed.new.split('\n').length - 400} more lines</div>` : '')}</div></div>`).join('')}</div>` : ''}</div>`;
  }).join('') : '<div class="rp-empty">This chat has not changed any files yet.<br>Every edit and new file Claude makes here is listed with its diff.</div>'}</div>`;
  pane.querySelector('.rp-body').scrollTop = top;
}
$('rightPane').addEventListener('click', async (e) => {
  const t = e.target;
  if (t.closest('.rp-x')) return rightClose();
  if (t.closest('.rp-back')) return rightOpen('files');
  const dz = t.closest('[data-z]'); if (dz) return docView.zoom(+dz.dataset.z);
  const da = t.closest('[data-d]'); if (da && U.doc) return docAct(da.dataset.d, U.doc.abs, U.doc.sid);
  if (t.closest('.rp-dock')) { LS.setItem('paneDock', docked() ? '0' : '1'); applyLook(); return U.right === 'doc' ? t.closest('.rp-dock').classList.toggle('on', docked()) : filesRender(); }
  const card = t.closest('.fc'); if (!card) return;
  const f = filesOf(cur)[+card.dataset.n]; if (!f) return;
  const b = t.closest('[data-f]');
  if (!b) { if (t.closest('.fc-h')) { if (U.fopen.has(f.path)) U.fopen.delete(f.path); else U.fopen.add(f.path); filesRender(); } return; }
  if (b.dataset.f === 'open') hub.openPath(f.path);
  else if (b.dataset.f === 'reveal') hub.filesReveal(f.path);
  else if (b.dataset.f === 'copy') navigator.clipboard.writeText(f.path).then(() => toast('Path copied.'));
  else if (b.dataset.f === 'undo') {
    const ed = f.edits[+b.dataset.k]; b.disabled = true;
    const r = await hub.filesRevert(cur, ed.id, ed.idx);
    if (!r || r.error) { b.disabled = false; return toast('Could not undo that edit\n' + ((r && r.error) || '')); }
    U.reverted.add(ed.key); filesRender();
    notify({ title: 'Edit undone', body: base(f.path) + ': the old text is back. A copy of the file as it was is in the hub’s undo folder.', kind: 'info', keep: false, ms: 5000 });
  }
});

// ---------- command palette (Ctrl K): chats, messages, actions ----------
function palActions() {
  const s = view === 'session' ? sess(cur) : null, A = [];
  const add = (n, run, i, k, kw) => A.push({ n, run, i: i || 'chevRight', k: k || '', kw: kw || '' });
  if (s) {
    if (s.status === 'running') add('Stop this chat', () => hub.sessionStop(s.id), 'stop');
    else if (s.started) add('Continue this chat', () => hub.sessionSend(s.id, 'continue', composerOpts(), 'now').then(refreshState), 'play');
    add('Files this chat changed', () => rightOpen('files'), 'diff', '', 'diff edits');
    add('Export this chat as Markdown', () => exportChat(s.id, false), 'download', '', 'save md');
    add('Rename this chat', () => renameHere(s.id), 'edit');
    add(s.pinned ? 'Unpin this chat' : 'Pin this chat to the top', () => togglePin(s.id), 'pin');
    if (s.started && s.kind !== 'subagent') add('Fork this chat', () => forkTo(s.id, 'same'), 'branch', '', 'branch copy');
    add('Copy the last reply', () => copyLast(s.id), 'copy');
  }
  add('New chat', () => goHome(), 'compose', 'Ctrl N');
  add('Home', () => goHome(), 'home', '', 'needs you dashboard');
  add('Review media', () => $('btnReview').click(), 'film', '', 'videos images');
  add('Scheduled tasks', () => $('btnSched').click(), 'clock');
  add('Running now', () => $('btnRunning').click(), 'cpu', '', 'tasks processes');
  add('Fleet', () => $('btnFleet').click(), 'grid', '', 'accounts overview');
  add('Computers', () => $('btnComputers').click(), 'monitor', '', 'remote');
  add('Settings', () => setView('settings'), 'gear', 'Ctrl ,');
  add('Unreal panel', () => $('btnSlots').click(), 'cpu', '', 'slot queue');
  add('Accounts and quota', () => $('acctToggle').click(), 'users', '', 'usage limits');
  add(B.classList.contains('side-off') ? 'Show the sidebar' : 'Hide the sidebar', () => sideToggle(), 'panel', 'Ctrl B');
  THEMES.forEach((t) => { if (t[0] !== themeId()) add('Theme: ' + t[1], () => applyTheme(t[0], true), 'sun', '', 'colour color appearance dark light'); });
  add('Zoom in', () => hub.settingsSet({ zoom: (st().zoom || 1) + 0.05 }), 'search', 'Ctrl +');
  add('Zoom out', () => hub.settingsSet({ zoom: (st().zoom || 1) - 0.05 }), 'search', 'Ctrl −');
  add('Reset zoom', () => hub.settingsSet({ zoom: 1 }), 'search', 'Ctrl 0');
  add(B.classList.contains('dense') ? 'Comfortable spacing' : 'Compact spacing', () => { LS.setItem('density', B.classList.contains('dense') ? 'comfortable' : 'compact'); applyLook(); }, 'sun', '', 'density');
  add(lsGet('showSteps', '0') === '1' ? 'Fold each turn’s steps into one line' : 'Show every step', () => setShowSteps(lsGet('showSteps', '0') !== '1'), 'list', '', 'tools fold');
  add(docked() ? 'Let side panels float over the chat' : 'Keep side panels beside the chat', () => { LS.setItem('paneDock', docked() ? '0' : '1'); applyLook(); }, 'pin', '', 'dock');
  if ($('input').value.trim()) add('Save what is in the box as a prompt', savePromptFromBox, 'bookmark');
  S.projects.forEach((p) => add('New chat in ' + p.name, () => goHome(p.id), 'folder', '', 'folder project'));
  (st().templates || []).forEach((t) => add('Template: ' + t.name, () => applyTemplate(t), 'template'));
  (st().prompts || []).forEach((p) => add('Prompt: ' + p.name, () => insertText(p.text), 'bookmark'));
  ((U.pal && U.pal.sched) || []).forEach((t) => add('Run now: ' + (t.name || t.prompt || 'scheduled task').slice(0, 60), async () => { const r = await hub.schedRunNow(t.id); if (!r || r.error) return toast('Could not start it\n' + ((r && r.error) || '')); await refreshState(); if (r.sid) openSession(r.sid); }, 'clock', '', 'scheduled'));
  return A;
}
function setShowSteps(on) { LS.setItem('showSteps', on ? '1' : '0'); document.querySelectorAll('#transcript .acts').forEach((a) => { a.classList.remove('open'); actsSync(a); }); }
function insertText(text) { const i = $('input'); const v = i.value; setComposer(curKey(), v ? v + (v.endsWith('\n') ? '' : '\n') + text : text); if (view !== 'session') setView('session'); i.focus(); }
function paletteOpen(pre) {
  const p = $('palette');
  p.innerHTML = `<div class="pal"><div class="pal-in">${ic('search', 16)}<input id="palIn" placeholder="Search chats, messages and actions" spellcheck="false"></div><div class="pal-list" id="palList"></div><div class="pal-foot"><span>↑ ↓ to move</span><span>Enter to open</span><span>&gt; for actions only</span><span>Esc to close</span></div></div>`;
  p.hidden = false; const P0 = (U.pal = { items: [], on: 0, msgs: [], mq: '', sched: [], tok: 0, timer: 0 });
  const inp = $('palIn'); inp.value = pre || ''; inp.focus();
  inp.oninput = () => { P0.on = 0; palUpdate(); };
  inp.onkeydown = (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); const n = P0.items.length; if (n) { P0.on = (P0.on + (e.key === 'ArrowDown' ? 1 : n - 1)) % n; palMark(true); } }
    else if (e.key === 'Enter') { e.preventDefault(); palRun(P0.on); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); palClose(); }
  };
  $('palList').onmousemove = (e) => { const b = e.target.closest('.pal-i'); if (b && +b.dataset.n !== P0.on) { P0.on = +b.dataset.n; palMark(false); } };
  $('palList').onclick = (e) => { const b = e.target.closest('.pal-i'); if (b) palRun(+b.dataset.n); };
  hub.schedList().then((l) => { if (U.pal === P0) { P0.sched = (l && l.tasks) || []; palUpdate(); } }).catch(() => {});
  palUpdate();
}
function palClose() { $('palette').hidden = true; $('palette').innerHTML = ''; if (U.pal) clearTimeout(U.pal.timer); U.pal = null; }
$('palette').addEventListener('pointerdown', (e) => { if (e.target === $('palette')) palClose(); });
function palMark(scroll) { const P0 = U.pal; if (!P0) return; $('palList').querySelectorAll('.pal-i').forEach((b) => { const on = +b.dataset.n === P0.on; b.classList.toggle('on', on); if (on && scroll) b.scrollIntoView({ block: 'nearest' }); }); }
function palRun(n) { const it = U.pal && U.pal.items[n]; if (!it) return; palClose(); try { const r = it.run(); if (r && r.catch) r.catch((e) => toast(String(e.message || e))); } catch (e) { toast(String(e.message || e)); } }
const hl = (text, words) => { let h = esc(text); words.forEach((w) => { if (w.length < 2) return; h = h.replace(new RegExp(esc(w).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), (m) => `\u0001${m}\u0002`); }); return h.replace(/\u0001/g, '<mark>').replace(/\u0002/g, '</mark>'); };
function palUpdate() {
  const P0 = U.pal; if (!P0) return;
  let q = $('palIn').value.trim(); const only = q.startsWith('>'); if (only) q = q.slice(1).trim();
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const hit = (t) => words.every((w) => t.toLowerCase().includes(w));
  let acts = palActions().filter((a) => !words.length || hit(a.n + ' ' + a.kw));
  if (!words.length && !only) acts = acts.slice(0, 12);
  const chats = only ? [] : S.sessions.filter((s) => s.kind !== 'subagent' && !DEL.has(s.id) && (!words.length || hit((s.title || '') + ' ' + ((projOf(s) || {}).name || '')))).sort((a, b) => (needsYou(b) - needsYou(a)) || ((a.kind === 'delegate') - (b.kind === 'delegate')) || byRecent(a, b)).slice(0, words.length ? 10 : 6);
  // messages: asked from the main process once the typing pauses
  if (!only && q.length >= 3 && q !== P0.mq) {
    clearTimeout(P0.timer); const tok = ++P0.tok;
    P0.timer = setTimeout(() => hub.searchMessages(q).then((r) => { if (U.pal !== P0 || tok !== P0.tok) return; P0.msgs = Array.isArray(r) ? r : []; P0.mq = q; palUpdate(); }).catch(() => {}), 220);
  }
  const msgs = !only && q.length >= 3 && P0.mq === q ? P0.msgs.filter((m) => sess(m.sid)) : [];
  const items = []; let html = '';
  const sec = (title, list, row) => { if (!list.length) return; html += `<div class="pal-h">${title}</div>`; list.forEach((x) => { const n = items.length; items.push(row(x)); html += `<button class="pal-i" data-n="${n}">${items[n].h}</button>`; }); };
  const chatRow = (s) => ({ run: () => openSession(s.id), h: `<span class="pi"><span class="st ${needsYou(s) ? 'asking' : s.status}"><i></i></span></span><span class="pn">${hl(s.title || 'Untitled', words)}</span><span class="ps">${esc((projOf(s) || {}).name || '')}${needsYou(s) ? ' · needs you' : s.status === 'running' ? ' · working' : ''}</span><span class="pk">${ago(s.updatedAt || Date.now())}</span>` });
  const actRow = (a) => ({ run: a.run, h: `<span class="pi">${ic(a.i, 15)}</span><span class="pn">${hl(a.n, words)}</span><span class="ps"></span><span class="pk">${esc(a.k)}</span>` });
  const nth = {};
  const msgRow = (m) => { const k = (nth[m.sid] = (nth[m.sid] || 0) + 1) - 1; const s = sess(m.sid); return { run: () => openSession(m.sid).then(() => setTimeout(() => findInTranscript(q, k), 80)), h: `<span class="pi">${ic(m.k === 'user' ? 'user' : 'chat', 15)}</span><span class="pn">${esc(s.title || 'Untitled')}</span><span class="ps">${hl(m.snip, [q])}</span><span class="pk">${m.t ? ago(m.t) : ''}</span>` }; };
  if (words.length) { sec('Chats', chats, chatRow); sec('Actions', acts, actRow); sec('In messages', msgs, msgRow); }
  else { sec(only ? 'Actions' : 'Recent chats', chats, chatRow); sec('Actions', acts, actRow); }
  if (!items.length) html = `<div class="pal-none">${!only && q.length >= 3 && P0.mq !== q ? 'Searching messages…' : 'Nothing matches.'}</div>`;
  else if (!only && q.length >= 3 && P0.mq !== q) html += '<div class="pal-none">Searching messages…</div>';
  P0.items = items; if (P0.on >= items.length) P0.on = 0;
  $('palList').innerHTML = html; palMark(false);
}
function findInTranscript(q, k) {
  const ql = q.toLowerCase(); const ms = [...$('transcript').querySelectorAll('.msg')].filter((x) => x.textContent.toLowerCase().includes(ql));
  const m = ms[k] || ms[0]; if (!m) return;
  m.scrollIntoView({ block: 'center' }); m.classList.add('hit'); setTimeout(() => m.classList.remove('hit'), 2400);
}

// ---------- saved prompts and chat templates ----------
async function savePromptFromBox() {
  const text = $('input').value.trim(); if (!text) return toast('Write the prompt in the box first.');
  const name = await askText('Name for this prompt', text.split('\n')[0].slice(0, 40)); if (!name) return;
  await hub.settingsSet({ prompts: (st().prompts || []).filter((p) => p.name !== name).concat([{ name, text }]) });
  toast(`Saved. Type /${name.replace(/\s+/g, '-').toLowerCase()} in any chat to use it.`);
}
function applyTemplate(t) {
  if (!t) return;
  goHome(t.projectId && S.projects.some((p) => p.id === t.projectId) ? t.projectId : null);
  if (t.model) $('selModel').value = t.model; if (t.permission) $('selPerm').value = t.permission; setEffort(t.effort); drawEffort();
  setComposer('new', t.text || ''); syncControls(); $('input').focus();
}
async function templateFromChat(sid) {
  const s = sess(sid); if (!s) return;
  const evs = EV[sid] || (await hub.events(sid)) || []; const first = evs.find((e) => e.k === 'user' && !e.parent);
  if (!first) return toast('That chat has no first message yet.');
  const name = await askText('Name for this template', (s.title || 'Template').slice(0, 40)); if (!name) return;
  await hub.settingsSet({ templates: (st().templates || []).filter((t) => t.name !== name).concat([{ name, text: first.text, projectId: s.projectId || null, model: s.modelMode || 'auto', permission: s.permission || 'auto', effort: s.effort || 'medium' }]) });
  toast('Template saved. It is on Home and in Ctrl K.');
}

// ---------- settings: one page for everything that was scattered ----------
const PERMS = [['auto', 'Auto'], ['acceptEdits', 'Accept edits'], ['plan', 'Plan only'], ['bypassPermissions', 'Bypass all'], ['manual', 'Ask (denies)']];
const MODELS = [['auto', 'Auto model'], ['fable', 'Fable 5.2'], ['opus', 'Opus 5.5'], ['sonnet', 'Sonnet 5.5'], ['haiku', 'Haiku 5.5'], ['ext:gemini', 'Gemini'], ['ext:codex', 'GPT (Codex)'],  ['ext:cursor', 'Cursor']];
function settingsRender() {
  const v = $('view-settings'), s = st();
  const row = (n, d, ctl) => `<div class="set-row"><div class="sb"><div class="sn">${n}</div>${d ? `<div class="sd">${d}</div>` : ''}</div>${ctl}</div>`;
  const chk = (key, on, w) => `<input type="checkbox" data-set="${key}" data-w="${w || 'hub'}"${on ? ' checked' : ''}>`;
  const sel = (key, val, opts, w) => `<select data-set="${key}" data-w="${w || 'hub'}">${opts.map(([x, l]) => `<option value="${esc(x)}"${String(x) === String(val) ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
  const prompts = s.prompts || [], tpls = s.templates || [];
  const folders = [['', 'No folder']].concat((({ sec, used, rest }) => [...sec, ...used, ...rest])(folderGroups()).map((p) => [p.id, p.name]));
  v.innerHTML = `<div class="stg">
    <h3>Appearance</h3><div class="set-card">
      <div class="thm" role="radiogroup" aria-label="Colour theme">${THEMES.map((t) => `<button data-thm="${t[0]}" role="radio" aria-checked="${t[0] === themeId()}" class="${t[0] === themeId() ? 'on' : ''}"><span class="sw" style="background:${t[4]}"><i class="sb" style="background:${t[3]}"></i><i class="ln" style="background:${t[5]}"></i><i class="ln2" style="background:${t[5]}"></i><i class="ac" style="background:${t[6]}"></i></span><span class="nm">${t[1]}<small>${t[2]}</small></span></button>`).join('')}</div>
      ${row('Spacing', 'Compact fits more on screen; comfortable gives text more room.', sel('density', lsGet('density', 'compact'), [['compact', 'Compact'], ['comfortable', 'Comfortable']], 'ls'))}
      ${row('Zoom', 'Also Ctrl + and Ctrl − anywhere; Ctrl 0 resets.', `<span class="set-zoom"><button class="btn" data-z="-1">−</button><b id="setZoom">${Math.round((s.zoom || 1) * 100)}%</b><button class="btn" data-z="1">+</button><button class="btn ghost" data-z="0">Reset</button></span>`)}
      ${row('Show every step', 'Off: the commands and file reads of a turn fold into one “N steps” line you can open.', chk('showSteps', lsGet('showSteps', '0') === '1', 'ls'))}
      ${row('Keep side panels beside the chat', 'Off: Unreal and Files changed float over the chat and close when you click elsewhere.', chk('paneDock', docked(), 'ls'))}
    </div>
    <h3>Window and background</h3><div class="set-card">
      ${row('Start Claude Hub with Windows', 'Opens in the background at sign-in, without taking focus.', chk('openAtLogin', s.openAtLogin !== false))}
      ${row('Tray icon', 'An icon next to the clock; its tooltip says how many chats need you.', chk('tray', s.tray !== false))}
      ${row('Keep running when the window is closed', 'Closing hides the window; chats keep working. Open it again from the tray icon. Needs the tray icon.', chk('closeToTray', !!s.closeToTray))}
      ${row('Shortcut to show the window from anywhere', 'Works while another app is in front.', sel('hotkey', s.hotkey || '', [['', 'Off'], ['Control+Alt+H', 'Ctrl Alt H'], ['Control+Alt+Space', 'Ctrl Alt Space'], ['Control+Shift+H', 'Ctrl Shift H']]))}
      ${row('Windows alerts', 'A Windows notification when a chat finishes, fails or needs you while the hub is in the background.', chk('osNotify', !!s.osNotify))}
    </div>
    <h3>Chats</h3><div class="set-card">
      ${row('Default permissions for new chats', '', sel('defaultPermission', s.defaultPermission || 'auto', PERMS))}
      ${row('Continue stopped chats by themselves', 'A chat that was cut off (limit reached, crash, restart) is sent “continue” when its account has room again.', chk('autoContinue', s.autoContinue !== false))}
      ${row('Manager', 'A chat that watches the others, answers their routine questions and keeps a log of its decisions.', `<span class="set-zoom">${sel('accountId', 'auto', [['auto', 'Any account']].concat(S.accounts.map((a) => [a.id, a.label])), 'mgr')}${chk('on', false, 'mgr')}</span>`)}
      ${row('Unreal autopilot', 'Starts the next chat in the Unreal queue when the editor is free.', chk('unrealAutopilot', s.unrealAutopilot !== false))}
      ${row('Chats working at the same time', 'More than this wait for a free place. What you write yourself always starts. Automatic: one per 10 GB of RAM.', sel('maxChats', s.maxChats == null ? '' : s.maxChats, [['', 'Automatic'], [2, '2'], [3, '3'], [4, '4'], [5, '5'], [6, '6'], [8, '8'], [10, '10'], [12, '12'], [0, 'No limit']]))}
      ${row('Start tool servers only when used', 'Blender, Houdini, desktop and other tool servers start when a chat first calls them. Saves a lot of memory per chat.', chk('lazyTools', s.lazyTools !== false))}
      ${row('Warn when free RAM is under', 'Chats that start by themselves and heavy jobs also wait below this.', sel('ramFloorGb', s.ramFloorGb || 10, [[4, '4 GB'], [6, '6 GB'], [8, '8 GB'], [10, '10 GB'], [12, '12 GB'], [16, '16 GB']]))}
      ${row('Warn when graphics memory is over', '', sel('vramWarnPct', s.vramWarnPct || 93, [[85, '85%'], [90, '90%'], [93, '93%'], [95, '95%'], [97, '97%']]))}
      ${row('Chats per account in a split', 'How many workers one account runs at the same time.', sel('maxPerAccount', s.maxPerAccount || 3, [[1, '1'], [2, '2'], [3, '3'], [4, '4'], [5, '5'], [6, '6']]))}
    </div>
    ${REMOTE ? '' : `<h3>Voice companion</h3><div class="set-card">
      ${row('Always listening', 'Just talk: Claude works out whether you meant the companion. Short things like “yes” or “hello” need its name, so a phone call is left alone, and what the PC itself plays (videos, music) is recognised and ignored. It answers aloud, writes to your chats and can use your mouse and keyboard. While it is on, the text of what you say near the microphone goes to Claude; the sound stays on this PC. The mic button for dictation always comes first.<div class="set-st" id="setComp"></div>', chk('on', false, 'cmp'))}
      ${row('Name', '', '<input data-set="name" data-w="cmp" maxlength="24" style="width:140px">')}
      ${row('Voice', '', '<span class="set-zoom"><select data-set="voice" data-w="cmp" id="setCompVoice"></select><button class="btn" id="setCompTest">Hear it</button></span>')}
      ${row('Speaking speed', '', sel('speed', '1', [['0.9', 'Slow'], ['1', 'Natural'], ['1.1', 'Brisk'], ['1.25', 'Fast']], 'cmp'))}
      ${row('Model', 'Sonnet judges best what is meant for it. Haiku answers a little sooner but reacts to things you did not say to it.', sel('model', 'sonnet', [['haiku', 'Haiku'], ['sonnet', 'Sonnet'], ['opus', 'Opus']], 'cmp'))}
      ${row('Wait for other apps', 'Hears and says nothing while another program uses the microphone: ChatGPT, a call, a recorder.', chk('yields', true, 'cmp'))}
      ${row('Only my voice', 'Other people, videos and calls are ignored. <span id="setCompMe"></span>', `<span class="set-zoom">${chk('onlyMe', true, 'cmp')}<button class="btn ghost" id="setCompForget">Forget my voice</button></span>`)}
      ${row('Shortcut for microphone on and off', 'Works in every app, for example Ctrl+Alt+V. Clicking the orb does the same.', '<input data-set="hotkey" data-w="cmp" maxlength="40" style="width:140px">')}
      ${row('Last things heard', 'Kept in memory only, gone when the Hub restarts.<div class="set-st" id="setCompLog" style="white-space:pre-wrap"></div>', '')}
    </div>`}
    <h3>Local brain</h3><div class="set-card">
      ${row('Use a model on this PC', 'A small language model that runs here through Ollama (nothing is downloaded or sent anywhere). It only starts when something needs it and unloads a few minutes later, so the graphics card goes back to Unreal.<div class="set-st" id="setLoc">Checking…</div>', chk('on', false, 'loc'))}
      ${row('Oversee chats', 'Every 5 minutes it reads the end of each stopped chat and continues it with a concrete message when the work is clearly unfinished. At most twice per chat in 12 hours; it never touches chats you stopped.', chk('overseer', true, 'loc'))}
      ${row('Keep working when every account is full', 'When no Claude account has quota left, a turn runs on the local model instead of failing. Slower and less capable: best for small jobs, and the chat tells Claude what it did once an account is back.', chk('fallback', true, 'loc'))}
      ${row('Model for decisions and plans', '', '<select data-set="model" data-w="loc" id="setLocModel"></select>')}
      ${row('Model for working', 'Used when every account is full: Claude Code runs on it with its file and shell tools.', '<select data-set="workModel" data-w="loc" id="setLocWork"></select>')}
      ${row('Runs on', 'Automatic uses the graphics card when the model fits next to what is open, otherwise RAM.', sel('where', 'auto', [['auto', 'Automatic'], ['gpu', 'Graphics card'], ['cpu', 'RAM only']], 'loc'))}
      ${row('Try it', 'Asks the model one sample question and shows how long it took.', '<button class="btn" id="setLocTest">Test</button>')}
    </div>
    <h3>Other AIs</h3><div class="set-card">
      ${row('Use other AIs when Claude is short', 'In Auto model, a turn goes to Gemini (through the Antigravity app), GPT (through the Codex app) or Cursor when every Claude account is out of quota. The chat keeps its Claude session; the next Claude turn is told what the other AI did. You can also pick one yourself in the model box.', chk('auto', true, 'ext'))}
      ${row('Send simple tasks to them when Claude is low', 'When the best Claude account has less than 30% left and the task is a simple one, the first ready AI below takes it, to save Claude quota for the hard work.', chk('simple', true, 'ext'))}
      ${row('Order to try', '', sel('order', 'gemini,codex,cursor', [['gemini,codex,cursor', 'Gemini, GPT, Cursor'], ['codex,gemini,cursor', 'GPT, Gemini, Cursor'], ['cursor,gemini,codex', 'Cursor, Gemini, GPT'], ['gemini,cursor,codex', 'Gemini, Cursor, GPT']], 'ext'))}
      <div id="setExt" class="set-list"><div class="set-note">Checking…</div></div>
    </div>    <h3>Pictures (GPT, Gemini)</h3><div class="set-card">
      ${row('Let chats make pictures with GPT', 'Any chat can ask GPT for a picture or an edit of one, through the ChatGPT sign-in of your Codex app. Nothing is typed and no key is stored. In a chat just ask, or start with /image.<div class="set-st" id="setImg">Checking…</div>', chk('imageGen', s.imageGen !== false))}
      ${row('Where pictures are made', 'The Codex app is quicker. The ChatGPT website runs in a background tab of Wisp and can use the ChatGPT account of each Wisp profile; it leaves a chat in that account\'s history.', sel('imageRoute', s.imageRoute || 'auto', [['auto', 'GPT (Codex app), then Gemini (Antigravity), then the ChatGPT website'], ['codex', 'GPT through the Codex app only'], ['gemini', 'Gemini only (Antigravity)'], ['web', 'ChatGPT website only']]))}
      ${row('GPT model that runs the picture tool', 'The picture itself always comes from GPT image generation.', '<select data-set="imageModel" data-w="hub" id="setImgModel"></select>')}
      ${REMOTE ? '' : row('Pictures folder', 'Where pictures go when a chat names no other place.', '<button class="btn" id="setImgFolder">Open folder</button>')}
    </div>
    <h3>Saved prompts</h3><div class="set-card">
      ${prompts.length ? `<div class="set-list">${prompts.map((p, i) => `<div class="set-item"><span class="si-n">/${esc(p.name.replace(/\s+/g, '-').toLowerCase())}</span><span class="si-t">${esc(p.text.replace(/\s+/g, ' ').slice(0, 200))}</span><button class="icon sm" data-pdel="${i}" title="Delete this prompt">${ic('trash', 14)}</button></div>`).join('')}</div>` : '<div class="set-note">Text you use often. Type / in any chat to insert one, or find it with Ctrl K.</div>'}
      <div class="set-add"><input id="spName" placeholder="Name" maxlength="40"><textarea id="spText" placeholder="Prompt text"></textarea><button class="btn" id="spAdd">Add</button></div>
    </div>
    <h3>Chat templates</h3><div class="set-card">
      ${tpls.length ? `<div class="set-list">${tpls.map((t, i) => `<div class="set-item"><span class="si-n">${esc(t.name)}</span><span class="si-t">${esc([(S.projects.find((p) => p.id === t.projectId) || {}).name, t.model && t.model !== 'auto' ? t.model : '', (t.text || '').replace(/\s+/g, ' ').slice(0, 160)].filter(Boolean).join(' · '))}</span><button class="icon sm" data-tdel="${i}" title="Delete this template">${ic('trash', 14)}</button></div>`).join('')}</div>` : '<div class="set-note">A template starts a new chat with a folder, a model and a first message already filled in. They show on Home and in Ctrl K.</div>'}
      <div class="set-add"><input id="stName" placeholder="Name" maxlength="40"><textarea id="stText" placeholder="First message"></textarea></div>
      <div class="set-add tight">${sel('', '', folders, 'tf').replace('<select', '<select id="stFolder"')}${sel('', 'auto', MODELS, 'tf').replace('<select', '<select id="stModel"')}${sel('', s.defaultPermission || 'auto', PERMS, 'tf').replace('<select', '<select id="stPerm"')}<span class="sp"></span><button class="btn" id="stAdd">Add template</button></div>
    </div>
    <h3>More</h3><div class="set-card">
      ${row('Other computers', 'Use this hub from your other computers, or open theirs here.', '<button class="btn" id="setComputers">Open</button>')}
      ${row('Accounts and quota', 'Sign in, add or remove accounts and see what each has left.', '<button class="btn" id="setAccounts">Open</button>')}
      ${REMOTE ? '' : `<div id="setSource" hidden>${row('Updates from GitHub', '<span id="setSrcTxt"></span>', '<button class="btn" id="setSrcChat" hidden>Open the GitHub chat</button><button class="btn" id="setSrcNow">Check now</button><input type="checkbox" id="setSrcOn" title="Get and install new versions by itself">')}</div>`}
      ${REMOTE ? '' : row('Data folder', '<span id="setData"></span>', '<button class="btn" id="setOpenData">Open folder</button>')}
      ${REMOTE ? '' : row('Temporary files', '<span id="setTemp"></span>', '<button class="btn" id="setOpenTemp">Open folder</button>')}
    </div>
    <div class="set-note" id="setVer"></div>
  </div>`;
  hub.managerStatus().then((m) => { if (!m) return; const on = v.querySelector('[data-w="mgr"][data-set="on"]'), ac = v.querySelector('[data-w="mgr"][data-set="accountId"]'); if (on) on.checked = !!m.on; if (ac) ac.value = m.accountId || 'auto'; }).catch(() => {});
  locRefresh(v); extRefresh(v);
  hub.imageInfo().then((i) => {
    const e = document.getElementById('setImg'), m = document.getElementById('setImgModel'); if (!e || !i) return;
    m.innerHTML = (i.models || []).map((x) => `<option value="${esc(x.id)}"${x.id === i.model ? ' selected' : ''}>${esc(x.name)}</option>`).join('');
    const cx = !i.installed ? 'Codex app: not installed.' : !i.signedIn ? 'Codex app: not signed in to ChatGPT.' : i.limit ? 'Codex app: ' + i.limit.msg : 'Codex app: ready.';
    const w = i.web || {}, wp = (w.profiles || []).filter((x) => x.state !== 'unknown').map((x) => x.name + ' ' + (x.state === 'ok' ? 'works' : x.state === 'limit' ? 'is at its limit' + (x.until ? ' until ' + new Date(x.until).toLocaleDateString([], { month: 'short', day: 'numeric' }) : '') : 'is not signed in')).join(', ');
    const wb = !w.installed ? 'ChatGPT website: needs Wisp, which is not installed.' : 'ChatGPT website: ' + (wp ? 'Wisp profile ' + wp + '.' : 'tried when needed, through the ChatGPT sign-ins in Wisp.');
    const lastTxt = i.last ? (i.last.ok ? ' Last picture: ' + i.last.seconds + ' s' + (i.last.via ? ', ' + i.last.via : '') + '.' : ' Last try failed: ' + i.last.error) : '';
    const bad = i.route === 'codex' ? (!i.installed || !i.signedIn || !!i.limit) : i.route === 'web' ? !w.installed : ((!i.installed || !i.signedIn || !!i.limit) && !w.installed);
    e.textContent = (i.route === 'web' ? wb : i.route === 'codex' ? cx : cx + ' ' + wb) + lastTxt;
    e.classList.toggle('bad', !!bad || !!(i.last && !i.last.ok));
  }).catch(() => {});
  sourceRow(); compRefresh();
  hub.appInfo().then((i) => { if (!i) return; const d = document.getElementById('setData'); if (d) d.textContent = i.dataDir; U.dataDir = i.dataDir; const tm = document.getElementById('setTemp'); if (tm && i.temp) { U.tempDir = i.temp.dir; tm.textContent = i.temp.dir + (i.temp.own ? ` · ${i.temp.gb == null ? '' : i.temp.gb + ' GB of '}${i.temp.limit} GB${i.temp.gb == null ? ' at most' : ''}, the oldest go first` : ''); } const ve = document.getElementById('setVer'); if (ve) ve.textContent = 'Claude Hub ' + i.version + (i.hotkey ? ' · shortcut ' + i.hotkey.replace(/\+/g, ' ').replace('Control', 'Ctrl') + ' is active' : ''); }).catch(() => {});
}
function sourceRow() { // only for an installation made from the source on GitHub
  const box = document.getElementById('setSource'); if (!box || !hub.sourceStatus) return;
  const show = (s) => {
    if (!s || s.error || !document.getElementById('setSource')) return; $('setSource').hidden = false; $('setSrcOn').checked = s.on; $('setSrcNow').disabled = s.busy; $('setSrcChat').hidden = !(s.on && s.owner);
    $('setSrcTxt').textContent = s.busy ? 'Checking…' : [s.commit && 'Version ' + s.commit, s.text, s.checkedAt && 'Checked ' + new Date(s.checkedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })].filter(Boolean).join(' · ');
  };
  $('setSrcChat').onclick = async () => { const id = await hub.sourceChat(); if (typeof id === 'string') openSession(id); };
  $('setSrcOn').onchange = (e) => hub.sourceSet(e.target.checked).then(show);
  $('setSrcNow').onclick = () => { $('setSrcNow').disabled = true; $('setSrcTxt').textContent = 'Checking…'; hub.sourceCheck().then(show); };
  hub.sourceStatus().then(show).catch(() => {});
}
function extRefresh(v) {
  v = v || $('view-settings'); if (!hub.extStatus) return;
  hub.extStatus().then((m) => {
    if (!m || m.error) return;
    const set = (k, val) => { const el = v.querySelector(`[data-w="ext"][data-set="${k}"]`); if (el) { if (el.type === 'checkbox') el.checked = !!val; else el.value = val; } };
    set('auto', m.auto); set('simple', m.simple); set('order', (m.order || []).join(','));
    const k = document.getElementById('setGemKey'); if (k) k.placeholder = m.hasGeminiKey ? 'Key saved (paste to replace)' : 'Paste key';
    const kx = document.getElementById('setXaiKey'); if (kx) kx.placeholder = m.hasXaiKey ? 'Key saved (paste to replace)' : 'Paste key';
    const box = document.getElementById('setExt'); if (!box) return;
    box.innerHTML = m.providers.map((p) => {
      const st = !p.installed ? 'Not installed on this PC.' : !p.signedIn ? 'Not signed in. ' + p.help : p.cooldown ? 'Out of quota until ' + new Date(p.cooldown.until).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) + '.' : 'Ready.';
      const opts = (p.models || []).map((x) => `<option value="${esc(x.id)}"${x.id === p.model ? ' selected' : ''}>${esc(x.name)}</option>`).join('');
      return `<div class="set-item"><span class="si-n"><span class="dotc" style="background:${esc(p.color)}"></span> ${esc(p.name)}</span><span class="si-t${p.installed && p.signedIn && !p.cooldown ? '' : ' bad'}" data-extst="${p.id}">${esc(st)}</span>${opts ? `<select data-extmodel="${p.id}">${opts}</select>` : ''}<button class="btn" data-exttest="${p.id}"${p.installed ? '' : ' disabled'}>Test</button></div>`;
    }).join('');
  }).catch(() => {});
}function locRefresh(v) {
  v = v || $('view-settings'); if (!hub.localStatus) return;
  hub.localStatus().then((m) => {
    if (!m) return;
    const set = (k, val) => { const el = v.querySelector(`[data-w="loc"][data-set="${k}"]`); if (el) { if (el.type === 'checkbox') el.checked = !!val; else el.value = val; } };
    const fill = (id, cur, auto) => { const el = document.getElementById(id); if (!el) return; el.innerHTML = `<option value="auto">${esc(auto)}</option>` + (m.models || []).map((x) => `<option value="${esc(x.name)}">${esc(x.name)} (${x.gb} GB)</option>`).join(''); el.value = cur || 'auto'; };
    fill('setLocModel', m.cfgModel, 'Automatic' + (m.model ? ' (' + m.model + ')' : '')); fill('setLocWork', m.cfgWorkModel, 'Automatic' + (m.workModel ? ' (' + m.workModel + ')' : ''));
    set('on', m.on); set('overseer', m.overseer); set('fallback', m.fallback); set('where', m.where || 'auto');
    const e = document.getElementById('setLoc'); if (!e) return;
    const lastOk = m.last ? ` Last call: ${m.last.model} on ${m.last.gpu ? 'the graphics card' : 'RAM'}, ${(m.last.ms / 1000).toFixed(1)} s${m.last.tps ? ', ' + m.last.tps + ' tokens/s' : ''}.` : '';
    const lg = (m.log || []).slice(-3).reverse().map((l) => `${new Date(l.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} ${l.what}${l.chat ? ': ' + l.chat : ''}${l.action ? ' → ' + l.action : ''}`).join(' · ');
    e.classList.toggle('bad', !m.reachable && !!m.on);
    e.textContent = !m.installed && !m.reachable ? 'Ollama is not installed on this PC.' : !m.reachable ? 'Ollama is not running (it starts by itself when the brain is on and needed).' : !m.models.length ? 'Ollama has no model installed.' : `Ready: ${m.model}.${m.freeVramMb != null ? ` Graphics memory free: ${(m.freeVramMb / 1024).toFixed(1)} GB.` : ''}${lastOk}${lg ? ' Recent: ' + lg : ''}`;
  }).catch(() => {});
}
$('view-settings').addEventListener('change', (e) => {
  const t = e.target, key = t.dataset.set, w = t.dataset.w;
  if (t.dataset.extmodel) { hub.extSet({ models: { [t.dataset.extmodel]: t.value } }); return; }
  if (!key) return;
  let val = t.type === 'checkbox' ? t.checked : t.value;
  if (w === 'ls') {
    if (key === 'density') LS.setItem('density', val); else if (key === 'paneDock') LS.setItem('paneDock', val ? '1' : '0'); else if (key === 'showSteps') return setShowSteps(val);
    applyLook();
  } else if (w === 'mgr') hub.managerSet({ [key]: val });
  else if (w === 'loc') hub.localSet({ [key]: val }).then(() => setTimeout(() => locRefresh(), 400));
  else if (w === 'cmp') hub.companionSet({ [key]: key === 'speed' ? +val : val }).then(() => setTimeout(compRefresh, 400));
  else if (w === 'ext') hub.extSet(key === 'order' ? { order: String(val).split(',') } : { [key]: val }).then(() => extRefresh());
  else if (w === 'hub') { if (key === 'maxPerAccount' || key === 'ramFloorGb' || key === 'vramWarnPct') val = +val; if (key === 'maxChats') val = val === '' ? null : +val; hub.settingsSet({ [key]: val }).then(() => { if (key === 'hotkey' || key === 'tray') setTimeout(settingsRender, 300); }); }
});
$('view-settings').addEventListener('click', async (e) => {
  const t = e.target, s = st();
  if (t.id === 'setCompTest') return void hub.companionTest(); if (t.id === 'setCompForget') return void hub.companionForget().then(() => setTimeout(compRefresh, 500));
  const th = t.closest('[data-thm]'); if (th) { applyTheme(th.dataset.thm, true); $('view-settings').querySelectorAll('[data-thm]').forEach((b) => { const on = b === th; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); }); return; }
  const z = t.closest('[data-z]'); if (z) return hub.settingsSet({ zoom: +z.dataset.z ? (s.zoom || 1) + 0.05 * +z.dataset.z : 1 });
  const pd = t.closest('[data-pdel]'); if (pd) { await hub.settingsSet({ prompts: (s.prompts || []).filter((_, i) => i !== +pd.dataset.pdel) }); await refreshState(); return settingsRender(); }
  const td = t.closest('[data-tdel]'); if (td) { await hub.settingsSet({ templates: (s.templates || []).filter((_, i) => i !== +td.dataset.tdel) }); await refreshState(); return settingsRender(); }
  if (t.id === 'spAdd') {
    const name = $('spName').value.trim(), text = $('spText').value.trim(); if (!name || !text) return toast('Give the prompt a name and a text.');
    await hub.settingsSet({ prompts: (s.prompts || []).filter((p) => p.name !== name).concat([{ name, text }]) }); await refreshState(); return settingsRender();
  }
  if (t.id === 'stAdd') {
    const name = $('stName').value.trim(), text = $('stText').value.trim(); if (!name) return toast('Give the template a name.');
    await hub.settingsSet({ templates: (s.templates || []).filter((x) => x.name !== name).concat([{ name, text, projectId: $('stFolder').value || null, model: $('stModel').value, permission: $('stPerm').value, effort: 'medium' }]) }); await refreshState(); return settingsRender();
  }
  if (t.id === 'setComputers') return $('btnComputers').click();
  if (t.id === 'setAccounts') return setTimeout(() => $('acctToggle').click(), 0);
  if (t.id === 'setLocTest') { const e = document.getElementById('setLoc'); if (e) { e.classList.remove('bad'); e.textContent = 'Asking the model… (the first call loads it, which can take a minute)'; } const r = await hub.localTest(); if (e) { e.classList.toggle('bad', !r.ok); e.textContent = r.ok ? `It answered in ${(r.ms / 1000).toFixed(1)} s with ${r.model}: ${r.decided} (${r.why}).` : 'It did not work: ' + r.error; } return; }
  if (t.id === 'setOpenTemp' && U.tempDir) return hub.openPath(U.tempDir);
  if (t.id === 'setOpenData' && U.dataDir) return hub.openPath(U.dataDir);
  if (t.id === 'setImgFolder') return hub.imageFolder();
  const xt = t.closest('[data-exttest]'); if (xt) { const id = xt.dataset.exttest, e = document.querySelector(`[data-extst="${id}"]`); if (e) { e.classList.remove('bad'); e.textContent = 'Asking it to reply…'; } xt.disabled = true; const r = await hub.extTest(id); xt.disabled = false; if (e) { e.classList.toggle('bad', !r.ok); e.textContent = r.ok ? `It answered in ${(r.ms / 1000).toFixed(1)} s: ${r.text}` : 'It did not work: ' + r.error; } return; }
});

// ---------- composer helpers: "/" for saved prompts, skills and commands, "@" for files in the chat's folder ----------
const CM = { open: false, items: [], on: 0, tok: 0, timer: 0 };
function cmplBox() {
  let b = $('cmpl');
  if (!b) { b = el('<div id="cmpl" hidden></div>'); $('composer').appendChild(b); b.addEventListener('mousedown', (e) => { e.preventDefault(); const i = e.target.closest('.cmpl-i'); if (i) cmplPick(+i.dataset.n); }); }
  return b;
}
function cmplClose() { clearTimeout(CM.timer); CM.tok++; if (!CM.open) return; CM.open = false; CM.items = []; cmplBox().hidden = true; }
function cmplShow(head, items) {
  if (!items.length) return cmplClose();
  CM.open = true; CM.items = items; CM.on = Math.min(CM.on, items.length - 1);
  const b = cmplBox(); b.hidden = false;
  b.innerHTML = `<div class="cmpl-h">${head}</div>` + items.map((it, n) => `<button class="cmpl-i${n === CM.on ? ' on' : ''}" data-n="${n}"><span class="cn">${esc(it.n)}</span><span class="cd">${esc(it.d || '')}</span>${it.k ? `<span class="ck">${esc(it.k)}</span>` : ''}</button>`).join('');
  const on = b.querySelector('.cmpl-i.on'); if (on) on.scrollIntoView({ block: 'nearest' });
}
function cmplPick(n) { const it = CM.items[n]; if (!it) return; cmplClose(); it.run(); autosize(); syncSendBtn(); setDraft(curKey(), $('input').value); $('input').focus(); }
const slug = (n) => String(n).trim().replace(/\s+/g, '-').toLowerCase();
const folderId = () => { const s = sess(cur); if (s) return s.projectId || null; const v = homeFolder || $('selFolder').value; return v && v !== '__add' ? v : null; };
function cmplCheck() {
  const inp = $('input'), pos = inp.selectionStart, before = inp.value.slice(0, pos); let m;
  if (inp.selectionEnd !== pos) return cmplClose();
  if ((m = /^\/([\w:.-]*)$/.exec(before))) return cmplSlash(m[1].toLowerCase());
  if ((m = /(^|\s)@([^\s@"]*)$/.exec(before))) return cmplFiles(m[2], pos - m[2].length - 1, pos);
  cmplClose();
}
// /plan: the local model turns a goal into steps and puts them in the message box (nothing is sent).
async function localPlan(goal) {
  const inp = $('input'); inp.value = '';
  goal = goal || await askText('What should the local model plan?'); if (!goal) return;
  toast('Planning with the local model… (the first call loads it)');
  const r = await hub.localPlan(goal);
  if (!r || r.error) return toast('The local model could not plan: ' + ((r && r.error) || 'no answer'));
  inp.value = `Goal: ${goal}\n\nPlan (made by the local model, ${r.model}; follow it step by step and adjust where it is wrong):\n` + (r.steps || []).map((x, i) => `${i + 1}. ${x.title}${x.needs_unreal ? ' [needs Unreal]' : ''}: ${x.detail}`).join('\n') + '\n\nStart with step 1.';
  inp.focus(); inp.dispatchEvent(new Event('input', { bubbles: true })); toast(`Plan ready (${(r.ms / 1000).toFixed(1)} s): edit it, then send.`);
}
function cmplSlash(w) {
  const inp = $('input'); const rest = () => inp.value.slice(inp.selectionStart);
  const mine = (st().prompts || []).map((p) => ({ n: '/' + slug(p.name), d: p.text.replace(/\s+/g, ' ').slice(0, 140), k: 'prompt', run: () => { inp.value = p.text + rest(); } }));
  const builtin = [{ n: '/delegate', d: 'Hand a task to a sub-chat under this one', k: 'hub', run: () => { inp.value = '/delegate ' + rest(); } },
    { n: '/image', d: 'Make a picture with GPT (your ChatGPT account)', k: 'hub', run: () => { inp.value = 'Make this picture with GPT (generate_image) and show it to me: ' + rest(); } },
    { n: '/plan', d: 'Plan a goal in steps with the local model (no quota used); the plan lands in the box for you to edit and send', k: 'hub', run: () => localPlan(rest().trim()) }];
  const key = (cur || 'new') + '|' + (folderId() || '');
  const c = U.promptCache[key];
  const list = (c && c.list) || [];
  const all = mine.concat(builtin, list.map((x) => ({ n: '/' + x.name, d: x.desc, k: x.kind, run: () => { inp.value = '/' + x.name + ' ' + rest(); } })));
  const hits = all.filter((x) => x.n.slice(1).toLowerCase().includes(w)).sort((a, b) => (b.n.slice(1).startsWith(w) - a.n.slice(1).startsWith(w))).slice(0, 30);
  cmplShow('Prompts, skills and commands', hits);
  if (!c || Date.now() - c.at > 60000) {
    U.promptCache[key] = { at: Date.now(), list };
    const tok = CM.tok; hub.promptsList({ sid: cur, projectId: folderId() }).then((l) => { U.promptCache[key] = { at: Date.now(), list: Array.isArray(l) ? l : [] }; if (tok === CM.tok && CM.open) cmplCheck(); }).catch(() => {});
  }
}
function cmplFiles(w, start, end) {
  clearTimeout(CM.timer); const tok = ++CM.tok; const inp = $('input');
  CM.timer = setTimeout(async () => {
    let r; try { r = await hub.filesList({ sid: cur, projectId: folderId(), q: w }); } catch { return; }
    if (tok !== CM.tok) return;
    if (!r || !r.root) return cmplShow('Files', [{ n: 'No folder', d: 'Pick a project folder for this chat to mention its files with @', run: () => {} }]);
    cmplShow('Files in ' + base(r.root), r.files.map((f) => ({ n: base(f), d: f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : '', run: () => { const ref = /\s/.test(f) ? `@"${f}" ` : `@${f} `; inp.value = inp.value.slice(0, start) + ref + inp.value.slice(end); inp.selectionStart = inp.selectionEnd = start + ref.length; } })));
  }, 110);
}
$('input').addEventListener('input', cmplCheck);
$('input').addEventListener('click', cmplCheck);
$('input').addEventListener('blur', () => setTimeout(cmplClose, 150));
$('input').addEventListener('keydown', (e) => {
  if (!CM.open) return;
  const stop = () => { e.preventDefault(); e.stopImmediatePropagation(); };
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { stop(); const n = CM.items.length; CM.on = (CM.on + (e.key === 'ArrowDown' ? 1 : n - 1)) % n; cmplBox().querySelectorAll('.cmpl-i').forEach((b, i) => { b.classList.toggle('on', i === CM.on); if (i === CM.on) b.scrollIntoView({ block: 'nearest' }); }); }
  else if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') { stop(); cmplPick(CM.on); }
  else if (e.key === 'Escape') { stop(); cmplClose(); }
}, true);

// ---------- voice companion: top bar button and its settings ----------
const COMP = { off: 'off', loading: 'starting', listening: 'listening', hearing: 'hearing you', thinking: 'thinking', speaking: 'speaking', muted: 'not listening', dictating: 'waiting while you dictate', waiting: 'waiting while another app has the microphone', error: 'needs attention' };
function compShow(m) {
  const b = $('btnComp'); if (!b || !m) return;
  b.hidden = REMOTE || m.state === 'off'; $('compName').textContent = m.name; b.classList.toggle('on', !['off', 'muted', 'error'].includes(m.state)); U.comp = m;
  b.title = `${m.name}: ${m.error || COMP[m.state] || m.state}\nClick to ${m.state === 'muted' ? 'let ' + m.name + ' listen' : 'switch the microphone off'}`;
  const t = document.getElementById('setComp'); if (t) { t.textContent = `${m.name} is ${COMP[m.state] || m.state}.${m.error ? ' ' + m.error : ''}`; t.classList.toggle('bad', !!m.error); }
}
function compRefresh() {
  if (REMOTE || !hub.companionInfo) return;
  hub.companionInfo().then((i) => {
    if (!i || i.error && !i.cfg) return; compShow({ state: i.state, name: i.cfg.name, error: i.error });
    const v = $('view-settings'), vs = document.getElementById('setCompVoice'); if (vs) vs.innerHTML = i.voices.map(([id, n]) => `<option value="${esc(id)}">${esc(n)}</option>`).join('');
    for (const el of v.querySelectorAll('[data-w="cmp"]')) { const x = i.cfg[el.dataset.set]; if (el.type === 'checkbox') el.checked = !!x; else el.value = String(x); }
    const l = document.getElementById('setCompMe'); if (l) l.textContent = i.learned ? 'Your voice is known, learned from your dictations.' : 'Your voice is not known yet, so everyone is heard: dictate for ten seconds with the mic button.';
    const r = document.getElementById('setCompLog'); if (r) r.textContent = i.recent.slice(-8).map((x) => (x.who === 'you' ? 'Heard: ' : i.cfg.name + ': ') + x.text).join('\n') || 'Nothing yet.';
  }).catch(() => {});
}
if (hub.onCompanion) hub.onCompanion(compShow);
$('btnComp').onclick = () => hub.companionSet({ muted: !(U.comp && U.comp.state === 'muted') });
setTimeout(compRefresh, 1500);
if (hub.onUi) hub.onUi((m) => { if (m && m.act === 'new') goHome(); });

// ---------- dropdowns ----------
// Every <select> opens this list instead of the one Windows draws. The select stays the source of the value and of onchange.
const PK = { m: null, sel: null, rows: [], at: -1, more: false, q: '' };
const stamp = (t) => new Date(t).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const PK_MODEL = { auto: 'Best model and account for each message', fable: 'The hardest work, most quota', opus: 'Complex work', sonnet: 'Everyday work', haiku: 'Quick, simple tasks' };
const PK_PERM = { auto: 'Claude checks each step for risk', acceptEdits: 'Edits files freely, other steps are checked', plan: 'Reads and plans, changes nothing', bypassPermissions: 'Runs everything without checks', manual: 'Refuses whatever needs your approval' };
const PK_VIA = { gemini: 'Antigravity app', codex: 'Codex app', cursor: 'Cursor' };
function pkRows(sel) {
  const id = sel.id, now = sel.value;
  if (id === 'selFolder') {
    const g = folderGroups(now), q = PK.q.toLowerCase(), hit = (p) => !q || (p.name + ' ' + p.path).toLowerCase().includes(q);
    const row = (p) => ({ v: p.id, name: p.name, desc: (g.secOfP[p.id] || []).join(', ') || p.path, tip: p.path, icon: 'folder', rm: p.id }), out = [];
    if (!q) out.push({ v: '', name: 'No folder', icon: 'chat' });
    for (const [h, l] of [['Your sections', g.sec], ['Recent', g.used]]) { const x = l.filter(hit); if (x.length) out.push({ h }, ...x.map(row)); }
    const rest = g.rest.filter(hit);
    if (rest.length) { if (q || PK.more || rest.some((p) => p.id === now)) out.push({ h: 'Not used yet' }, ...rest.map(row)); else out.push({ more: true, name: rest.length + ' not used yet', icon: 'dots' }); }
    if (q && !out.length) out.push({ h: 'No folder matches' });
    return out.concat({ line: true }, { v: '__add', name: 'Add a folder…', icon: 'folderPlus' });
  }
  const out = [], opt = (o) => {
    const r = { v: o.value, name: o.textContent, off: o.disabled };
    if (id === 'selModel') {
      const x = o.value.startsWith('ext:') && EXTP.find((p) => p.id === o.value.split(':')[1]); r.icon = o.value === 'auto' ? 'spark' : ''; r.desc = PK_MODEL[o.value] || '';
      if (o.value.startsWith('ext:')) { r.dot = x && x.color; r.desc = !x ? PK_VIA[o.value.split(':')[1]] : !x.installed ? 'Not installed' : !x.signedIn ? 'Not signed in' : x.cooldown ? 'At its limit until ' + stamp(x.cooldown.until) : PK_VIA[x.id]; r.dim = !!x && (!x.installed || !x.signedIn || !!x.cooldown); }
    } else if (id === 'selAcct') {
      const a = acct(o.value), w = a && a.usage && a.usage.week;
      if (!a) { r.icon = 'spark'; r.desc = 'Uses first what would expire first'; }
      else { r.dot = a.color; r.dim = quotaLeft(a) <= 1; r.desc = !a.signedIn ? 'Not signed in' : !a.enabled ? 'Disabled' : w ? Math.round(weekLeft(a)) + '% of the week left' + (w.resetsAt > Date.now() ? ', resets ' + stamp(w.resetsAt) : '') : ''; }
    } else if (id === 'selPerm') r.desc = PK_PERM[o.value] || '';
    out.push(r);
  };
  for (const c of sel.children) { if (c.tagName === 'OPTGROUP') { out.push({ h: c.label }); [...c.children].forEach(opt); } else opt(c); }
  return out;
}
function pkDraw() {
  const { m, sel } = PK, now = sel.value; PK.rows = pkRows(sel);
  m.querySelector('.pk-l').innerHTML = PK.rows.map((r, n) => r.line ? '<hr>' : r.h ? `<div class="wm-h">${esc(r.h)}</div>` : `<div class="pk${r.v === now && !r.more ? ' on' : ''}${r.off || r.dim ? ' dim' : ''}" role="option" aria-selected="${r.v === now && !r.more}" data-n="${n}"${r.tip ? ` title="${esc(r.tip)}"` : ''}>${r.dot ? `<i class="wm-dot" style="background:${esc(r.dot)}"></i>` : r.icon ? ic(r.icon, 15) : ''}<span class="pk-t"><b>${esc(r.name)}</b>${r.desc ? `<small>${esc(r.desc)}</small>` : ''}</span>${r.rm ? `<button type="button" class="pk-x" data-rm="${esc(r.rm)}" title="Remove from this list">${ic('x', 13)}</button>` : ''}${r.v === now && !r.more ? `<span class="pk-c">${ic('check', 14, 2.4)}</span>` : ''}</div>`).join('');
}
function pkPlace() {
  const { m, sel } = PK, r = (sel.closest('.pill') || sel).getBoundingClientRect(), up = r.top - 60, down = innerHeight - r.bottom - 14;
  m.style.maxHeight = 'none'; const h = m.offsetHeight, above = sel.closest('#composer') ? up >= Math.min(h, 460) || up > down : down < h && up > down;
  m.style.maxHeight = Math.min(460, above ? up : down) + 'px';
  m.style.minWidth = Math.max(sel.closest('.pill') ? 0 : r.width, 200) + 'px';
  m.style.left = Math.max(8, Math.min(r.left, innerWidth - m.offsetWidth - 10)) + 'px';
  if (above) { m.style.top = 'auto'; m.style.bottom = innerHeight - r.top + 6 + 'px'; } else { m.style.bottom = 'auto'; m.style.top = r.bottom + 6 + 'px'; }
}
function pkClose(back) {
  if (!PK.m) return; PK.m.remove(); PK.m = null; if (back) PK.sel.focus();
  document.removeEventListener('pointerdown', pkAway, true); document.removeEventListener('keydown', pkKey, true); removeEventListener('blur', pkBlur); removeEventListener('resize', pkBlur);
}
const pkAway = (e) => { if (!e.target.closest('.pickm')) { const again = e.target.closest('.pill, select'); PK.skip = again && (again === PK.sel || again.contains(PK.sel)) ? Date.now() : 0; pkClose(); } };
const pkBlur = () => pkClose();
function pkMark(n) { PK.at = n; PK.m.querySelectorAll('.pk').forEach((x) => { const on = +x.dataset.n === n; x.classList.toggle('kf', on); if (on) x.scrollIntoView({ block: 'nearest' }); }); }
function pkTake(n) {
  const r = PK.rows[n]; if (!r || r.off) return; if (r.more) { PK.more = true; pkDraw(); pkPlace(); return; }
  const sel = PK.sel; pkClose(true); if (sel.value === r.v || ![...sel.options].some((o) => o.value === r.v)) return;
  sel.value = r.v; sel.dispatchEvent(new Event('input', { bubbles: true })); sel.dispatchEvent(new Event('change', { bubbles: true }));
}
function pkKey(e) {
  const can = PK.rows.map((r, n) => (r.h || r.line || r.off ? -1 : n)).filter((n) => n >= 0), i = can.indexOf(PK.at);
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); pkClose(true); }
  else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); pkMark(can[(i + (e.key === 'ArrowDown' ? 1 : i < 0 ? 0 : -1) + can.length) % can.length]); }
  else if (e.key === 'Enter' || (e.key === ' ' && e.target.tagName !== 'INPUT')) { e.preventDefault(); e.stopPropagation(); if (PK.at >= 0) pkTake(PK.at); }
  else if (e.key === 'Tab') pkClose(true);
  else if (e.key.length === 1 && !e.ctrlKey && e.target.tagName !== 'INPUT') { e.preventDefault(); const l = e.key.toLowerCase(), hit = can.filter((n) => PK.rows[n].name.toLowerCase().startsWith(l)); if (hit.length) pkMark(hit.find((n) => n > PK.at) ?? hit[0]); }
}
function pkOpen(sel) {
  closeMenus(); pkClose(); effOpen(false); if (sel.id === 'selModel') loadExtLevels();
  Object.assign(PK, { sel, at: -1, more: false, q: '' });
  const find = sel.id === 'selFolder' && S.projects.length > 7, rich = /^sel(Folder|Model|Acct|Perm)$/.test(sel.id);
  PK.m = el(`<div class="menu pickm${rich ? ' rich' : ''}" role="listbox">${find ? `<label class="pk-q">${ic('search', 14)}<input placeholder="Find a folder" spellcheck="false"></label>` : ''}<div class="pk-l"></div></div>`);
  document.body.appendChild(PK.m); pkDraw(); pkPlace(); pkMark(PK.rows.findIndex((r) => r.v === sel.value && !r.h && !r.line && !r.more));
  PK.m.addEventListener('mousemove', (e) => { const x = e.target.closest('.pk'); if (x && +x.dataset.n !== PK.at) { PK.at = +x.dataset.n; PK.m.querySelectorAll('.pk.kf').forEach((y) => y.classList.remove('kf')); x.classList.add('kf'); } });
  PK.m.addEventListener('click', async (e) => {
    const rm = e.target.closest('[data-rm]'); if (rm) { e.stopPropagation(); await folderForget(rm.dataset.rm); if (PK.m) { pkDraw(); pkPlace(); } return; }
    const x = e.target.closest('.pk'); if (x) pkTake(+x.dataset.n);
  });
  if (find) { const q = PK.m.querySelector('input'); q.oninput = () => { PK.q = q.value.trim(); pkDraw(); pkPlace(); pkMark(PK.rows.findIndex((r) => !r.h && !r.line && !r.more)); }; q.focus(); } else sel.focus();
  document.addEventListener('pointerdown', pkAway, true); document.addEventListener('keydown', pkKey, true); addEventListener('blur', pkBlur); addEventListener('resize', pkBlur);
}
// The whole pill opens its list, the icon and the edges too (they did nothing once a folder was chosen).
const pkSel = (t) => { const c = t && t.closest ? t.closest('select, label.pill') : null, s = c && c.tagName === 'LABEL' ? c.querySelector('select') : c; return s && !s.multiple && !(s.size > 1) ? s : null; };
document.addEventListener('mousedown', (e) => { const s = pkSel(e.target); if (!s || e.button) return; e.preventDefault(); if (s.disabled) return; if (PK.skip && Date.now() - PK.skip < 400 && PK.sel === s) { PK.skip = 0; return; } pkOpen(s); }, true);
document.addEventListener('keydown', (e) => { const s = !PK.m && pkSel(e.target); if (s && !s.disabled && !e.ctrlKey && ['Enter', ' ', 'ArrowDown', 'ArrowUp', 'F4'].includes(e.key)) { e.preventDefault(); e.stopPropagation(); pkOpen(s); } }, true);
Object.assign(window, { homeHtml, ui2Sync, ui2Render, settingsRender, paletteOpen, sideToggle, rightClose, rightDoc, UNREAD, chatMenu, popMenu, closeMenus, moveItems, moveTo, newSection, folderItems, setSecFolder, secItems, selItems, archiveChats,
  ui2Test: { U, CM, rightOpen, homeRefresh, loadDigest, cmplCheck, palUpdate, filesOf, chatMenu, applyTemplate, applyLook } });
ui2Render(); ui2Sync();
})();
