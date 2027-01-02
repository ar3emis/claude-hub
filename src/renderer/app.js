'use strict';
var ATT = {}; // chat key -> pasted screenshots waiting to be sent
var DRAG = { sid: null }; // chat being dragged onto a folder
var DEL = new Map(); // chats deleted a moment ago (Undo still possible)
var MSEL = new Set(); // chats picked with Ctrl / Shift + click, to move or archive several at once
var SEL_ANCHOR = null;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
let S = { accounts: [], projects: [], sections: [], sessions: [], settings: {} };
const REN = { sid: null, row: null, dirty: false }; // a chat being renamed right in the sidebar
let cur = null;               // open session id, or null = new chat (home)
let view = 'session';
let openTok = 0;              // guards against out-of-order session loads
const EV = {};                // sid -> loaded event list (only for sessions whose history was read)
const BUF = {};               // sid -> events that arrived while its history was loading
const LAST = {}, LIVE = {}, TOOLS = {}, DELN = {};
const collapsed = new Set(JSON.parse(localStorage.getItem('collapsed') || '[]'));
const openAccts = new Set();
let draft = {}; try { draft = JSON.parse(localStorage.getItem('drafts') || '{}'); } catch {}
const curKey = () => cur || 'new';
const acct = (id) => S.accounts.find((a) => a.id === id);
const sess = (id) => S.sessions.find((s) => s.id === id);
// Model names always carry their version (2026-12-21): "Opus 5.5", "Fable 5.2", never a bare "Opus".
const TL = { haiku: 'Haiku', sonnet: 'Sonnet', opus: 'Opus', fable: 'Fable', auto: 'Auto' }; // versions are added from the live model list (loadModels)
const EXTN = { gemini: 'Gemini', codex: 'GPT', cursor: 'Cursor' };
const tierName = (m) => {
  if (!m) return '';
  if (TL[m]) return TL[m];
  if (EXTN[m]) return EXTN[m];
  if (/^hub-local/.test(m)) return 'on this PC';
  const c = /claude-(fable|opus|sonnet|haiku|mythos)-(\d+)(?:-(\d{1,2}))?(?!\d)/i.exec(m);
  if (c) return `${c[1][0].toUpperCase()}${c[1].slice(1)} ${c[2]}${c[3] ? '.' + c[3] : ''}`;
  if (/^(gpt|gemini)-/i.test(m)) return m.replace(/^gpt/i, 'GPT').replace(/^gemini/i, 'Gemini').replace(/-/g, ' ').replace(/^GPT /, 'GPT-').replace(/\b([a-z])/g, (x) => x.toUpperCase());
  return m;
};

// ---------- icons ----------
const P = {
  monitor: '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/>',
  spark: '<path d="M12 2.5v19M2.5 12h19M5.3 5.3l13.4 13.4M18.7 5.3 5.3 18.7"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  compose: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  folder: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
  folderPlus: '<path d="M12 10v6M9 13h6"/><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
  user: '<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
  userPlus: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M19 8v6M22 11h-6"/>',
  refresh: '<path d="M21 12a9 9 0 0 1-15.5 6.2L3 16"/><path d="M3 12a9 9 0 0 1 15.5-6.2L21 8"/><path d="M21 3v5h-5M3 21v-5h5"/>',
  share: '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.6 13.5 6.8 4M15.4 6.5l-6.8 4"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2.5" fill="currentColor" stroke="none"/>',
  bell: '<path d="M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/>',
  plus: '<path d="M12 5v14M5 12h14"/>', minus: '<path d="M5 12h14"/>',
  split: '<path d="M16 3h5v5M8 3H3v5M21 3l-7.5 7.5M3 3l7.5 7.5M12 22v-9"/>',
  branch: '<circle cx="6" cy="5" r="2.5"/><circle cx="6" cy="19" r="2.5"/><circle cx="18" cy="7" r="2.5"/><path d="M6 7.5v9M18 9.5c0 4.5-6 4-10.5 7.5"/>',
  cpu: '<rect x="5" y="5" width="14" height="14" rx="2"/><rect x="9" y="9" width="6" height="6" rx="1"/><path d="M9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/>',
  gauge: '<path d="m12 14 4-4"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/>',
  mic: '<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M19 10v1a7 7 0 0 1-14 0v-1M12 18v4"/>',
  arrowUp: '<path d="M12 19V5M5 12l7-7 7 7"/>',
  chevDown: '<path d="m6 9 6 6 6-6"/>',
  arrowDown: '<path d="M12 5v14M6 13l6 6 6-6"/>',
  bolt: '<path d="M13 2 4 14h7l-1 8 9-12h-7Z"/>',
  pin: '<path d="M12 17v5M9 10.8V4h6v6.8l2.6 2.7c.6.6.2 1.5-.6 1.5H7c-.8 0-1.2-.9-.6-1.5Z"/><path d="M8 4h8"/>',
  sort: '<path d="M3 6h13M3 12h9M3 18h5M17 10v10M14 17l3 3 3-3"/>',
  chevRight: '<path d="m9 18 6-6-6-6"/>',
  terminal: '<path d="m4 17 6-6-6-6M12 19h8"/>',
  file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>',
  filePlus: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4M12 12v6M9 15h6"/>',
  edit: '<path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.4 2.6a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4Z"/>',
  globe: '<circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2a15 15 0 0 1 4 10 15 15 0 0 1-4 10 15 15 0 0 1-4-10 15 15 0 0 1 4-10Z"/>',
  list: '<path d="m3 17 2 2 4-4M3 7l2 2 4-4M13 6h8M13 12h8M13 18h8"/>',
  bot: '<rect x="3" y="8" width="18" height="12" rx="3"/><path d="M12 8V4M9 4h6M9 13v2M15 13v2"/>',
  wrench: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94Z"/>',
  bulb: '<path d="M9 18h6M10 22h4M12 2a7 7 0 0 0-4 12.7c.6.5 1 1.3 1 2.3h6c0-1 .4-1.8 1-2.3A7 7 0 0 0 12 2Z"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  minus: '<path d="M5 12h14"/>',
  shrink: '<path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/>',
  alert: '<circle cx="12" cy="12" r="10"/><path d="M12 8v4M12 16h.01"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/>',
  copy: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  ext: '<path d="M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/>',
  route: '<circle cx="6" cy="19" r="3"/><path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15"/><circle cx="18" cy="5" r="3"/>',
  film: '<rect x="2" y="3" width="20" height="18" rx="2"/><path d="M7 3v18M17 3v18M2 8h5M2 16h5M17 8h5M17 16h5M2 12h20"/>',
  clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  chevLeft: '<path d="m15 18-6-6 6-6"/>',
  chevUp: '<path d="m18 15-6-6-6 6"/>',
  power: '<path d="M12 2v10"/><path d="M18.4 6.6a9 9 0 1 1-12.8 0"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  play: '<path d="M7 4.5v15l12-7.5z" fill="currentColor" stroke="none"/>',
  pause: '<rect x="6.5" y="5" width="3.5" height="14" rx="1" fill="currentColor" stroke="none"/><rect x="14" y="5" width="3.5" height="14" rx="1" fill="currentColor" stroke="none"/>',
  chat: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  send: '<path d="M12 19V5M5 12l7-7 7 7"/>',
};
Object.assign(P, {
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  panel: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>',
  dots: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  diff: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 12.5h6M12 9.5v6M9 18h6"/>',
  download: '<path d="M12 3v12M7 10l5 5 5-5M5 21h14"/>',
  home: '<path d="M3 11l9-8 9 8M5 10v10h14V10"/>',
  bookmark: '<path d="M6 3h12v18l-6-4-6 4z"/>',
  archive: '<rect x="3" y="4" width="18" height="5" rx="1"/><path d="M5 9v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9M10 13h4"/>',
  template: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><path d="M17.5 14v7M14 17.5h7"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
});
const ic = (n, sz = 16, sw = 2) => `<svg width="${sz}" height="${sz}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round">${P[n] || P.wrench}</svg>`;
function hydrateIcons(root = document) {
  root.querySelectorAll('[data-i]').forEach((e) => { if (!e.querySelector(':scope > svg')) e.insertAdjacentHTML('afterbegin', ic(e.dataset.i, e.classList.contains('logo') ? 20 : e.classList.contains('send') ? 17 : 16)); });
}
hydrateIcons();

