'use strict';
// Local-only HTTP bridge (127.0.0.1, random port, random token) that the hub MCP tool calls to start delegated sessions.
const http = require('http');
const crypto = require('crypto');
const store = require('./store');

const MODELS = new Set(['auto', 'haiku', 'sonnet', 'opus', 'fable']);
const RETRY_MS = +process.env.CLAUDEHUB_RETRY_MS || 20e3, RETRIES = 2;
const waiting = new Set(); // task chats a call is waiting on right now
const holding = new Map(); // parent chat id -> calls of delegate_task it is waiting in
// The user wrote to a chat that waits for a delegated task: the call returns at once, the task goes on, and its report
// reaches the chat as a message when it is done.
const release = (parentId) => { for (const f of [...(holding.get(parentId) || [])]) f(); };
const AGAIN = 'Claude Hub: your last run failed before the task was finished. Continue it from where it stopped and give your final report.';

function start(runner) {
  // The same port and token across restarts: chats that kept running still talk to the hub tools.
  const keep = require('path').join(store.DIR, 'bridge.json');
  let was = null; try { was = JSON.parse(require('fs').readFileSync(keep, 'utf8')); } catch {}
  const token = (was && was.token) || crypto.randomBytes(24).toString('hex');
  const server = http.createServer((req, res) => {
    const reply = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (req.method !== 'POST' || !['/delegate', '/manager', '/peers', '/agents', '/agent-send', '/schedule', '/image', '/companion', '/job'].includes(req.url)) return reply(404, { error: 'not found' });
    if (req.headers['x-hub-token'] !== token) return reply(403, { error: 'forbidden' });
    if (req.url === '/companion') { // the voice companion's own tools, with a key only its process has
      let b = ''; req.on('data', (d) => { b += d; }); req.on('end', async () => {
        let j; try { j = JSON.parse(b); } catch { return reply(400, { error: 'bad json' }); }
        try { reply(200, await require('./companion').op(j.key, j.op, j.args)); } catch (e) { reply(200, { error: String(e.message || e) }); }
      });
      return;
    }
    if (req.url === '/job') { // any chat may start work that goes on without it (jobs.js)
      let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => {
        let j; try { j = JSON.parse(b); } catch { return reply(400, { error: 'bad json' }); }
        const jobs = require('./jobs');
        try { reply(200, j.op === 'start' ? jobs.add(j.args, j.parent) : j.op === 'stop' ? jobs.stop(j.args.id) : jobs.list()); } catch (e) { reply(200, { error: String(e.message || e) }); }
      });
      return;
    }
    if (req.url === '/folder') { // a folder Claude Code will not let a chat remove itself (removedir.js)
      let b = ''; req.on('data', (d) => { b += d; }); req.on('end', async () => {
        let j; try { j = JSON.parse(b); } catch { return reply(400, { error: 'bad json' }); }
        const inUse = [store.DIR, require('path').resolve(__dirname, '..', '..'), ...store.state.projects.map((x) => x.path), ...store.state.accounts.map((x) => x.configDir)];
        try { reply(200, await require('./removedir').remove(j.args, { keep: inUse, trash: (p) => require('electron').shell.trashItem(p) })); } catch (e) { reply(200, { error: String(e.message || e) }); }
      });
      return;
    }
    if (req.url === '/schedule') { // any chat may schedule tasks for the user
      let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => {
        let j; try { j = JSON.parse(b); } catch { return reply(400, { error: 'bad json' }); }
        const sc = require('./scheduler');
        try { reply(200, j.op === 'add' ? sc.add(j.args, j.parent) : j.op === 'cancel' ? sc.remove(j.args.id) : sc.list()); } catch (e) { reply(200, { error: String(e.message || e) }); }
      });
      return;
    }
    if (req.url === '/image') { // any chat: a picture from GPT through the ChatGPT sign-in of the Codex app
      let b = ''; req.on('data', (d) => { b += d; }); req.on('end', async () => {
        let j; try { j = JSON.parse(b); } catch { return reply(400, { error: 'bad json' }); }
        if (!store.session(j.parent)) return reply(404, { error: 'parent session not found' });
        if (store.state.settings.imageGen === false) return reply(200, { error: 'GPT pictures are switched off in Claude Hub (Settings > GPT pictures).' });
        const a = j.args || {}, ig = require('./imagegen');
        try {
          const r = await ig.generate({ prompt: a.prompt, images: a.reference_images, size: a.size, saveTo: a.save_to, name: a.name, model: ig.status(store.state.settings).model, route: ({ gpt: 'codex', gemini: 'gemini' })[a.engine] || store.state.settings.imageRoute, profiles: store.state.settings.imageProfiles });
          try { // a small preview, so the chat sees what it got before showing it
            const { nativeImage } = require('electron'); const im = nativeImage.createFromPath(r.files[0]); const sz = im.getSize();
            if (sz.width) { r.pixels = `${sz.width}x${sz.height}`; r.preview = im.resize({ width: Math.min(768, sz.width), quality: 'good' }).toJPEG(78).toString('base64'); }
          } catch {}
          reply(200, r);
        } catch (e) { reply(200, { error: String(e.message || e) }); }
      });
      return;
    }
    if (req.url === '/agents') { // any chat: what was sent to the agents it talks to, and what they did
      let b = ''; req.on('data', (d) => { b += d; }); req.on('end', async () => {
        let j; try { j = JSON.parse(b); } catch { return reply(400, { error: 'bad json' }); }
        const me = store.session(j.parent); if (!me) return reply(404, { error: 'parent session not found' });
        try { reply(200, await require('./agents').status(Object.assign({}, j.args || {}, { me }), runner)); } catch (e) { reply(500, { error: String(e.message || e) }); }
      });
      return;
    }
    if (req.url === '/agent-send') { // any chat: deliver a request to the Unreal Canvas agent chat, without focus or global input
      let b = ''; req.on('data', (d) => { b += d; }); req.on('end', async () => {
        let j; try { j = JSON.parse(b); } catch { return reply(400, { error: 'bad json' }); }
        const me = store.session(j.parent); if (!me) return reply(404, { error: 'parent session not found' });
        const a = j.args || {};
        try { reply(200, await require('./agents').send({ text: a.text, agent: a.agent, check: !!a.check, waitSeconds: Math.min(120, Math.max(5, +a.waitSeconds || 30)) })); } catch (e) { reply(500, { error: String(e.message || e) }); }
      });
      return;
    }
    if (req.url === '/peers') { // any chat: the other chats (changing one is checked by section.js on every call)
      let b = ''; req.on('data', (d) => { b += d; }); req.on('end', async () => {
        let j; try { j = JSON.parse(b); } catch { return reply(400, { error: 'bad json' }); }
        const me = store.session(j.parent); if (!me) return reply(404, { error: 'parent session not found' });
        try { reply(200, await require('./peers').op(runner, me, j.op, j.args, () => res.destroyed)); } catch (e) { reply(500, { error: String(e.message || e) }); }
      });
      return;
    }
    if (req.url === '/manager') { // the Manager's tools: only for the Manager chat
      let b = ''; req.on('data', (d) => { b += d; }); req.on('end', async () => {
        let j; try { j = JSON.parse(b); } catch { return reply(400, { error: 'bad json' }); }
        const me = store.session(j.parent); if (!me || me.role !== 'manager') return reply(403, { error: 'only the Manager chat may use these tools' });
        try { reply(200, await require('./manager').op(j.op, j.args)); } catch (e) { reply(500, { error: String(e.message || e) }); }
      });
      return;
    }
    let body = '';
    req.on('data', (d) => { body += d; if (body.length > 1e6) req.destroy(); });
    req.on('end', async () => {
      let j; try { j = JSON.parse(body); } catch { return reply(400, { error: 'bad json' }); }
      const parent = store.session(j.parent);
      if (!parent) return reply(404, { error: 'parent session not found' });
      const task = String(j.task || '').trim();
      if (!task) return reply(400, { error: 'task is required' });
      const EXT = { gemini: 'ext:gemini', gpt: 'ext:codex', cursor: 'ext:cursor' };
        const model = MODELS.has(j.model) ? j.model : EXT[j.model] || 'auto';
      // The same call again (the Hub restarted while it ran): wait for the task it already started.
      // The same task asked again because its report never arrived joins the chat that already has it.
      const key = crypto.createHash('sha1').update(task).digest('hex');
      const known = (j.call && store.state.sessions.find((x) => x.callId === j.call && x.parentId === parent.id))
        || store.state.sessions.find((x) => x.parentId === parent.id && x.callTask === key && !x.delivered && !x.userStopped && !waiting.has(x.id) && Date.now() - x.createdAt < 864e5);
      const child = known || runner.createSession({
        projectId: parent.projectId, title: String(j.title || task).replace(/\s+/g, ' ').slice(0, 70), parentId: parent.id, kind: 'delegate',
        accountMode: 'auto', modelMode: model, permission: parent.permission, effort: parent.effort, cwd: parent.cwd,
      });
      let handed = false;
      const gone = () => !handed && res.destroyed; // the caller was stopped (not: we let it go ourselves)
      const hand = () => {
        if (handed || res.destroyed) return;
        handed = true;
        const a = store.account(child.accountId);
        reply(200, { session: child.title, account: a ? a.label : '?', model: child.model || model, ok: true, result: 'Still working. The user wrote to you, so this call returned without stopping the task: it goes on by itself in its own chat, and its report reaches you as a message when it is done. Answer the user now; do not redo it or delegate it again.' });
      };
      if (!holding.has(parent.id)) holding.set(parent.id, new Set());
      holding.get(parent.id).add(hand);
      try {
        waiting.add(child.id);
        if (j.call) child.callId = j.call;
        if (!known) {
          child.titleManual = !!j.title; child.callTask = key;
          await runner.send(child.id, task, { by: `Claude in “${parent.title}” (delegate_task)` });
        }
        const settle = async () => { while (!gone() && store.session(child.id) && (runner.procs.has(child.id) || child.status === 'running' || child.recovering)) await new Promise((r) => setTimeout(r, 1000)); };
        const failed = () => { const e = store.readEvents(child.id, 400).reverse().find((x) => x.k === 'result' || x.k === 'error'); return !!e && (e.k === 'error' || !e.ok); };
        await settle();
        // A run that failed is gone on with by itself before the caller hears of it.
        for (let i = 0; i < RETRIES && !gone() && store.session(child.id) && !child.userStopped && !child.paused && failed(); i++) {
          await new Promise((r) => setTimeout(r, RETRY_MS * (i + 1)));
          if (gone() || child.userStopped || child.paused) break;
          await runner.send(child.id, AGAIN, { from: 'Claude Hub (automatic retry)', auto: true });
          await settle();
        }
        if (child.userStopped || child.paused) return handed ? null : reply(200, { session: child.title, ok: false, stoppedByUser: true, result: `The user ${child.paused ? 'paused' : 'stopped'} this delegated task in Claude Hub before it finished. Do not redo it or delegate it again unless the user asks; tell the user it was stopped.` });
        const evs = store.readEvents(child.id, 400);
        const last = evs.slice().reverse().find((e) => e.k === 'result');
        const err = evs.slice().reverse().find((e) => e.k === 'error');
        const a = store.account(child.accountId);
        if (!gone()) { child.delivered = true; store.save(); }
        const report = (last && last.text) || (err && err.text) || '(no report)';
        if (!handed) reply(200, { session: child.title, account: a ? a.label : '?', model: child.model, ok: !!(last && last.ok), result: report });
        else if (store.session(parent.id) && !parent.userStopped && !parent.paused && !parent.archived) await runner.send(parent.id, `The delegated task “${child.title}” has finished${last && last.ok ? '' : ' with errors'}. Its report:\n\n${report}`, { silentUser: true, auto: true, from: `task “${child.title}”`, by: 'Claude Hub (task finished)' });
      } catch (e) { if (!handed) reply(500, { error: String(e.message || e) }); }
      finally { waiting.delete(child.id); holding.get(parent.id).delete(hand); }
    });
  });
  server.requestTimeout = 0; server.headersTimeout = 0; server.timeout = 0;
  return new Promise((resolve, reject) => {
    const up = () => { const port = server.address().port; try { require('fs').writeFileSync(keep, JSON.stringify({ port, token })); } catch {} resolve({ port, token, server }); guard(keep, port, token); };
    server.once('listening', () => oldPorts(server));
    server.once('error', (e) => { if (e.code !== 'EADDRINUSE') return reject(e); server.removeAllListeners('listening'); server.once('error', reject); server.listen(0, '127.0.0.1', up); });
    server.listen((was && was.port) || 0, '127.0.0.1', up);
  });
}

