'use strict';
// What the Remote tab may do on another of your computers: start a chat there and keep its list in order.
// The same calls that computer's own window makes, sent with its pairing key.
const ALLOWED = new Set(['session:new', 'session:rename', 'session:set', 'session:delete', 'sessions:archive', 'section:add', 'section:rename', 'section:move', 'section:remove',
  'section:order', 'section:folder', 'session:order', 'session:folder', 'session:fork', 'session:move', 'project:add', 'project:remove', 'project:order', 'fs:dirs', 'events', 'chat:exportText']);
const LONG = new Set(['session:fork', 'session:move', 'events', 'chat:exportText']); // these copy or read a whole conversation
async function call(x, ch, args) {
  if (!x) return { error: 'That computer is not linked any more.' };
  if (!ALLOWED.has(ch)) return { error: 'Not available from here.' };
  try {
    const r = await fetch(x.url + 'api/rpc', { method: 'POST', headers: { 'x-hub-key': x.key, 'content-type': 'application/json' }, body: JSON.stringify({ ch, args: args || [] }), signal: AbortSignal.timeout(LONG.has(ch) ? 120000 : 20000) });
    if (r.status === 401) return { error: 'The key was changed on that computer: paste its new link.' };
    const { result } = await r.json();
    return result && result.error ? { error: result.error } : { ok: true, result };
  } catch { return { error: 'Not reachable: is it on, with Claude Hub open and Tailscale connected?' }; }
}
module.exports = { call, ALLOWED };