// ---------- notifications: short top-right pop-up + history under the bell ----------
const NICON = { success: 'check', error: 'alert', warn: 'alert', info: 'info' };
let NOTES = []; try { NOTES = JSON.parse(localStorage.getItem('notes') || '[]'); } catch {}
const saveNotes = () => { try { localStorage.setItem('notes', JSON.stringify(NOTES.slice(0, 60))); } catch {} };
function ago(t) { const s = Math.round((Date.now() - t) / 1000); return s < 60 ? 'now' : s < 3600 ? `${Math.floor(s / 60)}m` : s < 86400 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86400)}d`; }
function noteHtml(n, cls) {
  return `<div class="${cls} k-${n.kind}${n.unread ? ' unread' : ''}" data-sid="${n.sid || ''}"><span class="nicon">${ic(NICON[n.kind] || 'info', 15)}</span><div class="nbody"><div class="nt">${esc(n.title)}</div>${n.body ? `<div class="nd">${esc(n.body)}</div>` : ''}</div>${cls === 'ni' ? `<span class="ntime">${ago(n.t)}</span>` : ''}</div>`;
}
function renderBell() {
  const unread = NOTES.filter((n) => n.unread).length;
  const c = $('bellCount'); c.hidden = !unread; c.textContent = unread > 9 ? '9+' : unread;
  if (!$('notifPanel').hidden) $('notifList').innerHTML = NOTES.length ? NOTES.map((n) => noteHtml(n, 'ni')).join('') : '<div class="ni-empty">You\'re all caught up</div>';
}
function notify({ title, body = '', kind = 'info', sid = null, ms = 2600, keep = true }) {
  const n = { id: Date.now() + Math.random(), title, body, kind, sid, t: Date.now(), unread: true };
  if (keep) { NOTES.unshift(n); NOTES = NOTES.slice(0, 60); saveNotes(); renderBell(); }
  const d = document.createElement('div'); d.innerHTML = noteHtml(n, 'toast'); const t = d.firstElementChild;
  t.onclick = () => { if (sid) openSession(sid); dismiss(); };
  const box = $('toasts'); box.prepend(t); for (let o; (o = box.querySelectorAll('.toast:not(.undobar)'))[3];) o[o.length - 1].remove(); // an Undo never gets pushed out
  let timer = setTimeout(dismiss, ms);
  t.onmouseenter = () => clearTimeout(timer); t.onmouseleave = () => { timer = setTimeout(dismiss, 1200); };
  function dismiss() { clearTimeout(timer); t.classList.add('out'); setTimeout(() => t.remove(), 260); }
}
function toast(text, ms = 2200) { const [title, ...rest] = String(text).split('\n'); notify({ title, body: rest.join('\n'), kind: /fail|error|could not|did not/i.test(text) ? 'error' : 'info', ms: Math.max(ms, 1600), keep: false }); }
$('bell').onclick = (e) => {
  e.stopPropagation();
  const p = $('notifPanel'); p.hidden = !p.hidden;
  if (!p.hidden) { renderBell(); setTimeout(() => { NOTES.forEach((n) => (n.unread = false)); saveNotes(); renderBell(); }, 1500); }
};
$('notifList').onclick = (e) => { const i = e.target.closest('.ni'); if (i && i.dataset.sid) { openSession(i.dataset.sid); $('notifPanel').hidden = true; } };
$('notifClear').onclick = () => { NOTES = []; saveNotes(); renderBell(); };
$('osNotify').onchange = (e) => hub.settingsSet({ osNotify: e.target.checked });
$('openAtLogin').onchange = (e) => hub.settingsSet({ openAtLogin: e.target.checked });
document.addEventListener('click', (e) => {
  if (!e.target.closest('#bellWrap')) $('notifPanel').hidden = true;
  if (!e.target.closest('.plusWrap')) $('plusMenu').hidden = true;
});

// ---------- markdown ----------
// Files on disk mentioned in a chat: [label](C:\path\file.pdf), a bare C:\path\file.pdf, or a path in `code`. Clicking one opens it.
const FEXT = 'pdf|docx?|xlsx?|pptx?|md|markdown|txt|rtf|csv|tsv|html?|odt|ods|odp|epub|json|xml|ya?ml|log|zip|svg|mp4|mov|webm|mkv|m4v|png|jpe?g|gif|webp';
const RE_FEXT = new RegExp('\\.(?:' + FEXT + ')$', 'i');
const RE_WINABS = /^(?:[A-Za-z]:[\\/]|\\\\[^\\/]+[\\/])/;
const RE_BAREPATH = new RegExp('(^|[\\s(])((?:[A-Za-z]:[\\\\/]|\\\\\\\\[^\\\\/\\s]+[\\\\/])[^\\s<>"|*?]*?\\.(?:' + FEXT + '))(?![\\w])', 'gi');
const RE_BARENAME = /(^|[\s(*])([\w][\w.\-]{1,120}\.(?:pdf|docx?|xlsx?|pptx?|csv|md|rtf|txt))(?![\w/\\.-]*[\w/\\])/gi;
const unesc = (t) => String(t).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
function fileTarget(t) { // is this text a file on disk? 'abs' | 'rel' | ''
  t = String(t || '').trim();
  if (!t || t.length > 400) return '';
  if (/^file:\/\/\//i.test(t)) return 'abs';
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(t) || /^(mailto:|#|data:|javascript:)/i.test(t)) return '';
  if (/[<>"|*?\n]/.test(t)) return '';
  if (RE_WINABS.test(t)) return RE_FEXT.test(t) || !/\.[A-Za-z0-9]{1,6}$/.test(t.split(/[\\/]/).pop()) ? 'abs' : '';
  return RE_FEXT.test(t) && /^[\w.\-@ ()[\]\\/]+$/.test(t) ? 'rel' : '';
}
const fileLink = (label, target, kind) => `<a class="fl${kind === 'rel' ? ' rel' : ''}" href="#" data-p="${esc(target)}" title="${esc(target)}">${label}</a>`;
function mdInline(src) {
  const codes = [], keep = [];
  const stash = (h) => { keep.push(h); return `\u0002${keep.length - 1}\u0002`; };
  let s = String(src).replace(/`([^`\n]+)`/g, (_m, c) => { codes.push(c); return `\u0001${codes.length - 1}\u0001`; });
  s = esc(s)
    .replace(/\[([^\]]+)\]\(((?:https?:\/\/|mailto:)[^)\s]+)\)/g, '<a href="$2">$1</a>')
    .replace(/\[([^\]]+)\]\(&lt;([^)]*?)&gt;\)/g, (m, lab, t) => { const k = fileTarget(unesc(t)); return k ? stash(fileLink(lab, unesc(t), k)) : m; })
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, lab, t) => { const k = fileTarget(unesc(t)); return k ? stash(fileLink(lab, unesc(t), k)) : m; })
    .replace(/(^|[\s(])(https?:\/\/[^\s<)]+[^\s<).,;:!?'"])/g, '$1<a href="$2">$2</a>')
    .replace(RE_BAREPATH, (_m, pre, t) => pre + stash(fileLink(t, unesc(t), 'abs')))
    .replace(RE_BARENAME, (_m, pre, t) => pre + stash(`<span class="fl rel" data-p="${t}">${t}</span>`))
    .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>')
    .replace(/__(?=\S)([^_]*?\S)__/g, '<strong>$1</strong>')
    .replace(/(^|[^*\w])\*(?=\S)([^*\n]*?\S)\*(?!\*)/g, '$1<em>$2</em>')
    .replace(/(^|[^\w])_(?=\S)([^_\n]*?\S)_(?!\w)/g, '$1<em>$2</em>')
    .replace(/~~(?=\S)([^~]*?\S)~~/g, '<del>$1</del>');
  s = s.replace(/\u0001(\d+)\u0001/g, (_m, i) => { const c = codes[+i]; const k = fileTarget(c); return k === 'abs' ? `<code>${fileLink(esc(c), c, 'abs')}</code>` : k === 'rel' ? `<code class="fl rel" data-p="${esc(c)}">${esc(c)}</code>` : `<code>${esc(c)}</code>`; });
  return s.replace(/\u0002(\d+)\u0002/g, (_m, i) => keep[+i]);
}
const RE_FENCE = /^\s*(`{3,}|~{3,})\s*([\w+#.-]*)/;
const RE_LI = /^\s*([-*+]|\d+[.)])\s+/;
const RE_HR = /^\s*([-*_])(\s*\1){2,}\s*$/;
const RE_TSEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const indentOf = (s) => s.match(/^\s*/)[0].replace(/\t/g, '    ').length;
function codeBlock(lang, code) {
  return `<div class="codeblk"><div class="ch"><span>${esc(lang || 'code')}</span><button class="copy">${ic('copy', 13)}Copy</button></div><pre><code>${esc(code)}</code></pre></div>`;
}
function isBlockStart(l, next) {
  return RE_FENCE.test(l) || /^#{1,6}\s/.test(l) || RE_HR.test(l) || /^\s*>/.test(l) || RE_LI.test(l) || (l.includes('|') && next != null && RE_TSEP.test(next));
}
function parseList(lines) {
  const base = indentOf(lines[0]); const ordered = /^\s*\d/.test(lines[0]);
  const start = ordered ? parseInt(lines[0].trim(), 10) : 1;
  const items = []; let it = null;
  for (const l of lines) {
    const m = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(l);
    if (m && indentOf(l) <= base + 1) { it = { head: m[3], rest: [] }; items.push(it); } else if (it) it.rest.push(l);
  }
  const tag = ordered ? 'ol' : 'ul';
  return `<${tag}${ordered && start !== 1 ? ` start="${start}"` : ''}>` + items.map((x) => {
    let head = x.head, box = '';
    const t = /^\[([ xX])\]\s+(.*)$/.exec(head); if (t) { box = t[1] === ' ' ? '☐ ' : '☑ '; head = t[2]; }
    const nonblank = x.rest.filter((r) => r.trim());
    let sub = '';
    if (nonblank.length) { const d = Math.min(...nonblank.map(indentOf)); sub = md(x.rest.map((r) => r.slice(Math.min(d, indentOf(r)))).join('\n')); }
    return `<li>${box}${mdInline(head)}${sub}</li>`;
  }).join('') + `</${tag}>`;
}
function md(src) {
  const L = String(src || '').replace(/\r/g, '').split('\n');
  const out = []; let i = 0;
  while (i < L.length) {
    const l = L[i]; let m;
    if ((m = RE_FENCE.exec(l))) {
      const fence = m[1]; const code = []; i++;
      while (i < L.length && !new RegExp('^\\s*' + fence[0] + '{' + fence.length + ',}\\s*$').test(L[i])) code.push(L[i++]);
      i++; out.push(codeBlock(m[2], code.join('\n'))); continue;
    }
    if (!l.trim()) { i++; continue; }
    if ((m = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(l))) { const n = m[1].length; out.push(`<h${n}>${mdInline(m[2])}</h${n}>`); i++; continue; }
    if (RE_HR.test(l)) { out.push('<hr>'); i++; continue; }
    if (/^\s*>/.test(l)) { const q = []; while (i < L.length && /^\s*>/.test(L[i])) q.push(L[i++].replace(/^\s*>\s?/, '')); out.push(`<blockquote>${md(q.join('\n'))}</blockquote>`); continue; }
    if (l.includes('|') && i + 1 < L.length && RE_TSEP.test(L[i + 1])) {
      const row = (s) => s.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
      const head = row(l); const al = row(L[i + 1]).map((c) => (/^:-+:$/.test(c) ? 'center' : /-+:$/.test(c) ? 'right' : ''));
      i += 2; const body = [];
      while (i < L.length && L[i].includes('|') && L[i].trim()) body.push(row(L[i++]));
      const cell = (tag, c, k) => `<${tag}${al[k] ? ` style="text-align:${al[k]}"` : ''}>${mdInline(c)}</${tag}>`;
      out.push(`<table><thead><tr>${head.map((c, k) => cell('th', c, k)).join('')}</tr></thead><tbody>${body.map((r) => `<tr>${head.map((_h, k) => cell('td', r[k] || '', k)).join('')}</tr>`).join('')}</tbody></table>`);
      continue;
    }
    if (RE_LI.test(l)) {
      const base = indentOf(l); const blk = [L[i++]];
      while (i < L.length) {
        const x = L[i];
        if (!x.trim()) {
          let j = i + 1; while (j < L.length && !L[j].trim()) j++;
          if (j < L.length && ((RE_LI.test(L[j]) && indentOf(L[j]) >= base) || indentOf(L[j]) > base + 1)) { blk.push(''); i++; continue; }
          break;
        }
        if ((RE_LI.test(x) && indentOf(x) >= base) || indentOf(x) > base + 1) { blk.push(x); i++; continue; }
        break;
      }
      out.push(parseList(blk)); continue;
    }
    const para = [];
    while (i < L.length && L[i].trim() && (para.length === 0 || !isBlockStart(L[i], L[i + 1]))) para.push(L[i++]);
    out.push(`<p>${para.map(mdInline).join('<br>')}</p>`);
  }
  return out.join('');
}

// ---------- sidebar: accounts ----------
function resetIn(ts) {
  const ms = ts - Date.now(); if (ms <= 0) return 'now';
  const h = Math.floor(ms / 3600e3), m = Math.floor((ms % 3600e3) / 60e3);
  return h >= 24 ? `${Math.floor(h / 24)}d ${h % 24}h` : h ? `${h}h ${m}m` : `${m}m`;
}
const liveUsed = (w) => (w && (!w.resetsAt || w.resetsAt > Date.now()) ? w.pct : 0);
const barCls = (p) => (p >= 85 ? 'hi' : p >= 60 ? 'mid' : '');
const miniBar = (w) => `<div class="bar" title="${w ? Math.round(liveUsed(w)) + '% used' : ''}"><i class="${barCls(liveUsed(w))}" style="width:${Math.min(100, liveUsed(w))}%"></i></div>`;
function barRow(label, w) {
  if (!w) return '';
  const p = liveUsed(w);
  return `<div class="lbl"><span>${label}</span><span>${Math.round(p)}% used${w.resetsAt && w.resetsAt > Date.now() ? ' · resets ' + resetLabel(w.resetsAt) : ''}</span></div><div class="bar"><i class="${barCls(p)}" style="width:${Math.min(100, p)}%"></i></div>`;
}
function quotaLeft(a) {
  if (!a.signedIn || !a.enabled) return -2;
  if (a.cooldownUntil > Date.now()) return -1;
  const u = a.usage && !a.usage.error ? a.usage : null;
  if (!u) return 50;
  return Math.min(100 - liveUsed(u.five), 100 - liveUsed(u.week));
}
function weekLeft(a) { const w = a.usage && a.usage.week; return 100 - liveUsed(w); }
function nextReset(a) { const u = a.usage || {}, now = Date.now(); const ts = [u.five, u.week].filter((w) => w && w.pct >= 99 && w.resetsAt > now).map((w) => w.resetsAt); return ts.length ? Math.max(...ts) : 0; }
const byQuota = (list) => list.slice().sort((x, y) => quotaLeft(y) - quotaLeft(x) || weekLeft(y) - weekLeft(x) || nextReset(x) - nextReset(y));
// One quota cell: how much of that limit is used, with a thin bar and the reset time on hover.
// When a quota window resets: a clock time today, else the weekday and time ("Fri 9:00 AM").
function resetLabel(t) {
  if (!t || t <= Date.now()) return '';
  const d = new Date(t); const now = new Date();
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (d.toDateString() === now.toDateString()) return time;
  const tom = new Date(now); tom.setDate(now.getDate() + 1);
  return d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' }) + ', ' + time;
}
// One "% used" cell with its bar, as in the account rows.
function pctCell(w) {
  if (!w) return '<span class="rp-pct na">—</span>';
  const p = Math.round(liveUsed(w));
  return '<span class="rp-pct ' + barCls(p) + '"><em>' + p + '%</em><span class="bar"><i class="' + barCls(p) + '" style="width:' + Math.min(100, p) + '%"></i></span></span>';
}
function meter(w, label) {
  if (!w) return `<div class="mt na" title="${label}: no limit reported">–</div>`;
  const p = Math.round(liveUsed(w));
  return `<div class="mt ${barCls(p)}" title="${label}: ${p}% used${w.resetsAt && w.resetsAt > Date.now() ? ' · resets in ' + resetIn(w.resetsAt) : ''}"><span>${p}%</span><div class="bar"><i class="${barCls(p)}" style="width:${Math.min(100, p)}%"></i></div>${w.resetsAt && w.resetsAt > Date.now() ? `<div class="rs" title="Resets ${new Date(w.resetsAt).toLocaleString()} (in ${resetIn(w.resetsAt)})">↻ ${resetLabel(w.resetsAt)}</div>` : ''}</div>`;
}
function renderAccts() {
  if ($('accts').querySelector('[data-act="reset"][data-sure]')) return;
  const ready = S.accounts.filter((a) => a.signedIn && a.enabled && quotaLeft(a) > 1).length;
  const resets = (a) => (a.signedIn && a.usage && a.usage.resets ? a.usage.resets.grants.filter((g) => g.endsAt > Date.now()) : []);
  const nFree = S.accounts.reduce((n, a) => n + resets(a).reduce((m, g) => m + g.left, 0), 0);
  $('acctSummary').textContent = `${ready} of ${S.accounts.length} ready · % used`;
  $('acctBtnText').textContent = 'Accounts';
  $('acctToggle').title = `Claude ${ready} of ${S.accounts.length} ready` + (nFree ? ` · ${nFree} free reset${nFree > 1 ? 's' : ''}` : '');
  $('acctDot').className = ready ? 'ok' : XA.ready ? 'mid' : 'bad';
  if (!$('acctPanel').hidden || !XA.at || Date.now() - XA.at > 30000) xaLoad(); // the other AIs: while the panel is open, else every 30 s
  $('acctResetN').textContent = nFree || ''; $('acctResetN').hidden = !nFree;
  $('acctToggle').classList.toggle('warn', ready === 0);
  const when = (x) => (x && x > Date.now() ? new Date(x).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—');
  const day = (x) => new Date(x).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const used = (w) => {
    if (!w) return '<span class="rp-pct na">—</span>';
    const p = Math.round(liveUsed(w));
    return '<span class="rp-pct ' + barCls(p) + '"><em>' + p + '%</em><span class="bar"><i class="' + barCls(p) + '" style="width:' + Math.min(100, p) + '%"></i></span></span>';
  };
  // "Resets by" is always the weekly reset. The 5-hour reset time shows under its own column.
  const weekAt = (x) => x.week && x.week.resetsAt;
  const soon = (a) => { const x = a.signedIn && a.usage && weekAt(a.usage); return x && x > Date.now() ? x : Infinity; };
  const till5 = (x) => (x.five && x.five.resetsAt > Date.now() ? '<small class="rp-till' + (liveUsed(x.five) >= 100 ? ' full' : '') + '" title="' + (liveUsed(x.five) >= 100 ? 'The 5-hour limit is full until ' : 'The 5-hour limit resets ') + esc(day(x.five.resetsAt)) + ' (in ' + resetIn(x.five.resetsAt) + ')">↻ ' + esc(new Date(x.five.resetsAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })) + '</small>' : '');
  // worth spending: the week is used up and its own reset is over a day away (or after the free reset expires)
  const resetNow = (x, g) => !!x.week && liveUsed(x.week) >= 98 && (x.week.resetsAt > g.endsAt || x.week.resetsAt - Date.now() > 864e5);
  const rows = S.accounts.slice().sort((x, y) => (y.signedIn && y.enabled) - (x.signedIn && x.enabled) || soon(x) - soon(y)).map((a) => {
    const x = a.signedIn && a.usage && !a.usage.error ? a.usage : {};
    const ends = a.signedIn && a.loginEnds || 0, endsSoon = ends && ends - Date.now() < 7 * 864e5;
    const endTag = ends && ends - Date.now() < 3 * 864e5 ? `<span class="tag err" title="The sign-in ends ${esc(day(ends))}. Sign in again before that.">ends ${resetIn(ends)}</span>` : '';
    const tag = !a.signedIn ? '<span class="tag err">signed out</span>' : !a.enabled ? '<span class="tag">off</span>' : a.running ? `<span class="tag run">${a.running} running</span>` : x.stale ? '<span class="tag" title="Claude is rate limiting the usage check, so these are the last numbers it gave. They update by themselves.">old</span>' : '';
    const open = openAccts.has(a.id) || (!a.signedIn && !a.loggingIn) || a.loggingIn;
    const list = resets(a);
    const g = list[0];
    const more = list.reduce((n, y) => n + y.left, 0) - 1;
    const free = g ? `<span class="rp-free" title="${esc(g.label || 'Free limit reset')}"><span class="rp-act"><button class="btn sm primary" data-act="reset">Reset</button>${more > 0 ? `<span class="rp-more" title="${more} more after this one">+${more}</span>` : ''}</span>${resetNow(x, g) ? '<small class="now" title="Used up, and the weekly reset is still far off. Use by ' + day(g.endsAt) + '">reset it now</small>' : `<small>use by ${day(g.endsAt)}</small>`}</span>` : '<span class="rp-none">—</span>';
    const btns = `${a.signedIn && !endsSoon ? '' : a.loggingIn ? '<button class="btn" disabled>Waiting for browser…</button><button class="btn" data-act="cancel">Cancel</button>' : '<button class="btn primary" data-act="login">' + (a.signedIn ? 'Sign in again' : 'Sign in') + '</button>'}<button class="btn" data-act="toggle">${a.enabled ? 'Disable' : 'Enable'}</button><button class="btn" data-act="rename">Rename</button>${a.signedIn ? '<button class="btn" data-act="logout">Sign out</button>' : ''}${S.accounts.length > 1 ? '<button class="btn danger" data-act="remove">Remove</button>' : ''}`;
    const err = a.usage && a.usage.error && a.signedIn ? `<div class="em" style="color:var(--warn)">${esc(a.usage.error)}</div>` : '';
    const offers = x.offers && x.offers.length ? `<div class="offer"><b>Offer available</b> ${esc(x.offers.map((o) => (o.text || o.key.replace(/_/g, ' '))).join(' · ').slice(0, 160))}<button class="btn sm" data-act="offer">Open to claim</button></div>` : '';
    return `<div class="acct${open ? ' open' : ''}" data-id="${a.id}"><div class="h"><span class="rp-name"><span class="dotc" style="background:${a.color}"></span><b title="${esc(a.email || a.label)}">${esc(a.label)}</b>${endTag}${tag}</span><span class="rp-five">${used(x.five)}${till5(x)}</span>${used(x.week)}${used((x.scoped || {}).fable)}<span class="rp-when">${when(weekAt(x))}</span>${free}</div>
      ${open ? `<div class="more"><div class="em">${esc(a.email || (a.signedIn ? '' : 'Not signed in'))}${a.plan ? ' · ' + esc(a.plan) : ''}${ends ? ' · sign-in ends ' + esc(day(ends)) : ''}</div>${err}${offers}<div class="btns">${btns}</div></div>` : err}</div>`;
  }).join('');
  $('accts').innerHTML = '<div class="h acct-cols"><span>Account</span><span>5-hour</span><span>Week</span><span>Fable</span><span title="When the weekly limit resets by itself">Resets by</span><span>Free reset</span></div>' + rows;
}
$('accts').addEventListener('click', async (e) => {
  const card = e.target.closest('.acct'); if (!card) return;
  const id = card.dataset.id, a = acct(id); const b = e.target.closest('button');
  if (!b) { openAccts.has(id) ? openAccts.delete(id) : openAccts.add(id); renderAccts(); return; }
  switch (b.dataset.act) {
    case 'offer': hub.linkOpen('https://claude.ai/settings/usage'); break;
    case 'reset': { const rs = a.usage && a.usage.resets && a.usage.resets.grants[0]; if (!rs) break; if (!b.dataset.sure) { b.dataset.sure = '1'; b.textContent = 'Confirm'; setTimeout(() => { delete b.dataset.sure; if (!b.disabled) b.textContent = 'Reset'; }, 4000); break; } b.disabled = true; b.textContent = 'Resetting…'; const r = await hub.accountReset(id); delete b.dataset.sure; if (r && r.ok) { toast(`${a.label}: limits reset.`); await refreshState(); } else { toast(`Could not reset ${a.label} (${(r && r.error) || 'unknown error'}). Opening the usage page.`); if (r && r.open) hub.linkOpen('https://claude.ai/settings/usage'); b.disabled = false; b.textContent = 'Reset'; } break; }
    case 'login': toast('A browser window opens for sign-in.\nFinish it there; this updates by itself.'); { const r = await hub.accountLogin(id); if (r && r.error) toast('Sign-in: ' + r.error); } break;
    case 'cancel': hub.accountCancelLogin(id); break;
    case 'toggle': hub.accountUpdate(id, { enabled: !a.enabled }); break;
    case 'rename': { const n = await askHere('Rename', { input: a.label }); if (n) hub.accountUpdate(id, { label: n }); break; }
    case 'logout': if (await askHere('Confirm sign out')) hub.accountLogout(id); break;
    case 'remove': if (await askHere('Confirm remove')) hub.accountRemove(id); break;
  }
});
// ---------- the other AIs: GPT (Codex app), Gemini (Antigravity app), Cursor ----------
const XA = { list: null, pending: [], ready: 0, busy: false, again: false };
function xaLoad() {
  if (!hub.extAccounts) return;
  if (XA.busy) { XA.again = true; return; }
  XA.busy = true; XA.at = Date.now();
  hub.extAccounts().then((v) => {
    XA.busy = false;
    if (v && !v.error && v.providers) {
      XA.list = v.providers; XA.pending = v.pending || [];
      XA.ready = XA.list.reduce((n, p) => n + p.accounts.filter((a) => a.enabled && a.signedIn && !a.cooldownUntil).length, 0);
      xaRender();
      if (typeof renderAccts === 'function') $('acctToggle').title = $('acctToggle').title.replace(/ · other AIs.*$/, '') + (XA.ready ? ` · other AIs ${XA.ready} ready` : '');
    }
    if (XA.again) { XA.again = false; xaLoad(); }
  }).catch(() => { XA.busy = false; });
}
// Only AIs that have an account (or a sign-in going on) get a section; new ones come from the + in the header.
function xaRender() {
  const box = $('extAccts'); if (!box || !XA.list) return;
  const pend = XA.pending.map((x) => `<div class="xpend" data-pid="${esc(x.id)}"><span class="dotc"></span><div class="xp-t">${x.state === 'failed' ? `${esc(x.name)} sign-in did not finish${x.msg ? ': ' + esc(x.msg) : ''}.` : x.url ? `Signing in to ${esc(x.name)} in your browser${x.code ? ` · code <b>${esc(x.code)}</b>` : ''}` : `Starting the ${esc(x.name)} sign-in…`}</div><span class="sp"></span>${x.url && x.state !== 'failed' ? '<button class="btn sm" data-xp="open">Open page</button>' : ''}<button class="btn sm ghost" data-xp="cancel">${x.state === 'failed' ? 'Close' : 'Cancel'}</button></div>`).join('');
  // one line per account, like the Claude rows; the buttons show only for the row you click
  const list = XA.list.flatMap((p) => p.accounts.map((a) => ({ p, a })));
  box.innerHTML = pend + (list.length ? '<div class="xa-h">Other AIs</div>' : '') + list.map(({ p, a }) => {
    const st = !a.enabled ? ['off', ''] : !a.signedIn ? ['not signed in', 'bad'] : a.cooldownUntil ? ['back ' + resetLabel(a.cooldownUntil), 'bad'] : ['ready', 'ok'];
    const open = XA.open === a.id;
    const btns = !open ? '' : `<div class="btns">${p.id === 'gemini' && !a.signedIn ? '<button class="btn primary" data-xa="login">Open Antigravity</button>' : ''}<button class="btn" data-xa="test"${p.installed ? '' : ' disabled'}>Test</button><button class="btn" data-xa="toggle">${a.enabled ? 'Disable' : 'Enable'}</button><button class="btn" data-xa="rename">Rename</button>${a.cooldownUntil ? '<button class="btn" data-xa="uncool">Try again now</button>' : ''}<button class="btn danger" data-xa="remove">Remove</button></div>`;
    const name = `<span class="dotc" style="background:${esc(p.color)}"></span><b title="${esc(a.label)}">${esc(a.label.split('@')[0])}</b><span class="tag">${esc(p.name)}</span>`;
    // with its limits: the same columns as the Claude rows (5-hour, week, Fable, resets by)
    const u = a.enabled && a.signedIn && a.usage;
    const at = (w) => (w && w.resetsAt > Date.now() ? resetLabel(w.resetsAt) : '');
    const head = u
      ? `<div class="r1 q"><span class="rp-name">${name}</span><span class="rp-five">${pctCell(u.five)}${at(u.five) ? `<small class="rp-till">↻ ${esc(at(u.five))}</small>` : ''}</span>${pctCell(u.week)}${pctCell()}<span class="rp-when">${esc(at(u.week) || '—')}</span><span class="xst ${st[1]}">${esc(st[0])}</span></div>`
      : `<div class="r1">${name}<span class="xst ${st[1]}">${esc(st[0])}</span></div>`;
    return `<div class="xa${a.enabled ? '' : ' off'}${open ? ' open' : ''}" data-aid="${esc(a.id)}">${head}${btns}</div>`;
  }).join('');
}
// The + in the Accounts header: which kind of account to add.
function xaAddMenu(anchor) {
  document.querySelectorAll('.xmenu').forEach((m) => m.remove());
  const m = document.createElement('div'); m.className = 'xmenu';
  m.innerHTML = [['claude', 'Claude', '#d97757', 'sign in in the browser'], ['codex', 'GPT', '#10a37f', 'through the Codex app'], ['gemini', 'Gemini', '#4f8df5', 'through the Antigravity app'], ['cursor', 'Cursor', '#8a8f98', 'sign in in the browser']]
    .map(([k, n, c, d]) => `<button data-add="${k}"><span class="dotc" style="background:${c}"></span><b>${n}</b><small>${d}</small></button>`).join('');
  anchor.closest('#acctPanel').appendChild(m);
  m.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-add]'); if (!b) return; m.remove();
    const k = b.dataset.add;
    if (k === 'claude') return hub.accountAdd();
    const r = await hub.extAcctAdd({ provider: k });
    if (r && r.error) return toast(r.error);
    if (r && r.opened) toast('Antigravity is opening: sign in there. Gemini shows up here by itself once you are signed in.');
    xaLoad();
  });
  setTimeout(() => document.addEventListener('mousedown', function off(ev) { if (!ev.target.closest('.xmenu')) { m.remove(); document.removeEventListener('mousedown', off); } }), 0);
}
$('btnAddAny').onclick = (e) => { e.stopPropagation(); xaAddMenu(e.currentTarget); };
$('extAccts').addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  e.stopPropagation();
  if (!b) { const c = e.target.closest('.xa'); if (c && !e.target.closest('input')) { XA.open = XA.open === c.dataset.aid ? null : c.dataset.aid; xaRender(); } return; }
  const pe = b.closest('.xpend');
  if (pe) { const x = XA.pending.find((y) => y.id === pe.dataset.pid); if (b.dataset.xp === 'open' && x) hub.extAcctOpen(x.url); if (b.dataset.xp === 'cancel') await hub.extAcctCancel(pe.dataset.pid); return xaLoad(); }
  const card = b.closest('.xa'); if (!card) return; const id = card.dataset.aid;
  const a = XA.list.flatMap((p) => p.accounts).find((x) => x.id === id); if (!a) return;
  switch (b.dataset.xa) {
    case 'login': { const r = await hub.extAcctLogin(id); if (r && r.error) toast(r.error); break; }
    case 'toggle': await hub.extAcctUpdate(id, { enabled: !a.enabled }); break;
    case 'uncool': await hub.extAcctUpdate(id, { clearCooldown: true }); break;
    case 'rename': { card.querySelector('.r1 b').outerHTML = `<input class="xren" value="${esc(a.label)}" maxlength="40">`; const i = card.querySelector('.xren'); i.focus(); i.select(); const done = async (save) => { if (save && i.value.trim()) await hub.extAcctUpdate(id, { label: i.value.trim() }); xaLoad(); }; i.onkeydown = (k) => { if (k.key === 'Enter') done(true); if (k.key === 'Escape') done(false); }; i.onblur = () => done(true); return; }
    case 'remove': if (!await askHere('Confirm remove')) return; await hub.extAcctRemove(id); break;
    case 'test': { b.disabled = true; b.textContent = 'Testing…'; await hub.extTest(id); break; }
  }
  xaLoad();
});
$('acctToggle').onclick = (e) => { e.stopPropagation(); $('acctPanel').hidden = !$('acctPanel').hidden; $('acctDock').classList.toggle('open', !$('acctPanel').hidden); if (!$('acctPanel').hidden) xaLoad(); };
document.addEventListener('mousedown', (e) => { if (!$('acctPanel').hidden && !e.target.closest('#acctDock')) { $('acctPanel').hidden = true; $('acctDock').classList.remove('open'); } });

// ---------- sidebar: chats ----------
// Your own sections, the Scheduled group (one chat per repeating task) and the Archive. A chat goes where its top
// chat goes, so forks and task chats stay under it.
// Chats with the same name show once: older ones fold under the one in use (TWIN, worked out on every redraw).
const SECS = () => S.sections || [];
var TWIN = {};
const rootOf = (s) => { let x = s; for (let n = 0; x && x.parentId && sess(x.parentId) && n < 20; n++) x = sess(x.parentId); return x || s; }; // real parents: what an action applies to
const par = (s) => (s.parentId && sess(s.parentId) ? s.parentId : TWIN[s.id] || null);
const homeOf = (s) => { let x = s; for (let n = 0; x && n < 20; n++) { const p = par(x); if (!p) break; x = sess(p); } return x || s; }; // where it is shown
const secOf = (s) => { const r = homeOf(s); return r && r.sectionId && SECS().some((x) => x.id === r.sectionId) ? r.sectionId : ''; };
const taskOf = (s) => (s.schedId && (S.sched || []).find((t) => t.id === s.schedId)) || null;
function nextTxt(t) { // when a schedule runs next, short: 21:30 today, else the day too
  if (!t.next) return 'paused';
  const d = new Date(t.next), hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }), days = Math.round((new Date(t.next).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 864e5);
  return days <= 0 ? hm : (days < 7 ? d.toLocaleDateString([], { weekday: 'short' }) : d.toLocaleDateString([], { day: 'numeric', month: 'short' })) + ' ' + hm;
}
const taskTip = (t) => t.when + (t.next ? ', next ' + new Date(t.next).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }) : ', paused');
// A schedule without a chat of its own: it has not run yet, its chat was deleted, or it writes in another chat.
function taskRow(t) {
  const s = t.sid && sess(t.sid);
  return `<div class="trow${t.on ? '' : ' off'}" data-task="${esc(t.id)}" title="${esc(t.title + '\n' + taskTip(t) + '\n' + (s ? 'Runs in the chat “' + s.title + '”: click to open it' : 'No chat yet: click to see the schedule'))}"><span class="tic">${ic('clock', 12)}</span><span class="ttl">${esc(t.title)}</span><span class="nx">${esc(nextTxt(t))}</span></div>`;
}
const zoneAttr = (s) => { const r = homeOf(s), u = secOf(s), z = rootOf(s).archived ? 'arch' : !u && r.schedId ? 'sched' : ''; return (u ? ` data-usec="${u}"` : '') + (z ? ` data-zone="${z}"` : ''); };
function findTwins(list) {
  TWIN = {}; const g = {}, rank = (s) => (s.pinned ? 0 : s.status === 'running' ? 1 : needsYou(s) ? 2 : 3);
  for (const s of list) {
    const nm = (s.title || '').trim().toLowerCase(); if (!nm || rootOf(s).archived) continue;
    // Group top-level chats across folders/sections so identical titles collapse under the active/pinned/newest copy.
    const k = (s.parentId && sess(s.parentId) ? s.parentId : 'root') + '|' + nm;
    (g[k] = g[k] || []).push(s);
  }
  for (const l of Object.values(g)) if (l.length > 1) { l.sort((a, b) => rank(a) - rank(b) || (b.updatedAt || 0) - (a.updatedAt || 0)); l.slice(1).forEach((s) => { TWIN[s.id] = l[0].id; }); }
  // a live view of a conversation the hub already lists (same conversation id) sits under that chat
  const conv = {}; for (const s of list) if (s.cliSessionId && !s.mirror && !rootOf(s).archived) conv[s.cliSessionId] = s.id;
  for (const s of list) if (s.mirror && s.cliSessionId && conv[s.cliSessionId] && conv[s.cliSessionId] !== s.id && !TWIN[s.id] && !rootOf(s).archived) TWIN[s.id] = conv[s.cliSessionId];
}
function shortAge(ts) {
  if (!ts) return '';
  const m = Math.max(0, Math.floor((Date.now() - ts) / 60000));
  if (m < 1) return 'now';
  if (m < 60) return m + 'm';
  const h = Math.floor(m / 60);
  if (h < 24) return h + 'h';
  const d = Math.floor(h / 24);
  if (d < 14) return d + 'd';
  return Math.floor(d / 7) + 'w';
}
function sessRow(s, depth, kd, dup) {
  const a = acct(s.accountId);
  const kind = TWIN[s.id] ? '<span class="kindtag" title="An older chat with the same name">earlier</span>' : s.kind === 'swarm' ? '<span class="kindtag">split</span>' : s.kind === 'subagent' || s.toolUseId || (s.role === 'github' && depth) ? '<span class="kindtag">agent</span>' : s.kind === 'delegate' ? '<span class="kindtag">task</span>' : '';
  const model = s.model ? tierName(s.model) : '';
  const age = s.status === 'running' ? '' : shortAge(s.updatedAt || s.createdAt);
  const drag = !depth && !dup && s.kind !== 'subagent' ? ' draggable="true"' : '';
  return `<div class="srow${s.id === cur ? ' sel' : ''}${depth ? ' child' : ''}${dup ? ' dup' : ''}${MSEL.has(s.id) ? ' msel' : ''}${window.UNREAD && window.UNREAD.has(s.id) ? ' unread' : ''}" data-sid="${s.id}"${zoneAttr(s)} data-pid="${S.projects.some((p) => p.id === s.projectId) ? s.projectId : ''}"${drag} style="padding-left:${9 + depth * 14}px;--d:${depth}"><span class="st ${s.asking && s.status !== 'running' ? 'asking' : s.status}"${s.asking ? ` title="Waiting for your answer: ${esc(s.asking.text)}"` : ''}><i></i></span><span class="ttl" title="${esc(s.asking ? 'Waiting for your answer: ' + s.asking.text : s.title)}">${kind}${esc(s.title)}</span>${s.priority ? `<span class="priob" title="Priority: gets Unreal before other chats">${ic('bolt', 12)}</span>` : ''}${s.manages && SECS().some((x) => x.id === s.manages) ? `<span class="tag" title="You let this chat manage the chats in ${esc(SECS().find((x) => x.id === s.manages).name)}: write to them, set their model, archive them. Right-click to change.">manages</span>` : ''}${s.asking && s.status !== 'running' ? '<span class="asktag">needs you</span>' : ''}${s.queued ? `<span class="m">+${s.queued}</span>` : ''}<span class="m mdl">${esc(model)}</span>${taskOf(s) && !depth ? `<span class="nx" title="${esc(taskTip(taskOf(s)))}">${esc(nextTxt(taskOf(s)))}</span>` : age ? `<span class="m age" title="Last active ${esc(new Date(s.updatedAt || s.createdAt).toLocaleString())}">${esc(age)}</span>` : ''}${a ? `<span class="ac" style="background:${a.color}" title="${esc(a.label)}"></span>` : ''}${kd ? `<button class="kidt${kd.open ? ' open' : ''}${kd.busy && !kd.open ? ' busy' : ''}" data-kids="1" title="${kd.open ? 'Hide' : 'Show'} ${kd.n} nested chat${kd.n > 1 ? 's' : ''}${kd.dups ? ` (${kd.dups} earlier duplicate${kd.dups > 1 ? 's' : ''})` : ''}">${kd.dups && !kd.open ? '+' + kd.n : kd.n}${ic('chevDown', 11)}</button>` : ''}${depth ? '<span class="pinsp"></span>' : `<button class="pinb${s.pinned ? ' on' : ''}" data-pin="1" title="${s.pinned ? 'Unpin' : 'Pin to top'}">${ic('pin', 13)}</button>`}</div>`;
}
// Sorting / grouping / pinning. Pins live on the chat (state.json), the view choice in this window.
const VIEW = Object.assign({ sort: 'active', group: 'folder', filter: 'all' }, (() => { try { return JSON.parse(localStorage.getItem('treeView') || '{}'); } catch { return {}; } })());
const SORTS = { active: 'Active first', recent: 'Last active', created: 'Newest created', name: 'Name A–Z', manual: 'My order' };
const GROUPS = { folder: 'By folder', status: 'By status', none: 'No groups' };
const KIDS = { open: new Set(JSON.parse(localStorage.getItem('kidsOpen') || '[]')), shut: new Set(JSON.parse(localStorage.getItem('kidsShut') || '[]')) }; // chats whose task chats are shown / folded
const OLD_OPEN = { v: localStorage.getItem('idleOldOpen') === '1' };
const needsYou = (s) => !!s.asking && s.status !== 'running';
const statusRank = (s) => (needsYou(s) ? 0 : s.status === 'running' ? 1 : s.status === 'error' ? 2 : 3);
// Chats at work float to the top of their section, folder or group by themselves, whatever the order is: first the
// ones waiting for your answer, then the working ones. A chat counts when one under it (subagent, task) is at work.
function activeRanks() {
  const out = new Map();
  for (const s of S.sessions) {
    if (s.status !== 'running' && !needsYou(s)) continue;
    const r = statusRank(s);
    for (let x = s, n = 0; x && n < 20; x = sess(par(x)), n++) out.set(x.id, Math.min(r, out.has(x.id) ? out.get(x.id) : 2));
  }
  return out;
}
function sortChats(list, plain) {
  const by = VIEW.sort;
  const cmp = by === 'name' ? (a, b) => (a.title || '').localeCompare(b.title || '', undefined, { numeric: true, sensitivity: 'base' })
    : by === 'manual' ? (a, b) => (a.ord == null ? -1 : a.ord) - (b.ord == null ? -1 : b.ord) || (b.updatedAt || 0) - (a.updatedAt || 0) // your own order (drag); new chats on top
    : by === 'created' ? (a, b) => (b.createdAt || 0) - (a.createdAt || 0)
    : by === 'recent' ? (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)
    : (a, b) => Math.min(statusRank(a), 2) - Math.min(statusRank(b), 2) || (b.updatedAt || 0) - (a.updatedAt || 0);
  if (plain) return list.slice().sort(cmp); // without the floating: what a drag writes down
  const act = activeRanks(), top = (s) => (act.has(s.id) ? act.get(s.id) : 2);
  return list.slice().sort((a, b) => top(a) - top(b) || cmp(a, b));
}
function renderTreeBar() {
  $('btnSort').innerHTML = `${ic('sort', 14)}<span>${esc(SORTS[VIEW.sort])}${VIEW.group !== 'folder' ? ' · ' + esc(GROUPS[VIEW.group]) : ''}</span>${ic('chevDown', 12)}`;
}
// While a name is being typed in the list, the list is left alone. In the background (nobody can be typing) it is still
// redrawn, and the box is put back exactly as it was.
const PRESS = { on: false, dirty: false };
function pressEnd() { if (!PRESS.on) return; PRESS.on = false; setTimeout(() => { if (PRESS.dirty) { PRESS.dirty = false; renderTree(); } }, 0); } // after the click has been handled
$('tree').addEventListener('pointerdown', (e) => { if (e.button === 0) PRESS.on = true; });
for (const t of ['pointerup', 'pointercancel', 'dragend', 'blur']) window.addEventListener(t, pressEnd, true);
const FAR = { on: false }; // true while the list is drawn from another computer's chats (remote-tab.js)
function renderTree() {
  document.documentElement.dataset.drawn = '1'; // the window is not empty (engine/blankguard.js)
  if (PRESS.on) { PRESS.dirty = true; return; }
  if (VIEW.filter === 'remote' && typeof RemoteTab !== 'undefined' && RemoteTab && !$('search').value.trim()) return RemoteTab.draw();
  $('tree').classList.remove('far');
  if (!REN.sid) return renderTree0();
  if (document.hasFocus()) { REN.dirty = true; return; }
  const i = renameInput(), snap = i ? { sid: REN.sid, value: i.value, sel: [i.selectionStart, i.selectionEnd] } : null;
  renderTree0();
  const row = snap && sess(snap.sid) && document.querySelector(`#tree .srow[data-sid="${snap.sid}"]`);
  if (row && row.offsetParent && renameBox(row, snap.sid, snap.value, snap.sel)) return;
  REN.sid = null; REN.row = null; renameOff();
}
function renderTree0() {
  renderTreeBar();
  const q = $('search').value.trim().toLowerCase();
  let html = '';
  if (q) {
    const hits = sortChats(S.sessions.filter((s) => (s.title || '').toLowerCase().includes(q)));
    html = hits.length ? hits.map((s) => sessRow(s, 0)).join('') : '<div class="empty-side">No chats match.</div>';
    keepScroll($('tree'), () => { $('tree').innerHTML = html; }); return;
  }
  const tree = (list) => {
    const kids = {}; list.forEach((s) => { const p = par(s); if (p) kids[p] = (kids[p] || []).concat(s); });
    let h = ''; const busy = (k) => k.status === 'running' || needsYou(k) || k.id === cur || (kids[k.id] || []).some(busy);
    // Keep nested duplicate ("earlier") chats collapsed unless explicitly opened; show active/current children always.
    const walk = (s, d) => {
      const act = activeRanks(), top = (k) => (act.has(k.id) ? act.get(k.id) : 2);
      const ks = (kids[s.id] || []).sort((a, b) => top(a) - top(b) || a.createdAt - b.createdAt);
      const dups = ks.filter((k) => TWIN[k.id]).length;
      const open = KIDS.open.has(s.id) || (!KIDS.shut.has(s.id) && ks.length <= 2 && !dups);
      h += sessRow(s, d, ks.length ? { n: ks.length, open, dups, busy: ks.some(busy) } : null);
      // Folded by you: all of them go. Folded only because there are many: the working and the open one stay in view.
      (open ? ks : KIDS.shut.has(s.id) ? [] : ks.filter(busy)).forEach((k) => walk(k, d + 1));
    };
    sortChats(list.filter((s) => !par(s))).forEach((s) => walk(s, 0));
    return h;
  };
  const every = S.sessions.filter((s) => !DEL.has(s.id));
  for (const id of [...MSEL]) if (!sess(id) || DEL.has(id)) MSEL.delete(id);
  findTwins(every);
  const liveAll = every.filter((s) => !rootOf(s).archived), archived = every.filter((s) => rootOf(s).archived);
  const rootLive = liveAll.filter((s) => !par(s));
  const cActive = rootLive.filter((s) => s.status === 'running' || needsYou(s)).length;
  const cErr = rootLive.filter((s) => !needsYou(s) && s.status === 'error').length;
  const cIdle = rootLive.filter((s) => !needsYou(s) && s.status !== 'running' && s.status !== 'error').length;
  const dupIds = Object.keys(TWIN).filter((id) => { const s = sess(id); return s && !rootOf(s).archived && s.status !== 'running' && !needsYou(s) && !s.pinned; });
  const tf = $('treeFilters');
  if (tf && !FAR.on) {
    const f = VIEW.filter || 'all';
    const chip = (id, lbl, cnt, cls = '') => `<button class="tf-chip ${cls}${f === id ? ' on' : ''}" data-tf="${id}" title="Show ${lbl.toLowerCase()} chats">${cls ? '<i></i>' : ''}${lbl}${cnt != null ? `<b>${cnt}</b>` : ''}</button>`;
    tf.innerHTML = chip('all', 'All', rootLive.length) +
      chip('active', 'Active', cActive, cActive ? 'act' : '') +
      (cErr || f === 'error' ? chip('error', 'Failed', cErr, 'err') : '') +
      chip('idle', 'Idle', cIdle, 'idl') +
      (typeof RemoteTab !== 'undefined' && RemoteTab ? chip('remote', 'Remote', RemoteTab.chats() || null) : '');
  }
  const matchFilter = (s) => {
    const f = VIEW.filter || 'all';
    if (f === 'all') return true;
    const h = homeOf(s);
    if (f === 'active') return h.status === 'running' || needsYou(h);
    if (f === 'error') return !needsYou(h) && h.status === 'error';
    if (f === 'idle') return !needsYou(h) && h.status !== 'running' && h.status !== 'error';
    return true;
  };
  const live = liveAll.filter(matchFilter);
  // A pinned chat shows in Pinned AND stays in its own section, marked with a pin (asked 2026-12-22). Elsewhere: Pinned only.
  const pinRoot = (s) => { for (let x = s, n = 0; x && n < 20; x = sess(par(x)), n++) if (x.pinned) return true; return false; };
  const pinned = live.filter(pinRoot), rest0 = live.filter((s) => !pinRoot(s));
  const inSec = (id) => live.filter((s) => secOf(s) === id), sched = rest0.filter((s) => !secOf(s) && homeOf(s).schedId);
  const rest = rest0.filter((s) => !secOf(s) && !homeOf(s).schedId);
  // Every section folds: click its header. The count stays visible open or closed.
  const ico = (name, sz = 11) => `<span class="sico">${ic(name, sz)}</span>`;
  const liveCount = (l) => l.filter((s) => !par(s) && (homeOf(s).status === 'running' || needsYou(homeOf(s)))).length;
  const sec = (key, cls, label, n, extra = '', icon = '', live = 0) => {
    const isC = collapsed.has(key);
    const lv = isC && live ? `<span class="slive" title="${live} active">${live}</span>` : '';
    return `<div class="sec tog ${cls}${isC ? ' closed' : ''}" data-sec="${key}" title="Click to ${isC ? 'show' : 'hide'}"><span class="chev">${ic('chevDown', 12)}</span>${icon ? ico(icon, 11) : ''}<span class="nm">${label}</span>${lv}${n != null ? `<span class="cnt">${n}</span>` : ''}${extra}</div>`;
  };
  const body = (key, h) => (collapsed.has(key) ? '' : h);
  const grp = (cls, head, inner, isC) => `<div class="tgroup ${cls}${isC ? ' closed' : ''}">${head}${isC ? '' : `<div class="tgroup-body">${inner}</div>`}</div>`;
  const roots = (l) => l.filter((s) => !par(s)).length;
  const renderIdleBuckets = (idleList) => {
    const now = Date.now(), DAY = 86400000, WEEK = 7 * DAY;
    const isOld = (s) => (now - (homeOf(s).updatedAt || homeOf(s).createdAt || 0)) > WEEK;
    const isToday = (s) => (now - (homeOf(s).updatedAt || homeOf(s).createdAt || 0)) <= DAY;
    const today = idleList.filter(isToday);
    const week = idleList.filter((s) => !isToday(s) && !isOld(s));
    const older = idleList.filter(isOld);
    const oldRootIds = older.filter((s) => !par(s) && !s.pinned).map((s) => s.id);
    let out = '';
    if (today.length) out += sec('s:st:Idle:today', 'sub', 'Today', roots(today)) + body('s:st:Idle:today', tree(today));
    if (week.length) out += sec('s:st:Idle:week', 'sub', 'This week', roots(week)) + body('s:st:Idle:week', tree(week));
    if (older.length) {
      const archBtn = oldRootIds.length ? `<button class="sec-act" data-archold="1" title="Archive ${oldRootIds.length} idle chat${oldRootIds.length > 1 ? 's' : ''} older than 7 days (nothing deleted)">Archive</button>` : '';
      out += `<div class="sec tog sub${OLD_OPEN.v ? '' : ' closed'}" data-sec="s:st:Idle:old" title="Click to ${OLD_OPEN.v ? 'hide' : 'show'}"><span class="chev">${ic('chevDown', 12)}</span><span class="nm">Older (&gt; 7d)</span><span class="cnt">${roots(older)}</span>${archBtn}</div>` + (OLD_OPEN.v ? tree(older) : '');
    }
    return out;
  };
  if (MSEL.size) html += `<div class="selbar"><b>${MSEL.size} selected</b><span class="sp"></span><button data-selact="move" title="Move the selected chats to a section">${ic('bookmark', 13)}Move to section</button><button data-selact="menu" title="More">${ic('dots', 14)}</button><button data-selact="clear" title="Clear the selection (Esc)">${ic('x', 13)}</button></div>`;
  // Scheduled sits above Pinned (asked 2026-12-18): one row per repeating task
  // and one for every schedule that has no chat there (asked 2026-12-22: all of them must show), soonest first.
  const inGroup = new Set(sched.map((s) => s.schedId)), bare = VIEW.filter && VIEW.filter !== 'all' ? [] : (S.sched || []).filter((t) => !inGroup.has(t.id));
  if (sched.length || bare.length) {
    const own = sched.filter((s) => !par(s)), when = (t) => (t && t.next) || Infinity;
    const rows = own.map((s) => ({ at: when(taskOf(s)), h: tree(sched.filter((x) => homeOf(x) === s)) })).concat(bare.map((t) => ({ at: when(t), h: taskRow(t) }))).sort((a, b) => a.at - b.at);
    html += grp('g-sched', sec('s:sched', 'schedsec', 'Scheduled', rows.length, '', 'clock', liveCount(sched)), rows.map((r) => r.h).join(''), collapsed.has('s:sched'));
  }
  if (pinned.length) html += grp('g-pin', sec('s:pin', 'pinsec', 'Pinned', roots(pinned), '', 'pin', liveCount(pinned)), tree(pinned), collapsed.has('s:pin'));
  let usecHtml = '';
  for (const x of SECS()) { // your sections, in your order
    const l = inSec(x.id), key = 'u:' + x.id, c = collapsed.has(key), lv = liveCount(l);
    if (VIEW.filter !== 'all' && !l.length) continue;
    const fold = S.projects.find((p) => p.id === x.folderId);
    const head = `<div class="sec tog usec${c ? ' closed' : ''}" data-sec="${key}" data-usec="${x.id}" draggable="true" title="Click to ${c ? 'show' : 'hide'} · drop chats here · right-click to rename${fold ? '\nFolder: ' + esc(fold.path) : ''}"><span class="chev">${ic('chevDown', 12)}</span>${ico(fold ? 'folder' : 'bookmark', 11)}<span class="nm">${esc(x.name)}</span>${c && lv ? `<span class="slive" title="${lv} active">${lv}</span>` : ''}<span class="cnt">${roots(l)}</span><button class="x ufold" data-uact="folder" title="${fold ? 'Folder: ' + esc(fold.path) + ' · click to change' : 'Choose a folder for this section'}">${ic(fold ? 'folder' : 'folderPlus', 13)}</button><button class="x uchat" data-uact="chat" title="New chat in ${esc(x.name)}">${ic('chat', 13)}</button></div>`;
    usecHtml += grp('g-usec', head, tree(l) || '<div class="empty-side secempty" data-usec="' + x.id + '">Drop chats here, or right-click → Move to section</div>', c);
  }
  if (usecHtml || VIEW.filter === 'all') html += `<div class="tdiv"><span>Your sections</span><button data-addsec title="New section">${ic('plus', 13, 2.2)}</button></div>` + usecHtml;
  if (VIEW.group === 'status' || VIEW.filter === 'idle') {
    const G = [['Needs you', (s) => needsYou(s), 'need', 'alert'], ['Working', (s) => !needsYou(s) && s.status === 'running', 'work', 'bolt'], ['Failed', (s) => !needsYou(s) && s.status === 'error', 'err', 'alert'], ['Idle', (s) => !needsYou(s) && s.status !== 'running' && s.status !== 'error', 'idl', 'clock']];
    for (const [name, fn, cls, icn] of G) {
      const l = rest.filter((s) => fn(homeOf(s)));
      if (!l.length) continue;
      const key = 's:st:' + name;
      if (name === 'Idle') html += grp('g-st g-idl', sec(key, cls, name, roots(l), '', icn), renderIdleBuckets(l), collapsed.has(key));
      else html += grp('g-st g-' + cls, sec(key, cls, name, roots(l), '', icn), tree(l), collapsed.has(key));
    }
  } else if (VIEW.group === 'none') {
    if (rest.length) html += grp('g-loose', sec('s:chats', 'loose', 'Chats', roots(rest), '', 'chat', liveCount(rest)), tree(rest), collapsed.has('s:chats'));
  } else {
    const loose = rest.filter((s) => !s.projectId || !S.projects.some((p) => p.id === s.projectId));
    let foldHtml = '';
    for (const p of S.projects) {
      const all = rest.filter((s) => s.projectId === p.id);
      // A folder whose chats all sit in sections or the Archive is not listed; a newly added, unused one is.
      if (!all.length && (VIEW.filter !== 'all' || S.sessions.some((s) => s.projectId === p.id) || SECS().some((x) => x.folderId === p.id || (x.projects || []).includes(p.id)))) continue;
      const isC = collapsed.has(p.id), lv = liveCount(all);
      const head = `<div class="sec proj${isC ? ' closed' : ''}" data-pid="${p.id}" draggable="true" title="${esc(p.path)}\nClick to ${isC ? 'show' : 'hide'} its chats · drag to move the folder"><span class="chev">${ic('chevDown', 12)}</span>${ico('folder', 11)}<span class="nm">${esc(p.name)}</span>${isC && lv ? `<span class="slive" title="${lv} active">${lv}</span>` : ''}<span class="cnt">${roots(all)}</span><button class="x" data-act="new" title="New chat in this folder">${ic('plus', 13)}</button><button class="x" data-act="open" title="Open folder">${ic('ext', 12)}</button><button class="x" data-act="rm" title="Remove from Claude Hub">${ic('x', 12)}</button></div>`;
      foldHtml += grp('g-proj', head, tree(all) || '<div class="empty-side">No chats yet</div>', isC);
    }
    if (loose.length || (S.projects.length && DRAG.sid)) {
      const lc = collapsed.has('s:loose') && !DRAG.sid, lv = liveCount(loose);
      const head = `<div class="sec tog loose${lc ? ' closed' : ''}" data-pid="" data-sec="s:loose" title="Click to ${lc ? 'show' : 'hide'}"><span class="chev">${ic('chevDown', 12)}</span>${ico('chat', 11)}<span class="nm">${S.projects.length ? 'No folder' : 'Chats'}</span>${lc && lv ? `<span class="slive" title="${lv} active">${lv}</span>` : ''}<span class="cnt">${roots(loose)}</span></div>`;
      foldHtml += grp('g-loose', head, tree(loose), lc);
    }
    if (foldHtml) html += `<div class="tdiv"><span>${S.projects.length ? 'Folders' : 'Chats'}</span></div>` + foldHtml;
  }
  if (VIEW.filter === 'all' && archived.length) { // closed unless you open it: chats moved out of the way, nothing deleted
    const ao = collapsed.has('s:arch+');
    const head = `<div class="sec tog archsec${ao ? '' : ' closed'}" data-sec="s:arch+" title="Click to ${ao ? 'hide' : 'show'} · chats moved out of the way, nothing is deleted"><span class="chev">${ic('chevDown', 12)}</span>${ico('archive', 11)}<span class="nm">Archive</span><span class="cnt">${roots(archived)}</span></div>`;
    html += grp('g-arch', head, tree(archived), !ao);
  }
  if (!html) html = VIEW.filter !== 'all' ? `<div class="empty-side">No ${VIEW.filter} chats right now.</div>` : '<div class="empty-side">Your chats appear here. Start one with New chat. Adding a project folder is optional.</div>';
  keepScroll($('tree'), () => { $('tree').innerHTML = html; });
}
const togglePin = (sid) => { const s = sess(sid); if (s) { s.pinned = !s.pinned; renderTree(); hub.sessionSet(sid, { pinned: s.pinned }); } };
async function archiveOlderIdle() {
  const cut = Date.now() - 7 * 86400000;
  const ids = S.sessions.filter((s) => !s.archived && !par(s) && !s.pinned && s.status !== 'running' && s.status !== 'error' && !needsYou(s) && (s.updatedAt || s.createdAt || 0) < cut).map((s) => s.id);
  if (!ids.length) return toast('No idle chats older than 7 days.');
  if (!await askHere(`Archive ${ids.length} chat${ids.length > 1 ? 's' : ''}`, { note: 'Idle for over 7 days. Nothing is deleted.' })) return;
  await hub.sessionsArchive(ids, true);
  toast(`Archived ${ids.length} older idle chat${ids.length > 1 ? 's' : ''}.`);
  await refreshState();
}
async function archiveDuplicateChats() {
  const every = S.sessions.filter((s) => !DEL.has(s.id));
  findTwins(every);
  const ids = Object.keys(TWIN).filter((id) => { const s = sess(id); return s && s.role !== 'manager' && s.status !== 'running' && !needsYou(s) && !s.pinned; });
  if (!ids.length) return toast('No duplicate chats to remove.');
  for (const id of ids) { try { await hub.sessionDelete(id); } catch {} }
  toast(`Deleted ${ids.length} duplicate chat${ids.length > 1 ? 's' : ''}.`);
  await refreshState();
}
if ($('treeFilters')) $('treeFilters').addEventListener('click', (e) => {
  const cl = e.target.closest('[data-cleandup]'); if (cl) { archiveDuplicateChats(); return; }
  const b = e.target.closest('[data-tf]'); if (!b) return;
  VIEW.filter = b.dataset.tf;
  localStorage.setItem('treeView', JSON.stringify(VIEW));
  renderTree();
});
$('btnSort').onclick = (e) => {
  e.stopPropagation();
  document.querySelectorAll('.wmenu').forEach((m) => m.remove());
  const r = $('btnSort').getBoundingClientRect();
  const row = (k, v, cur) => `<button data-k="${k}" data-v="${v}" class="${cur === v ? 'on' : ''}"><span class="ck">${cur === v ? ic('check', 13) : ''}</span>${esc(k === 'sort' ? SORTS[v] : GROUPS[v])}</button>`;
  const m = el(`<div class="wmenu menu sortmenu"><div class="mh">Sort</div>${Object.keys(SORTS).map((v) => row('sort', v, VIEW.sort)).join('')}<hr><div class="mh">Group</div>${Object.keys(GROUPS).map((v) => row('group', v, VIEW.group)).join('')}<hr><button data-newsec="1"><span class="ck">${ic('plus', 13)}</span>New section…</button><button data-cleandup="1"><span class="ck">${ic('archive', 13)}</span>Archive duplicates…</button><button data-archold="1"><span class="ck">${ic('clock', 13)}</span>Archive idle &gt; 7 days…</button><hr><button data-fold="1"><span class="ck"></span>Collapse all</button><button data-fold="0"><span class="ck"></span>Expand all</button></div>`);
  m.style.left = r.left + 'px'; m.style.top = r.bottom + 4 + 'px';
  m.onclick = (ev) => { const b = ev.target.closest('button'); if (!b) return; ev.stopPropagation();
    if (b.dataset.newsec) { m.remove(); newSection([...MSEL]); return; }
    if (b.dataset.cleandup) { m.remove(); archiveDuplicateChats(); return; }
    if (b.dataset.archold) { m.remove(); archiveOlderIdle(); return; }
    if (b.dataset.fold) { // "Needs you" stays open: it is the list that must not be missed
      if (b.dataset.fold === '1') ['s:pin', 's:loose', 's:chats', 's:st:Working', 's:st:Failed', 's:st:Idle'].concat(S.projects.map((p) => p.id), SECS().map((x) => 'u:' + x.id), ['s:sched']).forEach((k) => collapsed.add(k)); else collapsed.clear();
      localStorage.setItem('collapsed', JSON.stringify([...collapsed])); m.remove(); renderTree(); return;
    }
    VIEW[b.dataset.k] = b.dataset.v; localStorage.setItem('treeView', JSON.stringify(VIEW)); m.remove(); renderTree(); };
  document.body.appendChild(m);
  setTimeout(() => document.addEventListener('click', () => m.remove(), { once: true }), 0);
};
$('search').addEventListener('input', renderTree);
$('tree').addEventListener('click', (e) => {
  const ao = e.target.closest('[data-archold]'); if (ao) { e.stopPropagation(); archiveOlderIdle(); return; }
  const sa = e.target.closest('[data-selact]');
  if (sa) { e.stopPropagation(); const r = sa.getBoundingClientRect(), a = sa.dataset.selact; if (a === 'clear') { MSEL.clear(); renderTree(); } else popMenu(a === 'move' ? moveItems([...MSEL]) : selItems([...MSEL]), r.left, r.bottom + 4); return; }
  const tk = e.target.closest('[data-task]');
  if (tk) { const t = (S.sched || []).find((x) => x.id === tk.dataset.task); if (t && t.sid && sess(t.sid)) { setView('session'); openSession(t.sid); } else { setView('sched'); SC.focus = tk.dataset.task; } return; }
  const pr = e.target.closest('.proj'), sr = e.target.closest('.srow');
  const pb = e.target.closest('[data-pin]'); if (pb && sr) { e.stopPropagation(); togglePin(sr.dataset.sid); return; }
  const kb = e.target.closest('[data-kids]');
  if (kb && sr) { e.stopPropagation(); const id = sr.dataset.sid, open = kb.classList.contains('open'); (open ? KIDS.shut : KIDS.open).add(id); (open ? KIDS.open : KIDS.shut).delete(id); localStorage.setItem('kidsOpen', JSON.stringify([...KIDS.open])); localStorage.setItem('kidsShut', JSON.stringify([...KIDS.shut])); renderTree(); return; }
  if (e.target.closest('[data-addsec]')) { newSection([]); return; }
  const ua = e.target.closest('[data-uact]');
  if (ua) {
    const id = ua.closest('.usec').dataset.usec, x = SECS().find((y) => y.id === id), r = ua.getBoundingClientRect(); if (!x) return;
    if (ua.dataset.uact === 'chat') goHome(x.folderId, id); else popMenu(folderItems(x.folderId, (pid) => setSecFolder(id, pid)), r.left, r.bottom + 4);
    return;
  }
  const sh = e.target.closest('.sec[data-sec]');
  if (sh) {
    const k = sh.dataset.sec;
    if (k === 's:st:Idle:old') { OLD_OPEN.v = !OLD_OPEN.v; localStorage.setItem('idleOldOpen', OLD_OPEN.v ? '1' : '0'); renderTree(); return; }
    collapsed.has(k) ? collapsed.delete(k) : collapsed.add(k); localStorage.setItem('collapsed', JSON.stringify([...collapsed])); renderTree(); return;
  }
  if (pr) {
    const pid = pr.dataset.pid, b = e.target.closest('button');
    if (b) { if (b.dataset.act === 'new') goHome(pid); else if (b.dataset.act === 'open') hub.projectOpen(pid); else if (b.dataset.act === 'rm') askHere('Confirm remove', { note: 'Files are untouched.' }).then((y) => { if (y) hub.projectRemove(pid); }); return; }
    collapsed.has(pid) ? collapsed.delete(pid) : collapsed.add(pid); localStorage.setItem('collapsed', JSON.stringify([...collapsed])); renderTree(); return;
  }
  if (sr && !e.target.closest('input.ren')) {
    // Ctrl + click picks chats one by one, Shift + click a run of them; a plain click opens the chat.
    const id = sr.dataset.sid;
    if (e.ctrlKey || e.metaKey) { MSEL.has(id) ? MSEL.delete(id) : MSEL.add(id); SEL_ANCHOR = id; renderTree(); return; }
    if (e.shiftKey) {
      const rows = [...$('tree').querySelectorAll('.srow:not(.dup)')].map((r) => r.dataset.sid), a = rows.indexOf(SEL_ANCHOR || cur), b = rows.indexOf(id);
      if (a < 0) MSEL.add(id); else for (let i = Math.min(a, b); i <= Math.max(a, b); i++) MSEL.add(rows[i]);
      renderTree(); return;
    }
    if (MSEL.size) { MSEL.clear(); renderTree(); }
    SEL_ANCHOR = id; openSession(id);
  }
});
// ---- drag: a chat onto a folder header moves it there; onto a spot between chats puts it there (your own order);
// a folder header onto another folder header moves the folder ----
const dropTarget = (e) => { const t = e.target.closest('.proj,.sec.loose,.sec.usec,.secempty'); return t ? { el: t, pid: t.dataset.pid || '', usec: t.dataset.usec || '' } : null; };
// Dropping where the chats already are does nothing.
const sameSpot = (t, sids) => sids.every((id) => { const s = sess(id); if (!s) return true; if (rootOf(s).pinned) return false; const u = secOf(s); return t.usec ? u === t.usec : !u && (S.projects.some((p) => p.id === s.projectId) ? s.projectId : '') === t.pid; });
const rootRow = (r) => { while (r && (!r.classList.contains('srow') || r.classList.contains('child'))) r = r.previousElementSibling; return r; };
const groupEnd = (r) => { while (r.nextElementSibling && r.nextElementSibling.classList.contains('srow') && r.nextElementSibling.classList.contains('child')) r = r.nextElementSibling; return r; };
// Where between the rows the dragged chat would land.
const dropSpot = (e) => {
  const r = e.target.closest('.srow'); if (!r || r.classList.contains('dup')) return null;
  const root = rootRow(r); if (!root || root.dataset.zone || (DRAG.sids || [DRAG.sid]).includes(root.dataset.sid)) return null;
  const b = root.getBoundingClientRect(), after = r !== root || e.clientY > b.top + b.height / 2;
  return { sid: root.dataset.sid, after, pid: root.dataset.pid || '', usec: root.dataset.usec || '', el: after ? groupEnd(root) : root };
};
const clearDrop = () => $('tree').querySelectorAll('.droptgt,.dropbefore,.dropafter').forEach((x) => x.classList.remove('droptgt', 'dropbefore', 'dropafter'));
$('tree').addEventListener('dragstart', (e) => {
  const u = e.target.closest('.usec[draggable]');
  if (u && !e.target.closest('.srow')) { DRAG.usecHdr = u.dataset.usec; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', 'section:' + u.dataset.usec); u.classList.add('dragging'); return; }
  const f = e.target.closest('.proj[draggable]');
  if (f && !e.target.closest('.srow')) { DRAG.proj = f.dataset.pid; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', 'folder:' + f.dataset.pid); f.classList.add('dragging'); return; }
  const r = e.target.closest('.srow[draggable]'); if (!r) return; DRAG.sid = r.dataset.sid; DRAG.from = r.dataset.pid || ''; DRAG.usec = r.dataset.usec || ''; DRAG.sids = MSEL.has(DRAG.sid) && MSEL.size > 1 ? [...new Set([...MSEL].map((id) => sess(id)).filter(Boolean).map((s) => rootOf(s).id))] : [DRAG.sid]; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', r.dataset.sid); r.classList.add('dragging'); if (!$('tree').querySelector('.sec.loose')) setTimeout(renderTree, 0);
});
$('tree').addEventListener('dragover', (e) => {
  if (DRAG.usecHdr) { // a section over another section: a line shows the side it lands on
    clearDrop(); const t = e.target.closest('.usec'); if (!t || t.dataset.usec === DRAG.usecHdr) return;
    e.preventDefault(); e.dataTransfer.dropEffect = 'move'; const b = t.getBoundingClientRect(); t.classList.add(e.clientY > b.top + b.height / 2 ? 'dropafter' : 'dropbefore'); return;
  }
  if (DRAG.proj) { // a folder over another folder: a line shows the side it lands on
    clearDrop(); const t = e.target.closest('.proj'); if (!t || t.dataset.pid === DRAG.proj) return;
    e.preventDefault(); e.dataTransfer.dropEffect = 'move'; const b = t.getBoundingClientRect(); t.classList.add(e.clientY > b.top + b.height / 2 ? 'dropafter' : 'dropbefore'); return;
  }
  if (!DRAG.sid) return; clearDrop();
  const sp = dropSpot(e);
  if (sp) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; sp.el.classList.add(sp.after ? 'dropafter' : 'dropbefore'); return; }
  const t = dropTarget(e); if (!t || sameSpot(t, DRAG.sids || [DRAG.sid])) return; e.preventDefault(); e.dataTransfer.dropEffect = 'move'; t.el.classList.add('droptgt');
});
$('tree').addEventListener('drop', async (e) => {
  if (DRAG.usecHdr) {
    const id = DRAG.usecHdr, t = e.target.closest('.usec'); DRAG.usecHdr = null; if (!t || t.dataset.usec === id) return; e.preventDefault();
    const b = t.getBoundingClientRect(), after = e.clientY > b.top + b.height / 2;
    const ids = SECS().map((x) => x.id).filter((x) => x !== id); ids.splice(ids.indexOf(t.dataset.usec) + (after ? 1 : 0), 0, id);
    S.sections.sort((x, y) => ids.indexOf(x.id) - ids.indexOf(y.id)); renderTree();
    await hub.sectionOrder(ids); await refreshState(); return;
  }
  if (DRAG.proj) {
    const pid = DRAG.proj, t = e.target.closest('.proj'); DRAG.proj = null; if (!t || t.dataset.pid === pid) return; e.preventDefault();
    const b = t.getBoundingClientRect(), after = e.clientY > b.top + b.height / 2;
    const ids = S.projects.map((p) => p.id).filter((id) => id !== pid); ids.splice(ids.indexOf(t.dataset.pid) + (after ? 1 : 0), 0, pid);
    S.projects.sort((x, y) => ids.indexOf(x.id) - ids.indexOf(y.id)); renderTree();
    await hub.projectOrder(ids); await refreshState(); return;
  }
  const sid = DRAG.sid, sids = DRAG.sids || [sid], sp = dropSpot(e); const from = DRAG.from, fromSec = DRAG.usec; DRAG.sid = null; if (!sid) return;
  if (sp && sids.length < 2) { e.preventDefault(); await placeChat(sid, sp, from, fromSec); return; }
  const t = sp ? { pid: sp.pid, usec: sp.usec } : dropTarget(e);
  if (!t || sameSpot(t, sids)) return; e.preventDefault();
  if (t.usec) { await moveTo(sids, t.usec); return; }
  if (sids.some((id) => secOf(sess(id)))) await hub.sectionMove(sids, null);
  if (sids.length > 1) { for (const id of sids) await hub.sessionFolder(id, t.pid || null); MSEL.clear(); await refreshState(); const p = S.projects.find((x) => x.id === t.pid); toast(`${sids.length} chats moved to ${p ? p.name : 'No folder'}`); return; }
  if (t.pid && collapsed.has(t.pid)) { collapsed.delete(t.pid); localStorage.setItem('collapsed', JSON.stringify([...collapsed])); }
  await hub.sessionFolder(sid, t.pid || null); await refreshState();
  const p = S.projects.find((x) => x.id === t.pid); toast(`Moved to ${p ? p.name : 'No folder'}`);
});
// Put a chat before or after another one. The order is one list for all chats, so it also holds inside every folder and group.
async function placeChat(sid, sp, from, fromSec) {
  const s = sess(sid), t = sess(sp.sid); if (!s || !t) return;
  const pinOf = (x) => { for (let y = x, n = 0; y && n < 20; y = sess(y.parentId), n++) if (y.pinned) return true; return false; };
  const tp = pinOf(t), wasPinned = !!s.pinned; let moved = '';
  // Dropped onto Pinned pins it; dropped out of Pinned (not into a section) unpins it. A section never changes the pin.
  if (tp !== wasPinned && !(sp.usec && wasPinned)) { s.pinned = tp; await hub.sessionSet(sid, { pinned: tp }); moved = tp ? 'Pinned' : 'Unpinned'; }
  if (!tp && (sp.usec || '') !== (fromSec || '')) { s.sectionId = sp.usec || null; await hub.sectionMove([sid], sp.usec || null); const x = SECS().find((y) => y.id === sp.usec); moved = x ? `Moved to ${x.name}` : 'Taken out of the section'; }
  if (!tp && !sp.usec && VIEW.group === 'folder' && sp.pid !== (from || '')) { await hub.sessionFolder(sid, sp.pid || null); const p = S.projects.find((x) => x.id === sp.pid); moved = `Moved to ${p ? p.name : 'No folder'}`; }
  const ids = sortChats(S.sessions.filter((x) => !DEL.has(x.id) && x.kind !== 'subagent'), true).map((x) => x.id).filter((id) => id !== sid);
  ids.splice(ids.indexOf(sp.sid) + (sp.after ? 1 : 0), 0, sid);
  const map = {}; ids.forEach((id, n) => { map[id] = n; const x = sess(id); if (x) x.ord = n; });
  const first = VIEW.sort !== 'manual';
  if (first) { VIEW.sort = 'manual'; localStorage.setItem('treeView', JSON.stringify(VIEW)); }
  renderTree();
  await hub.sessionsOrder(map); await refreshState();
  if (first) toast((moved ? moved + '. ' : '') + 'Chats now stay in the order you give them.\nThe sort button above the list changes that.'); else if (moved) toast(moved);
}
$('tree').addEventListener('dragend', () => { DRAG.sid = null; DRAG.proj = null; DRAG.usecHdr = null; DRAG.sids = null; clearDrop(); $('tree').querySelectorAll('.dragging').forEach((x) => x.classList.remove('dragging')); renderTree(); });
DragScroll.attach($('tree'), () => !!(DRAG.sid || DRAG.usecHdr || DRAG.proj)); // near or past the top or bottom of the list while dragging
// ---- delete: no system dialog or sound; the chat disappears with a few seconds to undo ----
function deleteSoft(sid) {
  const s = sess(sid); if (!s || DEL.has(sid)) return;
  const bar = el(`<div class="toast undobar"><span>Deleted “${esc((s.title || 'chat').slice(0, 60))}”</span><button>Undo</button></div>`);
  const finish = async () => { bar.remove(); if (!DEL.has(sid)) return; DEL.delete(sid); await hub.sessionDelete(sid); delete EV[sid]; setDraft(sid, ''); await refreshState(); };
  DEL.set(sid, setTimeout(finish, 7000));
  bar.querySelector('button').onclick = () => { clearTimeout(DEL.get(sid)); DEL.delete(sid); bar.remove(); renderTree(); };
  $('toasts').prepend(bar); // same place as every other notification: top right
  if (sid === cur) goHome();
  renderTree();
}
hub.onDeleteReq((sid) => deleteSoft(sid));
window.addEventListener('beforeunload', () => { for (const sid of DEL.keys()) hub.sessionDelete(sid); });
$('tree').addEventListener('contextmenu', (e) => {
  const r = e.target.closest('.srow');
  if (r) {
    e.preventDefault(); const id = r.dataset.sid;
    if (MSEL.size > 1 && MSEL.has(id)) return popMenu(selItems([...MSEL]), e.clientX, e.clientY, r); // the selected chats together
    if (MSEL.size && !MSEL.has(id)) { MSEL.clear(); renderTree(); }
    chatMenu(id, e.clientX, e.clientY, r); return;
  }
  const h = e.target.closest('.sec');
  if (h) { e.preventDefault(); popMenu(h.dataset.usec ? secItems(h.dataset.usec) : [['New section…', () => newSection([...MSEL]), 'plus']], e.clientX, e.clientY); }
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && MSEL.size && !document.querySelector('.wmenu') && !REN.sid && $('askModal').hidden) { MSEL.clear(); renderTree(); } });
$('tree').addEventListener('dblclick', (e) => { const r = e.target.closest('.srow'); if (!r || e.target.closest('input,button,[data-pin],[data-kids]')) return; e.preventDefault(); renameHere(r.dataset.sid); });

// ---------- drafts (per chat, survive restarts) ----------
// Also written to a file as you type or dictate (uistate.js): the window's own storage is saved late, and a restart lost
// what had just been said. It also tells an update whether you are busy writing, so that it waits.
let uiT = null, uiReady = false, editedAt = 0;
function pushUi() {
  if (!uiReady || uiT) return;
  uiT = setTimeout(() => {
    uiT = null; const box = $('input');
    hub.uiSave({ drafts: draft, att: ATT, place: { id: cur, homeFolder, homeSec, folder: $('selFolder').value }, caret: [box.selectionStart, box.selectionEnd],
      typing: !!(box.value.trim() || (ATT[curKey()] || []).length), mic: !!(MIC.on || MIC.finishing), editedAt, beat: Date.now() });
  }, 80);
}
let draftT = null;
function persistDrafts() { pushUi(); clearTimeout(draftT); draftT = setTimeout(() => { try { localStorage.setItem('drafts', JSON.stringify(draft)); } catch {} }, 300); }
function setDraft(key, text) { if (text) draft[key] = text; else delete draft[key]; persistDrafts(); }
function saveDraft() { if (!MIC.on) setDraft(curKey(), $('input').value); }
function autosize() { const t = $('input'); t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight, window.innerHeight * 0.4) + 'px'; }
// Write text into a chat's composer: the visible box if that chat is open, else its saved draft.
function setComposer(key, text) { editedAt = Date.now(); if (key === curKey()) { $('input').value = text; autosize(); syncSendBtn(); } setDraft(key, text); }

