'use strict';
// The voice companion's own tools (MCP over stdio). Each call goes to the Hub (engine/companion.js) with a key only it has.
const http = require('http'), fs = require('fs');
const port = () => { try { return JSON.parse(fs.readFileSync(process.env.HUB_BRIDGE, 'utf8')).port || process.env.HUB_PORT; } catch { return process.env.HUB_PORT; } };
const S = (p, required) => ({ type: 'object', properties: p, required: required || [] });
const str = (description) => ({ type: 'string', description });
const chat = str('Chat id (the 8 characters from the list are enough) or its exact title.');
const TOOLS = [
  { name: 'pc_status', description: 'What the PC is busy with this second: processor, memory, graphics card, disks, drives almost full, and the programs using the most. For "why is my PC slow", "what is using the graphics card". Takes about 3 seconds, changes nothing.', inputSchema: S({}) },
  { name: 'hub_send', description: 'Send a message to a chat as the user. It starts working at once; a chat that is working reads it after its current step.', inputSchema: S({ chat, text: str('What the user wants from that chat, complete, in their words with speech slips cleaned up. Add nothing they did not say or clearly mean.') }, ['chat', 'text']) },
  { name: 'hub_new', description: 'Start a new chat with a first message, only for a long project that belongs to no existing chat, or when the user asks for a new chat. Anything you can do yourself in a few minutes you do yourself.', inputSchema: S({ text: str('The first message: the complete request.'), title: str('Short title.'), section: str('Section name it belongs to, if clear.'), like: str('Optional: a chat id whose folder and section the new chat should share.') }, ['text']) },
  { name: 'hub_read', description: 'Read the latest of a chat: what it said and did last, whether it is working or waits for an answer.', inputSchema: S({ chat, events: { type: 'number', description: 'How many events (default 12).' } }, ['chat']) },
  { name: 'hub_find', description: 'Find chats by a word in the title, also archived ones and task chats that are not in your list.', inputSchema: S({ search: str('Part of a title.') }, ['search']) },
  { name: 'hub_open', description: 'Show a chat in the Claude Hub window and bring that window to the front. Only when the user asks to see or open it.', inputSchema: S({ chat }, ['chat']) },
  { name: 'hub_stop', description: 'Stop what a chat is doing. Only when the user asks for it.', inputSchema: S({ chat }, ['chat']) },
  { name: 'sleep', description: 'Stop listening: the microphone is switched off. For "stop listening", "go to sleep", "give me an hour". The user wakes you by clicking your orb or with the shortcut, or you come back after the given minutes.', inputSchema: S({ minutes: { type: 'number', description: 'Come back after this many minutes. Leave out: until the user wakes you.' } }) },
  { name: 'remember', description: 'Keep one lasting fact or preference the user told you for all later conversations.', inputSchema: S({ note: str('One short sentence.') }, ['note']) },
].map((t) => Object.assign(t, { annotations: { readOnlyHint: ['hub_read', 'hub_find', 'pc_status'].includes(t.name) } }));
const call = (op, args) => new Promise((res) => {
  const body = JSON.stringify({ key: process.env.HUB_COMPANION_KEY, op, args });
  const r = http.request({ host: '127.0.0.1', port: +port(), path: '/companion', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'x-hub-token': process.env.HUB_TOKEN } }, (m) => { let b = ''; m.on('data', (d) => { b += d; }); m.on('end', () => { try { res(JSON.parse(b)); } catch { res({ error: 'bad answer from Claude Hub' }); } }); });
  r.on('error', (e) => res({ error: 'Claude Hub did not answer: ' + e.message })); r.end(body);
});
// Measured here and not in the Hub: it answers also while the Hub is held up.
const pcStatus = () => new Promise((res) => require('child_process').execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', require('path').join(__dirname, 'pc-status.ps1')], { windowsHide: true, timeout: 20000, maxBuffer: 1 << 20 }, (e, out) => { try { res(JSON.parse(out)); } catch { res({ error: 'could not measure: ' + (e ? e.message.slice(0, 200) : 'no answer') }); } }));
const send = (o) => process.stdout.write(JSON.stringify(o) + '\n');
async function handle({ id, method, params }) {
  if (method === 'initialize') return send({ jsonrpc: '2.0', id, result: { protocolVersion: (params && params.protocolVersion) || '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'claude-hub-companion', version: '1.0.0' } } });
  if (method === 'tools/list') return send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
  if (method === 'tools/call') {
    const r = params && TOOLS.some((t) => t.name === params.name) ? await (params.name === 'pc_status' ? pcStatus() : call(params.name, params.arguments || {})) : { error: 'unknown tool' };
    return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(r) }], isError: !!r.error } });
  }
  if (method === 'ping') return send({ jsonrpc: '2.0', id, result: {} });
  if (id !== undefined) send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'method not found' } });
}
let buf = '';
process.stdin.on('data', (d) => { buf += d.toString('utf8'); let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (l) { let m; try { m = JSON.parse(l); } catch { continue; } handle(m); } } });
process.stdin.on('end', () => process.exit(0));
