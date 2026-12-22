'use strict';
// Swarm: one goal, split into tasks by a planner, executed in parallel across accounts, then integrated.
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const store = require('./store');
const claude = require('./claude');
const router = require('./router');
const runner = require('./runner');

const COMPLEXITY = { trivial: 'haiku', standard: 'sonnet', hard: 'opus', extreme: 'fable' };

function extractJson(text) {
  const a = text.indexOf('{'), b = text.lastIndexOf('}');
  if (a < 0 || b < a) return null;
  try { return JSON.parse(text.slice(a, b + 1)); } catch { return null; }
}

function git(cwd, args) {
  return new Promise((res) => {
    const p = spawn('git', args, { cwd, windowsHide: true });
    let out = ''; p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (out += d));
    p.on('error', () => res({ code: -1, out })); p.on('close', (code) => res({ code, out: out.trim() }));
  });
}

async function plan(swarm, goal, maxTasks, cwd) {
  const accounts = store.state.accounts;
  const r = router.plan({ prompt: goal, session: null, accounts, running: runner.running, forceTier: 'sonnet' });
  if (!r) throw new Error('No account available for planning');
  const prompt = `You are the planner for a team of ${maxTasks} parallel engineers working in the same folder (${cwd}).\n` +
    `Look at the folder briefly (read-only), then split this goal into 1 to ${maxTasks} independent tasks that can run at the same time with NO overlapping files. ` +
    `If the goal is small or cannot be split safely, return a single task.\n\nGOAL:\n${goal}\n\n` +
    `Reply with ONLY JSON: {"summary":"one line","tasks":[{"title":"short","prompt":"complete self-contained instructions","files":["paths or globs this task owns"],"complexity":"trivial|standard|hard|extreme","depends":[indexes of tasks that must finish first]}]}`;
  const out = await claude.run(r.account, ['-p', '--output-format', 'json', '--model', r.model, '--permission-mode', 'plan', '--tools', 'Read,Glob,Grep'], { cwd, stdin: prompt, timeout: 240000 });
  let text = out.out;
  try { text = JSON.parse(out.out).result || out.out; } catch {}
  const j = extractJson(String(text));
  if (!j || !Array.isArray(j.tasks) || !j.tasks.length) {
    return { summary: 'Single task', tasks: [{ title: goal.slice(0, 50), prompt: goal, files: [], complexity: 'hard', depends: [] }], planner: r.account.label };
  }
  j.tasks = j.tasks.slice(0, maxTasks);
  j.planner = r.account.label;
  return j;
}