// ---------- navigation ----------
let homeFolder = null, homeSec = null; // the folder and the section a new chat goes to
function goHome(pid, secId) {
  if (typeof RemoteTab !== 'undefined' && RemoteTab) RemoteTab.close(); // its panel lies over this page
  saveDraft(); ++openTok; if (cur) { setEffort('medium'); setUltra(false); } cur = null; homeFolder = pid || null; homeSec = secId || null; if (secId && !pid) $('selFolder').value = ''; setView('session');
  renderTree(); syncControls(); renderTranscript();
  $('input').value = draft.new || ''; autosize(); renderAtt(); updateRoute(); $('input').focus();
}
async function openSession(id) {
  if (typeof RemoteTab !== 'undefined' && RemoteTab) RemoteTab.close();
  if (!sess(id)) return;
  if (cur !== id) saveDraft();
  const tok = ++openTok; cur = id; setView('session');
  renderTree(); syncControls();
  $('input').value = draft[id] || ''; autosize(); renderAtt();
  if (!EV[id]) {
    $('transcript').innerHTML = '';
    BUF[id] = BUF[id] || [];
    const evs = await hub.events(id);
    const seen = new Set(evs.map((e) => e.t + e.k));
    EV[id] = evs.concat((BUF[id] || []).filter((e) => !seen.has(e.t + e.k)));
    delete BUF[id];
  }
  if (tok !== openTok) return; // the user has since opened something else
  renderTranscript(); updateRoute(); if (typeof ui2Sync === 'function') ui2Sync();
}
// Live view of a slot chat: say plainly what it is doing right now, from the slot (the chat's text can be older).
const clock = (t) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
// Every question is asked where the click was, by a button there: no pop-up boxes. Resolves true, or the typed text
// with opts.input; false when clicked elsewhere, Escape, or left alone.
let askAt = { x: 200, y: 200, el: null }, askDrop = null;
document.addEventListener('pointerdown', (e) => { if (!e.target.closest('.askhere')) askAt = { x: e.clientX, y: e.clientY, el: e.target }; }, true);
function askHere(yes, opts = {}) {
  if (askDrop) askDrop(false);
  return new Promise((resolve) => {
    const typed = opts.input != null;
    const m = el(`<div class="askhere">${opts.note ? `<span class="ah-n">${esc(opts.note)}</span>` : ''}${typed ? '<input spellcheck="false">' : ''}<div class="ah-b"><button class="ah-y">${esc(yes)}</button><button class="ah-x" title="Cancel">${ic('x', 13)}</button></div></div>`);
    (askAt.el && askAt.el.closest('dialog[open]') || document.body).appendChild(m);
    const r = m.getBoundingClientRect();
    m.style.left = Math.max(8, Math.min(askAt.x - 30, innerWidth - r.width - 8)) + 'px';
    m.style.top = Math.max(8, Math.min(askAt.y - r.height + 16, innerHeight - r.height - 8)) + 'px';
    const out = (e) => { if (!m.contains(e.target)) done(false); };
    const key = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(false); } else if (typed && e.key === 'Enter' && m.contains(e.target)) { e.preventDefault(); done(input.value.trim()); } };
    const timer = typed ? 0 : setTimeout(() => done(false), 10000), born = Date.now();
    const done = (v) => { askDrop = null; clearTimeout(timer); document.removeEventListener('pointerdown', out, true); document.removeEventListener('keydown', key, true); m.remove(); resolve(v); };
    askDrop = done;
    const input = m.querySelector('input');
    if (typed) { input.value = opts.input; setTimeout(() => { input.focus(); input.select(); }, 0); }
    m.querySelector('.ah-y').onclick = (e) => { e.stopPropagation(); if (typed) done(input.value.trim()); else if (Date.now() - born > 350) done(true); }; // not by a double click
    m.querySelector('.ah-x').onclick = (e) => { e.stopPropagation(); done(false); };
    m.onclick = (e) => e.stopPropagation();
    document.addEventListener('pointerdown', out, true); document.addEventListener('keydown', key, true);
  });
}
// Date and time on a message: "Fri, 1 Jan, 12:25 PM", with the year when it is not this one.
function stamp(t) {
  if (!t) return '';
  const d = new Date(t);
  return d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short', ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) }) + ', ' + clock(t);
}
const stampEl = (t) => el(`<time class="mt">${esc(stamp(t))}</time>`);
const agoTxt = (t) => { const s = Math.max(0, (Date.now() - t) / 1000); return s < 60 ? `${Math.round(s)} s ago` : `${slMin(s / 60)} ago`; };
function lastEvTime(sid) { const evs = EV[sid] || []; for (let i = evs.length - 1; i >= 0; i--) if (evs[i].t && evs[i].k !== 'notice') return evs[i].t; return 0; }
function mirrorStatus(s) {
  const bar = $('mirrorBar'); if (!bar) return;
  const all = SL.data ? (SL.data.items || []).concat(SL.data.finished || []) : [];
  const it = s && all.find((x) => (s.mirror && x.owner === s.mirror.owner) || (x.hubSid && x.hubSid === s.id) || (x.cliId && s.cliSessionId && x.cliId === s.cliSessionId));
  // A chat that is working right now is not "interrupted": the slot's note about it is out of date.
  if (!it || (s.status === 'running' && (it.state === 'interrupted' || it.state === 'stalled'))) { bar.hidden = true; return; }
  let t = '';
  if (it.state === 'active') {
    const mates = ((SL.data && SL.data.items) || []).filter((x) => x.member && x.owner !== it.owner && !x.nobody);
    t = `<b>Using Unreal now</b>${mates.length ? ` together with ${mates.length} other chat${mates.length > 1 ? 's' : ''}` : ''} · since ${clock(it.since)} (${slMin(slSince(it.since))})${it.ueMb ? ' · ' + (it.ueMb / 1024).toFixed(1) + ' GB' : ''}${it.ueCpu != null ? ' · ' + (it.ueCpu >= 3 ? 'busy ' + it.ueCpu + '% CPU' : 'idle') : ''}`;
    if (it.ueLog) t += `<br>Unreal last wrote ${agoTxt(it.ueLog.at)}${it.ueLog.line ? `: <span class="sl-last">${esc(it.ueLog.line)}</span>` : ''}`;
    const last = lastEvTime(s.id) || it.lastActive || 0;
    const quiet = last && last < new Date(it.since).getTime() + 30e3 && s.status !== 'running';
    if (quiet) t += `<br>This chat's last message was at ${clock(last)} (${agoTxt(last)}), before it got Unreal${it.ueBoot ? '; the job runs on its own (' + esc(it.ueBoot.split(/[\/]/).pop()) + ')' : ''}. The chat is not watching it, so it says nothing until it is told. <button class="mb-btn" data-act="nudge">Tell the chat</button>`;
  }
  else if (it.state === 'starting') t = '<b>Starting Unreal</b>';
  else if (it.state === 'waiting') { const g = ((SL.data && SL.data.groups) || []).find((x) => !x.now && x.chats.some((c) => c.owner === it.owner)); t = `<b>${it.owner === SL.next ? 'Next for Unreal' : 'Waiting for Unreal'}</b>${g ? ' · ' + esc(g.name) + (g.chats.length > 1 ? ` with ${g.chats.length - 1} other chat${g.chats.length > 2 ? 's' : ''}` : '') : ''}${g && g.etaMin != null ? ' · starts in about ' + slMin(g.etaMin) : ''}`; }
  else if (it.state === 'paused') t = '<b>Paused by you</b> · it keeps its place in the queue';
  else if (it.state === 'stalled') t = `<b>Not asking for Unreal</b> · ${esc(it.reason || '')}`;
  else if (it.state === 'interrupted') t = `<b>Interrupted</b> · ${esc(it.reason || '')}`;
  else if (it.state === 'finished') t = `<b>Done with Unreal</b> · ${esc((it.chat && it.chat.label) || '')}`;
  bar.innerHTML = t; bar.className = 'mbar m-' + it.state; bar.hidden = !t;
  const nb = bar.querySelector('[data-act="nudge"]');
  if (nb) nb.onclick = async () => {
    nb.disabled = true;
    const msg = `Claude Hub: you got the Unreal slot at ${clock(it.since)} and your Unreal job has been running since (pid ${it.uePid || '?'}${it.ueBoot ? ', ' + it.ueBoot.split(/[\/]/).pop() : ''}).${it.ueLog ? ` Unreal's log last said, ${agoTxt(it.ueLog.at)}: "${it.ueLog.line}".` : ''} Check its progress now, tell me where it stands, and keep watching it until it finishes; then carry on with the task.`;
    const r = await hub.sessionSend(s.id, msg); if (r && r.error) toast(r.error); else toast(r && r.queued ? 'Queued for the chat.' : 'Sent to the chat.');
  };
}
function syncControls() {
  mirrorStatus(sess(cur));
  const s = sess(cur);
  $('view-session').classList.toggle('home', !s);
  if (document.activeElement !== $('title')) $('title').value = s ? s.title : ''; // never overwrite a name being typed
  $('title').disabled = !s;
  const a = s && acct(s.accountId);
  const bits = s ? [a ? `<span class="dotc" style="background:${a.color}"></span>${esc(a.label)}` : 'Auto account', s.model ? esc(tierName(s.model)) : '', s.turns ? `${s.turns} turn${s.turns > 1 ? 's' : ''}` : '', s.tokens ? `${fmtTok(s.tokens)} tokens` : '', s.ctx ? `<span class="ctx${s.ctx / ctxMax(s) >= 0.85 ? ' hot' : ''}" title="How full this chat's memory is: ${fmtTok(s.ctx)} of ${fmtTok(ctxMax(s))} tokens. Near 100% Claude compacts older messages.">context ${Math.round((s.ctx / ctxMax(s)) * 100)}%</span>` : '', s.projectId && S.projects.find((p) => p.id === s.projectId) ? esc(S.projects.find((p) => p.id === s.projectId).name) : ''].filter(Boolean) : [];
  if (s && (s.kind === 'subagent' || s.toolUseId) && sess(s.parentId)) bits.unshift(`<button class="sub-back" data-back="${s.parentId}" title="Back to the chat that called this subagent">← ${esc(sess(s.parentId).title)}</button>`);
  $('sub').innerHTML = bits.join('<span>·</span>');
  const mir = s && s.mirror;
  const running = !!(s && s.status === 'running' && s.kind !== 'subagent' && !mir);
  $('btnStop').classList.toggle('on', running);
  const sub = !!(s && s.kind === 'subagent');
  const watchOnly = !!(mir && (mir.live || !mir.found));
  $('input').disabled = false;
  $('input').placeholder = watchOnly ? (mir.found ? (s.status === 'running' ? 'Reply to this chat: Enter replies right away on a branch · Ctrl+Enter waits until its current step ends…' : 'Reply to this chat: it continues here…') : 'Reply: it goes in as soon as this chat shows up…') : mir ? 'That chat has stopped. Reply to continue it here…' : sub ? (s.status === 'running' ? 'Write to this subagent while it works · Ctrl+Enter waits until it is done…' : 'Reply to this subagent…') : !s ? 'How can I help you today?' : running ? 'Enter steers it now · Ctrl+Enter queues for after this reply…' : 'Reply…';
  const selA = $('selAcct'), av = selA.value;
  selA.innerHTML = '<option value="auto">Auto account</option>' + byQuota(S.accounts).map((x) => `<option value="${x.id}">${esc(x.label)}</option>`).join('');
  if (s) { selA.value = s.accountMode || 'auto'; $('selModel').value = s.modelMode || 'auto'; $('selPerm').value = s.permission || 'auto'; setEffort(s.effort); setUltra(!!s.ultracode); } else selA.value = selA.dataset.draft && acct(av) ? av : 'auto'; // a new chat starts on Auto, not on the last viewed chat's account
  selA.dataset.draft = s ? '' : '1';
  const sf = $('selFolder'), fv = s ? (s.projectId || '') : (homeFolder || sf.value || '');
  sf.innerHTML = '<option value="">No folder</option>' + S.projects.map((p) => `<option value="${p.id}" title="${esc(p.path)}">${esc(p.name)}</option>`).join('') + '<option value="__add">Add folder…</option>';
  sf.value = S.projects.some((p) => p.id === fv) ? fv : '';
  sf.disabled = !!(s && s.kind === 'subagent');
  const hs = !s && homeSec && SECS().find((x) => x.id === homeSec); if (hs) $('input').placeholder = `New chat in ${hs.name}…`;
  drawEffort();
  for (const id of ['selFolder', 'selModel', 'selAcct', 'selPerm']) {
    const x = $(id), v = x.value, own = !!v && !['auto', 'default', 'medium'].includes(v), p = x.closest('.pill');
    p.classList.toggle('set', own || id === 'selModel'); p.classList.toggle('quiet', !own); // the model is always written out
    p.title = { selFolder: 'Folder', selModel: 'Model', selAcct: 'Account', selPerm: 'Permissions' }[id] + ': ' + ((x.selectedOptions[0] || {}).textContent || '');
  }
  const otherAi = $('selModel').value.startsWith('ext:'); // Claude accounts and Claude Code permissions mean nothing to the other AIs
  $('selAcct').closest('.pill').hidden = $('selPerm').closest('.pill').hidden = otherAi;
  $('isoWrap').style.display = $('swarmOn').checked ? '' : 'none';
  $('btnPlus').classList.toggle('on', $('swarmOn').checked);
  $('osNotify').checked = !!(S.settings && S.settings.osNotify);
  $('openAtLogin').checked = !(S.settings && S.settings.openAtLogin === false);
  // Continue: only when something is left to do (stopped, interrupted, failed, paused or asking you). A finished chat has none.
  const canCont = !!(s && (s.started || sub) && (sub ? (s.queue || []).length : s.needsGo || (s.queue || []).length || s.status === 'error' || s.status === 'failed' || mir) && !running && s.status !== 'running' && !(mir && mir.live) && true);
  $('contBar').hidden = !canCont;
  if (canCont) $('btnCont').innerHTML = ic('play', 12) + (s.status === 'failed' ? 'Continue (retry)' : 'Continue');
  renderQueue();
  syncSendBtn();
  if (typeof ui2Sync === 'function') ui2Sync();
}
function syncSendBtn() {
  const s = sess(cur); const b = $('btnSend');
  const running = !!(s && s.status === 'running' && s.kind !== 'subagent' && !s.mirror);
  const has = !!$('input').value.trim() || !!(ATT[curKey()] || []).length;
  const stop = running && !has && !MIC.on;
  b.classList.toggle('stop', stop);
  b.innerHTML = ic(stop ? 'stop' : 'arrowUp', 17, 2.2);
  b.title = stop ? 'Stop' : running ? (s.live ? 'Send (Enter): read at once, running work goes on · Ctrl+Enter waits until the reply is finished' : 'Send (Enter): goes in when this reply finishes; nothing is interrupted') : 'Send (Enter) · Ctrl+Enter queues';
  const dictating = (MIC.on || MIC.finishing) && MIC.key === curKey();
  b.disabled = !stop && ((!has && !dictating) || $('input').disabled);
}
// Every "add a folder" button. Returns the folder that was picked, also one that was on the list already.
async function addFolder() {
  try {
    const before = new Set(S.projects.map((p) => p.id)), ids = await hub.projectAdd(); await refreshState();
    return S.projects.find((p) => (ids || [])[0] === p.id) || S.projects.find((p) => !before.has(p.id)) || null;
  } catch (e) { toast('Could not add the folder: ' + (e && e.message || e)); return null; }
}
// From a button outside the folder box: a new chat being written goes into the folder just picked.
async function addFolderForNew() { const added = await addFolder(); if (added && !cur) { homeFolder = added.id; syncControls(); } }
$('selFolder').onchange = async (e) => {
  if (e.target.value === '__add') {
    const added = await addFolder();
    if (!added) { syncControls(); return; } // cancelled: the folder stays as it was
    e.target.value = added.id;
  }
  if (!cur) homeFolder = e.target.value || null;
  else if (sess(cur)) { await hub.sessionFolder(cur, e.target.value || null); await refreshState(); }
  syncControls();
};
for (const id of ['selModel', 'selAcct']) $(id).onchange = () => { if ($('selModel').value.startsWith('ext:')) loadExtLevels(); if (cur) hub.sessionSet(cur, { modelMode: $('selModel').value, accountMode: $('selAcct').value }); syncControls(); updateRoute(); };
// Effort belongs to the AI that answers: each has its own levels, and Ultracode exists only in Claude Code.
const EFF_N = { none: 'None', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max', ultra: 'Ultra', persistent: 'Persistent' };
const EFF_D = { low: 'Quick answers, least quota', medium: 'Everyday work', high: 'Harder problems', xhigh: 'Long, difficult tasks', max: 'The hardest problems, most quota', ultra: 'Max, and splits work across agents', persistent: 'Keeps going on very long tasks' };
const EFF_O = Object.keys(EFF_N);
let effWant = 'medium', ultraWant = false, EXTP = [];
function effInfo() {
  const m = $('selModel').value || 'auto';
  if (!m.startsWith('ext:')) return { claude: true, name: 'Claude', levels: ['low', 'medium', 'high', 'xhigh', 'max'].map((id) => ({ id })) };
  const p = EXTP.find((x) => x.id === m.split(':')[1]); return { claude: false, name: p ? p.name : '', levels: (p && p.efforts) || [] };
}
function effFit(levels) { // the same rule as engine/efforts.js: the level itself, or the nearest lower one this AI has
  const ids = levels.map((l) => l.id); if (ids.includes(effWant)) return effWant;
  const at = EFF_O.indexOf(effWant); return ids.filter((x) => EFF_O.indexOf(x) <= at).pop() || ids[0] || '';
}
const setEffort = (v) => { effWant = v && v !== 'default' ? v : 'medium'; };
const ultraOn = () => ultraWant;
const setUltra = (on) => { ultraWant = !!on; };
function drawEffort() {
  const x = effInfo(), now = effFit(x.levels), ultra = x.claude && ultraWant;
  $('effWrap').hidden = !x.levels.length; if (!x.levels.length) effOpen(false);
  $('effTxt').textContent = EFF_N[now] || now; $('effUltra').hidden = !ultra; $('btnEffort').classList.toggle('hot', ultra); $('btnEffort').classList.toggle('quiet', now === 'medium' && !ultra);
  $('btnEffort').title = (x.claude ? 'Effort' : x.name + ' effort') + ': ' + (EFF_N[now] || now) + (ultra ? ', with Ultracode' : '');
  $('effFor').textContent = x.name;
  $('effList').innerHTML = x.levels.map((l) => `<button type="button" role="menuitemradio" aria-checked="${l.id === now}" data-eff="${esc(l.id)}"><span class="ck">${l.id === now ? ic('check', 14) : ''}</span><b>${esc(EFF_N[l.id] || l.id)}</b><small>${esc(EFF_D[l.id] || l.desc || '')}</small></button>`).join('');
  $('btnUltra').hidden = !x.claude; $('btnUltra').setAttribute('aria-checked', String(ultraWant));
}
function effOpen(on) {
  const m = $('effMenu'); m.hidden = !on; m.classList.remove('down');
  if (on && m.getBoundingClientRect().top < 56) m.classList.add('down'); // no room above (new chat page, small window)
  $('btnEffort').setAttribute('aria-expanded', String(on)); }
$('btnEffort').onclick = () => { const on = $('effMenu').hidden; if (on) loadExtLevels(); effOpen(on); };
$('effList').onclick = (e) => { const b = e.target.closest('[data-eff]'); if (!b) return; e.stopPropagation(); setEffort(b.dataset.eff); const s = sess(cur); if (s) { s.effort = effWant; hub.sessionSet(cur, { effort: effWant }); } drawEffort(); effOpen(false); };
$('btnUltra').onclick = () => { setUltra(!ultraWant); const s = sess(cur); if (s) { s.ultracode = ultraWant; hub.sessionSet(cur, { ultracode: ultraWant }); } drawEffort(); };
document.addEventListener('click', (e) => { if (!e.target.closest('#effWrap')) effOpen(false); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('effMenu').hidden) { e.stopPropagation(); effOpen(false); $('btnEffort').focus(); } }, true);
async function loadExtLevels() { const r = await hub.extStatus().catch(() => null); if (r && Array.isArray(r.providers)) { EXTP = r.providers; extModelOptions(); drawEffort(); } }
// Each AI's own models in the model box, under its "default" entry (GPT: the models the Codex app lists).
function extModelOptions() {
  const sel = $('selModel'), group = sel.querySelector('optgroup[label="Other AIs"]'); if (!group) return;
  const was = sel.value; // read before the rebuild: removing the chosen option puts the box back on its first entry
  group.querySelectorAll('option[data-sub]').forEach((o) => o.remove());
  for (const p of EXTP) {
    let after = group.querySelector('option[value="ext:' + p.id + '"]');
    for (const m of (p.accounts ? p.models || [] : []).filter((x) => x.id)) {
      const o = document.createElement('option'); o.value = 'ext:' + p.id + ':' + m.id; o.textContent = m.name; o.dataset.sub = '1';
      after.after(o); after = o;
    }
  }
  const s = cur && sess(cur), want = was || (s && s.modelMode) || 'auto'; // an empty box: the chat's choice, which may have just appeared
  sel.value = [want, want.split(':').slice(0, 2).join(':'), 'auto'].find((v) => [...sel.options].some((o) => o.value === v));
  if (sel.value !== was) syncControls();
}
loadExtLevels();
$('selPerm').onchange = () => { if (cur) hub.sessionSet(cur, { permission: $('selPerm').value }); syncControls(); };