// The file says where the running Hub answers. Whatever else writes it is corrected within seconds.
function guard(file, port, token) {
  const fs = require('fs'); clearInterval(guard.t);
  guard.t = setInterval(() => { let j = null; try { j = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {} if (!j || j.port !== port || j.token !== token) { try { fs.writeFileSync(file, JSON.stringify({ port, token })); } catch {} } }, +process.env.CLAUDEHUB_GUARD_MS || 4000); guard.t.unref();
}

// Chats that were already running keep calling the port they started with. If the Hub now has another one, it answers on
// theirs too (2026-12-24: after an update every delegation of a running chat failed).
function oldPorts(server) {
  const fs = require('fs'), path = require('path'), dir = path.join(store.DIR, 'mcp'), ports = new Set();
  try {
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.json')) continue;
      const file = path.join(dir, f); if (Date.now() - fs.statSync(file).mtimeMs > 72 * 3600e3) continue;
      try { const p = +JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers.hub.env.HUB_PORT; if (p && p !== server.address().port) ports.add(p); } catch {}
    }
  } catch {}
  server.also = [...ports].slice(0, 12).map((p) => {
    const s = require('http').createServer(server.listeners('request')[0]);
    s.requestTimeout = 0; s.headersTimeout = 0; s.timeout = 0;
    s.on('error', () => {}); s.listen(p, '127.0.0.1'); s.unref();
    return s;
  });
}

module.exports = { start, release, isHolding: (id) => !!(holding.get(id) && holding.get(id).size) };
