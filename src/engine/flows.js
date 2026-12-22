'use strict';
// Ultracode / Workflow runs: turns the CLI's task_* messages into one live "flow" card per run, and reads one agent's steps.
const fs = require('fs');
const path = require('path');

const pick = (a) => ({ i: a.index, label: a.label || 'agent ' + a.index, phase: a.phaseIndex || 0, model: a.model, id: a.agentId, state: a.state, startedAt: a.startedAt, ms: a.durationMs, tokens: a.tokens, tools: a.toolCalls, last: [a.lastToolName, a.lastToolSummary].filter(Boolean).join(' ').slice(0, 160), result: String(a.resultPreview || a.error || '').slice(0, 300) });

function apply(f, m) {
  for (const p of m.workflow_progress || []) {
    if (p.type === 'workflow_phase') f.phases[p.index] = p.title;
    else if (p.type === 'workflow_agent') {
      const prev = f.agents[p.index] || {}; const next = pick(p);
      for (const k of Object.keys(next)) if (next[k] === undefined || next[k] === '') delete next[k];
      f.agents[p.index] = { ...prev, ...next };
    }
  }
  for (const t of m.workflow_agent_tool_calls || []) if (f.agents[t.index]) f.agents[t.index].tools = t.toolCalls;
  if (m.usage) f.tokens = m.usage.total_tokens || f.tokens;
}

const view = (f) => ({ k: 'flow', id: f.id, name: f.name, desc: f.desc, status: f.status, startedAt: f.startedAt, endedAt: f.endedAt, tokens: f.tokens, phases: { ...f.phases }, agents: Object.values(f.agents) });

// Returns { ev, persist } for a task_* message that belongs to a workflow, else null.
function onSystem(flows, m) {
  if (!m.task_id) return null;
  let f = flows[m.task_id];
  let fresh = false;
  if (!f) {
    if (m.task_type !== 'local_workflow' && !m.workflow_progress) return null;
    f = flows[m.task_id] = { id: m.task_id, name: m.workflow_name || '', desc: m.description || m.summary || 'Workflow', status: 'running', startedAt: Date.now(), phases: {}, agents: {}, tokens: 0 };
    fresh = true;
  }
  if (m.subtype === 'task_started') return { ev: view(f), persist: true };
  if (m.subtype === 'task_progress') { apply(f, m); if (m.summary) f.desc = m.summary; return { ev: view(f), persist: fresh }; }
  const status = m.subtype === 'task_updated' ? m.patch && m.patch.status : m.subtype === 'task_notification' ? m.status : null;
  if (!status) return null;
  apply(f, m); f.status = status; f.endedAt = f.endedAt || Date.now();
  return { ev: view(f), persist: true };
}

function agentSteps(dir, agentId) {
  if (!dir || !/^[A-Za-z0-9_-]+$/.test(String(agentId || ''))) return [];
  let text;
  try {
    const file = path.join(dir, `agent-${agentId}.jsonl`);
    const size = fs.statSync(file).size, take = Math.min(size, 1.5e6), buf = Buffer.alloc(take), fd = fs.openSync(file, 'r');
    try { fs.readSync(fd, buf, 0, take, size - take); } finally { fs.closeSync(fd); }
    text = buf.toString('utf8');
  } catch { return []; }
  const out = [], byId = {};
  for (const line of text.split('\n')) {
    let e; try { e = JSON.parse(line); } catch { continue; }
    const c = e.message && e.message.content;
    if (!Array.isArray(c)) continue;
    for (const b of c) {
      if (e.type === 'assistant' && b.type === 'text' && b.text.trim()) out.push({ t: 'text', text: b.text.slice(0, 2000) });
      else if (b.type === 'tool_use') { const i = b.input || {}; const s = { t: 'tool', name: b.name, arg: String(i.command || i.file_path || i.pattern || i.url || i.description || JSON.stringify(i)).slice(0, 240) }; byId[b.id] = s; out.push(s); }
      else if (b.type === 'tool_result' && byId[b.tool_use_id]) { const r = byId[b.tool_use_id]; r.out = String(Array.isArray(b.content) ? b.content.map((x) => x.text || '').join('\n') : b.content || '').slice(0, 600); r.bad = !!b.is_error; }
    }
  }
  return out.slice(-60);
}

module.exports = { onSystem, agentSteps };