// ---------- transcript ----------
function el(html) { const d = document.createElement('div'); d.innerHTML = html.trim(); return d.firstElementChild; }
// Follow new output only while you are at the bottom. Scrolling up (wheel, keys, scrollbar) stops following until you
// come back down; it used to snap back whenever you were within 160 px, i.e. after every single wheel tick.
const FOLLOW = { on: true, ours: 0 };
// Re-rendering a list must not move what you are looking at.
function keepScroll(el, fn) { const y = el.scrollTop; fn(); if (el.scrollTop !== y) el.scrollTop = y; }
function toBottom() { const t = $('transcript'); FOLLOW.ours = t.scrollHeight; t.scrollTop = t.scrollHeight; FOLLOW.on = true; }
function stickBottom(fn) { fn(); if (FOLLOW.on) toBottom(); }
(() => {
  const t = $('transcript');
  const atBottom = () => t.scrollHeight - t.scrollTop - t.clientHeight < 6;
  t.addEventListener('wheel', (e) => { if (e.deltaY < 0) FOLLOW.on = false; else if (atBottom()) FOLLOW.on = true; }, { passive: true });
  t.addEventListener('keydown', (e) => { if (['PageUp', 'ArrowUp', 'Home'].includes(e.key)) FOLLOW.on = false; });
  t.addEventListener('pointerdown', () => { FOLLOW.drag = true; });
  window.addEventListener('pointerup', () => { if (FOLLOW.drag) { FOLLOW.drag = false; FOLLOW.on = atBottom(); } });
  t.addEventListener('scroll', () => { if (FOLLOW.drag) FOLLOW.on = atBottom(); else if (atBottom()) FOLLOW.on = true; }, { passive: true });
  // "Latest" arrow: shows whenever the chat is not at its bottom (more than ~120 px up), also counts what arrived meanwhile.
  const jl = $('jumpLatest'); let missed = 0, lastH = 0;
  const far = () => t.scrollHeight - t.scrollTop - t.clientHeight > 120;
  const upd = () => {
    const f = far(); jl.hidden = !f || $('view-session').hidden;
    if (!f) missed = 0;
    const n = jl.querySelector('.jl-n'); n.hidden = !(f && missed); n.textContent = missed > 99 ? '99+' : missed;
  };
  t.addEventListener('scroll', upd, { passive: true });
  new ResizeObserver(upd).observe(t);
  new MutationObserver(() => { if (t.scrollHeight > lastH && far()) missed++; lastH = t.scrollHeight; upd(); }).observe(t, { childList: true, subtree: true });
  jl.onclick = () => { missed = 0; toBottom(); upd(); t.focus({ preventScroll: true }); };
  window.__jlUpdate = upd;
  // Images and videos that finish loading later grow the page: keep the bottom in view only if we are following.
  t.addEventListener('load', () => { if (FOLLOW.on) toBottom(); }, true);
  t.addEventListener('loadedmetadata', () => { if (FOLLOW.on) toBottom(); }, true);
})();
const shortPath = (p) => { const parts = String(p || '').split(/[\\/]/).filter(Boolean); return parts.length > 3 ? '…/' + parts.slice(-3).join('/') : parts.join('/'); };
function toolArg(name, i) { i = i || {}; return i.command || i.file_path || i.path || i.pattern || i.description || i.url || i.query || i.prompt || i.skill || (Object.values(i)[0] != null ? String(Object.values(i)[0]) : ''); }
function toolView(name, i) {
  i = i || {};
  const mcp = /^mcp__([^_]+(?:_[^_]+)*)__(.+)$/.exec(name);
  switch (name) {
    case 'Bash': case 'PowerShell': return { icon: 'terminal', verb: i.description ? i.description : 'Ran', arg: i.description ? '' : i.command };
    case 'Read': return { icon: 'file', verb: 'Read', arg: shortPath(i.file_path) };
    case 'Edit': case 'MultiEdit': return { icon: 'edit', verb: 'Edited', arg: shortPath(i.file_path) };
    case 'Write': return { icon: 'filePlus', verb: 'Wrote', arg: shortPath(i.file_path) };
    case 'NotebookEdit': return { icon: 'edit', verb: 'Edited notebook', arg: shortPath(i.notebook_path) };
    case 'Grep': return { icon: 'search', verb: 'Searched for', arg: `${i.pattern || ''}${i.path ? '  in ' + shortPath(i.path) : ''}` };
    case 'Glob': return { icon: 'search', verb: 'Found files', arg: i.pattern };
    case 'WebFetch': return { icon: 'globe', verb: 'Read page', arg: i.url };
    case 'WebSearch': return { icon: 'globe', verb: 'Searched the web', arg: i.query };
    case 'TodoWrite': return { icon: 'list', verb: 'Updated the plan', arg: '' };
    case 'Skill': return { icon: 'wrench', verb: 'Used skill', arg: i.skill || i.name };
    case 'ToolSearch': return { icon: 'search', verb: 'Loaded tools', arg: i.query };
  }
  if (mcp) return { icon: 'wrench', verb: mcp[2].replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase()), arg: mcp[1].replace(/^\w/, (c) => c.toUpperCase()) + (toolArg(name, i) ? ' · ' + String(toolArg(name, i)).slice(0, 120) : '') };
  return { icon: 'wrench', verb: name, arg: String(toolArg(name, i)).slice(0, 160) };
}
function toolBody(name, i) {
  i = i || {};
  if (/^(Bash|PowerShell)$/.test(name)) return `<div class="cap">Command</div><pre>${esc(i.command || '')}</pre>`;
  if (name === 'Edit') return `<div class="cap">${esc(i.file_path || '')}</div>${i.old_string ? `<pre class="del">${esc(String(i.old_string).slice(0, 3000))}</pre>` : ''}<pre class="add">${esc(String(i.new_string || '').slice(0, 3000))}</pre>`;
  if (name === 'Write') return `<div class="cap">${esc(i.file_path || '')}</div><pre>${esc(String(i.content || '').slice(0, 4000))}</pre>`;
  if (name === 'Read') return `<div class="cap">${esc(i.file_path || '')}</div>`;
  return `<pre>${esc(JSON.stringify(i, null, 2).slice(0, 4000))}</pre>`;
}
// A tool call that made or read images / videos: small thumbnails on its row, AND surface created media directly in the chat transcript.
// Calls that look things up: what they return names other chats' and older files, which are not this reply's.
const LOOKUP_TOOL = /^(Grep|Glob|ToolSearch|mcp__hub__(chat_|agent_|list_|delegate_task))/;
function toolMedia(d, input, out, sid, host, parent, name) {
  if (LOOKUP_TOOL.test(name || '')) return;
  const src = JSON.stringify(input || {}) + '\n' + (out || '');
  const list = mediaList(src, 6);
  if (!list.length || d.dataset.tmedia) return;
  d.dataset.tmedia = '1';
  const sum = d.querySelector('summary');
  const th = el(`<span class="tthumbs">${list.slice(0, 3).map((p) => `<img loading="lazy" decoding="async" src="${mediaUrl(p, true)}" alt="">`).join('')}</span>`);
  th.querySelectorAll('img').forEach((im) => { im.onerror = () => im.remove(); });
  sum.insertBefore(th, sum.querySelector('.ts'));
  // Only build the duplicate media gallery inside the collapsed step when the user actually opens it.
  d.addEventListener('toggle', () => {
    if (!d.open || d.querySelector('.tb .minline')) return;
    const mi = mediaInline(src, sid, 6); if (mi) d.querySelector('.tb').prepend(mi);
  });
  // Mandatory inline media: surface videos and created images right in the chat outside the collapsed steps.
  if (host && !parent) {
    const seen = host._turnMedia || (host._turnMedia = new Set());
    const fresh = list.filter((p) => { const k = p.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
    // In the chat itself only what was made during this turn: listing a folder or reading a log must not fill the reply
    // with pictures and videos of other work (2026-12-25).
    if (fresh.length) {
      const at = host.appendChild(document.createElement('div')), since = host._turnAt || Date.now() - 3600e3;
      hub.mediaMade(fresh, since).then((made) => {
        const pub = made.length ? mediaInline(made.join('\n'), sid, 6) : null;
        if (pub) { pub.classList.add('from-tool'); at.replaceWith(pub); } else at.remove();
      }, () => at.remove());
    }
  }
}
// The chat's task list (Claude Desktop's update_plan, Claude Code's TodoWrite), pinned above the input like in Desktop.
const PLAN = {};
const PLAN_RX = /(^TodoWrite$|__update_plan$|__wrap_up$)/;
function planApply(sid, name, i, host) {
  let p = PLAN[sid] || { items: [] };
  const fresh = name === 'TodoWrite' || (/update_plan$/.test(name) && Array.isArray(i.items));
  if (name === 'TodoWrite') p = { items: (i.todos || []).map((t) => ({ content: t.content || t.activeForm || '', status: t.status || 'pending' })) };
  else if (/update_plan$/.test(name)) {
    if (Array.isArray(i.items)) p = { items: i.items.map((t) => ({ content: t.content || '', status: t.status || 'pending' })) };
    const it = p.items;
    if (i.advance) { const k = it.findIndex((t) => t.status === 'in_progress'); if (k >= 0) it[k].status = 'completed'; const n = it.findIndex((t, j) => j > k && t.status === 'pending'); if (n >= 0) it[n].status = 'in_progress'; }
    for (const n of i.done || []) if (it[n - 1]) it[n - 1].status = 'completed';
    if (i.start && it[i.start - 1]) { it.forEach((t) => { if (t.status === 'in_progress') t.status = 'pending'; }); it[i.start - 1].status = 'in_progress'; }
  } else if (/wrap_up$/.test(name)) p.items.forEach((t) => { if (t.status === 'in_progress') t.status = 'completed'; });
  if (fresh && PLAN[sid] && PLAN[sid].el) p.el = null; // a new plan is a new list at this point in the chat
  PLAN[sid] = p;
  if (sid === cur) renderPlan(sid, host);
}
// Shown inline in the conversation like Claude Desktop: a new plan appears where it was made, later updates tick it off in place.
function renderPlan(sid, host) {
  const p = PLAN[sid];
  if (!p || !p.items.length || sid !== cur) return;
  if (!p.el || !p.el.isConnected) {
    if (!host) host = $('transcript').querySelector('.col'); if (!host) return;
    p.el = host.appendChild(el('<div class="planin"></div>'));
  }
  p.el.innerHTML = `<ul>${p.items.map((t) => `<li class="${esc(t.status)}"><span class="pc-i"></span><span>${esc(t.content)}</span></li>`).join('')}</ul>`;
}
function todoHtml(todos) {
  return `<ul class="todo">${(todos || []).map((t) => `<li class="${esc(t.status)}"><span class="cb">${t.status === 'completed' ? ic('check', 10, 3) : ''}</span>${esc(t.content || t.activeForm || '')}</li>`).join('')}</ul>`;
}
// Activity (tool calls, thinking) groups into one quiet column between messages.
function acts(host) { const last = host.lastElementChild; if (last && last.classList.contains('acts')) return last; const a = el('<div class="acts"><button class="acts-h" type="button"></button></div>'); host.appendChild(a); return a; }
// Three or more steps in a row fold into one line ("12 steps · last thing it did"); click it to see them all.
function actsSync(a) {
  if (!a || !a.classList || !a.classList.contains('acts')) return;
  const h = a.querySelector(':scope > .acts-h'); if (!h) return;
  const all = [...a.children].filter((c) => c.classList.contains('tl'));
  const fold = all.length >= 3 && localStorage.getItem('showSteps') !== '1';
  a.classList.toggle('fold', fold); if (!fold) return;
  const steps = all.filter((c) => !c.classList.contains('think'));
  const pend = all.some((c) => c.classList.contains('pending')), bad = steps.filter((c) => c.classList.contains('bad')).length;
  const active = pend ? [...all].reverse().find((c) => c.classList.contains('pending')) : null;
  const last = active || steps[steps.length - 1] || all[all.length - 1];
  const lv = last ? (last.querySelector('.tv').textContent + ' ' + last.querySelector('.ta').textContent).trim().slice(0, 140) : '';
  h.innerHTML = `<span class="ah-c">${ic('chevRight', 13)}</span><b>${steps.length ? steps.length + ' step' + (steps.length > 1 ? 's' : '') : 'Thinking'}</b>${bad ? `<span class="ah-bad">${bad} failed</span>` : ''}<span class="ah-l"></span>${pend ? '<span class="ah-sp"></span>' : ''}`;
  h.querySelector('.ah-l').textContent = lv;
}
function liveText(sid) {
  const l = LIVE[sid] && LIVE[sid].text;
  if (!l || l.raf) return;
  l.raf = requestAnimationFrame(() => { l.raf = 0; if (l.el.isConnected) stickBottom(() => { l.el.querySelector('.md').innerHTML = md(l.text); }); });
}
// Questions a chat asks with buttons (AskUserQuestion, a plan to approve, a wrap-up question): shown as a card with the
// same choices. Clicking one sends it as your reply (a chat running in Claude desktop then continues here in the hub).
const APP_ACT = { commit: 'Commit it', create_pr: 'Open a pull request', merge: 'Merge it', verify: 'Verify it', fix_ci: 'Fix CI', address_comments: 'Address the comments', resolve_conflicts: 'Resolve the conflicts', archive: 'Archive this chat', new_session: 'Start it in a new session' };
function askCard(sid, kind, ev) {
  const i = ev.input || {};
  const s = sess(sid); const elsewhere = !!(s && s.mirror);
  const head = kind === 'plan' ? 'Plan ready for your approval' : 'Waiting for your answer';
  let body = '';
  if (kind === 'question') {
    body = (i.questions || []).map((q, qn) => `<div class="ak-q" data-qn="${qn}" data-multi="${q.multiSelect ? 1 : ''}">${q.header ? `<div class="ak-hd">${esc(q.header)}</div>` : ''}<div class="ak-t">${esc(q.question || '')}</div><div class="ak-opts">${(q.options || []).map((o) => `<button class="ak-o" data-a="${esc(o.label)}"><b>${esc(o.label)}</b>${o.description ? `<span>${esc(o.description)}</span>` : ''}</button>`).join('')}</div></div>`).join('');
  } else if (kind === 'plan') {
    body = `${i.plan ? `<div class="ak-plan md">${md(String(i.plan))}</div>` : ''}<div class="ak-q"><div class="ak-opts"><button class="ak-o" data-a="Yes, go ahead with the plan."><b>Approve plan</b></button><button class="ak-o" data-a="Not yet. Keep planning; I will say what to change."><b>Keep planning</b></button></div></div>`;
  } else {
    body = `<div class="ak-q"><div class="ak-t">${esc(i.ask || '')}</div><div class="ak-opts">${(i.actions || []).map((a) => { const l = a.action ? (APP_ACT[a.action] || a.action.replace(/_/g, ' ')) : a.label; return `<button class="ak-o" data-a="${esc(l)}"><b>${esc(l)}</b></button>`; }).join('')}</div></div>`;
  }
  const multi = kind === 'question' && ((i.questions || []).length > 1 || (i.questions || []).some((q) => q.multiSelect));
  const d = el(`<div class="askcard open" data-kind="${kind}" data-id="${esc(ev.id || '')}"><div class="ak-h">${ic(kind === 'plan' ? 'check' : 'chat', 14)}<span>${head}</span><span class="ak-st">needs you</span></div>${body}<div class="ak-f">${multi ? '<button class="btn ak-send" disabled>Send answers</button>' : ''}<span class="ak-note">${elsewhere ? 'Asked in Claude desktop. Answer there, or click here to answer and continue this chat in the hub.' : 'Click an option to reply, or type your own answer below.'}</span></div></div>`);
  d.addEventListener('click', (e) => {
    const b = e.target.closest('.ak-o'); const sb = e.target.closest('.ak-send');
    if (!d.classList.contains('open')) return;
    if (b) {
      if (!multi) return askSend(sid, d, b.dataset.a, [b]);
      const q = b.closest('.ak-q');
      if (!q.dataset.multi) q.querySelectorAll('.ak-o').forEach((x) => x.classList.toggle('chosen', x === b)); else b.classList.toggle('chosen');
      d.querySelector('.ak-send').disabled = !d.querySelector('.ak-o.chosen');
    } else if (sb) {
      const qs = i.questions || [];
      const parts = [...d.querySelectorAll('.ak-q')].map((q) => { const ch = [...q.querySelectorAll('.ak-o.chosen')].map((x) => x.dataset.a); const qq = qs[+q.dataset.qn] || {}; return ch.length ? `${qq.header || qq.question}: ${ch.join(', ')}` : ''; }).filter(Boolean);
      askSend(sid, d, parts.join('\n'), [...d.querySelectorAll('.ak-o.chosen')]);
    }
  });
  return d;
}
async function askSend(sid, d, text, btns) {
  if (!text) return;
  askDone(d, 'you answered'); btns.forEach((b) => b.classList.add('chosen'));
  const r = await hub.sessionSend(sid, text, sid === cur ? composerOpts() : null, 'now');
  if (r && r.error) { toast(r.error); d.classList.add('open'); return; }
  if (r && r.elsewhere) { await refreshState(); toast('Queued: it goes in the moment that chat finishes its current step.'); }
}
function askDone(d, how, answers) {
  if (!d || !d.classList.contains('open')) return;
  d.classList.remove('open'); d.classList.add('answered');
  d.querySelector('.ak-st').textContent = how;
  if (answers) d.querySelectorAll('.ak-o').forEach((b) => { if (answers.includes(b.dataset.a)) b.classList.add('chosen'); });
  const n = d.querySelector('.ak-note'); if (n) n.remove(); const sb = d.querySelector('.ak-send'); if (sb) sb.remove();
}
// ---------- messages nobody typed: the Manager, the Unreal autopilot, the local brain, the hub itself ----------
// In the chat they are notes (who sent it, one line, click for all of it), never one of your own messages.
// The same list as engine/autonote.js: old chats and chats read from Claude's own apps hold them as plain messages.
const AUTO_RULES = [[/^Message from the Claude Hub Manager \([^)]*\):\s*/, 'Manager'], [/^Claude Hub autopilot:\s*/, 'Autopilot'], [/^Claude Hub \(local brain\):\s*/, 'Local brain'], [/^Claude Hub auto-continue:\s*/, 'Auto-continue'], [/^Claude Hub morning resume:\s*/, 'Morning resume'], [/^Claude Hub report .{0,40}?:\s*(?=\d+ thing)/, 'Check-in'], [/^Claude Hub \(the app running this session\)\s*/, 'Claude Hub'], [/^Claude Hub:\s*/, 'Claude Hub']];
const AUTO_IC = { Manager: 'users', 'Check-in': 'users', Autopilot: 'cpu', 'Local brain': 'bot', 'Auto-continue': 'refresh', 'Morning resume': 'clock', 'GitHub watch': 'branch' };
function autoClass(text) { const t = String(text || ''); for (const [re, by] of AUTO_RULES) { const m = re.exec(t); if (m) return { by, body: t.slice(m[0].length) }; } return null; }
function autoOf(ev) {
  if (ev.k === 'auto') { const c = autoClass(ev.text); return { by: ev.by || (c && c.by) || 'Claude Hub', body: c ? c.body : String(ev.text || '') }; }
  return ev.k === 'user' ? autoClass(ev.text) : null;
}
const oneLine = (t, n = 200) => { const x = String(t || '').replace(/\s+/g, ' ').trim(); return x.length > n ? x.slice(0, n - 1) + '…' : x; };
function autoNote(au, ev) {
  const waited = ev.at && ev.t && ev.t - ev.at > 60e3 ? `Arrived ${clock(ev.at)}, went in ${clock(ev.t)} when the reply that was running had finished.` : '';
  const d = el(`<div class="anote"><button class="an-h" title="Automatic message from ${esc(au.by)}. Click to read all of it.">${ic(AUTO_IC[au.by] || 'info', 14)}<b>${esc(au.by)}</b><span class="an-x"></span><time>${esc(stamp(ev.t))}</time>${ic('chevDown', 13)}</button><div class="an-b" hidden><div class="an-t"></div>${waited ? `<div class="an-m">${esc(waited)}</div>` : ''}</div></div>`);
  d.querySelector('.an-x').textContent = oneLine(au.body); d.querySelector('.an-t').textContent = au.body;
  return d;
}
const fromLabel = (by) => (by === 'Schedule' ? 'From your schedule' : 'From ' + String(by).replace(/^delegated from /, 'Claude in ').replace(/\s*\(delegate_task\)$/, ''));
function renderEvent(ev, sid) {
  const host = $('transcript').querySelector('.col') || $('transcript');
  const L = (LIVE[sid] = LIVE[sid] || {});
  const clearLive = (kind) => { if (L[kind]) { if (L[kind].el) L[kind].el.remove(); delete L[kind]; } };
  const au = autoOf(ev);
  // A reply that was stopped or cut off has no "Done" line: its time goes in before the next message.
  if ((au || ev.k === 'user') && host._replyAt) { host.appendChild(el(`<div class="result"><span>${esc(stamp(host._replyAt))}</span></div>`)); host._replyAt = 0; }
  if (au) { host._cards = null; host.querySelectorAll('.askcard.open').forEach((c) => askDone(c, 'answered')); host.appendChild(autoNote(au, ev)); return; }
  switch (ev.k) {
    case 'user': host._cards = null; host._turnMedia = new Set(); host._turnAt = ev.t || 0; host.querySelectorAll('.askcard.open').forEach((c) => askDone(c, 'answered')); host.appendChild(el(`<div class="msg user"><div class="bub"></div>${ev.t ? `<time class="mt">${esc(stamp(ev.t))}</time>` : ''}<div class="uacts"><button class="rty" title="Retry: take back this message and its replies, and send it again">${ic('refresh', 13)}Retry</button><button class="frk" title="Fork: continue from this point in a new chat; this chat stays as it is">${ic('branch', 13)}Fork</button><button class="rwd" title="Rewind: take back this message and everything after it, and put the text back in the box to edit">${ic('undo', 13)}Rewind</button><button class="rmv" title="Remove this message and everything after it, as if it never happened">${ic('x', 13)}</button></div></div>`)); host.querySelectorAll('.msg.user.lastu').forEach((x) => x.classList.remove('lastu')); host.lastElementChild.classList.add('lastu'); if (ev.by) { const m0 = host.lastElementChild; m0.classList.add('byother'); m0.insertBefore(el(`<div class="ufrom">${esc(fromLabel(ev.by))}</div>`), m0.firstChild); } { const bub = host.lastElementChild.querySelector('.bub'), body = bubFill(bub, ev.text, sid); // another chat's message: its pictures stay its own, and a long one is folded
      const peer = /^“/.test(ev.by || ''); if (peer && String(ev.text).length > 300) { bub.classList.add('folded'); bub.title = 'Message from another chat. Click to open or fold it.'; bub.onclick = () => bub.classList.toggle('folded'); }
      const um = ev.by ? null : mediaInline(body, sid, 4); if (um) host.lastElementChild.querySelector('.bub').after(um); } break;
    case 'text': { clearLive('text'); const m = host.appendChild(el(`<div class="msg asst"><div class="md">${md(ev.text)}</div><div class="aacts"><button class="cpm" title="Copy this reply">${ic('copy', 13)}Copy</button></div></div>`)); m._t = ev.text; if (!ev.parent) { host._replyAt = ev.t || 0; const seen = host._turnMedia || (host._turnMedia = new Set()); const fresh = mediaList(ev.text, 6).filter((p) => { const k = p.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; }); const ms = fresh.length ? mediaInline(fresh.join('\n'), sid, 6) : null; if (ms) m.appendChild(ms); } docDecorate(m, sid, host); break; }
    case 'thinking': {
      clearLive('thinking');
      const d = el(`<details class="tl think"><summary><span class="ti">${ic('bulb', 15)}</span><span class="tv">Thinking</span><span class="ta"></span></summary><div class="tb"></div></details>`);
      d.querySelector('.ta').textContent = ev.text.replace(/\s+/g, ' ').slice(0, 140); d.querySelector('.tb').textContent = ev.text;
      { const a = acts(host); a.appendChild(d); actsSync(a); } break;
    }
    case 'flow': flowCard(sid, ev, host); break;
    case 'tool': {
      if (ev.name === 'SubagentHandback' && ev.input && ev.input.message) return renderEvent({ k: 'text', text: ev.input.message, t: ev.t }, sid); // a subagent's report
      const isDel = ev.name === 'mcp__hub__delegate_task';
      if (isDel || /^(Task|Agent)$/.test(ev.name)) {
        const i = ev.input || {};
        const title = isDel ? (i.title || String(i.task || '').slice(0, 70)) : (i.description || i.subagent_type || 'Subagent');
        DELN[sid] = (DELN[sid] || 0) + (isDel ? 1 : 0);
        const d = el(`<div class="subcard pending" data-tool="${isDel ? '' : esc(ev.id)}" data-title="${esc(title)}" data-n="${isDel ? DELN[sid] - 1 : ''}" data-t="${ev.t || ''}"><span class="sci">${ic(isDel ? 'route' : 'bot', 16)}</span><div class="scb"><div class="sc-t">${esc(title)}</div><div class="sc-k">${isDel ? 'Delegated to another account' : 'Subagent' + (i.subagent_type ? ' · ' + esc(i.subagent_type) : '')}</div></div><span class="sc-s">running</span><span class="chev">${ic('chevRight', 15)}</span></div>`);
        host.appendChild(d);
        (TOOLS[sid] = TOOLS[sid] || {})[ev.id] = { d, card: true };
        break;
      }
      if (!ev.parent && (ev.name === 'AskUserQuestion' || /ExitPlanMode$/.test(ev.name))) {
        const d = askCard(sid, ev.name === 'AskUserQuestion' ? 'question' : 'plan', ev);
        host.appendChild(d); (TOOLS[sid] = TOOLS[sid] || {})[ev.id] = { d, ask: true };
        break;
      }
      if (PLAN_RX.test(ev.name)) {
        planApply(sid, ev.name, ev.input || {}, host);
        if (/wrap_up$/.test(ev.name) && ev.input && ev.input.recap) host.appendChild(el(`<div class="recap"><span>${ic('check', 13, 2.4)}</span><div></div></div>`)).lastElementChild.textContent = ev.input.recap;
        if (!ev.parent && /wrap_up$/.test(ev.name) && ev.input && ev.input.ask && (ev.input.actions || []).length) host.appendChild(askCard(sid, 'ask', ev));
        (TOOLS[sid] = TOOLS[sid] || {})[ev.id] = { d: el('<i></i>'), plan: true };
        break;
      }
      const v = toolView(ev.name, ev.input);
      const d = el(`<details class="tl pending"><summary><span class="ti">${ic(v.icon, 15)}</span><span class="tv"></span><span class="ta"></span><span class="ts"></span></summary><div class="tb">${toolBody(ev.name, ev.input)}</div></details>`);
      d.querySelector('.tv').textContent = v.verb; d.querySelector('.ta').textContent = v.arg || '';
      const a = acts(host); a.appendChild(d); actsSync(a);
      (TOOLS[sid] = TOOLS[sid] || {})[ev.id] = { d, input: ev.input, name: ev.name };
      break;
    }
    case 'toolres': {
      const t = TOOLS[sid] && TOOLS[sid][ev.id];
      if (t && t.ask) { const ans = [...String(ev.text || '').matchAll(/"=\"([^"]*)\"/g)].map((m) => m[1]); const plan = t.d.dataset.kind === 'plan'; askDone(t.d, ev.isError ? (plan ? 'not approved' : 'dismissed') : plan ? 'approved' : 'answered', ans); break; }
      if (t && t.card) { t.d.classList.remove('pending'); t.d.classList.toggle('bad', !!ev.isError);
        if (ev.isError) { const why = String(ev.text || '').replace(/^Delegation failed: /, '').replace(/\s+/g, ' ').trim(); t.d.dataset.err = why.slice(0, 400); t.d.querySelector('.sc-k').textContent = why.slice(0, 110); t.d.title = why.slice(0, 400); }
        const m = /ran on ([^,\]]+)/.exec(ev.text || ''); t.d.querySelector('.sc-s').textContent = ev.isError ? 'failed' : `done${m ? ' · ' + m[1] : ''}`; }
      else if (t && t.plan) {}
      else if (t) {
        t.d.classList.remove('pending'); t.d.classList.add(ev.isError ? 'bad' : 'ok');
        t.d.querySelector('.ts').innerHTML = ic(ev.isError ? 'x' : 'check', 14, 2.4);
        if (ev.text && ev.text.trim()) t.d.querySelector('.tb').appendChild(el(`<div><div class="cap">${ev.isError ? 'Error' : 'Output'}</div><pre>${esc(ev.text.slice(0, 5000))}</pre></div>`));
        if (!ev.isError) toolMedia(t.d, t.input, ev.text, sid, host, ev.parent, t.name);
        if (!ev.isError && t.name === 'Write' && t.input && fileTarget(t.input.file_path) === 'abs' && DOC_CARD_RX.test(t.input.file_path)) (WROTE[sid] = WROTE[sid] || new Set()).add(t.input.file_path);
        actsSync(t.d.parentElement);
      }
      break;
    }
    case 'route': {
      const r = (ev.reasons || []).join(' · ');
      host.appendChild(el(`<div class="meta" title="${esc(r)}"><span class="dotc" style="background:${esc(ev.color || '#777')}"></span><b>${esc(ev.account)}</b><span>·</span><span>${esc(tierName(ev.model))}</span>${ev.low ? '<span class="tag warn">low quota</span>' : ''}${/failover/.test(r) ? '<span class="tag warn">moved here</span>' : ''}</div>`)); break;
    }
    case 'result': { host._replyAt = 0; docWrote(sid, host); if (ev.limit) break; /* the line after it says what happens next */ const le = host.lastElementChild; if (ev.ok && le && le.classList.contains('meta')) { le.remove(); break; } } // a turn that did nothing: no empty "Done" line
      host.appendChild(el(`<div class="result">${ev.ok ? `<span class="ok">${ic('check', 13, 2.4)}Done</span>` : `<span class="bad">${ic('x', 13, 2.4)}Ended with an error</span>`}${ev.t ? `<span>${esc(stamp(ev.t))}</span>` : ''}${ev.ms ? `<span>${fmtDur(ev.ms)}</span>` : ''}${ev.tokens ? `<span>${fmtTok(ev.tokens)} tokens</span>` : ''}</div>`)); break;
    case 'notice': host.appendChild(el(`<div class="notice"><span>${ic('info', 15)}</span><span></span></div>`)).lastElementChild.textContent = ev.text; if (ev.t) host.lastElementChild.appendChild(stampEl(ev.t)); break;
    case 'error': host.appendChild(el(`<div class="notice err"><span>${ic('alert', 15)}</span><span></span></div>`)).lastElementChild.textContent = ev.text; if (ev.t) host.lastElementChild.appendChild(stampEl(ev.t)); break;
    case 'swarm-plan': host.appendChild(el(`<div class="msg asst"><div class="md"><p><strong>Plan</strong> (planner: ${esc(ev.planner || '')}) ${esc(ev.summary || '')}</p><table class="plan"><tr><th>Task</th><th>Owns</th><th>Weight</th></tr>${(ev.tasks || []).map((t) => `<tr><td>${esc(t.title)}</td><td>${esc((t.files || []).join(', '))}</td><td>${esc(t.complexity || '')}</td></tr>`).join('')}</table></div></div>`)); break;
    case 'delta': {
      if (ev.kind === 'thinking') {
        let l = L.thinking;
        if (!l) { l = L.thinking = { text: '', el: el(`<details class="tl think pending"><summary><span class="ti">${ic('bulb', 15)}</span><span class="tv">Thinking…</span><span class="ta"></span><span class="ts"></span></summary><div class="tb"></div></details>`) }; { const a = acts(host); a.appendChild(l.el); actsSync(a); } }
        l.text += ev.text;
        l.el.querySelector('.ta').textContent = l.text.replace(/\s+/g, ' ').slice(-140);
        l.el.querySelector('.tb').textContent = l.text;
        if (!l.raf) l.raf = requestAnimationFrame(() => { l.raf = 0; if (!l.el.isConnected) return; const a = l.el.parentElement; if (a && a.classList.contains('fold')) actsSync(a); stickBottom(() => {}); });
      } else {
        clearLive('thinking');
        let l = L.text;
        if (!l) { l = L.text = { text: '', el: el('<div class="msg asst live"><div class="md"></div></div>') }; host.appendChild(l.el); }
        l.text += ev.text; liveText(sid);
      }
      break;
    }
  }
}
const fmtTok = (n) => (n < 1000 ? String(n) : n < 1e6 ? (n / 1e3).toFixed(n < 1e4 ? 1 : 0) + 'k' : (n / 1e6).toFixed(n < 1e7 ? 2 : 1) + 'M');
const ctxMax = (s) => (/\[1m\]/i.test(s.model || '') || (s.ctx || 0) > 200000 ? 1000000 : 200000);
const fmtDur = (ms) => (ms < 60000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`);
function hour() { const h = new Date().getHours(); return h < 5 ? 'Working late' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'; }
const RENDER_PAGE = 400;
const RENDER_N = {};
let DOC_BATCH = null;
function renderTranscript(keepPos) {
  const t = $('transcript'); TOOLS[cur] = {}; delete LIVE[cur]; DELN[cur] = 0;
  if (!cur || !sess(cur)) {
    const ready = S.accounts.filter((a) => a.signedIn && a.enabled && quotaLeft(a) > 1).length;
    t.innerHTML = typeof homeHtml === 'function' ? homeHtml(ready) : `<div class="hero"><span class="hlogo">${ic('spark', 34, 1.8)}</span><h1>${hour()}</h1><p>${ready ? `${ready} account${ready > 1 ? 's' : ''} ready. Auto picks the account and model with the most room for each task.` : 'Sign in to an account in the sidebar to start.'}</p></div>`;
    return;
  }
  const prevH = keepPos ? t.scrollHeight : 0, prevTop = keepPos ? t.scrollTop : 0;
  const all = EV[cur] || [];
  const cap = RENDER_N[cur] || RENDER_PAGE;
  const start = Math.max(0, all.length - cap);
  const shown = start ? all.slice(start) : all;
  t.innerHTML = '<div class="col"></div>';
  const host = t.querySelector('.col');
  if (start > 0) {
    const more = el(`<div class="more-ev"><button class="btn ghost" type="button">Show earlier (${start} more step${start === 1 ? '' : 's'})</button></div>`);
    more.querySelector('button').onclick = () => { RENDER_N[cur] = cap + RENDER_PAGE; renderTranscript(true); };
    host.appendChild(more);
  }
  delete PLAN[cur];
  DOC_BATCH = { sid: cur, host, jobs: [] };
  try {
    for (const ev of shown) renderEvent(ev, cur);
  } finally {
    const batch = DOC_BATCH; DOC_BATCH = null;
    if (batch && batch.jobs.length) docFlushBatch(batch);
  }
  renderQueue();
  if (keepPos) t.scrollTop = prevTop + (t.scrollHeight - prevH);
  else toBottom();
}
$('transcript').addEventListener('scroll', () => $('topbar').classList.toggle('scrolled', $('transcript').scrollTop > 4));
$('sub').addEventListener('click', (e) => { const b = e.target.closest('[data-back]'); if (b) openSession(b.dataset.back); });
$('transcript').addEventListener('click', async (e) => {
  const ah = e.target.closest('.an-h');
  if (ah) { const n = ah.parentElement, b = n.querySelector('.an-b'); b.hidden = !b.hidden; n.classList.toggle('open', !b.hidden); return; }
  const pb = e.target.closest('#pend button'); if (pb && cur) { pendClick(pb); return; }
  const pi = e.target.closest('#pend .aw-i'); if (pi) { pi.classList.toggle('full'); return; }
  const rw = e.target.closest('.rwd, .rmv');
  if (rw && cur) { const m = rw.closest('.msg.user'); const all = [...$('transcript').querySelectorAll('.msg.user')]; rewindAt(cur, all.length - all.indexOf(m), rw.classList.contains('rmv')); return; }
  const cp = e.target.closest('.copy');
  if (cp) { const code = cp.closest('.codeblk').querySelector('code').innerText; navigator.clipboard.writeText(code).then(() => { cp.lastChild.textContent = 'Copied'; setTimeout(() => (cp.lastChild.textContent = 'Copy'), 1400); }); return; }
  const c = e.target.closest('.subcard'); if (!c) return;
  const kids = S.sessions.filter((x) => x.parentId === cur && x.kind === 'delegate' && !x.toolUseId);
  if (!c.dataset.tool) { // a delegated task: the chat with its name that was started for this card
    const name = (x) => String(x || '').replace(/\s+/g, ' ').slice(0, 70), t = +c.dataset.t || 0, err = c.dataset.err;
    const same = kids.filter((x) => name(x.title) === name(c.dataset.title)).sort((a, b) => a.createdAt - b.createdAt);
    const s = same.find((x) => x.createdAt >= t - 5000 && x.createdAt <= t + 600000) || (err ? null : same.pop() || kids.sort((a, b) => a.createdAt - b.createdAt)[+c.dataset.n || 0]);
    if (s) openSession(s.id); else toast(err ? 'No chat was started for this one: ' + err : c.classList.contains('pending') ? 'That session is still starting.' : 'Its chat is no longer in the list.');
    return;
  }
  const from = cur, r = await hub.sessionSub(from, c.dataset.tool);
  if (!r || !r.id) return toast('No record of that subagent’s work was found.');
  if (cur !== from) return;
  if (r.fresh) delete EV[r.id];
  await refreshState(); openSession(r.id);
});

hub.onEvent((sid, ev) => {
  if (ev.k !== 'delta') { if (EV[sid]) EV[sid].push(ev); else if (BUF[sid]) BUF[sid].push(ev); }
  if (ev.k === 'text' && !ev.parent) LAST[sid] = plain(ev.text); else if (ev.k === 'tool' && !ev.parent) { const v = toolView(ev.name, ev.input); LAST[sid] = v.verb + ' ' + (v.arg || ''); }
  if (sid === cur && EV[sid] && view === 'session') {
    if (!$('transcript').querySelector('.col')) $('transcript').innerHTML = '<div class="col"></div>';
    stickBottom(() => { renderEvent(ev, sid); if (ev.qid) renderQueue(); });
  }
  if (view === 'fleet' && ev.k !== 'delta') scheduleFleet();
});
hub.onState((st) => { S = st; if (st.modelsRev !== MODELS_REV) { MODELS_REV = st.modelsRev; loadModels(); } renderAll(); });
hub.onOpen((sid) => openSession(sid));
hub.onNotify((n) => notify(n));

const plain = (t) => String(t || '').replace(/```[\s\S]*?```/g, ' ').replace(/[#*_`>|]+/g, '').replace(/\s+/g, ' ').trim();
// ---------- fleet ----------
let fleetT = null; const scheduleFleet = () => { if (!fleetT) fleetT = setTimeout(() => { fleetT = null; renderFleet(); }, 400); };
function renderFleet() {
  if (view !== 'fleet') return;
  const lanes = byQuota(S.accounts).map((a) => {
    const list = S.sessions.filter((s) => s.accountId === a.id && s.kind !== 'swarm').sort((x, y) => (y.status === 'running') - (x.status === 'running') || y.updatedAt - x.updatedAt).slice(0, 10);
    const u = a.usage && !a.usage.error ? a.usage : null;
    return `<div class="lane"><h3><span class="dotc" style="background:${a.color}"></span>${esc(a.label)}<span class="sp"></span>${a.running ? `<span class="tag run">${a.running} running</span>` : ''}</h3><div class="em">${esc(a.email || 'signed out')}</div>${u && u.offers && u.offers.length ? `<div class="offer"><b>Offer available</b> ${esc(u.offers.map((o) => (o.text || o.key.replace(/_/g, ' '))).join(' · ').slice(0, 160))}<button class="btn sm" data-act="offer">Open to claim</button></div>` : ''}${u ? barRow('5-hour', u.five) + barRow('Week', u.week) : ''}
      ${list.map((s) => `<div class="card" data-sid="${s.id}"><div class="t"><span class="st ${s.status}"><i></i></span><span class="n">${esc(s.title)}</span><span class="tag">${esc(tierName(s.model))}</span></div><div class="l">${esc(LAST[s.id] || s.summary || (S.projects.find((p) => p.id === s.projectId) || {}).name || '')}</div></div>`).join('') || '<div class="idle">Idle</div>'}</div>`;
  }).join('');
  keepScroll($('view-fleet'), () => { $('view-fleet').innerHTML = `<div class="fleet-h"><h2>Fleet</h2><span>Every account, what it is running and how much quota is left</span></div><div class="lanes">${lanes}</div>`; });
}
$('view-fleet').addEventListener('click', (e) => { const c = e.target.closest('.card'); if (c) openSession(c.dataset.sid); });
function setView(v) {
  view = v; $('view-session').hidden = v !== 'session'; $('view-fleet').hidden = v !== 'fleet'; $('view-review').hidden = v !== 'review'; $('view-running').hidden = v !== 'running'; $('view-sched').hidden = v !== 'sched'; $('view-settings').hidden = v !== 'settings'; $('btnSettings').classList.toggle('on', v === 'settings'); document.body.dataset.view = v;
  if (v === 'settings') { $('title').value = 'Settings'; $('title').disabled = true; $('sub').textContent = ''; $('btnStop').classList.remove('on'); if (typeof settingsRender === 'function') settingsRender(); }
  $('btnFleet').classList.toggle('on', v === 'fleet'); $('btnRunning').classList.toggle('on', v === 'running');
  if (v === 'running') { $('title').value = 'Running'; $('title').disabled = true; $('sub').textContent = ''; $('btnStop').classList.remove('on'); runLoad(); }
  $('btnReview').classList.toggle('on', v === 'review'); $('btnSched').classList.toggle('on', v === 'sched');
  if (v === 'sched') { $('title').value = 'Scheduled'; $('title').disabled = true; $('sub').textContent = 'Tasks that start by themselves'; $('btnStop').classList.remove('on'); schedLoad(); }
  if (v === 'review') { $('title').value = 'Review'; $('title').disabled = true; $('sub').textContent = 'Videos and images your sessions produced'; $('btnStop').classList.remove('on'); }
  if (v === 'fleet') { $('title').value = 'Fleet'; $('title').disabled = true; $('sub').textContent = ''; $('btnStop').classList.remove('on'); renderFleet(); }
}
// ---- Scheduled tasks: made by asking any chat ("every weekday at 9 ..."); managed here ---------------------------------
const SC = { data: null };
async function schedLoad() {
  SC.data = await hub.schedList().catch(() => null); schedRender();
  const n = SC.data ? SC.data.tasks.filter((t) => t.enabled).length : 0; $('schedCount').textContent = n || '';
  if (SC.focus) { const el = document.querySelector(`#view-sched .sch[data-id="${CSS.escape(SC.focus)}"]`); SC.focus = null; if (el) { el.scrollIntoView({ block: 'center' }); el.classList.add('hit'); setTimeout(() => el.classList.remove('hit'), 2500); } }
}
function schedRender() {
  const d = SC.data; if (!d) return;
  const card = (t) => `<div class="sch${t.enabled ? '' : ' off'}" data-id="${esc(t.id)}"><div class="sch-b"><div class="sch-t">${esc(t.title)}</div><div class="sch-m"><span>${esc(t.when)}</span>${t.next && t.enabled ? `<span>next ${esc(t.next)}</span>` : `<span>${t.schedule.kind === 'once' && t.runs ? 'done' : 'paused'}</span>`}<span>${t.target === 'chat' ? 'continues its chat' : 'new chat each time'}</span>${t.runs ? `<span>ran ${t.runs}×</span>` : ''}</div><div class="sch-p">${esc(t.prompt.slice(0, 240))}${t.prompt.length > 240 ? '…' : ''}</div>${t.last ? `<div class="sch-r ${t.last.status === 'running' ? 'run' : ''}"><b>${t.last.status === 'running' ? 'Running now' : 'Last run'}</b> ${esc(t.last.text || (t.last.status === 'running' ? 'working…' : 'no reply'))}</div>` : ''}</div>
    <div class="sch-a"><button data-a="run" title="Run it now">${ic('play', 12)}Run now</button><button data-a="toggle">${t.enabled ? 'Pause' : 'Resume'}</button>${t.lastSid ? `<button class="ic" data-a="open" title="Open its last chat">${ic('chat', 15)}</button>` : ''}<button class="ic" data-a="del" title="Delete">${ic('x', 15)}</button></div></div>`;
  $('view-sched').innerHTML = `<div class="fleet-h"><h2>Scheduled</h2><span>Ask any chat in plain words, e.g. “every weekday at 9 check the Unreal queue” or “tomorrow 3pm render the trailer”. Times are this computer's.</span></div>
    <div class="sch-bar"><button id="schPause" class="${d.paused ? 'pri' : ''}">${d.paused ? 'Scheduler is paused: nothing runs. Resume' : 'Pause all'}</button><button id="schNew">${ic('plus', 13)}New: ask in a chat</button></div>
    ${d.tasks.length ? d.tasks.map(card).join('') : '<div class="sl-empty">Nothing scheduled yet.</div>'}
    ${d.log.length ? `<div class="sch-log"><b>Recent</b>${d.log.slice(-8).reverse().map((l) => `<div><span>${new Date(l.at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>${esc(l.what)}</div>`).join('')}</div>` : ''}`;
}
$('view-sched').addEventListener('click', async (e) => {
  if (e.target.closest('#schPause')) { SC.data = await hub.schedPause(!(SC.data && SC.data.paused)); schedRender(); return; }
  if (e.target.closest('#schNew')) { setView('session'); goHome(); $('input').value = 'Schedule: '; $('input').focus(); return; }
  const c = e.target.closest('.sch'); const b = e.target.closest('[data-a]'); if (!c || !b) return;
  const t = SC.data.tasks.find((x) => x.id === c.dataset.id); if (!t) return;
  if (b.dataset.a === 'toggle') await hub.schedUpdate(t.id, { enabled: !t.enabled });
  else if (b.dataset.a === 'del') await hub.schedRemove(t.id);
  else if (b.dataset.a === 'run') { if (b.disabled) return; b.disabled = true; b.textContent = 'Starting…'; const r = await hub.schedRunNow(t.id); if (r && r.error) { toast(r.error); } else if (r && r.sid) { await refreshState(); setView('session'); openSession(r.sid); return; } }
  else if (b.dataset.a === 'open' && t.lastSid) { await refreshState(); setView('session'); openSession(t.lastSid); return; }
  schedLoad();
});
$('btnSched').onclick = () => { if (view === 'sched') { setView('session'); syncControls(); } else setView('sched'); };
setInterval(() => { if (view === 'sched') schedLoad(); }, 20000); setTimeout(schedLoad, 3000);
$('btnFleet').onclick = () => { if (view === 'fleet') { setView('session'); syncControls(); } else setView('fleet'); };

