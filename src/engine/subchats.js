'use strict';
// The work of a subagent that has no chat of its own here (history taken over from another app, or a chat that is only
// being watched) is read from the transcript Claude Code keeps for it: <session>/subagents/agent-*.jsonl.
const fs = require('fs'), path = require('path');
const ls = (d) => { try { return fs.readdirSync(d); } catch { return []; } };

// The transcript of the subagent started by this Task/Agent call. roots are Claude config folders, ids the chat's session ids.
function find(roots, ids, toolUseId) {
  const look = (dir) => {
    for (const f of ls(dir)) {
      if (!f.endsWith('.meta.json')) continue;
      try { if (JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).toolUseId === toolUseId) return path.join(dir, f.replace(/\.meta\.json$/, '.jsonl')); } catch {}
    }
    return null;
  };
  const projects = [];
  for (const r of roots) for (const d of ls(path.join(r, 'projects'))) projects.push(path.join(r, 'projects', d));
  for (const p of projects) for (const id of ids) { const hit = look(path.join(p, id, 'subagents')); if (hit) return hit; }
  for (const p of projects) for (const id of ls(p)) { const hit = look(path.join(p, id, 'subagents')); if (hit) return hit; }
  return null;
}

// Its lines as chat events.
function events(file) {
  const out = []; let asked = false;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    let l; try { l = JSON.parse(line); } catch { continue; }
    const c = l.message && l.message.content; if (!c || l.isMeta) continue;
    const t = Date.parse(l.timestamp) || undefined;
    if (l.type === 'user' && typeof c === 'string') { if (!asked) { asked = true; out.push({ k: 'user', text: c, t }); } continue; }
    if (!Array.isArray(c)) continue;
    for (const b of c) {
      if (l.type === 'assistant' && b.type === 'text' && b.text) out.push({ k: 'text', text: b.text, t });
      else if (l.type === 'assistant' && b.type === 'thinking' && b.thinking) out.push({ k: 'thinking', text: b.thinking, t });
      else if (l.type === 'assistant' && b.type === 'tool_use') out.push({ k: 'tool', id: b.id, name: b.name, input: b.input, t });
      else if (l.type === 'user' && b.type === 'tool_result') {
        const x = Array.isArray(b.content) ? b.content.map((y) => y.text || (y.type === 'image' ? '[image]' : '')).join('\n') : b.content;
        out.push({ k: 'toolres', id: b.tool_use_id, text: String(x || '').slice(0, 6000), isError: !!b.is_error, t });
      }
    }
  }
  return out;
}

// Without a transcript: what the calling chat itself recorded, the task and the answer.
function fromParent(parentEvents, toolUseId) {
  const call = parentEvents.find((e) => e.k === 'tool' && e.id === toolUseId); if (!call) return [];
  const res = parentEvents.find((e) => e.k === 'toolres' && e.id === toolUseId);
  const out = [{ k: 'user', text: String((call.input || {}).prompt || ''), t: call.t }, { k: 'notice', text: 'The step by step work of this subagent was not kept. This is what it was asked and what came back.', t: call.t }];
  if (res) out.push({ k: 'text', text: res.text, t: res.t });
  return out;
}
// A finished subagent becomes a conversation of its own: its transcript, saved beside its caller's as a normal session.
function adopt(file, configDir, newId) {
  const out = fs.readFileSync(file, 'utf8').split('\n').map((l) => {
    let j; try { j = JSON.parse(l); } catch { return ''; }
    j.isSidechain = false; j.sessionId = newId; delete j.agentId;
    return JSON.stringify(j);
  }).filter(Boolean);
  if (!out.length) return false;
  const dir = path.join(configDir, 'projects', path.basename(path.resolve(file, '..', '..', '..'))); // <project>/<session>/subagents/agent-x.jsonl
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, newId + '.jsonl'), out.join('\n') + '\n');
  return true;
}
// Without a transcript: what this chat shows, as text for a new conversation.
function retell(evs) {
  const t = evs.filter((e) => ['user', 'text', 'result', 'tool'].includes(e.k)).map((e) => e.k === 'tool' ? `[used ${e.name}: ${JSON.stringify(e.input || {}).slice(0, 300)}]` : `${e.k === 'user' ? 'Task' : 'You'}: ${e.text || ''}`).join('\n\n');
  return t.length > 60000 ? t.slice(0, 10000) + '\n\n[…]\n\n' + t.slice(-50000) : t;
}
const note = (parent) => `[Claude Hub: until now you worked as a subagent of the chat "${parent}" and reported back there. The user has opened your chat and writes to you directly from here on. Your earlier work is in this conversation; limits from that task (such as read-only) stay in force unless the user lifts them. Answer the user, not the chat that called you.]\n\n`;
const relay = (s, text) => `The user wrote this to your running subagent "${s.title}" (agent id ${s.agentId}), in its own chat. Pass it on now, word for word, with the SendMessage tool (to: "${s.agentId}"), then carry on with your own work. Do not do it yourself.\n\n---\n${text}`;
module.exports = { find, events, fromParent, adopt, retell, note, relay };
