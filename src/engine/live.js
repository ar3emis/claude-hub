'use strict';
// Messages for a chat that is working (2026-12-23: a correction waited 6 hours for a turn to end). Claude Code reads them
// from its open input after the current tool call and answers with a copy of the message ("isReplay") once it has it.
// Until that copy arrives a message stays in s.queue, so nothing is lost when the turn, the chat or the Hub stops.
const an = require('./autonote');
const hm = (t) => new Date(t).toLocaleString([], new Date(t).toDateString() === new Date().toDateString() ? { hour: '2-digit', minute: '2-digit', hour12: false } : { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
const line = (id, text) => JSON.stringify({ type: 'user', uuid: id, message: { role: 'user', content: text } }) + '\n';
const cancel = (id) => JSON.stringify({ type: 'control_request', request_id: 'c-' + id, request: { subtype: 'cancel_async_message', message_uuid: id } }) + '\n';
// The user's own messages and the Manager's. Other automatic ones (go on, Unreal is yours) only make sense between turns.
const counts = (x) => { const f = an.fromOf(x); return !f || f === 'Manager'; };
// Ctrl+Enter (opts.after) asks for the opposite: wait until the reply is finished, then take a turn of its own.
const midTurn = (x) => counts(x) && !(x.opts && (x.opts.after || x.opts.grant || x.opts.parts)) && !/^\s*\//.test(x.prompt); // slash commands need a turn of their own
const wrap = (x) => `${x.prompt}\n\n[Claude Hub: ${an.fromOf(x) ? 'this was' : 'the user'} sent ${an.fromOf(x) ? '' : 'this '}at ${hm(x.at || Date.now())}, while you were working. ${x.cut ? 'Claude Hub did not stop anything for it: a command or subagent you were waiting for was moved to the background and is still running, so do not start it again; answer this first, then wait for that work before you end your turn. ' : ''}It is an ADDITION to the running work, not a replacement: take it into account now and still finish what you were doing. Where it changes, answers or cancels something earlier, it wins. At the end say the outcome of each.]`;
// Messages that still waited when a new turn starts (after Stop, a restart, a crash): they go in with it.
const withWaiting = (prompt, items) => !items.length ? prompt : `${prompt}\n\n[Claude Hub: ${items.length > 1 ? 'these messages were' : 'this message was'} waiting and had not reached you yet. ${items.length > 1 ? 'They are' : 'It is'} part of the job, oldest first; a newer one wins over an older one. Check what is already done and say the outcome of each at the end.]\n` +
  items.map((x, i) => `\n--- ${i + 1} of ${items.length} · from ${an.fromOf(x) ? 'the Manager' : 'the user'} · sent ${hm(x.at || Date.now())} ---\n${x.prompt}\n`).join('');
module.exports = { line, cancel, counts, midTurn, wrap, withWaiting, hm };