// ---------- running: everything that runs now, who started it, Stop / Pause / Resume ----------
let RUN = { items: [] }; const RUNBUSY = new Map(); let runT = null, runLoading = false;
async function runLoad() {
  if (runLoading) return; runLoading = true;
  try { const r = await hub.tasksList(); if (r && !r.error) RUN = r; } catch {} finally { runLoading = false; }
  renderRunning();
  clearTimeout(runT); if (view === 'running') runT = setTimeout(runLoad, 2000);
}
const RUNGROUPS = { hub: 'Chats and delegated tasks', workboard: 'Workboard workers', process: 'Unreal and Blender not started by a chat here' };
function runRow(x) {
  const b = RUNBUSY.get(x.id); const st = b || x.state;
  const busyNow = !!b || /^(stopping|pausing)/.test(x.state);
  const stCls = /stop|paus/.test(st) && busyNow ? 'warn' : st === 'running' ? 'run' : st === 'paused' ? 'warn' : '';
  const meta = [x.kind, x.account, x.model ? tierName(x.model) : '', x.since ? 'since ' + new Date(x.since).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + ` (${ago(x.since)})` : '', x.pid ? 'pid ' + x.pid : ''].filter(Boolean).map(esc).join(' · ');
  const btns = busyNow ? '' : (x.canResume ? `<button class="btn" data-run="resume">${ic('play', 12)} Resume</button>` : `<button class="btn" data-run="pause" title="${x.group === 'hub' ? 'Stop it now, keep its place in the Unreal queue (its Unreal is saved and closed); Resume continues it' : x.group === 'workboard' ? 'Stop it and hold it until you resume it' : 'Unreal: save and close, keep its place. Blender: freeze until Resume'}">${ic('pause', 12)} Pause</button>`) + `<button class="btn danger" data-run="stop" title="End it and every process it started now; nothing restarts it by itself">${ic('stop', 12)} Stop</button>`;
  return `<div class="runrow" data-id="${esc(x.id)}"${x.sid ? ` data-sid="${x.sid}"` : ''}>
    <div class="rr-main"><div class="rr-t"><span class="tag ${stCls}">${esc(st)}</span><b>${esc(x.title)}</b></div>
    <div class="rr-by">Started by: <b>${esc(x.by || 'unknown')}</b>${x.parent ? ` · in “${esc(x.parent)}”` : ''}</div>
    <div class="rr-m">${meta}</div>
    ${x.procs ? `<div class="rr-m">Processes (${x.nprocs}): ${esc(x.procs)}</div>` : ''}${x.slot ? `<div class="rr-m">Unreal: ${esc(x.slot)}${x.boot ? ' · ' + esc(x.boot) : ''}</div>` : x.boot ? `<div class="rr-m">${esc(x.boot)}</div>` : ''}
    ${x.note ? `<div class="rr-note">${esc(x.note)}</div>` : ''}</div>
    <div class="rr-b">${x.sid ? '<button class="btn" data-run="open">Open</button>' : ''}${btns}</div></div>`;
}
function renderRunning() {
  if (view !== 'running') return;
  const items = RUN.items || [];
  const groups = Object.keys(RUNGROUPS).map((g) => { const l = items.filter((x) => x.group === g); return l.length ? `<h3 class="run-g">${esc(RUNGROUPS[g])}</h3>${l.map(runRow).join('')}` : ''; }).join('');
  keepScroll($('view-running'), () => { $('view-running').innerHTML = `<div class="fleet-h"><h2>Running</h2><span>Everything running now and who started it. Stop ends it and every process it started; Pause keeps its place. Nothing restarts a stopped task by itself.</span></div>${groups || '<div class="idle">Nothing is running.</div>'}`; });
}
$('view-running').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-run]'); const row = e.target.closest('.runrow'); if (!b || !row) return;
  const op = b.dataset.run, id = row.dataset.id;
  if (op === 'open') { setView('session'); openSession(row.dataset.sid); return; }
  const it = (RUN.items || []).find((x) => x.id === id) || {};
  if (op === 'stop' && it.group === 'process' && !await askHere('Confirm stop', { note: 'Unsaved work in it is lost.' })) return;
  RUNBUSY.set(id, op === 'stop' ? 'stopping…' : op === 'pause' ? 'pausing…' : 'resuming…'); renderRunning();
  try {
    const r = await hub.tasksAct(op, id);
    if (r && r.error) notify({ title: `Could not ${op} ${it.title || ''}`, body: r.error, kind: 'error' });
    else if (r && r.text) notify({ title: `${op === 'stop' ? 'Stopped' : op === 'pause' ? 'Paused' : 'Resumed'}: ${it.title || ''}`, body: r.text, kind: 'info' });
  } finally { RUNBUSY.delete(id); runLoad(); }
});
$('btnRunning').onclick = () => { if (view === 'running') { setView('session'); syncControls(); } else setView('running'); };

// ---------- sending ----------
const composerOpts = () => ({ accountMode: $('selAcct').value || 'auto', modelMode: $('selModel').value, permission: $('selPerm').value, effort: effWant, ultracode: ultraOn() });
let sending = false;
// key: the chat the text belongs to ('new' = a chat that doesn't exist yet). Never depends on what is open by the time it finishes.
// mode 'now' (Enter, Send button): goes in right away, steering a running reply. 'queue' (Ctrl+Enter): waits for the reply to finish.
async function submitKey(key, mode = 'now') {
  let text = (key === curKey() ? $('input').value : draft[key] || '').trim();
  const att = ATT[key] || [];
  if (att.length && !(MIC.on || MIC.finishing)) text = (text ? text + '\n\n' : '') + att.map((a) => `[Screenshot: ${a.path}]`).join('\n');
  // Still dictating into this chat: finish the transcription first, then send the whole thing (nothing gets cut off).
  if ((MIC.on || MIC.finishing) && MIC.key === key) { const again = MIC.sendAfter && MIC.finishing; MIC.sendAfter = true; if (MIC.on) micFinish(); else hub.voiceFinish(); $('voiceText').textContent = 'Sending in a moment…'; if (again) hub.voiceFinish(); return; }
  if (!text || sending) return;
  const s = key === 'new' ? null : sess(key);
  sending = true;
  try {
    setComposer(key, ''); if (att.length) { delete ATT[key]; renderAtt(); }
    if (key === 'new') {
      const pid = homeFolder || ($('selFolder').value && $('selFolder').value !== '__add' ? $('selFolder').value : null);
      if ($('swarmOn').checked) {
        const id = await hub.swarmStart({ projectId: pid, goal: text, isolate: $('swarmIso').checked, permission: $('selPerm').value });
        if (id && id.error) { putBack(key, text); return toast(id.error); }
        if (homeSec) await hub.sectionMove([id], homeSec); await refreshState(); if (curKey() === 'new') openSession(id); return;
      }
      const id = await hub.sessionNew(Object.assign({ projectId: pid, sectionId: homeSec }, composerOpts()));
      EV[id] = [];
      const r = await hub.sessionSend(id, text, composerOpts(), 'now');
      await refreshState();
      if (curKey() === 'new') { homeFolder = null; homeSec = null; openSession(id); } else notify({ title: 'Started a new chat', body: text.slice(0, 100), kind: 'info', sid: id, keep: false });
      if (r && r.error) toast(r.error);
      return;
    }
    const r = await hub.sessionSend(key, text, key === cur ? composerOpts() : null, mode);
    if (r && r.error) { toast(r.error); return; }
    if (r && r.queued && !r.elsewhere && !r.steered && !r.live) toast('Queued: it goes in when the current reply finishes.');
    if (r && r.delegated) { await refreshState(); toast('Handed to a sub-session (listed under this chat).'); }
    if (r && r.elsewhere) { await refreshState(); toast('Queued: it goes in the moment that chat finishes its current step. Enter (without Ctrl) replies right away on a branch.'); }
  } finally { sending = false; syncSendBtn(); }
}
$('btnCont').onclick = async () => {
  const sid = cur; const s = sess(sid); if (!s || $('btnCont').disabled) return;
  const btn = $('btnCont'); btn.disabled = true; btn.innerHTML = ic('play', 12) + 'Starting…';
  try { const r = await hub.sessionSend(sid, 'continue', composerOpts(), 'now'); if (r && r.error) toast(r.error); await refreshState(); }
  finally { btn.disabled = false; if (cur === sid) syncControls(); }
};
$('btnSend').onclick = () => { if ($('btnSend').classList.contains('stop')) { if (cur) hub.sessionStop(cur); return; } submitKey(curKey()); };
// Enter: send now (steers a running reply). Ctrl+Enter: queue it for when the reply finishes. Shift+Enter: new line.
$('input').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submitKey(curKey(), e.ctrlKey || e.metaKey ? 'queue' : 'now'); } });
$('input').addEventListener('input', () => { editedAt = Date.now(); autosize(); syncSendBtn(); if (!MIC.on) setDraft(curKey(), $('input').value); clearTimeout(updateRoute.t); updateRoute.t = setTimeout(updateRoute, 300); });
$('input').addEventListener('focus', () => hub.voiceWarm());
$('input').addEventListener('input', () => { if (MIC.finishing && !MIC.on && MIC.key === curKey()) hub.voiceFinish(); }); // you started editing: take the text as it is
// ---------- pasted / dropped screenshots ----------
// In the text Claude gets, a screenshot is a line with its path. In the chat it is always shown as the picture itself.
function splitShots(text) {
  const paths = []; const t = String(text || '').replace(/\n*\[Screenshot: ([^\]\n]+)\][ \t]*/g, (m, p) => { paths.push(p.trim()); return ''; });
  return { text: paths.length ? t.trim() : t, paths };
}
function bubFill(bub, text, sid) {
  const x = splitShots(text), paths = [...new Set(x.paths)]; bub.textContent = x.text; if (!paths.length) return x.text;
  const s = sess(sid) || {}, items = paths.map((p) => ({ g: { title: s.title || '', account: (acct(s.accountId) || {}).label || '', hubSession: sid }, i: { path: p, name: p.split(/[\\/]/).pop(), kind: 'image' } }));
  const d = el(`<div class="ushots${paths.length > 1 ? ' many' : ''}">${paths.map((p, n) => `<button type="button" data-n="${n}" title="Open full size"><img decoding="async" src="${mediaUrl(p)}" alt="Screenshot"></button>`).join('')}</div>`);
  d.querySelectorAll('img').forEach((im) => { im.onload = () => { if (FOLLOW.on) toBottom(); }; im.onerror = () => { const b = im.parentElement; b.className = 'gone'; b.textContent = 'Screenshot no longer on disk'; }; });
  d.onclick = (e) => { const b = e.target.closest('button'); if (b && !b.classList.contains('gone')) lbShow(items, +b.dataset.n, 'chat'); };
  bub.appendChild(d); return x.text;
}
// A message back in the box to edit: its text as text, its screenshots as attached pictures.
function putBack(key, text, after) {
  const x = splitShots(text), more = (after || '').trim();
  if (x.paths.length) { const have = ATT[key] = ATT[key] || []; for (const p of x.paths) if (!have.some((a) => a.path === p)) have.push({ path: p, url: mediaUrl(p) }); }
  setComposer(key, more ? (x.text ? x.text + '\n' : '') + after : x.text); if (key === curKey()) renderAtt();
}
function renderAtt() {
  const list = ATT[curKey()] || [], b = $('attBar');
  b.hidden = !list.length; pushUi();
  b.innerHTML = list.map((a, i) => `<figure class="att" data-n="${i}" title="${esc(a.path)}"><img src="${a.url}" alt=""><button class="ax" title="Remove">×</button></figure>`).join('');
  syncSendBtn();
}
async function addImageFiles(files) {
  const key = curKey();
  for (const f of files) {
    if (!f || !/^image\//.test(f.type)) continue;
    const ext = (f.type.split('/')[1] || 'png').replace('jpeg', 'jpg').replace(/[^a-z0-9]/g, '');
    try { const p = await hub.pasteSave(new Uint8Array(await f.arrayBuffer()), ext); (ATT[key] = ATT[key] || []).push({ path: p, url: mediaUrl(p) }); }
    catch { toast('Could not attach that image'); }
  }
  renderAtt(); $('input').focus();
}
$('input').addEventListener('paste', (e) => {
  const cd = e.clipboardData; if (!cd) return;
  const files = [...cd.items].filter((i) => i.kind === 'file' && i.type.startsWith('image/')).map((i) => i.getAsFile()).filter(Boolean);
  if (!files.length || cd.getData('text/plain')) return; // normal text paste
  e.preventDefault(); addImageFiles(files);
});
$('composer').addEventListener('dragover', (e) => { if ([...(e.dataTransfer.items || [])].some((i) => i.kind === 'file')) { e.preventDefault(); $('composer').classList.add('dropping'); } });
$('composer').addEventListener('dragleave', () => $('composer').classList.remove('dropping'));
$('composer').addEventListener('drop', (e) => { const f = [...(e.dataTransfer.files || [])].filter((x) => x.type.startsWith('image/')); $('composer').classList.remove('dropping'); if (!f.length) return; e.preventDefault(); addImageFiles(f); });
$('attBar').addEventListener('click', (e) => { const x = e.target.closest('.ax'); if (!x) return; (ATT[curKey()] || []).splice(+x.closest('.att').dataset.n, 1); renderAtt(); }); // speech model loads in the background so dictation is instant
$('btnPlus').onclick = (e) => { e.stopPropagation(); $('plusMenu').hidden = !$('plusMenu').hidden; };
$('plusMenu').addEventListener('click', (e) => { if (!e.target.closest('button[data-act="folder"]')) return; $('plusMenu').hidden = true; addFolderForNew(); });
$('swarmOn').onchange = () => { syncControls(); updateRoute(); };
async function updateRoute() {
  const chip = $('routechip');
  if ($('swarmOn').checked) { chip.innerHTML = '<b>Split across accounts</b> · a planner divides the goal, workers run in parallel, an integrator merges'; return; }
  const s = sess(cur);
  if (s && s.kind === 'subagent' && s.status === 'running') { chip.textContent = ''; return; }
  const text = $('input').value.trim();
  const r = await hub.routePreview(text || 'hello', cur, $('selAcct').value, $('selModel').value);
  if (!r || r.error) { chip.textContent = S.accounts.some((a) => a.signedIn) ? '' : 'Sign in to an account to start.'; return; }
  chip.innerHTML = `Next reply: <b>${esc(tierName(r.model))}</b> on <b>${esc(r.account)}</b>${r.move ? ' (moves this chat)' : ''}${(r.reasons || []).length ? ' · ' + esc(r.reasons.slice(0, 2).join(' · ')) : ''}`;
}
// The name above the chat: Enter, or clicking elsewhere in the hub, saves; Esc puts the real name back. Another window
// coming to the front saves nothing (half a name is never kept), and typing goes on when you are back.
function titleCommit() {
  const t = $('title'), sid = t.dataset.sid || cur, s = sess(sid), v = t.value.trim(); if (!s) return;
  if (v && v !== s.title) { s.title = v; s.titleManual = true; hub.sessionRename(sid, v); renderTree(); } else if (!v && sid === cur) t.value = s.title;
}
$('title').addEventListener('focus', () => { $('title').dataset.sid = cur || ''; });
$('title').addEventListener('blur', () => { if (document.hasFocus()) titleCommit(); });
$('title').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); titleCommit(); $('title').blur(); } else if (e.key === 'Escape') { $('title').value = (sess(cur) || {}).title || ''; $('title').blur(); } });
$('btnStop').onclick = () => { if (!cur) return; $('btnStop').classList.add('busy'); hub.sessionStop(cur).finally(() => $('btnStop').classList.remove('busy')); };
hub.onRename((sid) => renameHere(sid));
hub.onDeleted(async (sid) => { delete EV[sid]; setDraft(sid, ''); await refreshState(); if (sid === cur) goHome(); });
// With the Remote tab open, a new chat starts on that computer.
const newChat = () => { if (typeof RemoteTab !== 'undefined' && RemoteTab && RemoteTab.create()) return; goHome(); };
$('btnNew').onclick = newChat;
$('btnAddProject').onclick = () => addFolderForNew();

