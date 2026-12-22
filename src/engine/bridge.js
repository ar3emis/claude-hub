'use strict';
// Local-only HTTP bridge (127.0.0.1, random port, random token) that the hub MCP tool calls to start delegated sessions.
const http = require('http');
const crypto = require('crypto');
const store = require('./store');

const MODELS = new Set(['auto', 'haiku', 'sonnet', 'opus', 'fable']);

function start(runner) {
  // The same port and token across restarts: chats that kept running still talk to the hub tools.
  const keep = require('path').join(store.DIR, 'bridge.json');
  let was = null; try { was = JSON.parse(require('fs').readFileSync(keep, 'utf8')); } catch {}
  const token = (was && was.token) || crypto.randomBytes(24).toString('hex');
  const server = http.createServer((req, res) => {
    const reply = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (req.method !== 'POST' || !['/delegate', '/manager', '/agents', '/agent-send', '/schedule', '/image'].includes(req.url)) return reply(404, { error: 'not found' });
    if (req.headers['x-hub-token'] !== token) return reply(403, { error: 'forbidden' });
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
      const child = runner.createSession({
        projectId: parent.projectId, title: String(j.title || task).replace(/\s+/g, ' ').slice(0, 70), parentId: parent.id, kind: 'delegate',
        accountMode: 'auto', modelMode: model, permission: parent.permission, effort: parent.effort, cwd: parent.cwd,
      });
      child.titleManual = !!j.title;
      try {
        await runner.send(child.id, task, { by: `Claude in “${parent.title}” (delegate_task)` });
        if (child.userStopped || child.paused) return reply(200, { session: child.title, ok: false, stoppedByUser: true, result: `The user ${child.paused ? 'paused' : 'stopped'} this delegated task in Claude Hub before it finished. Do not redo it or delegate it again unless the user asks; tell the user it was stopped.` });
        const evs = store.readEvents(child.id, 400);
        const last = evs.slice().reverse().find((e) => e.k === 'result');
        const err = evs.slice().reverse().find((e) => e.k === 'error');
        const a = store.account(child.accountId);
        reply(200, { session: child.title, account: a ? a.label : '?', model: child.model, ok: !!(last && last.ok), result: (last && last.text) || (err && err.text) || '(no report)' });
      } catch (e) { reply(500, { error: String(e.message || e) }); }
    });
  });
  server.requestTimeout = 0; server.headersTimeout = 0; server.timeout = 0;
  return new Promise((resolve, reject) => {
    const up = () => { const port = server.address().port; try { require('fs').writeFileSync(keep, JSON.stringify({ port, token })); } catch {} resolve({ port, token, server }); };
    server.once('error', (e) => { if (e.code !== 'EADDRINUSE') return reject(e); server.removeAllListeners('listening'); server.once('error', reject); server.listen(0, '127.0.0.1', up); });
    server.listen((was && was.port) || 0, '127.0.0.1', up);
  });
}

module.exports = { start };
