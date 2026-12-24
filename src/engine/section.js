'use strict';
// A chat the user lets look after one section of the chat list (right-click a chat > "May manage chats in"). It can list
// that section's chats, read them, write to them, choose their model and effort, and archive them. Nothing outside the
// section, never itself, the Manager or another managing chat, and only the user gives or takes the right (s.manages).
const store = require('./store');
const { CLAUDE } = require('./efforts');
const MODELS = ['auto', 'haiku', 'sonnet', 'opus', 'fable'];

const sectionOf = (me) => (me && !me.role && me.manages && (store.state.sections || []).find((x) => x.id === me.manages)) || null;
const mine = (me, s) => !!s && s.id !== me.id && !s.role && !s.manages && !s.parentId && (s.kind || 'chat') === 'chat' && s.sectionId === me.manages;
const busy = (runner, s) => runner.procs.has(s.id) || s.status === 'running';
function info(runner, s) {
  const o = { id: s.id, title: s.title, status: busy(runner, s) ? 'running' : s.status, model: s.modelMode || 'auto', effort: s.effort || 'medium', turns: s.turns || 0, idleMin: s.turnEndAt ? Math.round((Date.now() - s.turnEndAt) / 60e3) : null };
  if (s.archived) o.archived = true;
  if (s.autoDone) o.finished = true;
  if (s.paused || s.userStopped) o.heldByUser = s.paused ? 'paused' : 'stopped';
  if ((s.queue || []).length) o.waitingMessages = s.queue.length;
  if (s.asking) o.asking = s.asking.text;
  return o;
}

async function op(runner, me, name, a) {
  a = a || {};
  const sec = sectionOf(me);
  if (!sec) return { error: 'This chat may not manage other chats. The user allows it: right-click this chat in the list > "May manage chats in".' };
  const all = store.state.sessions.filter((s) => mine(me, s));
  if (name === 'list') {
    const l = all.filter((s) => a.archived || !s.archived);
    return { section: sec.name, running: l.filter((s) => busy(runner, s)).length, chats: l.map((s) => info(runner, s)) };
  }
  const want = String(a.chat || '').trim();
  const hits = all.filter((s) => s.id === want || (want.length >= 8 && s.id.startsWith(want)));
  if (!hits.length) hits.push(...all.filter((s) => (s.title || '').toLowerCase() === want.toLowerCase()));
  if (hits.length !== 1 || !want) return { error: hits.length > 1 && want ? `${hits.length} chats are called that; use the id from chat_list` : `no such chat in "${sec.name}" (use the id from chat_list; only this section's chats can be managed)` };
  const s = hits[0];
  if (name === 'read') {
    const cut = (t, n) => String(t || '').slice(0, n);
    const evs = store.readEvents(s.id, 4000).filter((e) => !e.parent && e.k !== 'thinking').slice(-Math.min(200, Math.max(1, +a.events || 30)));
    return Object.assign(info(runner, s), { events: evs.map((e) => `${e.t ? new Date(e.t).toLocaleString() + ' ' : ''}${e.k === 'tool' ? `TOOL ${e.name} ${cut(JSON.stringify(e.input || {}), 300)}` : `${e.k.toUpperCase()} ${cut(e.text, e.k === 'toolres' ? 300 : 1500)}`}`) });
  }
  if (name === 'set') {
    const patch = {};
    if (a.model !== undefined) { if (!MODELS.includes(a.model)) return { error: 'model must be one of ' + MODELS.join(', ') }; patch.modelMode = a.model; }
    if (a.effort !== undefined) { if (!CLAUDE.includes(a.effort)) return { error: 'effort must be one of ' + CLAUDE.join(', ') }; patch.effort = a.effort; }
    if (a.archived !== undefined) {
      if (typeof a.archived !== 'boolean') return { error: 'archived must be true or false' };
      if (a.archived && busy(runner, s)) return { error: `"${s.title}" is running; archive it when its turn has ended` };
      patch.archived = a.archived;
    }
    if (!Object.keys(patch).length) return { error: 'nothing to change: give model, effort or archived' };
    Object.assign(s, patch); store.save(); runner.emit('state');
    return Object.assign({ ok: true, note: busy(runner, s) && (patch.modelMode || patch.effort) ? 'model and effort apply from its next turn' : undefined }, info(runner, s));
  }
  if (name === 'send') {
    const text = String(a.text || '').trim(); if (!text) return { error: 'text is required' };
    if (s.archived) return { error: `"${s.title}" is archived` };
    if ((s.userStopped || s.paused) && !runner.procs.has(s.id)) return { error: `the user ${s.paused ? 'paused' : 'stopped'} "${s.title}"; only the user continues it. Mention it in your report if it matters.` };
    if (s.autoDone && !runner.procs.has(s.id)) { // as for the Manager: a finished chat is reopened once, so work does end
      if ((s.reopens || 0) >= 1) return { error: `"${s.title}" finished its task and was already sent back once. Tell the user what is still wrong; they decide.` };
      s.reopens = (s.reopens || 0) + 1; store.save();
    }
    const r = await runner.sendNoWait(s.id, `Message from the chat “${me.title}”, which the user lets manage the section “${sec.name}”:\n${text}`, { silentUser: true, auto: true, by: `“${me.title}”`, from: me.title });
    if (r.error) return { error: `not delivered to "${s.title}": ${r.error}` };
    return { ok: true, chat: s.title, model: s.modelMode || 'auto', delivery: r.queued ? (r.live ? 'next step' : 'end of turn') : 'now' };
  }
  return { error: 'unknown op ' + name };
}
const prompt = (me) => { const sec = sectionOf(me); return sec ? `The user lets this chat manage the chats of the section "${sec.name}" in Claude Hub: mcp__hub__chat_list, chat_read, chat_send (write to a chat, which also starts an idle one) and, for that section only, chat_set (model, effort, archive). Continue the existing chats instead of starting new ones, only a few at a time, and never one the user stopped or paused.` : ''; };
module.exports = { op, prompt, sectionOf };