$('btnRefresh').onclick = async () => { toast('Refreshing quota…', 1500); await hub.usageRefresh(); };
$('btnSync').onclick = async () => { const r = await hub.syncRun(false); toast(Array.isArray(r) ? (r.join('\n') || 'Nothing to sync.') : String(r && r.error)); };

// ---------- what waits for the running reply to end ----------
// Your own messages show in the chat as sent, marked "queued": each can go in now, come back to the box or be dropped.
// Automatic ones (the Manager, the Unreal autopilot, the hub) are not yours to send: they fold into one line and go in
// together, after yours, when the reply finishes.
const PEND = { sig: '', open: {} };
// The message itself and the list of waiting ones reach the window separately, the list a moment later on a busy computer:
// one that already stands in the chat no longer waits, or it shows twice (2027-01-01).
function stillWaiting(queue, evs) {
  const read = new Set(); for (const e of (evs || []).slice(-400)) if (e.qid) [].concat(e.qid).forEach((i) => read.add(i));
  return (queue || []).filter((x) => !read.has(x.id));
}
function renderQueue() {
  $('queueBar').hidden = true; // the bar above the box is no longer used
  const s = sess(cur), t = $('transcript'), q = view === 'session' && s ? stillWaiting(s.queue, EV[cur]) : [];
  let host = t.querySelector(':scope > #pend');
  if (!q.length || !t.querySelector(':scope > .col')) { if (host) host.remove(); PEND.sig = ''; return; }
  const mine = q.filter((x) => !x.from), auto = q.filter((x) => x.from), open = !!PEND.open[cur];
  const busy = s.status === 'running', sinceOf = (x) => { if (!x.at) return ''; const m = Math.floor((Date.now() - x.at) / 60e3); return `waiting since ${new Date(x.at).toDateString() === new Date().toDateString() ? '' : new Date(x.at).toLocaleDateString([], { weekday: 'short' }) + ' '}${clock(x.at)}${m >= 1 ? ` (${m < 60 ? m + ' min' : Math.floor(m / 60) + ' h' + (m % 60 ? ' ' + (m % 60) + ' min' : '')})` : ''}`; };
  const sig = [cur, s.mirror ? 'm' : '', s.noInput ? 'n' : '', busy, Math.floor(Date.now() / 60e3), ...q.map((x) => x.sent), ...q.map((x) => x.cut ? 1 : 0), open ? 1 : 0, ...q.map((x) => x.id + ':' + (x.from || '') + ':' + (x.text || '').length)].join('|');
  if (host && sig === PEND.sig) return;
  const follow = FOLLOW.on;
  if (!host) { host = el('<div id="pend" class="col"></div>'); t.appendChild(host); }
  PEND.sig = sig;
  const when = (x) => s.mirror ? 'goes in when that chat finishes its current step' : !busy ? 'goes in with your next message or Continue' : x.sent ? 'sent, Claude reads it after the current step' : s.noInput ? 'it goes in as soon as the current step ends' : 'goes in when this reply finishes';
  // No button where it could not do anything: already sent at once, or a reply that takes no more messages.
  const nowBtn = (x) => (x.sent && x.cut) || s.noInput ? '' : `<button data-op="now" title="Send now: Claude reads it beside the running work, which is not stopped">${ic('arrowUp', 13, 2.4)}Send now</button>`;
  const who = Object.entries(auto.reduce((m, x) => { m[x.from] = (m[x.from] || 0) + 1; return m; }, {})).map(([k, n]) => (n > 1 ? `${k} ${n}` : k)).join(' · ');
  host.innerHTML = mine.map((x, i) => `<div class="upend" data-q="${esc(x.id)}"><div class="bub"></div><div class="pacts"><span class="pw">${ic('clock', 12)}Not read yet${sinceOf(x) ? ', ' + sinceOf(x) : ''} · ${when(x)}</span>${nowBtn(x)}<button data-op="edit" title="Take it back into the box to edit">${ic('edit', 13)}Edit</button><button data-op="remove" class="x" title="Remove it: it is never sent">${ic('x', 13, 2.4)}</button></div></div>`).join('') +
    (auto.length ? `<div class="await${open ? ' open' : ''}"><button class="aw-h" title="Sent to this chat by the hub's helpers while it was busy. They go in together${mine.length ? ', after your own messages,' : ''} when the reply finishes. Nothing for you to do.">${ic('clock', 13)}<span>${auto.length} automatic message${auto.length > 1 ? 's' : ''} waiting</span><i>${esc(who)}</i>${ic('chevDown', 13)}</button>` +
      (open ? `<div class="aw-l">${auto.map((x) => `<div class="aw-i" data-q="${esc(x.id)}"><b>${esc(x.from)}</b><time>${x.at ? clock(x.at) : ''}</time><span class="aw-x"></span><button data-op="remove" class="x" title="Discard it: it is never sent">${ic('x', 12, 2.4)}</button></div>`).join('')}<div class="aw-f"><span>They go in as one message${mine.length ? ', after yours' : ''}.</span><button data-op="clearauto">Discard all</button></div></div>` : '') + '</div>' : '');
  host.querySelectorAll('.upend .bub').forEach((b, i) => { bubFill(b, mine[i].text, cur); });
  host.querySelectorAll('.aw-x').forEach((b, i) => { b.textContent = (autoClass(auto[i].text) || { body: auto[i].text }).body; });
  if (follow) toBottom();
}
async function pendClick(b) {
  if (b.classList.contains('aw-h')) { PEND.open[cur] = !PEND.open[cur]; renderQueue(); return; }
  const sid = cur, op = b.dataset.op, row = b.closest('[data-q]'); if (!op) return;
  const r = await hub.sessionQueue(sid, op, row ? row.dataset.q : '');
  if (r === 'sent') toast('Sent: Claude reads it as soon as the current step lets it.');
  if (r === 'later') toast('It goes in as soon as the current step ends.');
  if (op === 'edit' && typeof r === 'string') { putBack(sid, r, $('input').value); $('input').focus(); }
  await refreshState();
}
// Rewind (text back in the box) or remove (gone, as if never sent) one of your messages and everything after it.
// n counts your messages from the newest (1 = the last). An Undo bar puts it all back until you send again.
async function rewindAt(sid, n, remove) {
  let r;
  try { r = await hub.sessionRewind(sid, { n }); }
  catch (e) { return toast('Could not rewind: ' + (e && e.message || e)); }
  if (!r || r.error) return toast((r && r.error) || 'Could not rewind');
  const prevDraft = draft[sid] || '', prevAtt = (ATT[sid] || []).slice();
  delete EV[sid]; delete BUF[sid];
  await refreshState();
  if (!remove) putBack(sid, r.text, prevDraft);
  if (cur === sid) await openSession(sid);
  if (!remove) $('input').focus();
  const what = n > 1 ? 'that message and everything after it' : 'that message and its reply';
  const bar = el(`<div class="toast undobar"><span>${remove ? 'Removed' : 'Rewound'} ${what}${r.warn ? '. ' + esc(r.warn) : ''}</span><button>Undo</button></div>`);
  const kill = setTimeout(() => bar.remove(), 12000);
  bar.querySelector('button').onclick = async () => {
    clearTimeout(kill); bar.remove();
    const u = await hub.sessionRewind(sid, { undo: true });
    if (!u || u.error) return toast((u && u.error) || 'Could not undo');
    if (!remove) { ATT[sid] = prevAtt; setComposer(sid, prevDraft); if (sid === curKey()) renderAtt(); }
    delete EV[sid]; delete BUF[sid]; await refreshState(); if (cur === sid) await openSession(sid);
  };
  $('toasts').prepend(bar); // same place as every other notification: top right
}
const rewindLast = (sid) => rewindAt(sid, 1, false);

// ---------- voice: mic recorded here, transcribed by Whisper on the GPU ----------
// The dictation belongs to the chat it was started in, even if you switch chats before it finishes.
const MIC = { on: false, key: null, stream: null, ac: null, proc: null, base: '', sendAfter: false, finishing: false };
const SEND_RE = /[\s,.]*\b(send (the )?message|send it|send now)\W*$/i;
const joinText = (a, b) => (a && b ? a + ' ' + b : a || b);
// Which microphone: yours if you picked one (right-click the mic button), else the Windows default.
const micPick = () => localStorage.getItem('micId') || '';
const MICS = { list: [], label: '' };
async function micList() {
  try {
    let d = (await navigator.mediaDevices.enumerateDevices()).filter((x) => x.kind === 'audioinput');
    if (d.length && !d.some((x) => x.label)) { // names show only once the mic was allowed: ask once, then read again
      const s = await navigator.mediaDevices.getUserMedia({ audio: true }).catch(() => null); if (s) s.getTracks().forEach((t) => t.stop());
      d = (await navigator.mediaDevices.enumerateDevices()).filter((x) => x.kind === 'audioinput');
    }
    MICS.list = d;
  } catch { MICS.list = []; }
  const pick = MICS.list.find((x) => x.deviceId === micPick()), def = MICS.list.find((x) => x.deviceId === 'default');
  MICS.label = micName(pick || def || MICS.list[0]);
  if (!MIC.on && !MIC.finishing) micUi('idle');
  return MICS.list;
}
const micName = (d) => (d && d.label ? d.label.replace(/^(Default|Communications) - /, '').replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)$/i, '') : '');
async function micMenu(x, y) {
  const list = await micList(), cur = micPick();
  const def = list.find((d) => d.deviceId === 'default');
  const set = (id) => { if (id) localStorage.setItem('micId', id); else localStorage.removeItem('micId'); micList(); toast('Microphone: ' + (micName(list.find((d) => d.deviceId === (id || 'default'))) || 'Windows default') + (MIC.on ? '\nUsed from your next dictation.' : '')); };
  const items = [{ h: 'Microphone' }, ['Windows default' + (def ? ' · ' + micName(def) : ''), () => set(''), 'mic', { check: !cur }]];
  const real = list.filter((d) => d.deviceId !== 'default' && d.deviceId !== 'communications');
  if (real.length) items.push(null);
  real.forEach((d, i) => items.push([micName(d) || 'Microphone ' + (i + 1), () => set(d.deviceId), '', { check: cur === d.deviceId }]));
  if (!list.length) items.push(['No microphone found', null, 'alert', { disabled: true }]);
  popMenu(items, x, y);
}
function micUi(state) {
  const b = $('btnMic'); b.classList.toggle('on', state === 'rec'); b.classList.toggle('busy', state === 'busy');
  const nm = MIC.label || MICS.label;
  b.title = state === 'rec' ? `Listening on ${nm || 'the microphone'}. Click to finish (Esc cancels)` : state === 'busy' ? 'Transcribing…' : `Dictate (Ctrl M)${nm ? '\nMic: ' + nm : ''}\nRight-click to choose the microphone`;
  $('composer').classList.toggle('rec', state === 'rec');
  $('voiceBar').hidden = state === 'idle';
  if (state === 'busy') $('voiceText').textContent = 'Polishing the last words… (Esc keeps the text as it is)';
  if (state === 'rec') $('voiceText').textContent = 'Listening…' + (nm ? ' · ' + nm : '');
  syncSendBtn();
}
async function micStart() {
  if (MIC.on || MIC.finishing || $('input').disabled) return;
  const opts = { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true };
  try {
    try { MIC.stream = await navigator.mediaDevices.getUserMedia({ audio: micPick() ? Object.assign({ deviceId: { exact: micPick() } }, opts) : opts }); }
    catch (e) { // the mic you picked is unplugged: use the Windows default and say so
      if (!micPick()) throw e;
      MIC.stream = await navigator.mediaDevices.getUserMedia({ audio: opts });
      notify({ title: 'Your chosen microphone is not connected', body: 'Using the Windows default for now. Right-click the mic button to choose another.', kind: 'info', keep: false, ms: 6000 });
    }
  } catch (e) { return notify({ title: 'Microphone unavailable', body: e.message + '\nRight-click the mic button to choose another microphone.', kind: 'error' }); }
  MIC.label = micName(MIC.stream.getAudioTracks()[0]); MIC.t0 = Date.now(); MIC.peak = 0; MIC.quiet = false;
  MIC.ac = new AudioContext({ sampleRate: 16000 });
  const src = MIC.ac.createMediaStreamSource(MIC.stream);
  MIC.proc = MIC.ac.createScriptProcessor(2048, 1, 1);
  MIC.proc.onaudioprocess = (e) => {
    const f = e.inputBuffer.getChannelData(0), out = new Int16Array(f.length); let peak = 0;
    for (let i = 0; i < f.length; i++) { const v = Math.max(-1, Math.min(1, f[i])); out[i] = v * 32767; if (Math.abs(v) > peak) peak = Math.abs(v); }
    hub.voiceChunk(out.buffer);
    $('btnMic').style.setProperty('--lvl', Math.min(1, peak * 3).toFixed(2));
    MIC.peak = Math.max(MIC.peak || 0, peak);
    if (!MIC.quiet && Date.now() - MIC.t0 > 4000 && MIC.peak < 0.02) { MIC.quiet = true; $('voiceText').textContent = `No sound from ${MIC.label || 'this microphone'}. Right-click the mic button to choose another.`; }
  };
  hub.voiceStart();
  src.connect(MIC.proc); MIC.proc.connect(MIC.ac.destination);
  MIC.on = true; MIC.key = curKey(); MIC.base = $('input').value.trim(); MIC.sendAfter = false; MIC.lastSet = null;
  micUi('rec');
}
function micRelease() {
  try { MIC.proc && MIC.proc.disconnect(); } catch {} try { MIC.ac && MIC.ac.close(); } catch {}
  if (MIC.stream) MIC.stream.getTracks().forEach((t) => t.stop());
  MIC.on = false; MIC.stream = MIC.ac = MIC.proc = null; $('btnMic').style.setProperty('--lvl', 0);
}
// If the speech engine never answers, the window never stays on "Polishing" for good: after 15 s it takes the text on screen, after 4 s more it gives up and says so.
function micWatch() {
  clearTimeout(MIC.wd);
  MIC.wd = setTimeout(() => { // the engine itself waits up to 2 min for a phrase on a busy PC; this only catches a hang
    if (!MIC.finishing) return; hub.voiceFinish();
    MIC.wd = setTimeout(() => {
      if (!MIC.finishing) return;
      MIC.finishing = false; MIC.key = null; MIC.sendAfter = false; micUi('idle');
      notify({ title: 'Dictation did not finish', body: 'The speech engine did not answer. The recording is saved as voice-last.wav in the Claude Hub data folder.', kind: 'error', keep: true });
    }, 4000);
  }, 130000);
}
async function micFinish() { if (!MIC.on) return; micRelease(); MIC.finishing = true; micUi('busy'); micWatch(); await hub.voiceStop(); }
async function micCancel() { if (!MIC.on && !MIC.finishing) return; clearTimeout(MIC.wd); micRelease(); MIC.finishing = false; MIC.sendAfter = false; await hub.voiceCancel(); if (MIC.key) setComposer(MIC.key, MIC.base); MIC.key = null; micUi('idle'); }
$('btnMic').onclick = () => (MIC.on ? micFinish() : micStart());
$('btnMic').onmouseenter = () => hub.voiceWarm();
$('btnMic').addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); micMenu(e.clientX, e.clientY); });
if (navigator.mediaDevices) { navigator.mediaDevices.addEventListener('devicechange', () => micList()); setTimeout(() => micList(), 1500); }
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey && e.key.toLowerCase() === 'm') { e.preventDefault(); MIC.on ? micFinish() : micStart(); }
  else if (e.key === 'Escape' && MIC.finishing && !MIC.on) hub.voiceFinish(); // stop waiting: keep the text on screen
  else if (e.key === 'Escape' && MIC.on) micCancel();
  else if (e.ctrlKey && e.key.toLowerCase() === 'n') { e.preventDefault(); newChat(); }
  else if (e.ctrlKey && e.key.toLowerCase() === 'k') { e.preventDefault(); if (typeof paletteOpen === 'function') paletteOpen(); else $('search').focus(); }
  else if (e.ctrlKey && !e.shiftKey && e.key.toLowerCase() === 'b') { e.preventDefault(); if (typeof sideToggle === 'function') sideToggle(); }
});
hub.onVoice((v) => {
  if (v.status) { if (v.status.state === 'loading' && MIC.on) $('voiceText').textContent = 'Loading speech model… keep talking, nothing is lost'; else if (v.status.state === 'ready' && MIC.on) $('voiceText').textContent = 'Listening…' + (MIC.label ? ' · ' + MIC.label : ''); else if (v.status.state === 'slow' && MIC.finishing) $('voiceText').textContent = 'The PC is busy (Unreal or a render): still turning your words into text, nothing is lost… (Esc stops waiting)'; return; }
  if (v.error) { clearTimeout(MIC.wd); micRelease(); MIC.finishing = false; MIC.key = null; MIC.sendAfter = false; micUi('idle'); return notify({ title: 'Voice error', body: v.error, kind: 'error' }); }
  if (!MIC.key) return;
  if (v.partial != null && (MIC.on || MIC.finishing)) {
    const t = v.partial.trim();
    if (MIC.finishing && MIC.key === curKey() && MIC.lastSet != null && $('input').value !== MIC.lastSet) return; // you are editing: leave it
    MIC.lastSet = joinText(MIC.base, t); setComposer(MIC.key, MIC.lastSet);
    if (t) $('voiceText').textContent = '“…' + t.slice(-90) + '”';
    if (SEND_RE.test(t)) { MIC.sendAfter = true; micFinish(); } // "...send message" ends dictation
    return;
  }
  if (v.final != null) {
    clearTimeout(MIC.wd); MIC.finishing = false; micUi('idle');
    let t = v.final.trim();
    const send = SEND_RE.test(t) || MIC.sendAfter;
    t = t.replace(SEND_RE, '').trim();
    const key = MIC.key;
    MIC.key = null; MIC.sendAfter = false; // this dictation is over: nothing more may land in any composer
    const edited = key === curKey() && MIC.lastSet != null && $('input').value !== MIC.lastSet; MIC.lastSet = null;
    if (edited) t = $('input').value.replace(SEND_RE, '').trim(); else setComposer(key, joinText(MIC.base, t));
    if (edited) { MIC.base = ''; setComposer(key, t); }
    if (send && joinText(MIC.base, t).trim()) submitKey(key); else if (key === curKey()) $('input').focus();
  }
});

// ---------- boot ----------
async function refreshState() { S = await hub.state(); renderAll(); }
function renderAll() {
  renderAccts(); renderTree();
  $('runCount').textContent = S.running ? String(S.running) : '';
  if (view === 'running' && !runLoading) { clearTimeout(runT); runT = setTimeout(runLoad, 150); }
  if (view === 'fleet') scheduleFleet(); else syncControls();
  if (cur && !sess(cur)) goHome();
  if (!updateRoute.busy) updateRoute();
  if (typeof ui2Render === 'function') ui2Render();
}
setInterval(() => { if (S.accounts.length) renderAccts(); renderQueue(); }, 30000);
(async () => {
  const ui = await hub.uiLoad().catch(() => null);
  if (ui && ui.drafts) { draft = ui.drafts; Object.assign(ATT, ui.att || {}); }
  await refreshState();
  // Back to the chat and the spot you were at if the app was only away for a moment (an update) or you left text unsent;
  // else a fresh chat.
  let at = null; try { at = JSON.parse(localStorage.getItem('place') || 'null'); } catch {}
  const was = ui && ui.place && (ui.typing || Date.now() - ui.beat < 10 * 60e3) ? ui.place : null;
  if (was) at = Object.assign({ back: 0 }, at && at.id === was.id ? at : null, { id: was.id, at: Date.now() });
  if (at && at.id && sess(at.id) && Date.now() - at.at < 10 * 60e3) {
    await openSession(at.id);
    const t = $('transcript');
    if (at.back > 6) setTimeout(() => { if (cur === at.id) { FOLLOW.on = false; t.scrollTop = t.scrollHeight - t.clientHeight - at.back; } }, 250);
  } else if (was && !was.id) { goHome(was.homeFolder, was.homeSec); if (was.folder) $('selFolder').value = was.folder; }
  else goHome();
  if (was && ui.caret && $('input').value) { $('input').focus(); $('input').setSelectionRange(ui.caret[0], ui.caret[1]); }
  uiReady = true; editedAt = ui && ui.editedAt || 0; pushUi(); setInterval(pushUi, 5000);
  const note = () => { const t = $('transcript'); try { localStorage.setItem('place', JSON.stringify({ id: cur, back: Math.max(0, t.scrollHeight - t.scrollTop - t.clientHeight), at: Date.now() })); } catch {} };
  let noteT = 0; $('transcript').addEventListener('scroll', () => { clearTimeout(noteT); noteT = setTimeout(note, 300); }, { passive: true });
  setInterval(note, 5000);
})();

// tab: 'final' = finished results only (the default), 'work' = drafts, frames, test renders, older versions and references.
// fold: chats whose media is collapsed (kept between sessions).
const RV = { data: null, kind: 'all', hide: false, tab: 'final', q: '', days: 14, flat: [], loading: false, fold: new Set(JSON.parse(localStorage.getItem('rvFold') || '[]')) };
const rvFoldSave = () => localStorage.setItem('rvFold', JSON.stringify([...RV.fold].slice(-500)));
const LB = { list: [], idx: -1, from: 'review' };
const mediaUrl = (p, thumb) => (window.HUB_REMOTE ? `/media/${thumb ? 't' : 'f'}?p=${encodeURIComponent(p)}&k=${HUB_REMOTE.key}` : `hubmedia://${thumb ? 't' : 'f'}/${encodeURIComponent(p)}`);
// Videos play straight from disk (Chromium reads and seeks the file itself, nothing passes through the hub's main process).
const videoUrl = (p) => window.HUB_REMOTE ? mediaUrl(p) : 'file:///' + p.split(/[\\/]/).map((x, i) => (i === 0 && /^[A-Za-z]:$/.test(x) ? x : encodeURIComponent(x))).join('/');
const fmtSize = (b) => (!b ? '' : b > 1e9 ? (b / 1e9).toFixed(1) + ' GB' : b > 1e6 ? (b / 1e6).toFixed(1) + ' MB' : Math.round(b / 1e3) + ' KB');
const fmtWhen = (t) => { const d = new Date(t); const s = (Date.now() - t) / 1000; return s < 3600 ? `${Math.max(1, Math.round(s / 60))}m ago` : s < 86400 ? `${Math.round(s / 3600)}h ago` : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); };
// Opens at once with the last scan; a fresh scan runs behind it and swaps in when done.
async function reviewLoad(force) {
  if (!RV.data && !force) { const l = await hub.reviewLast().catch(() => null); if (l && l.days === RV.days && !RV.data) { RV.data = l; renderReview(); updateReviewCount(); } }
  else if (RV.data) { renderReview(); updateReviewCount(); } // what is known shows at once; the fresh scan follows
  if (RV.loading) return; RV.loading = true;
  if (!RV.data) $('rvStats').textContent = 'Scanning your sessions…';
  else $('rvStats').textContent = $('rvStats').textContent.replace(/ · updating…$/, '') + ' · updating…';
  try { RV.data = await hub.reviewScan({ days: RV.days }); } finally { RV.loading = false; }
  keepScroll($('rvBody').closest('.scroll') || $('rvBody'), () => renderReview()); updateReviewCount();
}
function updateReviewCount() {
  if (!RV.data) return;
  const n = RV.data.groups.reduce((a, g) => a + g.items.filter((i) => i.final && !i.reviewed).length, 0);
  $('reviewCount').textContent = n ? (n > 999 ? '999+' : n) : '';
}
// Two tabs (2026-12-21): Finished shows only the results Claude handed over; drafts, recorded clips,
// frames, older versions and reference pictures live under Working & references, never mixed in.
function rvVisible(g) {
  const q = RV.q.toLowerCase();
  const groupHit = !q || (g.title + ' ' + g.folder + ' ' + g.account).toLowerCase().includes(q);
  return g.items.filter((i) => (RV.tab === 'final' ? i.final : !i.final) && (RV.kind === 'all' || i.kind === RV.kind) && (!RV.hide || !i.reviewed) && (groupHit || i.name.toLowerCase().includes(q)));
}
function renderReview() {
  const d = RV.data; if (!d) return;
  if (!RV.vAt || Date.now() - RV.vAt > 20000) { RV.vAt = Date.now(); hub.managerVerdicts().then((v) => { RV.verdicts = v || {}; renderReview(); }).catch(() => {}); }
  const all = d.groups.flatMap((g) => g.items);
  const fin = all.filter((i) => i.final);
  const allVids = all.filter((i) => i.kind === 'video').length;
  const finVids = fin.filter((i) => i.kind === 'video').length;
  const left = fin.filter((i) => !i.reviewed).length;
  const sess = d.groups.filter((g) => g.finals).length;
  const work = all.length - fin.length;
  const pl = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  $('rvStats').textContent = RV.tab === 'final'
    ? `${pl(finVids, 'finished video')} · ${pl(fin.length - finVids, 'finished image')} from ${pl(sess, 'chat')} · ${left} to review`
    : `${pl(work, 'working file')} (drafts, frames, test renders, older versions, references) · ${pl(allVids - finVids, 'video')}`;
  $('rvTab').querySelectorAll('button').forEach((b) => { b.classList.toggle('on', b.dataset.t === RV.tab); b.textContent = b.dataset.t === 'final' ? `Finished (${fin.length})` : `Working & references (${work})`; });
  RV.flat = [];
  const html = d.groups.map((g) => {
    const items = rvVisible(g); if (!items.length && !(g.missing || []).length) return '';
    const cards = items.map((i) => {
      const n = RV.flat.push({ g, i }) - 1;
      const vd = (RV.verdicts || {})[i.path];
      const tag = (i.final ? '' : `<span class="wip">${i.superseded ? 'Older version' : i.kind === 'video' ? 'Recorded' : 'Working file'}</span>`) + (vd && vd.mtime === Math.floor(i.mtime) ? `<span class="mv ${vd.verdict}" title="${esc('Manager: ' + (vd.notes || (vd.verdict === 'ok' ? 'passes your rules' : 'sent back to fix')))}">${vd.verdict === 'ok' ? 'Manager ✓' : 'Manager: fix'}</span>` : '');
      return `<div class="mcard${i.reviewed ? ' done' : ''}${i.final ? '' : ' work'}" data-n="${n}" title="${esc(i.path)}"><div class="th"><img loading="lazy" decoding="async" src="${mediaUrl(i.path, true)}" alt="">${i.kind === 'video' ? `<span class="play">${ic('play', 13)}</span>` : ''}${tag}<span class="kind">${esc(i.name.split('.').pop().toUpperCase())}</span><button class="rv" title="Reviewed">${ic('check', 14, 2.6)}</button></div><div class="cap"><div class="n">${esc(i.name)}</div><div class="d">${fmtSize(i.size)} · ${fmtWhen(i.mtime)}</div></div></div>`;
    }).join('');
    const unrev = items.filter((i) => !i.reviewed).length;
    const folded = RV.fold.has(g.id);
    return `<section class="rv-group${folded ? ' folded' : ''}" data-g="${esc(g.id)}"><div class="rv-gh"><button class="icon sm rv-fold" data-act="fold" title="${folded ? 'Expand' : 'Collapse'} this chat">${ic(folded ? 'chevRight' : 'chevDown', 14)}</button><span class="rv-n">${items.length}</span><span class="dotc" style="background:${esc(g.color || '#888')}"></span><span class="gt">${esc(g.title)}</span><span class="gm">${esc(g.account)} · ${esc(g.folder)} · ${fmtWhen(g.updated)}</span>${(g.missing || []).length ? `<span class="gmiss" title="${esc(g.missing.join('\n'))}">${ic('alert', 12)} ${g.missing.length === 1 ? esc(g.missing[0].split(/[\\/]/).pop()) + ' was handed over but is not on disk' : g.missing.length + ' handed-over files are not on disk'}</span>` : ''}<span class="gbtns">${unrev ? '<button class="btn ghost" data-act="all">Mark all reviewed</button>' : ''}<button class="btn" data-act="chat">${ic('chat', 14)}Open chat</button></span></div>${folded ? '' : `<div class="rv-grid">${cards}</div>${g.more && RV.tab === 'work' ? `<div class="rv-more">+${g.more} more in this chat</div>` : ''}`}</section>`;
  }).join('');
  $('rvBody').innerHTML = html || `<div class="rv-empty">${fin.length ? 'Nothing matches these filters.' : all.length ? (RV.tab === 'final' ? 'No finished videos or images were handed over in this period. Drafts and test renders are under Working & references.' : 'No working files in this period.') : 'No videos or images found in the last ' + d.days + ' days.'}</div>`;
  rvFoldLabel();
  // Thumbnails the shell can't make (some video codecs): show the video's first frame instead.
  $('rvBody').querySelectorAll('.th img').forEach((im) => { im.onerror = () => { const c = im.closest('.mcard'); thumbFallback(im, RV.flat[+c.dataset.n].i); }; });
}
function thumbFallback(im, it) {
  im.onerror = null;
  // No frame could be made: show a plain video tile, never a live <video> per card (dozens of 4K decoders froze playback).
  if (it.kind === 'video') { const d = document.createElement('div'); d.className = 'novthumb'; d.innerHTML = ic('play', 28); im.replaceWith(d); } else im.src = mediaUrl(it.path);
}
async function markReviewed(items, on) {
  items.forEach((i) => (i.reviewed = on));
  await hub.reviewMark(items.map((i) => i.path), on);
  updateReviewCount();
}
// Open the chat that produced a file: the hub's own chat, or the desktop / Workboard session brought into the hub with its history.
async function openGroupChat(g) {
  if (g.hubSession && sess(g.hubSession)) { openSession(g.hubSession); return g.hubSession; }
  const r = await hub.reviewAdopt(g.id);
  if (!r || r.error) { toast('Could not open that chat: ' + ((r && r.error) || 'unknown error')); return null; }
  g.hubSession = r; await refreshState(); openSession(r); return r;
}
$('rvBody').addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  const sec = e.target.closest('.rv-group');
  const g = sec && RV.data.groups.find((x) => x.id === sec.dataset.g);
  if (b && b.dataset.act === 'chat') { openGroupChat(g); return; }
  if ((b && b.dataset.act === 'fold') || (!b && e.target.closest('.rv-gh'))) { if (RV.fold.has(g.id)) RV.fold.delete(g.id); else RV.fold.add(g.id); rvFoldSave(); renderReview(); rvFoldLabel(); return; }
  if (b && b.dataset.act === 'all') { await markReviewed(rvVisible(g), true); renderReview(); return; }
  const c = e.target.closest('.mcard'); if (!c) return;
  const { i } = RV.flat[+c.dataset.n];
  if (b && b.classList.contains('rv')) { await markReviewed([i], !i.reviewed); c.classList.toggle('done', i.reviewed); if (RV.hide && i.reviewed) renderReview(); return; }
  lbShow(RV.flat, +c.dataset.n, 'review');
});
$('rvKind').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; RV.kind = b.dataset.k; $('rvKind').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b)); renderReview(); });
$('rvHide').onchange = (e) => { RV.hide = e.target.checked; renderReview(); };
$('rvTab').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; RV.tab = b.dataset.t; renderReview(); rvFoldLabel(); });
// Collapse all / Expand all: every chat on the page folds to its header line (and back).
const rvFoldLabel = () => { const ids = (RV.data ? RV.data.groups : []).filter((g) => rvVisible(g).length || (g.missing || []).length).map((g) => g.id); $('rvFold').textContent = ids.length && ids.every((id) => RV.fold.has(id)) ? 'Expand all' : 'Collapse all'; };
$('rvFold').onclick = () => { const ids = (RV.data ? RV.data.groups : []).filter((g) => rvVisible(g).length || (g.missing || []).length).map((g) => g.id); const fold = !(ids.length && ids.every((id) => RV.fold.has(id))); for (const id of ids) fold ? RV.fold.add(id) : RV.fold.delete(id); rvFoldSave(); renderReview(); rvFoldLabel(); };
$('rvDays').onchange = (e) => { RV.days = +e.target.value; reviewLoad(true); };
$('rvSearch').addEventListener('input', (e) => { RV.q = e.target.value.trim(); renderReview(); });
$('rvRefresh').onclick = () => reviewLoad(true);
$('btnReview').onclick = () => { if (view === 'review') { setView('session'); syncControls(); } else { setView('review'); reviewLoad(); } };

