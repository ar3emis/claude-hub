'use strict';
// Messages in a chat that the user did not write (the Manager, the Unreal autopilot, the local brain, the hub itself):
// who sent them, and the part worth showing. Used for what is new (sent with opts.from) and for what is already in old
// chats and in transcripts read from Claude's own apps, where such a message is only recognisable by how it starts.
const RULES = [
  [/^Message from the Claude Hub Manager \([^)]*\):\s*/, 'Manager'],
  [/^Claude Hub autopilot:\s*/, 'Autopilot'],
  [/^Claude Hub \(local brain\):\s*/, 'Local brain'],
  [/^Claude Hub auto-continue:\s*/, 'Auto-continue'],
  [/^Claude Hub morning resume:\s*/, 'Morning resume'],
  [/^Claude Hub report .{0,40}?:\s*(?=\d+ thing)/, 'Check-in'],
  [/^Claude Hub \(the app running this session\)\s*/, 'Claude Hub'],
  [/^Claude Hub:\s*/, 'Claude Hub'],
];
function classify(text) {
  const t = String(text || '');
  for (const [re, by] of RULES) { const m = re.exec(t); if (m) return { by, body: t.slice(m[0].length) }; }
  return null;
}
// Who a waiting (queued) message is from when it is not the user's own; '' when it is theirs.
function fromOf(item) {
  if (!item) return '';
  const o = item.opts || {};
  if (item.from || o.from) return item.from || o.from;
  if (o.auto || o.parts || (o.by && !/^you\b/i.test(o.by))) { const c = classify(item.prompt); if (c) return c.by; }
  return '';
}
// What a delivered message is recorded as. One that something else put in (a schedule, a button of the Hub) keeps that
// name also after it waited in line: without it, it counted as typed by the user (2026-12-31: a schedule's text was
// reported to the Manager as a correction of the user, four times in one day).
function eventOf(item) {
  const from = fromOf(item); if (from) return { k: 'auto', by: from };
  const by = item && item.opts && item.opts.by;
  return by && !/^you\b/i.test(by) ? { k: 'user', by } : { k: 'user' };
}
// One message out of several automatic ones that waited together.
function merge(items) {
  const parts = [];
  for (const x of items) { if (x.opts && x.opts.parts) parts.push(...x.opts.parts); else parts.push({ from: fromOf(x) || 'Claude Hub', text: x.prompt, at: x.at || 0 }); }
  const hm = (t) => (t ? new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '');
  const n = parts.length;
  const prompt = `Claude Hub: ${n} automatic messages arrived while you were working. They are listed oldest first. Read them all, then act on them together; where two disagree, the newer one counts.\n\n` +
    parts.map((p, i) => `--- ${i + 1} of ${n} · ${p.from}${p.at ? ' · ' + hm(p.at) : ''} ---\n${p.text}`).join('\n\n');
  return { prompt, parts };
}
module.exports = { classify, fromOf, eventOf, merge, RULES };
