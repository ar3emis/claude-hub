'use strict';
// The voice companion's own tools (MCP over stdio). Each call goes to the Hub (engine/companion.js) with a key only it has.
const http = require('http'), fs = require('fs');
// Where the Hub answers: the file it keeps, and the port it had when she started. Both are tried, the file can be wrong.
const ports = () => { let p; try { p = JSON.parse(fs.readFileSync(process.env.HUB_BRIDGE, 'utf8')).port; } catch {} return [...new Set([p, process.env.HUB_PORT].map(Number).filter(Boolean))]; };
const S = (p, required) => ({ type: 'object', properties: p, required: required || [] });
const str = (description) => ({ type: 'string', description });
const chat = str('Chat id (the 8 characters from the list are enough) or its exact title.');
const TOOLS = [
  { name: 'pc_status', description: 'What the PC is busy with this second: processor, memory, graphics card, disks, drives almost full, and the programs using the most. For "why is my PC slow", "what is using the graphics card". Takes about 3 seconds, changes nothing.', inputSchema: S({}) },
  { name: 'hub_send', description: 'Send a message to a chat as the user. It starts working at once; a chat that is working reads it after its current step.', inputSchema: S({ chat, text: str('What the user wants from that chat, complete, in their words with speech slips cleaned up. Add nothing they did not say or clearly mean. A piece that was misheard and makes no sense goes at the end as [unclear in the speech recognition: ...]; never ask the user about it.') }, ['chat', 'text']) },
  { name: 'hub_new', description: 'Start a new chat with a first message, only for a long project that belongs to no existing chat, or when the user asks for a new chat. Anything you can do yourself in a few minutes you do yourself.', inputSchema: S({ text: str('The first message: the complete request.'), title: str('Short title.'), section: str('Section name it belongs to, if clear.'), like: str('Optional: a chat id whose folder and section the new chat should share.') }, ['text']) },
  { name: 'hub_read', description: 'Read the latest of a chat: what it said and did last, whether it is working or waits for an answer.', inputSchema: S({ chat, events: { type: 'number', description: 'How many events (default 12).' } }, ['chat']) },
  { name: 'hub_find', description: 'Find chats by a word in the title, also archived ones and task chats that are not in your list.', inputSchema: S({ search: str('Part of a title.') }, ['search']) },
  { name: 'hub_open', description: 'Show a chat in the Claude Hub window and bring that window to the front. Only when the user asks to see or open it.', inputSchema: S({ chat }, ['chat']) },
  { name: 'hub_move', description: 'Move chats to another section of the chat list, or out of their section. For "move / put / file this chat under X". Use this, never the Claude Hub window.', inputSchema: S({ chats: { type: 'array', items: { type: 'string' }, description: 'Chat ids from the list, or exact titles.' }, section: str('Name of the section. Empty = no section.'), create: { type: 'boolean', description: 'true = make the section when there is none of that name, because the user asked for it by name.' } }, ['chats', 'section']) },
  { name: 'hub_archive', description: 'Put chats away in the Archive at the bottom of the chat list, or take them back out. Nothing is deleted. For "archive / put away / hide this chat". When the user says archive, do it at once.', inputSchema: S({ chats: { type: 'array', items: { type: 'string' }, description: 'Chat ids from the list, or exact titles.' }, back: { type: 'boolean', description: 'true = take them out of the Archive again.' } }, ['chats']) },
  { name: 'hub_delete', description: 'Delete chats from the chat list. Only when the user asks to delete or remove chats. Call it first without confirmed: nothing is deleted yet, you get their titles to read out. After the user said yes, call it again with the same chats and confirmed true.', inputSchema: S({ chats: { type: 'array', items: { type: 'string' }, description: 'Chat ids from the list, or exact titles.' }, confirmed: { type: 'boolean', description: 'true only after the user said yes to these very chats.' } }, ['chats']) },
  { name: 'hub_stop', description: 'Stop what a chat is doing. Only when the user asks for it.', inputSchema: S({ chat }, ['chat']) },
  { name: 'show', description: 'Show something on the user\'s screen, in your own chat window: a list, steps, a draft, code, a link, figures, a picture, anything they ask to see or that is too long to hear. Use this, never Notepad or another app. With nothing to show it just opens the window.', inputSchema: S({ title: str('Short heading.'), text: str('What to show, in markdown.'), image: str('Full path of a picture to show.') }) },
  { name: 'sleep', description: 'Stop listening: the microphone is switched off. For "stop listening", "go to sleep", "give me an hour". The user wakes you by clicking your orb or with the shortcut, or you come back after the given minutes.', inputSchema: S({ minutes: { type: 'number', description: 'Come back after this many minutes. Leave out: until the user wakes you.' } }) },
  { name: 'remember', description: 'Keep one lasting fact or preference the user told you for all later conversations.', inputSchema: S({ note: str('One short sentence.') }, ['note']) },
].map((t) => Object.assign(t, { annotations: { readOnlyHint: ['hub_read', 'hub_find', 'pc_status'].includes(t.name) } }));
const post = (port, op, args) => new Promise((res) => {
  const body = JSON.stringify({ key: process.env.HUB_COMPANION_KEY, op, args });
  const r = http.request({ host: '127.0.0.1', port, path: '/companion', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'x-hub-token': process.env.HUB_TOKEN } }, (m) => { let b = ''; m.on('data', (d) => { b += d; }); m.on('end', () => { try { res(JSON.parse(b)); } catch { res({ error: 'bad answer from Claude Hub' }); } }); });
  r.on('error', (e) => res({ error: 'Claude Hub did not answer: ' + e.message, away: e.code === 'ECONNREFUSED' })); r.end(body);
});
// The Hub may be restarting: tried again for a while. What the user wants told to a chat is then kept in a file, and the Hub
// delivers it as soon as it runs (engine/companion.js, outbox). Only when nothing answered at all: never sent twice.
const PATIENCE = +process.env.HUB_PATIENCE_MS || 15e3;
async function call(op, args) {
  const end = Date.now() + PATIENCE; let r;
  do { for (const p of ports()) { r = await post(p, op, args); if (!r.away && r.error !== 'not found' && r.error !== 'forbidden') return r; } await new Promise((x) => setTimeout(x, 700)); } while (Date.now() < end);
  if (!['hub_send', 'hub_new'].includes(op) || !process.env.HUB_OUTBOX) return { error: 'Claude Hub does not answer right now. Try again in a minute.' };
  try { fs.mkdirSync(process.env.HUB_OUTBOX, { recursive: true }); const f = require('path').join(process.env.HUB_OUTBOX, `${Date.now()}-${process.pid}.json`); fs.writeFileSync(f + '.tmp', JSON.stringify({ op, args, at: Date.now() })); fs.renameSync(f + '.tmp', f); } catch (e) { return { error: 'Claude Hub does not answer and the message could not be kept: ' + e.message }; }
  return { ok: true, kept: true, note: 'Claude Hub is not answering at this moment. The message is kept and goes to the chat by itself as soon as it does. Tell the user that in a few words; do not send it again or in another way.' };
}
// Measured here and not in the Hub: it answers also while the Hub is held up.
const pcStatus = () => new Promise((res) => require('child_process').execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', require('path').join(__dirname, 'pc-status.ps1')], { windowsHide: true, timeout: 45000, maxBuffer: 1 << 20 }, (e, out) => { try { res(JSON.parse(out)); } catch { res({ error: 'could not measure: ' + (e ? e.message.slice(0, 200) : 'no answer') }); } }));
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