// Files Claude hands over in a chat show up as thumbnails under its message; click one to view it full size.
const MEDIA_RX = /(?<![A-Za-z])[A-Za-z]:[\\/][^"<>|*?\r\n\t`()[\]]{3,260}?\.(?:mp4|mov|webm|mkv|m4v|png|jpe?g|gif|webp)(?![A-Za-z0-9])/gi;
// The path as it is on disk. In a file:/// link spaces are written %20 (2026-12-22: "file:///A:/x.mp4" was read as drive "e:").
function mediaPath(m) {
  let p = m[0];
  if (/%[0-9a-f]{2}/i.test(p) && /file:\/{2,3}$/i.test(m.input.slice(Math.max(0, m.index - 8), m.index))) { try { p = decodeURIComponent(p); } catch {} }
  return p.replace(/\//g, '\\').replace(/\\{2,}/g, '\\');
}
function mediaStrip(text, sid) {
  const seen = new Set(); const list = [];
  for (const m of String(text).matchAll(MEDIA_RX)) {
    const p = mediaPath(m); const k = p.toLowerCase(); if (seen.has(k)) continue; seen.add(k);
    list.push(p); if (list.length >= 12) break;
  }
  if (!list.length) return null;
  const s = sess(sid) || {};
  const items = list.map((p) => ({ g: { title: s.title || '', account: (S.accounts.find((a) => a.id === s.accountId) || {}).label || '', hubSession: sid }, i: { path: p, name: p.split('\\').pop(), kind: /\.(mp4|mov|webm|mkv|m4v)$/i.test(p) ? 'video' : 'image' } }));
  const d = el(`<div class="mstrip">${items.map((x, n) => `<button class="mthumb" data-n="${n}" title="${esc(x.i.path)}"><img loading="lazy" src="${mediaUrl(x.i.path, true)}" alt="">${x.i.kind === 'video' ? `<span class="play">${ic('play', 11)}</span>` : ''}<span class="mn">${esc(x.i.name)}</span></button>`).join('')}</div>`);
  d.querySelectorAll('img').forEach((im) => { im.onerror = () => { const b = im.closest('.mthumb'); if (b) b.remove(); if (!d.querySelector('.mthumb')) d.remove(); }; });
  d.onclick = (e) => { const b = e.target.closest('.mthumb'); if (b) lbShow(items, +b.dataset.n, 'chat'); };
  return d;
}

// Images and videos shown right in the chat: the picture itself, or a playable video (poster = its thumbnail).
function mediaList(text, max = 8) {
  const seen = new Set(); const list = [];
  for (const m of String(text || '').matchAll(MEDIA_RX)) {
    const p = mediaPath(m); const k = p.toLowerCase(); if (seen.has(k)) continue; seen.add(k);
    list.push(p); if (list.length >= max) break;
  }
  return list;
}
function mountInlineVideo(fig, p) {
  const slot = fig.querySelector('.vplay'); if (!slot) return;
  const v = document.createElement('video');
  v.controls = true; v.autoplay = true; v.playsInline = true; v.preload = 'auto';
  v.poster = mediaUrl(p, true); v.src = videoUrl(p);
  v.addEventListener('play', () => {
    document.querySelectorAll('#transcript video').forEach((other) => { if (other !== v && !other.paused) other.pause(); });
  });
  v.onerror = () => {
    const d = fig.closest('.minline');
    if (d && d.classList.contains('from-tool')) { fig.remove(); if (!d.querySelector('.mi')) d.remove(); }
    else fig.classList.add('broken');
  };
  document.querySelectorAll('#transcript video').forEach((other) => { if (!other.paused) other.pause(); });
  slot.replaceWith(v);
}
function mediaInline(text, sid, max = 6) {
  const list = mediaList(text, max);
  if (!list.length) return null;
  const s = sess(sid) || {};
  const items = list.map((p) => ({ g: { title: s.title || '', account: (S.accounts.find((a) => a.id === s.accountId) || {}).label || '', hubSession: sid }, i: { path: p, name: p.split('\\').pop(), kind: /\.(mp4|mov|webm|mkv|m4v)$/i.test(p) ? 'video' : 'image' } }));
  const d = el(`<div class="minline">${items.map((x, n) => `<figure class="mi ${x.i.kind}" data-n="${n}" data-path="${esc(x.i.path)}">${x.i.kind === 'video'
    ? `<button type="button" class="vplay" title="Click to play"><img loading="lazy" decoding="async" src="${mediaUrl(x.i.path, true)}" alt=""><span class="vpbtn">${ic('play', 22)}</span></button>`
    : `<img loading="lazy" decoding="async" src="${mediaUrl(x.i.path)}" alt="">`}<figcaption title="${esc(x.i.path)}"><span class="mname">${esc(x.i.name)}</span><button class="mrev" title="Show in folder">${ic('folder', 12)}</button><button class="mx" title="Open full size">${ic('ext', 12)}</button></figcaption></figure>`).join('')}</div>`);
  d.querySelectorAll('.mi.image img').forEach((im) => { im.onerror = () => { const f = im.closest('.mi'); if (f) f.remove(); if (!d.querySelector('.mi')) d.remove(); }; });
  d.querySelectorAll('.vplay img').forEach((im) => {
    im.onerror = () => {
      im.onerror = null;
      const ph = document.createElement('span'); ph.className = 'vp-none'; ph.innerHTML = ic('play', 28);
      im.replaceWith(ph);
    };
  });
  d.addEventListener('click', (e) => {
    const f = e.target.closest('.mi'); if (!f) return;
    if (e.target.closest('.vplay')) { e.preventDefault(); mountInlineVideo(f, f.dataset.path); return; }
    if (e.target.closest('.mrev')) { e.preventDefault(); hub.mediaReveal(f.dataset.path); return; }
    if (e.target.closest('.mx') || (e.target.tagName === 'IMG' && f.classList.contains('image'))) { e.preventDefault(); const v = f.querySelector('video'); if (v) v.pause(); lbShow(items, +f.dataset.n, 'chat'); }
  });
  hideMissing(d, list);
  return d;
}
function hideMissing(d, list) {
  if (!hub.mediaMissing) return;
  Promise.resolve(hub.mediaMissing(list)).then((gone) => {
    for (const f of d.querySelectorAll('.mi')) if ((gone || []).includes(f.dataset.path)) f.remove();
    if (!d.querySelector('.mi')) d.remove();
  }).catch(() => {});
}

// ---------- documents handed over in a chat: clickable links, cards, quick preview (2026-12-16) ----------
const DOC_CARD_RX = /\.(?:pdf|docx?|xlsx?|pptx?|md|markdown|txt|rtf|csv|tsv|html?|odt|ods|odp|epub)$/i;
const DOC_TEXT_RX = /\.(?:md|markdown|txt|csv|tsv|json|xml|ya?ml|log|html?)$/i;
const DOC_VIEW_RX = /\.(?:md|markdown|txt|csv|tsv|json|xml|ya?ml|log|html?|pdf|docx)$/i; // read in the side pane
const MEDIA_FILE_RX = /\.(?:mp4|mov|webm|mkv|m4v|png|jpe?g|gif|webp)$/i;
const DOC_KIND = { pdf: ['PDF', '#e5534b'], doc: ['DOC', '#4a8df0'], docx: ['DOC', '#4a8df0'], xls: ['XLS', '#2fb36d'], xlsx: ['XLS', '#2fb36d'], csv: ['CSV', '#2fb36d'], tsv: ['TSV', '#2fb36d'], ppt: ['PPT', '#e8803a'], pptx: ['PPT', '#e8803a'], md: ['MD', '#8b94a3'], markdown: ['MD', '#8b94a3'], txt: ['TXT', '#8b94a3'], log: ['LOG', '#8b94a3'], rtf: ['RTF', '#4a8df0'], html: ['HTML', '#e26d3f'], htm: ['HTML', '#e26d3f'], json: ['JSON', '#c9a227'], xml: ['XML', '#c9a227'], yaml: ['YAML', '#c9a227'], yml: ['YAML', '#c9a227'], zip: ['ZIP', '#9a7bd8'], epub: ['EPUB', '#9a7bd8'], svg: ['SVG', '#d96ab0'], odt: ['DOC', '#4a8df0'], ods: ['XLS', '#2fb36d'], odp: ['PPT', '#e8803a'] };
const WROTE = {};
const docUrl = (p) => `/media/d?p=${encodeURIComponent(p)}&k=${window.HUB_REMOTE ? HUB_REMOTE.key : ''}`;
function dcardHtml(x, sid) {
  const ext = x.name.split('.').pop().toLowerCase(); const [lab, col] = DOC_KIND[ext] || [ext.toUpperCase().slice(0, 4), '#8b94a3'];
  const can = DOC_VIEW_RX.test(x.name);
  const meta = [x.size < 1000 ? x.size + ' B' : fmtSize(x.size), fmtWhen(x.mtime)].filter(Boolean).join(' · ');
  return `<span class="dcard" data-p="${esc(x.abs)}" data-sid="${esc(sid)}" title="${esc(x.abs)}\n${can ? 'Click to read it in the side pane' : 'Click to open it'}"><span class="dti" style="--c:${col}">${esc(lab)}</span><span class="dtx"><b>${esc(x.name)}</b><small>${esc(meta)}</small></span><span class="dba"><button data-a="open" class="ib" title="Open in its app">${ic('ext', 12)}</button><button data-a="reveal" class="ib" title="Show in folder">${ic('folder', 12)}</button><button data-a="copy" class="ib" title="Copy the path">${ic('copy', 12)}</button></span></span>`;
}
// Cards for documents that exist on disk, under the message (never twice in one turn).
function docCards(host, after, infos, sid) {
  const seen = host._cards || (host._cards = new Set());
  const list = infos.filter((x) => x.ok && !x.dir && DOC_CARD_RX.test(x.name) && !seen.has(x.abs.toLowerCase())).slice(0, 6);
  if (!list.length) return;
  list.forEach((x) => seen.add(x.abs.toLowerCase()));
  const d = el(`<div class="dcards">${list.map((x) => dcardHtml(x, sid)).join('')}</div>`);
  if (after && after.parentNode === host) after.insertAdjacentElement('afterend', d); else host.appendChild(d);
}
const DOC_INFOC = new Map(); // sid|path -> { at, v }
async function docInfoCached(paths, sid) {
  const now = Date.now(), out = new Map(), miss = [];
  for (const p of paths) {
    const k = sid + '|' + p; const c = DOC_INFOC.get(k);
    if (c && now - c.at < 60e3) out.set(p, c.v);
    else miss.push(p);
  }
  for (let i = 0; i < miss.length; i += 40) {
    const chunk = miss.slice(i, i + 40);
    const infos = await hub.docInfo(chunk, sid).catch(() => []);
    for (const x of infos || []) { out.set(x.p, x); DOC_INFOC.set(sid + '|' + x.p, { at: Date.now(), v: x }); }
  }
  if (DOC_INFOC.size > 4000) DOC_INFOC.clear();
  return out;
}
function docApply(msg, nodes, paths, by, sid, host) {
  nodes.forEach((n) => { n.dataset.sid = sid; const x = by.get(n.dataset.p); if (x && x.ok) { n.classList.add('ok'); n.title = x.abs + (DOC_VIEW_RX.test(x.name) ? '  (click to read it in the side pane, Ctrl+click to open it, Shift+click to show in folder)' : '  (click to open, Shift+click to show in folder)'); } else n.classList.add('gone'); });
  const mine = paths.map((p) => by.get(p)).filter((x) => x && x.ok && !MEDIA_FILE_RX.test(x.name));
  docCards(host, msg, mine, sid);
}
function docFlushBatch(batch) {
  const all = [...new Set(batch.jobs.flatMap((j) => j.paths))];
  if (!all.length) return;
  docInfoCached(all, batch.sid).then((by) => {
    if (cur !== batch.sid) return;
    for (const j of batch.jobs) if (j.msg.isConnected) docApply(j.msg, j.nodes, j.paths, by, batch.sid, batch.host);
  }).catch(() => {});
}
// After a reply is drawn: check the files its links point to; real ones become live links and get a card.
function docDecorate(msg, sid, host) {
  const nodes = [...msg.querySelectorAll('.fl')]; if (!nodes.length) return;
  const paths = [...new Set(nodes.map((n) => n.dataset.p))].slice(0, 40);
  if (DOC_BATCH && DOC_BATCH.sid === sid) { DOC_BATCH.jobs.push({ msg, nodes, paths }); return; }
  docInfoCached(paths, sid).then((by) => docApply(msg, nodes, paths, by, sid, host)).catch(() => {});
}
// Documents a Write call made this turn: cards at the end of the turn.
function docWrote(sid, host) {
  const set = WROTE[sid]; if (!set || !set.size) return; const paths = [...set]; delete WROTE[sid];
  hub.docInfo(paths, sid).then((infos) => docCards(host, null, infos || [], sid)).catch(() => {});
}
async function docAct(a, p, sid) {
  if (a === 'copy') { try { await navigator.clipboard.writeText(p); toast('Path copied'); } catch { toast(p); } return; }
  if (a === 'prev') return docPreview(p, sid);
  const r = await (a === 'reveal' ? hub.docReveal(p, sid) : hub.docOpen(p, sid)).catch((e) => ({ error: String(e.message || e) }));
  if (r && r.error) toast(r.error);
}
// What a click does: text-like files are read in the side pane, everything else opens in its own app.
// Shift = show in folder, Ctrl = open in the app.
const docClick = (p, sid, e) => docAct(e && e.shiftKey ? 'reveal' : e && (e.ctrlKey || e.metaKey) ? 'open' : DOC_VIEW_RX.test(p) ? 'prev' : 'open', p, sid);
function docBody(r) {
  if (/^(md|markdown)$/.test(r.ext)) return `<div class="md">${md(r.text)}</div>`;
  if (/^(csv|tsv)$/.test(r.ext)) {
    const sep = r.ext === 'tsv' ? '\t' : ','; const rows = r.text.split(/\r?\n/).filter((l) => l.length).slice(0, 300).map((l) => { const c = []; let cur = '', q = false; for (let i = 0; i < l.length; i++) { const ch = l[i]; if (q) { if (ch === '"' && l[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; } else if (ch === '"') q = true; else if (ch === sep) { c.push(cur); cur = ''; } else cur += ch; } c.push(cur); return c; });
    return rows.length ? `<div class="md"><table><thead><tr>${rows[0].map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${rows.slice(1).map((r2) => `<tr>${r2.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : '<pre></pre>';
  }
  let t = r.text; if (r.ext === 'json') { try { t = JSON.stringify(JSON.parse(t), null, 2); } catch {} }
  return `<pre class="dpv-pre">${esc(t)}</pre>`;
}
async function docPreview(p, sid) {
  if (docView.can(p)) { // PDF and Word: drawn page by page in the side pane
    const x = ((await hub.docInfo([p], sid).catch(() => [])) || [])[0];
    if (!x || !x.ok) { toast('That file is not on disk (any more): ' + p); return; }
    const r = { abs: x.abs, name: x.name, ext: x.name.split('.').pop().toLowerCase(), size: x.size, sid };
    rightDoc(r, '', sid, true);
    const box = $('rightPane').querySelector('.rp-body'), small = $('rightPane').querySelector('.rp-t small');
    return docView.show(r, box, (t) => { if (t && small) small.textContent += ' · ' + t; });
  }
  const r = await hub.docRead(p, sid).catch((e) => ({ error: String(e.message || e) }));
  if (!r || r.error) { toast((r && r.error) || 'Could not read it.'); return; }
  rightDoc(r, docBody(r), sid);
}
// One place for every link and document card in the hub.
document.addEventListener('click', (e) => {
  const f = e.target.closest('.fl');
  if (f) {
    e.preventDefault();
    if (f.classList.contains('rel') && !f.classList.contains('ok')) return;
    if (f.classList.contains('gone')) { toast('That file is not on disk (any more): ' + f.dataset.p); return; }
    docClick(f.dataset.p, f.dataset.sid || cur, e); return;
  }
  const dc = e.target.closest('.dcard');
  if (dc) { const b = e.target.closest('button'); if (b) docAct(b.dataset.a, dc.dataset.p, dc.dataset.sid || cur); else docClick(dc.dataset.p, dc.dataset.sid || cur, e); return; }
  const a = e.target.closest('a[href]');
  if (a) { const h = a.getAttribute('href') || ''; if (/^(https?:|mailto:)/i.test(h)) { e.preventDefault(); hub.linkOpen(h); } }
});

// Viewer
function lbShow(list, n, from) { LB.list = list; LB.from = from; $('lbAsk').value = ''; lbOpen(n); }
function lbOpen(n) {
  LB.idx = n; const it = LB.list[n]; if (!it) return;
  const { g, i } = it;
  $('lightbox').hidden = false;
  $('lbName').textContent = i.name;
  $('lbMeta').textContent = [g.title, g.account, fmtSize(i.size), i.mtime ? new Date(i.mtime).toLocaleString() : ''].filter(Boolean).join(' · ');
  $('lbCount').textContent = `${n + 1} / ${LB.list.length}`;
  $('lbReviewed').hidden = LB.from !== 'review';
  $('lbChat').hidden = LB.from !== 'review';
  $('lbReviewed').classList.toggle('on', !!i.reviewed); $('lbReviewed').lastChild.textContent = i.reviewed ? 'Reviewed' : 'Mark reviewed';
  const st = $('lbStage'); st.querySelectorAll('video').forEach((v) => v.pause()); st.innerHTML = '';
  if (i.kind === 'video') { const v = document.createElement('video'); v.preload = 'auto'; v.src = videoUrl(i.path); v.controls = true; v.autoplay = true; v.playsInline = true; st.appendChild(v); }
  else { const im = document.createElement('img'); im.src = mediaUrl(i.path); st.appendChild(im); }
}
function lbClose() { $('lbStage').querySelectorAll('video').forEach((v) => v.pause()); $('lbStage').innerHTML = ''; $('lightbox').hidden = true; if (LB.from === 'review') renderReview(); }
const lbStep = (d) => { if (LB.list.length) lbOpen((LB.idx + d + LB.list.length) % LB.list.length); };
const lbCur = () => LB.list[LB.idx];
$('lbPrev').onclick = () => lbStep(-1); $('lbNext').onclick = () => lbStep(1); $('lbClose').onclick = lbClose;
$('lbReviewed').onclick = async () => { const it = lbCur(); if (!it) return; await markReviewed([it.i], !it.i.reviewed); lbOpen(LB.idx); };
$('lbReveal').onclick = () => { const it = lbCur(); if (it) hub.mediaReveal(it.i.path); };
$('lbOpen').onclick = () => { const it = lbCur(); if (it) { $('lbStage').querySelectorAll('video').forEach((v) => v.pause()); hub.mediaOpen(it.i.path); } };
$('lbChat').onclick = async () => { const it = lbCur(); if (!it) return; lbClose(); await openGroupChat(it.g); };
// Ask for a change: goes straight to the chat that made this file, with the file named, and opens that chat.
async function lbSendAsk() {
  const it = lbCur(); const text = $('lbAsk').value.trim(); if (!it || !text) return;
  $('lbAskSend').disabled = true;
  try {
    const v = $('lbStage').querySelector('video');
    const at = v && v.currentTime > 0.5 ? ` (at ${Math.floor(v.currentTime / 60)}:${String(Math.floor(v.currentTime % 60)).padStart(2, '0')})` : '';
    const sid = it.g.hubSession && sess(it.g.hubSession) ? it.g.hubSession : (await hub.reviewAdopt(it.g.id));
    if (!sid || sid.error) { toast('Could not open that chat: ' + ((sid && sid.error) || 'unknown error')); return; }
    it.g.hubSession = sid;
    if (LB.from === 'review') await markReviewed([it.i], true);
    await hub.sessionSend(sid, `Feedback on ${it.i.path}${at}:\n${text}`);
    lbClose(); await refreshState(); openSession(sid);
  } finally { $('lbAskSend').disabled = false; }
}
$('lbAskSend').onclick = lbSendAsk;
$('lbAsk').addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); lbSendAsk(); } else if (e.key === 'Escape') $('lbAsk').blur(); });
$('lightbox').addEventListener('click', (e) => { if (e.target.id === 'lightbox') lbClose(); });
document.addEventListener('keydown', async (e) => {
  if ($('lightbox').hidden || e.target === $('lbAsk')) return;
  if (e.key === 'Escape') { e.stopPropagation(); lbClose(); }
  else if (e.key === 'ArrowRight') lbStep(1);
  else if (e.key === 'ArrowLeft') lbStep(-1);
  else if (e.key.toLowerCase() === 'r' && LB.from === 'review') { const it = lbCur(); if (it) { await markReviewed([it.i], true); lbStep(1); } }
  else if (e.key.toLowerCase() === 'c') { e.preventDefault(); $('lbAsk').focus(); }
  else if (e.key === ' ') { const v = $('lbStage').querySelector('video'); if (v) { e.preventDefault(); v.paused ? v.play() : v.pause(); } }
}, true);
// The last scan is at hand as soon as the window is up, and is brought up to date behind your back, so Review opens at once.
const reviewAhead = () => { if (!RV.loading) hub.reviewScan({ days: RV.days }).then((d) => { if (!RV.loading && d.days === RV.days) { RV.data = d; updateReviewCount(); } }).catch(() => {}); };
setTimeout(() => hub.reviewLast().then((l) => { if (l && !RV.data && l.days === RV.days) { RV.data = l; updateReviewCount(); } }), 300);
setTimeout(reviewAhead, 4000);
setInterval(() => { if (view !== 'review') reviewAhead(); }, 3 * 60e3);

// ---------- Unreal slot pane: every chat that holds or waits for Unreal, drag to reorder, pause / resume ----------
const SL = { open: localStorage.getItem('slotOpen') === '1', data: null, busy: {}, timer: null, dragging: null };
const slMin = (m) => (m == null ? '' : m < 1 ? 'under a minute' : m < 60 ? `${Math.round(m)} min` : `${Math.floor(m / 60)} h ${Math.round(m % 60)} min`);
const slSince = (iso) => (iso ? (Date.now() - new Date(iso).getTime()) / 60e3 : null);
function slotLayout() {
  $('slotPane').hidden = !SL.open; $('slotResizer').hidden = !SL.open;
  $('btnSlots').classList.toggle('on', SL.open); document.body.classList.toggle('slot-open', !!SL.open); if (SL.open && typeof rightClose === 'function') rightClose();
  const w = +localStorage.getItem('slotW') || 400; $('slotPane').style.width = Math.max(300, Math.min(w, window.innerWidth * 0.6)) + 'px';
}
async function slotPoll(force) {
  clearTimeout(SL.timer);
  if (force || SL.open || !SL.data || Date.now() - (SL.at || 0) > 25000) {
    const r = await hub.slotsState().catch((e) => ({ error: e.message }));
    if (r && !r.error) { SL.data = r; SL.at = Date.now(); SL.err = null; } else SL.err = (r && r.error) || 'failed';
    slotRender();
  }
  SL.timer = setTimeout(() => slotPoll(), SL.open ? 6000 : 30000);
}
// The pane answers three questions and nothing else: which project has Unreal and which chats work in it (together),
// which projects wait and in what order, and what needs you. History is folded away at the bottom.
const SLX = { hist: localStorage.getItem('slotHist') === '1', open: new Set() };
const slAgo = (ms) => (ms ? slMin((Date.now() - ms) / 60e3) : '');
const SLBUSY = { pause: 'pausing…', pausegroup: 'saving and closing…', resume: 'resuming…', resumeall: 'resuming…', remove: 'removing…', removeall: 'removing…', kick: 'starting…' };
const slBusy = (chats) => { for (const c of chats || []) { const op = SL.busy[c.owner]; if (op && SLBUSY[op]) return SLBUSY[op]; } return ''; };
function slChat(it, where) {
  const st = it.state;
  let right, dot;
  if (where === 'now') {
    dot = it.nobody ? 'off' : it.working ? 'ok' : 'idle';
    right = it.nobody ? 'no chat on it' : it.job ? 'job running' : it.working ? 'working' : it.lastActive ? `quiet ${slAgo(it.lastActive)}` : 'quiet';
  } else {
    dot = st;
    right = { waiting: '', paused: 'paused', stalled: 'not asking now', interrupted: 'stopped' }[st] || '';
  }
  const acts = where === 'now' ? `<span class="slr-a"><button class="ib" data-a="remove" title="Take it off Unreal">${ic('x', 13)}</button></span>` : `<span class="slr-a"><button class="ib${it.prio ? ' on' : ''}" data-a="prio" title="${it.prio ? 'Remove priority' : 'Priority: its project goes first'}">${ic('bolt', 13)}</button>${st === 'paused' ? `<button class="ib" data-a="resume" title="Resume">${ic('play', 12)}</button>` : `<button class="ib" data-a="pause" title="Skip it until you resume it">${ic('pause', 12)}</button>`}<button class="ib" data-a="remove" title="Take it off the list">${ic('x', 13)}</button></span>`;
  return `<div class="slr d-${dot}" data-o="${esc(it.owner)}" title="${esc(it.title)}${it.account ? ' · ' + esc(it.account) : ''}${it.reason ? '\n' + esc(it.reason) : ''}"><i></i><span class="slr-t">${it.prio ? `<b class="slr-p">${ic('bolt', 11)}</b>` : ''}${esc(it.title)}</span>${right ? `<span class="slr-s">${esc(right)}</span>` : ''}${acts}</div>`;
}
// Under the chat that has Unreal: which of its agents asked for it last, and for what. A click opens that one.
function slUse(x) {
  const u = x.use; if (!u) return '';
  return `<div class="slr-u" data-sid="${esc(u.sid)}" title="Open ${u.agent ? 'this subagent' : 'this chat'}">↳ ${esc(u.agent ? 'Subagent: ' + u.agent : 'The chat itself')}${u.what ? ' · ' + esc(u.what) : ''}</div>`;
}
function slNow(g, d) {
  const mins = slSince(g.since);
  const busy = g.chats.some((x) => x.working) || (g.wd && g.wd.progress);
  const waitingOthers = (d.groups || []).some((x) => !x.now && x.state === 'waiting');
  const facts = [g.mode === 'headless' && !(g.procs || []).some((p) => p.gui) ? 'Headless' : 'Editor', g.state === 'starting' ? 'opening…' : slMin(mins)];
  if (g.gpu) facts.push(g.gpu.replace(/^(NVIDIA GeForce|NVIDIA|AMD Radeon) /, ''));
  const gb = (g.procs || []).reduce((a, p) => a + (p.mb || 0), 0) / 1024; if (gb >= 0.1) facts.push(gb.toFixed(1) + ' GB');
  if ((g.procs || []).length > 1) facts.push((g.procs || []).length + ' processes');
  if (g.wd && g.wd.rendering) facts.push('rendering');
  const bz = slBusy(g.chats); if (bz) facts.push(bz);
  let note = '';
  if (g.pauseAfter) note = 'Pauses as soon as the render has ended.';
  else if (g.external) note = 'Opened outside the queue. Other projects wait until it closes.';
  else if (g.noUeMin != null && !g.ueOpen && g.idleMin) note = waitingOthers ? `Nothing is running in Unreal. The next project gets it in ${slMin(Math.max(1, g.idleMin - g.noUeMin))} unless it runs again; this one then comes back first.` : 'Nothing is running in Unreal. Nobody is waiting, so it is kept for up to 20 min.';
  else if (g.noUeMin != null && !g.ueOpen) note = g.noUeMin >= 10 ? 'Nothing is open for it any more; the next project gets Unreal now.' : `Nothing is open for it yet; the next project gets Unreal in ${slMin(Math.max(1, 10 - g.noUeMin))} if that stays so.`;
  else if (!busy && waitingOthers && g.state === 'active') note = 'Nothing is happening in it. It is saved and closed automatically if it stays idle while others wait.';
  else if (g.wd && g.wd.rendering && waitingOthers) note = 'It is rendering and stays open until that has ended.';
  else if (waitingOthers && mins >= 60) note = `It has had Unreal for ${slMin(mins)} while other projects wait. ${g.turnMin ? 'It hands over after its current Unreal run and gets it back later to finish.' : 'It passes on when its Unreal work pauses or ends.'}`;
  const log = g.ueLog && g.ueLog.line ? `<div class="sln-log" title="${esc(g.ueLog.line)}">${slAgo(g.ueLog.at)} ago · ${esc(g.ueLog.line)}</div>` : '';
  return `<div class="sln${busy ? ' busy' : ''}"><div class="sln-h"><i></i><b title="${esc(g.project)}">${esc(g.name)}</b><span class="sln-f">${facts.filter(Boolean).join(' · ')}</span><button class="ib" data-g="pausegroup" data-o="${esc((g.chats[0] || {}).owner || '')}" title="Save and close it: frees GPU and memory. Its chats go back to the front of the queue, paused">${ic('pause', 12)}</button></div>${log}<div class="sln-c">${g.chats.map((x) => slChat(x, 'now') + slUse(x)).join('')}</div>${note ? `<div class="sln-n">${note}</div>` : ''}</div>`;
}
function slWait(g, n) {
  const open = SLX.open.has(g.project);
  const names = g.chats.map((x) => x.title).join(' · ');
  const bz = slBusy(g.chats);
  const tag = bz ? `<span class="slw-tag busy">${esc(bz)}</span>` : g.state === 'paused' ? '<span class="slw-tag">paused</span>' : g.state === 'stalled' ? '<span class="slw-tag q">not asking</span>' : g.etaMin != null ? `<span class="slw-eta">${n === 1 ? 'next' : '~' + slMin(g.etaMin)}</span>` : '';
  return `<div class="slw s-${g.state}${open ? ' open' : ''}${g.prio ? ' prio' : ''}" data-p="${esc(g.project)}" draggable="true"><div class="slw-h"><span class="slw-n">${n}</span><div class="slw-b"><div class="slw-t"><b title="${esc(g.project)}">${esc(g.name)}</b>${g.chats.length > 1 ? `<span class="slw-c">${g.chats.length} chats</span>` : ''}${tag}</div>${open ? '' : `<div class="slw-s" title="${esc(names)}">${esc(names)}</div>`}</div>${g.state === 'paused' ? `<button class="ib" data-g="resumeall" title="Resume">${ic('play', 12)}</button>` : ''}<span class="slw-x">${ic('chevDown', 14)}</span></div>${open ? `<div class="slw-l">${g.chats.map((x) => slChat(x, 'wait')).join('')}</div>` : ''}</div>`;
}
// The Manager: one chat on an account you pick that oversees the slot, stuck chats, videos and lessons.
const MG = { st: null, at: 0 };
function managerBar() {
  if (!MG.at || Date.now() - MG.at > 15000) { MG.at = Date.now(); hub.managerStatus().then((st) => { MG.st = st; slotRender(); }).catch(() => {}); }
  const st = MG.st; if (!st) return '';
  const opts = '<option value="auto">auto</option>' + S.accounts.map((a) => `<option value="${a.id}"${st.accountId === a.id ? ' selected' : ''}>${esc(a.label)}</option>`).join('');
  return `<div class="mgbar${st.on ? ' on' : ''}"><div class="mg-h"><b>Manager</b><span class="mg-s">${st.on ? 'on' : 'off'}</span><select id="mgAcct" title="Account the Manager runs on">${opts}</select>${st.sid ? `<button id="mgOpen" class="ic" title="Open the Manager chat">${ic('chat', 14)}</button>` : ''}<button id="mgToggle" class="${st.on ? '' : 'pri'}">${st.on ? 'Turn off' : 'Turn on'}</button></div></div>`;
}
$('slotList').addEventListener('change', async (e) => { if (e.target.id === 'mgAcct') { MG.st = await hub.managerSet({ accountId: e.target.value }); slotRender(); } });
$('slotList').addEventListener('click', async (e) => {
  if (e.target.closest('#mgToggle')) { e.stopPropagation(); MG.st = await hub.managerSet({ on: !(MG.st && MG.st.on) }); await refreshState(); slotRender(); }
  else if (e.target.closest('#mgOpen') && MG.st && MG.st.sid) { e.stopPropagation(); openSession(MG.st.sid); }
}, true);
function slotRender() {
  try { mirrorStatus(sess(cur)); } catch {}
  const d = SL.data; const items = (d && d.items) || []; const groups = (d && d.groups) || [];
  const nowG = groups.find((g) => g.now);
  const waitG = groups.filter((g) => !g.now);
  const waitingChats = waitG.reduce((a, g) => a + g.chats.filter((x) => x.state === 'waiting').length, 0);
  SL.next = ((waitG.find((g) => g.state === 'waiting') || {}).chats || [])[0];
  SL.next = SL.next && SL.next.owner;
  const cnt = $('slotCount'); const waitingProj = waitG.filter((g) => g.state === 'waiting').length; cnt.textContent = waitingProj ? String(waitingProj) : nowG ? '•' : ''; cnt.classList.toggle('busy', !!nowG);
  $('btnSlots').title = `Unreal: ${nowG ? `${nowG.name} (${nowG.chats.length} chat${nowG.chats.length === 1 ? '' : 's'})` : 'free'}${waitG.length ? ` · ${waitG.length} project${waitG.length === 1 ? '' : 's'} waiting` : ''}`;
  if (!SL.open) return;
  $('slotSummary').textContent = d ? (waitG.length ? `${waitG.length} project${waitG.length === 1 ? '' : 's'} waiting` : nowG ? 'nobody waiting' : 'free') : '';
  const ban = [];
  if (SL.err) ban.push('Could not read the queue: ' + esc(SL.err));
  if (d && d.userHold) ban.push(`You are using Unreal (${esc(String(d.userHold.project).split(/[\\/]/).pop().replace(/\.uproject$/i, ''))}). Chats wait until you have closed it or left it alone for 20 min.`);
  if (d && d.dead && !d.blocked) ban.push(esc(d.dead));
  if (d && d.boardPaused) ban.push('The workboard is paused: it starts no new tasks.');
  if (d) for (const u of d.unmanaged || []) ban.push(`${esc(u.projectName || 'An Unreal')} is open outside the queue (${(u.mb / 1024).toFixed(1)} GB of memory in use).`);
  if (d && (d.only || []).length) ban.push(`Until they are finished, Unreal goes only to: ${d.only.map((x) => `<b>${esc(x.title)}</b>`).join(', ')}. <button class="sl-only">Let everyone in</button>`);
  $('slotBanner').hidden = !ban.length; $('slotBanner').innerHTML = ban.join('<br>');
  const fin = (d && d.finished) || [];
  const needYou = [...fin, ...items.filter((x) => x.state === 'stalled')].filter((x) => x.chat && x.chat.status === 'needs-you');
  const stopped = items.filter((x) => x.state === 'interrupted');
  const done = fin.filter((x) => !(x.chat && x.chat.status === 'needs-you'));
  let h = '';
  h += `<div class="sl-sec">Now</div>` + (nowG ? groups.filter((g) => g.now).map((g) => slNow(g, d)).join('') : `<div class="sl-free">${d && d.blocked ? esc(d.blocked) : waitG.length ? 'Unreal is free · ' + esc(waitG[0].name) + ' starts within seconds' : 'Unreal is free'}</div>`);
  h += `<div class="sl-sec">Up next${waitG.length > 1 ? '<span class="sl-hint">drag to reorder</span>' : ''}</div>` + (waitG.length ? waitG.map((g, i) => slWait(g, i + 1)).join('') : '<div class="sl-free">Nobody is waiting</div>');
  if (needYou.length) h += `<div class="sl-sec need">Needs you</div>` + needYou.map((x) => `<div class="slr d-need" data-o="${esc(x.owner)}"><i></i><span class="slr-t">${esc(x.title)}</span><span class="slr-s">${esc(x.chat.label || '')}</span></div>`).join('');
  const pname = (x) => esc(String(x || '').split(/[\\/]/).pop().replace(/\.uproject$/i, ''));
  const alog = [...((d && d.autopilot && d.autopilot.log) || []), ...((d && d.wdActions) || []).map((a) => ({ at: a.at, title: a.owner === 'user' ? 'Your Unreal' : pname(a.project), what: a.result === 'resumed' ? 'unused for 20 min, the queue moved on' : a.result === 'closed' ? 'sat idle while others waited: saved and closed' : a.result }))].sort((x, y) => new Date(y.at) - new Date(x.at)).slice(0, 8);
  const nh = done.length + stopped.length + alog.length;
  h += `<div class="sl-hist${SLX.hist ? ' open' : ''}"><button class="sl-ht" data-h="1">${ic('chevDown', 13)}History<span>${nh ? `${done.length} done${stopped.length ? ` · ${stopped.length} stopped` : ''}${alog.length ? ` · ${alog.length} automatic` : ''}` : 'nothing yet'}</span></button>`;
  if (SLX.hist) {
    h += stopped.map((x) => `<div class="slr d-interrupted" data-o="${esc(x.owner)}" title="${esc(x.reason || '')}"><i></i><span class="slr-t">${esc(x.title)}</span><span class="slr-s">stopped · ${esc(x.projectName || '')}</span><span class="slr-a"><button class="ib" data-a="resume" title="Continue it">${ic('play', 12)}</button><button class="ib" data-a="remove" title="Take it off the list">${ic('x', 13)}</button></span></div>`).join('');
    h += done.map((x) => `<div class="slr d-done" data-o="${esc(x.owner)}"><i></i><span class="slr-t">${esc(x.title)}</span><span class="slr-s">${esc(x.projectName || '')} · ${slMin(slSince(x.at))} ago</span></div>`).join('');
    h += alog.map((a) => `<div class="sl-al"${a.sid ? ` data-sid="${esc(a.sid)}"` : ''}><span>${esc(clock(new Date(a.at).getTime()))}</span><b>${esc(a.title)}</b> ${esc(a.what)}</div>`).join('');
    h += managerBar();
  }
  h += '</div>';
  if (!d && !SL.err) h = '<div class="sl-free">Reading the queue…</div>';
  if (!SL.dragging) keepScroll($('slotList'), () => { $('slotList').innerHTML = h; });
}
$('slotBanner').addEventListener('click', (e) => { if (e.target.closest('.sl-only')) slotAct('only', null, []); });
async function slotAct(op, owner, extra) {
  const holds = op === 'remove' && ((SL.data && SL.data.groups) || []).some((g) => g.now && g.chats.some((x) => x.owner === owner));
  if (holds && !await askHere('Take off Unreal', { note: 'Its editor is saved and closed.' })) return;
  const who = owner ? [owner] : (Array.isArray(extra) ? extra : []);
  for (const o of who) SL.busy[o] = op;
  slotRender();
  const r = await hub.slotsAct(op, owner, extra).catch((e) => ({ error: e.message }));
  if (r && r.error) toast('Could not ' + op + ': ' + r.error, 4000);
  else if (/^pause/.test(op) && typeof r === 'string' && /^rendering/.test(r)) {
    for (const o of who) delete SL.busy[o];
    if (await askHere('Stop the render now', { note: 'It pauses by itself when the render ends. Stopping now loses the rest.' })) return slotAct(op, owner, 'force');
    toast('Pauses when the render has ended', 3500);
  }
  else if ((op === 'pause' || op === 'pausegroup') && typeof r === 'string' && r !== 'ok') toast('Paused\n' + r.slice(0, 200), 4000);
  else if (op === 'prio' && r && 'prio' in r) toast(r.prio ? 'Priority on\nIts project gets Unreal before the others.' : 'Priority off', 2500);
  else if (op === 'resume' && r && r.resumed === 'chat') toast('Resumed\nThe chat continues here and takes its place in the queue again.', 3500);
  if (r && r.sid) { await refreshState(); openSession(r.sid); }
  await slotPoll(true);
  for (const o of who) delete SL.busy[o];
  slotRender();
}
$('btnSlots').onclick = () => { SL.open = !SL.open; localStorage.setItem('slotOpen', SL.open ? '1' : '0'); slotLayout(); slotRender(); slotPoll(true); };
$('slotClose').onclick = () => $('btnSlots').click();
$('slotRefresh').onclick = () => slotPoll(true);
$('slotList').addEventListener('click', (e) => {
  const al = e.target.closest('.sl-al[data-sid]'); if (al) { openSession(al.dataset.sid); return; }
  if (e.target.closest('[data-h]')) { SLX.hist = !SLX.hist; localStorage.setItem('slotHist', SLX.hist ? '1' : '0'); slotRender(); return; }
  const gb = e.target.closest('[data-g]');
  if (gb) {
    const w = gb.closest('.slw'); const grp = w && ((SL.data && SL.data.groups) || []).find((g) => !g.now && g.project === w.dataset.p);
    if (gb.dataset.g === 'pausegroup') slotAct('pausegroup', gb.dataset.o);
    else if (gb.dataset.g === 'resumeall' && grp) slotAct('resumeall', null, grp.chats.map((x) => x.owner));
    return;
  }
  const use = e.target.closest('.slr-u'); if (use) { openSession(use.dataset.sid); return; }
  const r = e.target.closest('.slr');
  if (r) { const b = e.target.closest('[data-a]'); slotAct(b ? b.dataset.a : 'open', r.dataset.o); return; } // a chat: open it live
  const w = e.target.closest('.slw');
  if (w) { SLX.open.has(w.dataset.p) ? SLX.open.delete(w.dataset.p) : SLX.open.add(w.dataset.p); slotRender(); }
});
// Drag a waiting project up or down: all its chats move together.
$('slotList').addEventListener('dragstart', (e) => { const c = e.target.closest('.slw[draggable]'); if (!c) return; SL.dragging = c.dataset.p; c.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', c.dataset.p); });
$('slotList').addEventListener('dragover', (e) => {
  const c = e.target.closest('.slw[draggable]'); if (!SL.dragging || !c) return; e.preventDefault();
  document.querySelectorAll('.slw.drop-before,.slw.drop-after').forEach((x) => x.classList.remove('drop-before', 'drop-after'));
  if (c.dataset.p === SL.dragging) return;
  const r = c.getBoundingClientRect(); c.classList.add(e.clientY < r.top + r.height / 2 ? 'drop-before' : 'drop-after');
});
function slotMove(from, target, before) {
  const gs = ((SL.data && SL.data.groups) || []).filter((g) => !g.now);
  const order = gs.map((g) => g.project).filter((p) => p !== from);
  order.splice(order.indexOf(target) + (before ? 0 : 1), 0, from);
  SL.data.groups = [...SL.data.groups.filter((g) => g.now), ...order.map((p) => gs.find((g) => g.project === p))]; // show it now, then save
  SL.dragging = null; slotRender();
  const owners = order.flatMap((p) => gs.find((g) => g.project === p).chats.map((x) => x.owner));
  return hub.slotsAct('order', null, owners).then((r) => { if (r && r.error) toast('Could not reorder: ' + r.error, 4000); slotPoll(true); });
}
$('slotList').addEventListener('drop', (e) => {
  e.preventDefault();
  const c = e.target.closest('.slw[draggable]'); const from = SL.dragging;
  if (!c || !from || c.dataset.p === from) return;
  slotMove(from, c.dataset.p, c.classList.contains('drop-before'));
});
$('slotList').addEventListener('dragend', () => { SL.dragging = null; document.querySelectorAll('.slw.dragging,.slw.drop-before,.slw.drop-after').forEach((x) => x.classList.remove('dragging', 'drop-before', 'drop-after')); slotRender(); });
$('slotResizer').addEventListener('mousedown', (e) => {
  e.preventDefault(); const x0 = e.clientX; const w0 = $('slotPane').getBoundingClientRect().width; $('slotResizer').classList.add('drag');
  const mv = (ev) => { const w = Math.max(300, Math.min(w0 - (ev.clientX - x0), window.innerWidth * 0.6)); $('slotPane').style.width = w + 'px'; localStorage.setItem('slotW', String(Math.round(w))); };
  const up = () => { $('slotResizer').classList.remove('drag'); removeEventListener('mousemove', mv); removeEventListener('mouseup', up); };
  addEventListener('mousemove', mv); addEventListener('mouseup', up);
});
hydrateIcons($('slotPane')); hydrateIcons($('topbar'));
slotLayout(); slotPoll(true);


// ---- Remote: this page is another computer's hub (opened over Tailscale) ----------------------------------------------
// The right-click menu, folder picker and "open file" happen in this window instead of on that computer.
function askText(title, value = '') { return askHere('OK', { note: title, input: value }).then((v) => v || null); }
function webMenu(sid, x, y) {
  document.querySelectorAll('.wmenu').forEach((m) => m.remove());
  const s = sess(sid); if (!s) return;
  const live = s.kind !== 'subagent'; const accts = S.accounts.filter((a) => a.signedIn);
  const items = [[s.pinned ? 'Unpin' : 'Pin to top', () => togglePin(sid)], [s.priority ? 'Remove Unreal priority' : 'Priority for Unreal', () => { s.priority = !s.priority; renderTree(); hub.sessionSet(sid, { priority: s.priority }); }], ['Rename', () => renameHere(sid)], null];
  if (live && s.started) {
    items.push(['Fork · same account', () => forkTo(sid, 'same')], ['Fork · most quota', () => forkTo(sid, 'auto')]);
    accts.forEach((a) => items.push(['Fork · ' + a.label, () => forkTo(sid, a.id)]));
    if (s.status !== 'running') { items.push(null); accts.forEach((a) => items.push([(a.id === s.accountId ? '✓ ' : '') + 'Move to ' + a.label, () => hub.sessionMove(sid, a.id)])); }
  }
  items.push(null, ['Delete', () => deleteSoft(sid)]);
  const m = el(`<div class="wmenu menu">${items.map((it, n) => (it ? `<button data-n="${n}">${esc(it[0])}</button>` : '<hr>')).join('')}</div>`);
  m.style.left = Math.min(x, innerWidth - 240) + 'px'; m.style.top = Math.min(y, innerHeight - 40 - items.length * 30) + 'px';
  m.onclick = (e) => { const b = e.target.closest('button'); if (!b) return; m.remove(); items[+b.dataset.n][1](); };
  document.body.appendChild(m);
  setTimeout(() => document.addEventListener('click', () => m.remove(), { once: true }), 0);
}
// Rename in place: the chat's name in the sidebar turns into a text box. Only you end it: Enter, Tab or a click
// somewhere else saves, Esc cancels. Losing the keyboard any other way (another window coming to the front, the hub
// moving the cursor) never ends it and never saves half a name: the box takes the cursor back.
function renameBox(row, sid, value, sel) {
  const t = row.querySelector('.ttl'); if (!t) return null;
  REN.sid = sid; REN.row = row; row.draggable = false; row.classList.add('renaming');
  const inp = document.createElement('input'); inp.className = 'ren'; inp.value = value; inp.spellcheck = false; inp.maxLength = 200; inp.setAttribute('aria-label', 'Chat name');
  t.textContent = ''; t.appendChild(inp);
  for (const ev of ['click', 'dblclick', 'pointerdown', 'mousedown', 'contextmenu', 'dragstart']) inp.addEventListener(ev, (e) => { e.stopPropagation(); if (ev === 'dragstart') e.preventDefault(); });
  inp.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); renameEnd(true, e.key); } else if (e.key === 'Escape') { e.preventDefault(); renameEnd(false, 'Esc'); } });
  inp.addEventListener('blur', () => setTimeout(renameBack, 0));
  inp.focus({ preventScroll: true }); if (sel) inp.setSelectionRange(sel[0], sel[1]); else inp.select();
  return inp;
}
const renameInput = () => (REN.sid && REN.row && REN.row.querySelector('input.ren')) || null;
const renameAway = (e) => { if (REN.sid && !(e.target.closest && e.target.closest('input.ren'))) renameEnd(true, 'click elsewhere'); };
// The cursor left the box although you did not end the rename: put it back (once this window has the keyboard).
function renameBack() { const inp = renameInput(); if (inp && inp.isConnected && document.activeElement !== inp && document.hasFocus()) inp.focus({ preventScroll: true }); }
function renameOff() { document.removeEventListener('pointerdown', renameAway, true); window.removeEventListener('focus', renameBack); }
function renameRow(sid) {
  const row = document.querySelector(`#tree .srow[data-sid="${sid}"]`), s = sess(sid);
  if (!row || !s || !row.offsetParent) return false;
  if (REN.sid) renameEnd(true, 'another rename');
  if (!renameBox(row, sid, s.title || '')) return false;
  document.addEventListener('pointerdown', renameAway, true); window.addEventListener('focus', renameBack);
  return true;
}
function renameEnd(save, why) {
  if (!REN.sid) return;
  const sid = REN.sid, row = REN.row, inp = renameInput(), v = inp ? inp.value.trim() : '';
  REN.sid = null; REN.row = null; REN.dirty = false; REN.why = why || ''; renameOff();
  const s = sess(sid);
  if (save && s && v && v !== s.title) { s.title = v; s.titleManual = true; hub.sessionRename(sid, v); if (sid === cur && document.activeElement !== $('title')) $('title').value = v; }
  // The name goes back into the row as it stands, so a click that ended the rename still lands on what was clicked; the list is redrawn right after.
  if (row && row.isConnected) { const t = row.querySelector('.ttl'); if (t) t.textContent = s ? s.title : ''; row.classList.remove('renaming'); }
  setTimeout(renderTree, why === 'click elsewhere' ? 350 : 0);
}
async function renameHere(sid) {
  if (typeof closeMenus === 'function') closeMenus();
  if (renameRow(sid)) return;
  if (sid !== cur) await openSession(sid); const t = $('title'); t.focus(); t.select(); // sidebar hidden or the chat folded away: use the name above the chat
}
// Choosing a folder of another computer: its drives and folders, or a typed path. list(path) gives { path, parent, dirs }.
function pickFolder(title, list) {
  return new Promise((res) => {
    const m = el(`<div class="cm-back"><div class="cm sm pf"><div class="cm-h"><b>${esc(title)}</b></div><input class="pf-p" placeholder="Folder path" spellcheck="false"><div class="pf-l"></div><div class="cm-f"><button class="btn ghost" data-pf="no">Cancel</button><button class="btn" data-pf="ok">Use this folder</button></div></div></div>`);
    const box = m.querySelector('input'), out = m.querySelector('.pf-l'); let tok = 0;
    const done = (v) => { ++tok; m.remove(); res(v || null); };
    const go = async (p) => {
      const t = ++tok; if (p) box.value = p; out.textContent = 'Loading…';
      const r = await Promise.resolve(list(p || '')).catch((e) => ({ error: String(e.message || e) })); if (t !== tok) return;
      if (!r || r.error) { out.textContent = ((r && r.error) || 'No answer.') + ' You can type the full path above.'; return; }
      box.value = r.path; out.innerHTML = (r.parent != null && r.path ? `<button data-d="${esc(r.parent)}">${ic('arrowUp', 13)}<span>Up</span></button>` : '') + r.dirs.map((d) => `<button data-d="${esc(d.path)}">${ic('folder', 13)}<span>${esc(d.name)}</span></button>`).join('') + (r.dirs.length ? '' : '<div class="cm-hint">No folders inside.</div>'); out.scrollTop = 0;
    };
    m.onclick = (e) => { const b = e.target.closest('button'); if (!b) return; if (b.dataset.pf === 'no') done(null); else if (b.dataset.pf) { if (box.value.trim()) done(box.value.trim()); } else go(b.dataset.d); };
    m.onkeydown = (e) => { if (e.key === 'Escape') { e.stopPropagation(); done(null); } else if (e.key === 'Enter' && e.target === box) go(box.value.trim()); };
    document.body.appendChild(m); box.focus(); go('');
  });
}
async function forkTo(sid, accountId) { const id = await hub.sessionFork(sid, { accountId }); if (id && id.error) return toast('Fork failed\n' + id.error); await refreshState(); openSession(id); }
if (window.HUB_REMOTE) {
  document.documentElement.classList.add('remote');
  const pa = hub.projectAdd; hub.projectAdd = async (p) => { if (!p) p = await pickFolder('Choose a folder on ' + HUB_REMOTE.host, (d) => hub.fsDirs(d)); if (!p) return null; const r = await pa(p); if (r && r.error) { toast(r.error); return null; } return r; };
  hub.mediaOpen = async (p) => { window.open(mediaUrl(p), '_blank'); };
  hub.mediaReveal = async () => toast('Show in folder works on ' + HUB_REMOTE.host + ' itself.');
  hub.openPath = async () => toast('Opening files works on ' + HUB_REMOTE.host + ' itself.');
  hub.docOpen = async (p, sid) => { const [x] = (await hub.docInfo([p], sid)) || []; if (!x || !x.ok) return { error: 'That file is not on ' + HUB_REMOTE.host + ' (any more): ' + p }; if (x.dir) return { error: 'Folders open on ' + HUB_REMOTE.host + ' itself.' }; window.open(docUrl(x.abs), '_blank'); return { ok: true }; };
  hub.docReveal = async () => ({ error: 'Show in folder works on ' + HUB_REMOTE.host + ' itself.' });
  hub.linkOpen = async (u) => { window.open(u, '_blank'); return true; };
  const b = document.querySelector('.bname'); if (b) b.innerHTML = 'Claude Hub <span class="rtag" title="You are using the hub on ' + esc(HUB_REMOTE.host) + ' remotely">' + esc(HUB_REMOTE.host) + '</span>';
  document.title = 'Claude Hub · ' + HUB_REMOTE.host;
  // Inside another computer's Remote tab: only the chat, and that list picks which.
  const q = new URLSearchParams(location.search);
  if (q.get('embed')) {
    document.body.classList.add('embed');
    let want = null, timer = null;
    const go = (id) => { want = id; clearInterval(timer); let n = 0; timer = setInterval(() => { if (sess(want)) { clearInterval(timer); setView('session'); openSession(want); } else if (++n > 100) clearInterval(timer); }, 200); };
    if (q.get('chat')) go(q.get('chat'));
    window.addEventListener('message', (e) => { if (e.data && typeof e.data.hubOpen === 'string') go(e.data.hubOpen); });
  }
  $('btnComputers').hidden = true;
}

