'use strict';
// A delegation that failed on the way (the Hub restarted, its tool connection closed) is asked for again without the user
// (2026-12-24: seven game parts stayed failed until the user was told to type it). A new turn has a fresh connection.
const MAX = 2; // asks in a row, until the user writes again
const BROKEN = /^\s*(Delegation failed|Connection closed|MCP error)/i;
const name = (i) => String((i && (i.title || i.task)) || '').replace(/\s+/g, ' ').slice(0, 70);

// The titles of this turn's delegations that failed and were not made good later in it.
function failed(turn) {
  const calls = new Map(), bad = new Set();
  for (const e of turn) {
    if (e.parent) continue;
    if (e.k === 'tool' && e.name === 'mcp__hub__delegate_task') calls.set(e.id, name(e.input));
    if (e.k === 'toolres' && calls.has(e.id)) { if (e.isError && BROKEN.test(String(e.text || ''))) bad.add(calls.get(e.id)); else bad.delete(calls.get(e.id)); }
  }
  return [...bad];
}

// The message to send the chat now, or null.
function ask(s, turn) {
  const list = failed(turn);
  if (!list.length || s.userStopped || s.paused || s.archived || (s.redo || 0) >= MAX) return null;
  s.redo = (s.redo || 0) + 1;
  return `Claude Hub (automatic): ${list.length} delegated task${list.length > 1 ? 's' : ''} failed before reporting: ${list.join('; ')}. Delegate ${list.length > 1 ? 'them' : 'it'} again now with the same title and task, all in one message. A task that is still running in its own chat is joined, not started twice.`;
}
module.exports = { failed, ask };