async function start(o) {
  const proj = store.project(o.projectId) || { id: null, name: 'No folder', path: store.SCRATCH };
  const maxTasks = Math.max(1, Math.min(8, o.workers || store.state.accounts.filter((a) => a.enabled && a.signedIn).length || 3));
  const sw = runner.createSession({ projectId: proj.id, title: `Swarm: ${o.goal.replace(/\s+/g, ' ').slice(0, 50)}`, kind: 'swarm', accountMode: 'auto' });
  sw.started = true; sw.status = 'running';
  const note = (text) => runner.emitEv(sw.id, { k: 'notice', text });
  runner.emitEv(sw.id, { k: 'user', text: o.goal });
  (async () => {
    try {
      note('Planning the split…');
      const p = await plan(sw, o.goal, maxTasks, proj.path);
      runner.emitEv(sw.id, { k: 'swarm-plan', summary: p.summary, planner: p.planner, tasks: p.tasks.map((t) => ({ title: t.title, files: t.files, complexity: t.complexity, depends: t.depends })) });
      const isGit = o.isolate && fs.existsSync(path.join(proj.path, '.git'));
      const kids = [];
      p.tasks.forEach((t, i) => {
        const others = p.tasks.filter((_, j) => j !== i).map((x) => `- ${x.title} (${(x.files || []).join(', ') || 'n/a'})`).join('\n');
        const rules = `You are one member of a parallel team working on this overall goal:\n${o.goal}\n\nYOUR TASK: ${t.title}\n${t.prompt}\n\n` +
          `Files you own: ${(t.files || []).join(', ') || 'decide sensibly'}. Teammates are simultaneously working on:\n${others || '(nobody)'}\n` +
          `Do not edit teammates' files, do not run git commit/reset/checkout/stash, and do not revert changes you did not make. Finish with a short report of what you changed and anything the integrator must know.`;
        const tier = COMPLEXITY[String(t.complexity || '').toLowerCase()] || 'sonnet';
        const kid = runner.createSession({ projectId: proj.id, title: t.title, parentId: sw.id, accountMode: 'auto', modelMode: tier === 'sonnet' ? 'auto' : tier, permission: o.permission || store.state.settings.defaultPermission, kind: 'worker' });
        kid.modelMode = 'auto'; kid.planTier = tier;
        kids.push({ kid, t, i, rules, done: false });
      });
      if (isGit) {
        for (const k of kids) {
          const wt = path.join(path.dirname(proj.path), `.claudehub-wt-${path.basename(proj.path)}-${sw.id.slice(0, 6)}-${k.i}`);
          const r = await git(proj.path, ['worktree', 'add', '-b', `hub/${sw.id.slice(0, 6)}-${k.i}`, wt]);
          if (r.code === 0) { k.kid.cwd = wt; k.branch = `hub/${sw.id.slice(0, 6)}-${k.i}`; k.wt = wt; } else note(`Worktree failed for "${k.t.title}": ${r.out.slice(0, 120)}`);
        }
      }
      // Scheduler: honour dependencies, spread across accounts via the router's running counts.
      const results = [];
      const startTask = async (k) => {
        k.started = true;
        k.kid.modelMode = k.kid.planTier === 'sonnet' ? 'auto' : k.kid.planTier;
        note(`Starting "${k.t.title}"…`);
        const r = await runner.send(k.kid.id, k.rules);
        k.done = true; results.push(k);
        const last = store.readEvents(k.kid.id, 200).reverse().find((e) => e.k === 'result');
        k.report = last ? last.text : '';
        const a = store.account(k.kid.accountId);
        note(`Finished "${k.t.title}" on ${a ? a.label : '?'}${r && r.ok === false ? ' (with errors)' : ''}.`);
      };
      const maxPar = Math.max(1, store.state.accounts.filter((a) => a.enabled && a.signedIn).length * (store.state.settings.maxPerAccount || 3));
      await new Promise((resolve) => {
        const inflight = new Set();
        const pump = () => {
          for (const k of kids) {
            if (k.started || inflight.size >= maxPar) continue;
            const deps = (k.t.depends || []).filter((d) => kids[d] && kids[d] !== k);
            if (deps.some((d) => !kids[d].done)) continue;
            const pr = startTask(k).catch((e) => { k.done = true; note(`"${k.t.title}" failed: ${e.message}`); }).finally(() => { inflight.delete(pr); pump(); });
            inflight.add(pr);
          }
          if (!inflight.size) {
            kids.forEach((k) => { if (!k.started) { k.started = true; k.done = true; note(`Skipped "${k.t.title}" (unmet dependency).`); } });
            resolve();
          }
        };
        pump();
      });
      if (o.integrate !== false && kids.length > 0) {
        note('All workers finished. Starting the integrator…');
        const reports = kids.map((k) => `### ${k.t.title}${k.branch ? ` (branch ${k.branch}, worktree ${k.wt})` : ''}\n${k.report || '(no report)'}`).join('\n\n');
        const merge = isGit ? `Each worker used its own git worktree/branch. Merge every branch into the current branch of ${proj.path}, resolve conflicts, then remove the worktrees (git worktree remove) and delete merged branches.\n` : '';
        const integ = runner.createSession({ projectId: proj.id, title: 'Integrate: ' + o.goal.slice(0, 40), parentId: sw.id, accountMode: 'auto', permission: o.permission, kind: 'worker' });
        await runner.send(integ.id, `Overall goal:\n${o.goal}\n\nParallel workers just finished. Their reports:\n\n${reports}\n\n${merge}Review the combined result for integration problems (build, tests, imports, duplicated work, conflicting edits). Fix what is broken and finish with a concise summary for the user.`);
        const last = store.readEvents(integ.id, 200).reverse().find((e) => e.k === 'result');
        runner.emitEv(sw.id, { k: 'result', ok: true, text: last ? last.text : 'Swarm finished.', cost: kids.reduce((n, k) => n + (k.kid.cost || 0), 0) });
      }
      runner.setStatus(sw, 'idle');
      runner.emit('turn-done', sw.id, { ok: true, text: 'Swarm finished' });
    } catch (e) {
      runner.emitEv(sw.id, { k: 'error', text: String(e.message || e) });
      runner.setStatus(sw, 'error');
    }
  })();
  return sw;
}

module.exports = { start, extractJson };