// ---- Computers panel (local window only) ----------------------------------------------------------------------------
async function cmRender() {
  const i = await hub.remoteInfo();
  $('cmOn').checked = !!i.enabled;
  hub.farmInfo().then((f) => { if (f) $('cmLend').checked = !!f.lend; }).catch(() => {});
  $('cmInfo').innerHTML = !i.tailscale ? `<div class="cm-warn">Tailscale is not connected on this computer. Install/sign in to Tailscale on both computers with the same account, then turn this on.</div>`
    : i.enabled && i.on ? `<div class="cm-ok">On · ${esc(i.name)} · ${esc(i.url)} · ${i.clients} connected</div><div class="cm-linkrow"><code title="The key is hidden here. Copying gives the whole link.">${esc(i.url)}#k=••••••••</code><button class="btn" id="cmCopy">Copy link</button><button class="btn ghost" id="cmNewKey" title="Disconnects every computer that has the old link">New key</button></div><div class="cm-hint">On the other computer: Claude Hub > Computers > paste this link. Or open it in any browser on a device signed in to your Tailscale.</div>`
    : i.enabled ? `<div class="cm-warn">Not running: ${esc(i.error || 'starting…')}</div>` : `<div class="cm-hint">Off. Nothing on this computer is reachable from elsewhere.</div>`;
  if ($('cmCopy')) {
    const copy = async () => { const r = await hub.remoteCopy().catch((e) => ({ error: String(e.message || e) })); toast(r && r.ok ? 'Link copied. It contains the key: only paste it on your own computers.' : 'Could not copy the link\n' + ((r && r.error) || '')); };
    $('cmCopy').onclick = copy;
    $('cmInfo').querySelector('.cm-linkrow code').addEventListener('copy', (e) => { e.preventDefault(); copy(); }); // selected by hand: the real link, not the dots
  }
  if ($('cmNewKey')) $('cmNewKey').onclick = async () => { await hub.remoteNewKey(); toast('New key made. Paste the new link on your other computers.'); cmRender(); };
  const list = await hub.machinesList();
  $('cmList').innerHTML = list.length ? list.map((m) => `<div class="cm-m" data-id="${esc(m.id)}"><span class="cm-dot"></span><span class="cm-n"><b>${esc(m.name)}</b><small>${esc(m.url)}</small><small class="cm-s">checking…</small></span><button class="btn" data-act="open">Open</button><button class="icon" data-act="rm" title="Remove" data-i="x"></button></div>`).join('') : '<div class="cm-hint">None yet. Turn on "Let my other computers use this hub" on the other computer, copy its link and paste it below.</div>';
  hydrateIcons($('cmList'));
  const power = (f) => (f && f.lend ? ` · renders here: ${(f.gpus || []).map((g) => g.name.replace('NVIDIA GeForce ', '')).join(', ') || 'CPU'}, ${f.diskFreeGb} GB free${f.jobs.length ? `, ${f.jobs.length} job(s)` : ''}` : '');
  for (const m of list) Promise.all([hub.machinesPing(m.id), hub.farmInfo(m.id).catch(() => null)]).then(([p, f]) => { const r = $('cmList').querySelector(`[data-id="${m.id}"]`); if (!r) return; r.classList.toggle('up', !!p.ok); r.querySelector('.cm-s').textContent = p.ok ? `online · ${p.running} working · ${p.asking} waiting for you · ${p.chats} chats${power(f)}` : p.error || 'offline'; });
}
$('btnComputers').onclick = () => { $('compModal').hidden = false; cmRender(); };
$('cmClose').onclick = () => { $('compModal').hidden = true; };
$('compModal').addEventListener('mousedown', (e) => { if (e.target.id === 'compModal') $('compModal').hidden = true; });
$('cmOn').onchange = async (e) => { const i = await hub.remoteSet(e.target.checked); if (e.target.checked && !i.on) toast('Could not start\n' + (i.error || '')); cmRender(); };
$('cmLend').onchange = (e) => hub.farmLend(e.target.checked);
$('cmAdd').onclick = async () => { const r = await hub.machinesAdd($('cmLink').value); if (r && r.error) return toast('Could not add it\n' + r.error); $('cmLink').value = ''; cmRender(); };
$('cmList').addEventListener('click', async (e) => { const b = e.target.closest('button[data-act]'); if (!b) return; const id = b.closest('.cm-m').dataset.id; if (b.dataset.act === 'open') hub.machinesOpen(id); else { await hub.machinesRemove(id); cmRender(); } });
// Composer pills show only their icon while left at the default; the label appears once you pick something else.
document.addEventListener('change', (e) => { const sel = e.target.closest && e.target.closest('.pill select'); if (sel) sel.closest('.pill').classList.toggle('set', !!sel.value && !['auto', 'default', 'medium'].includes(sel.value)); });

// Freeze tracing: stalls of the window itself over 1.5 s go to the hub's log (startup.log) with what view was open.
try { new PerformanceObserver((l) => { for (const e of l.getEntries()) if (e.duration > 1500 && hub.uiLag) hub.uiLag(Math.round(e.duration), (typeof view !== 'undefined' ? view : '') + (typeof cur !== 'undefined' && cur ? ' ' + ((sess(cur) || {}).title || '') : '')).catch(() => {}); }).observe({ type: 'longtask', buffered: false }); } catch {}

// ---------- the model box follows Anthropic's list (2026-12-22) ----------
// The newest Fable / Opus / Sonnet / Haiku are offered by name with their version. Earlier versions are not offered.
let MODELS_REV = -1;
async function loadModels() {
  const cat = await hub.modelsCatalog().catch(() => null); if (!Array.isArray(cat) || !cat.length) return;
  for (const t of ['fable', 'opus', 'sonnet', 'haiku']) { const c = cat.find((m) => m.tier === t && !m.old); if (c) TL[t] = c.name; }
  const sel = $('selModel'); const cur = sel.value;
  const latest = ['fable', 'opus', 'sonnet', 'haiku'].map((t) => cat.find((m) => m.tier === t && !m.old)).filter(Boolean);
  const keepExt = [...sel.querySelectorAll('optgroup[label="Other AIs"]')].map((g) => g.outerHTML).join('');
  sel.innerHTML = '<option value="auto">Auto model</option><optgroup label="Latest Claude">' + latest.map((m) => '<option value="' + m.tier + '">' + esc(m.name) + '</option>').join('') + '</optgroup>' + keepExt;
  sel.value = [...sel.options].some((o) => o.value === cur) ? cur : 'auto';
  if (typeof syncControls === 'function') syncControls();
}
loadModels();

// A reset or purchase done in the Claude app or on claude.ai shows up as soon as you come back to the Hub.
let lastFocusRefresh = 0; window.addEventListener('focus', () => { if (Date.now() - lastFocusRefresh > 20000) { lastFocusRefresh = Date.now(); hub.usageRefresh && hub.usageRefresh().catch(() => {}); } });


// ---------- workflow runs (Ultracode): one live card per run, each agent opens to show its steps ----------
const flowOpen = new Set();
function flowCard(sid, ev, host) {
  let d = host.querySelector('.flow[data-id="' + ev.id + '"]');
  if (!d) {
    d = host.appendChild(el('<div class="flow" data-id="' + esc(ev.id) + '"></div>'));
    d.addEventListener('click', (e) => {
      const row = e.target.closest('.fl-a'); if (!row) return;
      const key = d.dataset.id + ':' + row.dataset.agent;
      if (flowOpen.has(key)) flowOpen.delete(key); else flowOpen.add(key);
      flowDraw(d);
    });
  }
  d._sid = sid; d._ev = ev; flowDraw(d);
}
function flowDraw(d) {
  const ev = d._ev, live = ev.status === 'running';
  const done = ev.agents.filter((a) => a.state === 'done').length;
  const secs = (ms) => (ms >= 60000 ? Math.floor(ms / 60000) + 'm ' + Math.round((ms % 60000) / 1000) + 's' : Math.max(0, Math.round(ms / 1000)) + 's');
  const tok = (n) => (n >= 1000 ? Math.round(n / 1000) + 'k' : n || 0) + ' tokens';
  const row = (a) => {
    const st = a.state === 'done' ? 'ok' : a.state === 'error' || a.state === 'failed' ? 'bad' : live ? 'run' : 'off';
    const open = flowOpen.has(ev.id + ':' + a.id);
    const info = [a.tools ? a.tools + ' tool' + (a.tools > 1 ? 's' : '') : '', a.tokens ? tok(a.tokens) : '', a.ms ? secs(a.ms) : ''].filter(Boolean).join(' · ');
    return '<div class="fl-a ' + st + (open ? ' open' : '') + '" data-agent="' + esc(a.id || '') + '"><i></i><b>' + esc(a.label) + '</b><span class="fl-last">' + esc(st === 'ok' ? a.result || '' : a.last || '') + '</span><small>' + esc(info) + '</small></div>' + (open ? '<div class="fl-steps" data-for="' + esc(a.id || '') + '">' + (d['_s' + a.id] || 'Loading…') + '</div>' : '');
  };
  const phases = [...new Set(ev.agents.map((a) => a.phase))].sort((x, y) => x - y);
  d.innerHTML = '<div class="fl-h"><b>' + esc(ev.desc) + '</b><small>' + (live ? 'running' : esc(ev.status)) + ' · ' + done + '/' + ev.agents.length + ' agents' + (ev.tokens ? ' · ' + tok(ev.tokens) : '') + (ev.endedAt ? ' · ' + secs(ev.endedAt - ev.startedAt) : '') + '</small></div>' +
    phases.map((p) => (ev.phases[p] ? '<div class="fl-p">' + esc(ev.phases[p]) + '</div>' : '') + ev.agents.filter((a) => a.phase === p).map(row).join('')).join('');
  for (const a of ev.agents) if (a.id && flowOpen.has(ev.id + ':' + a.id)) flowSteps(d, a.id);
}
async function flowSteps(d, id) {
  const steps = await hub.flowAgent(d._sid, d._ev.id, id);
  const html = (steps || []).map((s) => (s.t === 'text' ? '<div class="fl-t">' + esc(s.text) + '</div>' : '<details class="fl-c' + (s.bad ? ' bad' : '') + '"><summary><b>' + esc(s.name) + '</b> ' + esc(s.arg) + '</summary><pre>' + esc(s.out || '') + '</pre></details>')).join('') || 'No steps yet.';
  if (d['_s' + id] === html) return;
  d['_s' + id] = html;
  const box = d.querySelector('.fl-steps[data-for="' + id + '"]'); if (box) box.innerHTML = html;
}

// Free RAM and graphics memory, always in view at the foot of the sidebar; red when under the floor or over the limit.
(function memLine() {
  const el = document.getElementById('memLine'); if (!el || !hub.onMem) return;
  const show = (m) => {
    if (!m) return; el.hidden = false;
    const v = m.vram ? `<span class="${m.highVram ? 'bad' : ''}" title="Graphics memory: ${m.vram.usedGb} of ${m.vram.totalGb} GB in use. Warns over ${m.vramCapPct}%.">VRAM ${m.vram.pct}%</span>` : '';
    el.innerHTML = `<span class="${m.lowRam ? 'bad' : ''}" title="${m.freeGb} of ${m.totalGb} GB of RAM is free. Warns under ${m.floorGb} GB.">RAM ${m.freeGb} GB free</span>${v}`;
  };
  hub.onMem(show); if (hub.memInfo) hub.memInfo().then(show).catch(() => {});
})();
