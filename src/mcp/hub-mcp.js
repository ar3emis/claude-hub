'use strict';
// Minimal MCP stdio server exposing one tool, delegate_task, that asks Claude Hub to run a task on another account.
const http = require('http');
const fs = require('fs'), crypto = require('crypto');
const PORT = process.env.HUB_PORT, TOKEN = process.env.HUB_TOKEN, PARENT = process.env.HUB_PARENT, ROLE = process.env.HUB_ROLE || '';
// The Hub can come back on another port after a restart: it writes the one in use to this file.
// Both are tried, that one and the port this chat started with: the file can be wrong.
let use = 0; const ports = () => { let p; try { p = JSON.parse(fs.readFileSync(process.env.HUB_BRIDGE, 'utf8')).port; } catch {} return [...new Set([p, PORT].map(Number).filter(Boolean))]; };
const port = () => use || ports()[0];
// Claude Hub may be restarting (an update): wait for it before sending, instead of failing the tool call.
const open = (p) => new Promise((res) => { const c = require('net').connect({ host: '127.0.0.1', port: p }); const end = (v) => { c.destroy(); res(v); }; c.once('connect', () => end(true)); c.once('error', () => end(false)); });
const listening = async () => { for (const p of ports()) if (await open(p)) { use = p; return true; } return false; };
async function hubUp() { for (let i = 0; i < 90 && !(await listening()); i++) await new Promise((r) => setTimeout(r, 2000)); }

const TOOL = {
  name: 'delegate_task',
  // Claude Code runs a tool beside others only when it says it is read-only; without this, eight tasks sent in one message
  // ran one after another and seven cards said 'still starting' (2026-12-24).
  annotations: { readOnlyHint: true },
  description: 'Run an independent task in a separate Claude session on the Claude Hub account with the most free quota, and return its final report. Call several times in one message to run tasks in parallel. The delegate starts with no context: give complete, self-contained instructions and the files it owns.',
  inputSchema: {
    type: 'object',
    properties: {
      task: { type: 'string', description: 'Complete, self-contained instructions for the delegated session.' },
      title: { type: 'string', description: 'Short name for this task (3-6 words), shown in the hub sidebar.' },
      model: { type: 'string', enum: ['auto', 'haiku', 'sonnet', 'opus', 'fable', 'gemini', 'gpt', 'cursor'], description: 'Model: auto picks by complexity and quota. haiku/sonnet/opus/fable are the newest Claude models (Haiku 5.5, Sonnet 5.5, Opus 5.5, Fable 5.2). gemini, gpt (via the Codex app) and cursor run the task on another AI, for simple chores when Claude quota is short.' },
    },
    required: ['task'],
  },
};

// Every chat: what was sent to the other agents it works with and what they did (status questions).
const AGENT = {
  name: 'agent_status',
  description: 'Evidence for status questions ("where is it?", "did it run?", "is it done?"): the Unreal Canvas agent conversations (each one\'s last request with the time it was sent, its last reply, whether it is working, finished, was interrupted mid-step or hit a credit/limit error), which Unreal editors are open and the Unreal queue, and this chat\'s delegated tasks. Use it before answering whether something was sent or ran.',
  inputSchema: { type: 'object', properties: {
    agent: { type: 'string', enum: ['all', 'canvas', 'unreal', 'delegates'], description: 'What to report (default all).' },
    days: { type: 'number', description: 'How far back to look for Canvas agent conversations (default 7).' },
    conversation: { type: 'string', description: 'Optional: the start of one Canvas conversation id.' },
  } },
};
// Every chat: deliver a request to the Unreal Canvas agent (the agent panel inside the Unreal editor) in the background.
const AGENT_SEND = {
  name: 'agent_send',
  description: 'Send a request to the Unreal Canvas agent chat that the open Unreal editor\'s Canvas panel shows, the way the user would type it there, without taking focus or typing into the desktop. Use it when the user says "ask it / tell it / have the Canvas agent do X". It reports which chat got it and whether it reached the agent\'s conversation (then follow it with agent_status). If the agent is busy the request waits in the panel and goes in when its current step ends. It refuses (and sends nothing) when no editor or Canvas chat is open, the editor was started without DevTools (-cefdebug), the panel shows a different chat than "agent", the chat box holds the user\'s unsent draft, or the user is typing in the panel. Never fall back to clicking, pasting or keystrokes into the editor; tell the user what blocked it.',
  inputSchema: { type: 'object', properties: {
    text: { type: 'string', description: 'The request, complete and self-contained, as the user wants it delivered.' },
    agent: { type: 'string', description: 'Optional: the start of the chat\'s title as the panel shows it. Leave it out to send to the chat that is open.' },
    waitSeconds: { type: 'number', description: 'How long to wait for it to appear in the agent\'s conversation (default 30, max 120).' },
    check: { type: 'boolean', description: 'true = send nothing; only report which chat the panel shows and whether a request could be delivered now.' },
  } },
};
// The Manager's tools (only when this server runs for the Manager chat).
const S = (props, req) => ({ type: 'object', properties: props, required: req || [] });
const MTOOLS = [
  { name: 'hub_overview', op: 'overview', description: 'Everything at a glance: the Unreal slot (holder, waiters with priority, stopped ones, Unreal log line, watchdog verdict, autopilot actions) and the 40 most recent chats with status, account, idle time and any open question.', inputSchema: S({}) },
  { name: 'hub_chat', op: 'chat', description: 'Read the latest events of one chat (its messages, tool calls and results) to see what it is doing or why it is stuck.', inputSchema: S({ chat: { type: 'string', description: 'Chat id (Hub id or conversation id) or exact title.' }, events: { type: 'number', description: 'How many recent events (default 40).' } }, ['chat']) },
  { name: 'hub_send', op: 'send', description: 'Send a chat an instruction as if from the user. It goes in now if the chat is idle (which also restarts a stopped chat), or right after its current step (delivery "next step"). A chat on another AI, or whose turn started before this version, gets it when its turn ends (delivery "end of turn"). Answers at once; it never waits for the chat to finish its turn, so look with hub_chat later. Set account "auto" to move it to an account with quota.', inputSchema: S({ chat: { type: 'string' }, text: { type: 'string', description: 'Short, concrete instruction: what is wrong and exactly what to do.' }, account: { type: 'string', description: 'Optional: "auto" or an account label.' } }, ['chat', 'text']) },
  { name: 'hub_stop', op: 'stop', description: 'Stop a chat that is running in a loop or doing the wrong thing (it keeps its history; hub_send continues it).', inputSchema: S({ chat: { type: 'string' } }, ['chat']) },
  { name: 'slot_act', op: 'slot', description: 'Act on the Unreal queue. pause: skip a waiter, or for the holder save and close its Unreal so the next one runs (it keeps its place); a running render is not cut off: the pause then waits for its end, unless force is true (the render is lost; only when the user asked for exactly that). resume: undo pause. remove: take an entry out. order: put owners first in this order. only: Unreal goes to nobody but the chats in "order" (chat ids or titles) until they are finished; an empty list ends it. kick: tidy the queue and reopen a resumed editor.', inputSchema: S({ op: { type: 'string', enum: ['pause', 'resume', 'remove', 'order', 'only', 'kick'] }, owner: { type: 'string', description: 'Slot owner name from hub_overview.' }, order: { type: 'array', items: { type: 'string' }, description: 'For order: owner names, first goes next.' }, force: { type: 'boolean', description: 'For pause: also while a render runs.' } }, ['op']) },
  { name: 'video_sheet', op: 'video_sheet', description: 'Make a contact sheet of 16 frames evenly across a video, each stamped with its time, and return its path. Read that image to review the video.', inputSchema: S({ path: { type: 'string' } }, ['path']) },
  { name: 'video_verdict', op: 'video_verdict', description: 'Record your review of a video: "ok" or "fix" with notes. Shown to the user in Review media.', inputSchema: S({ path: { type: 'string' }, verdict: { type: 'string', enum: ['ok', 'fix'] }, notes: { type: 'string' } }, ['path', 'verdict']) },
  { name: 'lesson_list', op: 'lesson_list', description: 'The current lessons list that every chat gets in its instructions.', inputSchema: S({}) },
  { name: 'lesson_add', op: 'lesson_add', description: 'Add one short, general rule learned from a user correction (what to always/never do and why).', inputSchema: S({ lesson: { type: 'string' } }, ['lesson']) },
  { name: 'lesson_set', op: 'lesson_set', description: 'Replace the whole lessons list (to merge, reword or remove rules). One rule per line starting with "- ".', inputSchema: S({ text: { type: 'string' } }, ['text']) },
  { name: 'hub_notify', op: 'notify', description: 'Ask the user for a decision only they can make. Use rarely.', inputSchema: S({ text: { type: 'string' } }, ['text']) },
];
// A chat the user lets manage one section of the chat list (HUB_SECTION; the Hub checks the right on every call).
const CHAT = { type: 'string', description: 'Chat id from chat_list, or its exact title.' };
const PC = { type: 'string', description: 'Name of another of the user\'s linked computers (chat_list names them as otherComputers), for the chats there. Leave out for this computer.' };
// Every chat can find, read and write to every other one (peers.js); chat_set only for a chat that manages a section.
const RO = { readOnlyHint: true }; // several in one message run side by side
const CTOOLS = ROLE === 'manager' ? [] : [
  { name: 'chat_list', op: 'list', annotations: RO, description: 'List other chats of Claude Hub: id, title, section, status, model, folder, idle time. By default the chats of your own section.', inputSchema: S({ section: { type: 'string', description: '"mine" (default), "all", or a section name.' }, search: { type: 'string', description: 'Part of a title; also finds task chats, subagents and forks.' }, tasks: { type: 'boolean', description: 'true = task chats and subagents too.' }, archived: { type: 'boolean', description: 'true = archived chats too.' }, computer: PC }) },
  { name: 'chat_read', op: 'read', annotations: RO, description: 'Read the latest events of any other chat (messages, tool calls, results).', inputSchema: S({ chat: CHAT, events: { type: 'number', description: 'How many recent events (default 30, max 200).' }, computer: PC }, ['chat']) },
  { name: 'chat_send', op: 'send', annotations: RO, description: 'Write to any other chat, subagent or fork. An idle one starts working at once; a running one reads it after its current step. It does not see this conversation, so write what it needs. Refused for a chat the user stopped or paused.', inputSchema: S({ chat: CHAT, text: { type: 'string', description: 'The message, complete and concrete.' }, wait: { type: 'boolean', description: 'true = wait until it has finished and return its answer.' }, computer: PC }, ['chat', 'text']) },
  { name: 'chat_archive', op: 'archive', description: 'Clear other chats from the list by moving them to the Archive, or take them out again. Use it when the user asks you to remove, clean up or archive chats; nothing is deleted. Works in any section, in a turn the user started. Look at a chat first (chat_read) if you are not sure it is finished.', inputSchema: S({ chats: { type: 'array', items: { type: 'string' }, description: 'Chat ids from chat_list, or exact titles.' }, archived: { type: 'boolean', description: 'false = take them out of the Archive.' } }, ['chats']) },
].concat(process.env.HUB_SECTION ? [
  { name: 'chat_set', op: 'set', description: 'Change a chat of the section you manage: its model, its effort, or put it in the Archive (nothing is deleted; archived false takes it out again).', inputSchema: S({ chat: CHAT, model: { type: 'string', enum: ['auto', 'haiku', 'sonnet', 'opus', 'fable'] }, effort: { type: 'string', enum: ['low', 'medium', 'high', 'xhigh', 'max'] }, archived: { type: 'boolean' } }, ['chat']) },
] : []);
const PEERS = CTOOLS.map(({ op, ...t }) => t);
function mcall(op, args) {
  return new Promise((resolve) => {
    const body = JSON.stringify({ parent: PARENT, op, args });
    const req = http.request({ host: '127.0.0.1', port: port(), path: '/manager', method: 'POST', headers: { 'Content-Type': 'application/json', 'x-hub-token': TOKEN, 'Content-Length': Buffer.byteLength(body) } }, (res) => {
      let out = ''; res.on('data', (d) => (out += d)); res.on('end', () => { try { resolve(JSON.parse(out)); } catch { resolve({ error: out || `HTTP ${res.statusCode}` }); } });
    });
    req.on('error', (e) => resolve({ error: `Claude Hub is not reachable (${e.message})` }));
    req.end(body);
  });
}

function post(p, obj) {
  return new Promise((resolve) => {
    const body = JSON.stringify(obj);
    const req = http.request({ host: '127.0.0.1', port: port(), path: p, method: 'POST', headers: { 'Content-Type': 'application/json', 'x-hub-token': TOKEN, 'Content-Length': Buffer.byteLength(body) } }, (res) => {
      let out = ''; res.on('data', (d) => (out += d)); res.on('end', () => { try { resolve(JSON.parse(out)); } catch { resolve({ error: out || `HTTP ${res.statusCode}` }); } });
    });
    req.on('error', (e) => resolve({ error: `Claude Hub is not reachable (${e.message})` }));
    req.end(body);
  });
}
// Every chat (task chats too): a picture from GPT, through the user's own ChatGPT account.
const IMAGE = {
  name: 'generate_image',
  description: 'Make a picture with GPT image generation through the user\'s own ChatGPT account (no key needed), or with Gemini through the Antigravity app (engine). Use it when the user asks for an image, illustration, concept art, icon, texture, background or an edit/restyle of an existing picture "with GPT" / "with ChatGPT", or needs a raster picture you cannot draw yourself. Takes 1-3 minutes. Pass reference_images to edit or restyle existing pictures and say what must stay the same. The result is the saved file path plus a small preview: look at the preview, and if it misses the request call again with a corrected prompt before showing it. Then give the user the full path in your reply so the picture shows in the chat. Image models misspell words and warp logos: add real lettering and logos yourself afterwards. One call makes one picture and the account has a usage limit, so do not make variations nobody asked for; if the tool says the limit is reached, tell the user when it resets instead of retrying. When the Codex app route is at its limit the Hub uses the ChatGPT website in the user\'s browser instead (a few minutes; it leaves a chat in that ChatGPT account\'s history).',
  inputSchema: { type: 'object', properties: {
    prompt: { type: 'string', description: 'What the picture shows: subject, setting, style, lighting, composition, colours. Complete and specific.' },
    reference_images: { type: 'array', items: { type: 'string' }, description: 'Optional: full paths of up to 4 PNG/JPG/WEBP files to edit, restyle or take the look from.' },
    size: { type: 'string', description: 'square (1024x1024), landscape (1536x1024), portrait (1024x1536), wide (16:9) or tall (9:16). Default: GPT chooses.' },
    save_to: { type: 'string', description: 'Optional: full path of the file or folder to save into (for example the project\'s art folder). Default: Claude Hub\'s pictures folder.' },
    name: { type: 'string', description: 'Optional short file name, without extension.' },
    engine: { type: 'string', enum: ['auto', 'gpt', 'gemini'], description: 'Optional: which AI makes it. auto (default): GPT through the Codex app, then Gemini (Antigravity), then the ChatGPT website. Use gemini when the user asks for Gemini.' },
  }, required: ['prompt'] },
};
// Scheduling tools: every chat gets these.
const STOOLS = [
  { name: 'schedule_task', op: 'add', description: 'Schedule a task to run later or repeatedly in Claude Hub (a new chat starts at the time and does the work). Use it whenever the user asks for something "at 3pm", "tomorrow", "every weekday morning", "every 2 hours" and so on. Times are the computer\'s LOCAL time.', inputSchema: { type: 'object', properties: {
    title: { type: 'string', description: 'Short name, 3-6 words.' },
    prompt: { type: 'string', description: 'Complete, self-contained instructions for the chat that will run it: goal, files/folders, what done looks like. It has no memory of the current conversation.' },
    schedule: { type: 'object', description: 'When. {"kind":"once","at":"2026-12-16T15:00"} (local date-time) | {"kind":"every","minutes":120} (at least 5) | {"kind":"daily","time":"09:00","days":["mon","tue","wed","thu","fri"]} (days optional = every day).', properties: { kind: { type: 'string', enum: ['once', 'every', 'daily'] }, at: { type: 'string' }, minutes: { type: 'number' }, time: { type: 'string' }, days: { type: 'array', items: { type: 'string' } } }, required: ['kind'] },
    target: { type: 'string', enum: ['new_chat', 'this_chat'], description: 'new_chat (default) starts a fresh chat per run; this_chat continues the current chat each time.' },
    model: { type: 'string', enum: ['auto', 'haiku', 'sonnet', 'opus', 'fable'] },
  }, required: ['prompt', 'schedule'] } },
  { name: 'list_schedules', op: 'list', description: 'List the scheduled tasks (id, title, when, next run, enabled).', inputSchema: { type: 'object', properties: {} } },
  { name: 'cancel_schedule', op: 'cancel', description: 'Remove a scheduled task by id or exact title.', inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },
];
// Background jobs: every chat of its own gets these.
const JTOOLS = [
  { name: 'job_start', op: 'start', description: 'Run long work that must not depend on this chat: a render, bake, encode, export or long script. It goes on when your turn ends, when this chat is closed or Claude Hub is reinstalled, and is started again after a crash or a restart of the PC, so make it safe to run twice (skip frames that are already done). You are sent a message when it ends: end your turn instead of waiting. Give ram (GB) and vram (GB) for heavy jobs: it then waits in the PC\'s job queue by itself.', inputSchema: { type: 'object', properties: {
    title: { type: 'string', description: 'Short name.' }, program: { type: 'string', description: 'Full path or name of the program (not a shell line).' }, args: { type: 'array', items: { type: 'string' } }, cwd: { type: 'string', description: 'Folder to run in.' }, ram: { type: 'number' }, vram: { type: 'number' },
  }, required: ['program'] } },
  { name: 'job_list', op: 'list', annotations: { readOnlyHint: true }, description: 'Background jobs and how they stand, with their output files.', inputSchema: { type: 'object', properties: {} } },
  { name: 'job_stop', op: 'stop', description: 'Stop a background job. Only one of your own, or when the user asks.', inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },
];
// For every chat: Claude Code itself never removes a folder that sits directly on a drive.
const RMDIR = { name: 'remove_folder', description: 'Remove a folder that Claude Code will not let you remove yourself, such as one directly on a drive (X:\\name), instead of rmdir or rm. An empty folder is removed at once; one with files goes to the Recycle Bin (recoverable). permanent: true deletes the files for good: only for folders you made yourself or when the user asked. Only remove folders you made, or that the user asked you to.', inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'Full path of the folder.' }, permanent: { type: 'boolean' } }, required: ['path'] } };
function jcall(op, args, route = '/job') {
  return new Promise((resolve) => {
    const body = JSON.stringify({ parent: PARENT, op, args });
    const req = http.request({ host: '127.0.0.1', port: port(), path: route, method: 'POST', headers: { 'Content-Type': 'application/json', 'x-hub-token': TOKEN, 'Content-Length': Buffer.byteLength(body) } }, (res) => {
      let out = ''; res.on('data', (d) => (out += d)); res.on('end', () => { try { resolve(JSON.parse(out)); } catch { resolve({ error: out || `HTTP ${res.statusCode}` }); } });
    });
    req.on('error', (e) => resolve({ error: `Claude Hub is not reachable (${e.message})` }));
    req.end(body);
  });
}
function scall(op, args) {
  return new Promise((resolve) => {
    const body = JSON.stringify({ parent: PARENT, op, args });
    const req = http.request({ host: '127.0.0.1', port: port(), path: '/schedule', method: 'POST', headers: { 'Content-Type': 'application/json', 'x-hub-token': TOKEN, 'Content-Length': Buffer.byteLength(body) } }, (res) => {
      let out = ''; res.on('data', (d) => (out += d)); res.on('end', () => { try { resolve(JSON.parse(out)); } catch { resolve({ error: out || `HTTP ${res.statusCode}` }); } });
    });
    req.on('error', (e) => resolve({ error: `Claude Hub is not reachable (${e.message})` }));
    req.end(body);
  });
}

const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');

// One call has one id. When the Hub restarts in the middle, the same id is sent again and joins the task that is already
// running (or starts it, if the Hub never got it), so a restart is neither a failure nor a second copy.
async function delegate(args) {
  const body = JSON.stringify({ parent: PARENT, task: args.task, title: args.title, model: args.model, call: crypto.randomUUID() });
  const once = () => new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port: port(), path: '/delegate', method: 'POST', headers: { 'Content-Type': 'application/json', 'x-hub-token': TOKEN, 'Content-Length': Buffer.byteLength(body) } }, (res) => {
      let out = ''; res.on('data', (d) => (out += d));
      res.on('error', (e) => resolve({ lost: e.message }));
      res.on('end', () => { try { resolve(JSON.parse(out)); } catch { resolve(res.complete ? { error: out || `HTTP ${res.statusCode}` } : { lost: 'the reply was cut off' }); } });
    });
    req.on('error', (e) => resolve({ lost: e.message }));
    req.end(body);
  });
  let r;
  for (let i = 0; i < 5; i++) {
    await hubUp();
    r = await once();
    if (!r.lost) return r;
    await new Promise((res) => setTimeout(res, 3000));
  }
  return { error: `Claude Hub restarted or is not reachable (${r.lost}). If the task had started it goes on in its own chat: check with agent_status before doing it yourself.` };
}

// Claude Code gives up on a tool that is silent for 30 minutes; long work says every minute that it is still going.
async function handle(m) {
  const token = m.method === 'tools/call' && m.params && m.params._meta && m.params._meta.progressToken;
  let n = 0; const beat = token !== undefined && token !== false && setInterval(() => send({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: token, progress: ++n } }), 60000);
  try { await answer(m); } finally { if (beat) clearInterval(beat); }
}
async function answer(m) {
  const { id, method, params } = m;
  if (method === 'initialize') return send({ jsonrpc: '2.0', id, result: { protocolVersion: (params && params.protocolVersion) || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'claude-hub', version: '1.0.0' } } });
  if (method === 'tools/call') await hubUp();
  if (method === 'tools/list') return send({ jsonrpc: '2.0', id, result: { tools: ROLE === 'task' ? [IMAGE, RMDIR, ...PEERS] : ROLE === 'manager' ? [TOOL, AGENT, AGENT_SEND, IMAGE, RMDIR, ...STOOLS.map(({ op, ...t }) => t), ...MTOOLS.map(({ op, ...t }) => t)] : [TOOL, AGENT, AGENT_SEND, IMAGE, RMDIR, ...STOOLS.map(({ op, ...t }) => t), ...JTOOLS.map(({ op, ...t }) => t), ...PEERS] } });
  if (method === 'tools/call' && params && params.name === 'remove_folder') {
    const r = await jcall('remove', params.arguments || {}, '/folder');
    return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(r, null, 1) }], isError: !!r.error } });
  }
  if (method === 'tools/call' && params && ROLE !== 'task' && JTOOLS.some((t) => t.name === params.name)) {
    const r = await jcall(JTOOLS.find((t) => t.name === params.name).op, params.arguments || {});
    return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(r, null, 1) }], isError: !!r.error } });
  }
  if (method === 'tools/call' && params && STOOLS.some((t) => t.name === params.name)) {
    const a = params.arguments || {}; if (params.name === 'schedule_task' && a.target === 'new_chat') a.target = 'new';
    const r = await scall(STOOLS.find((t) => t.name === params.name).op, a);
    return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(r, null, 1) }], isError: !!r.error } });
  }
  if (method === 'tools/call' && params && params.name === 'generate_image') {
    const r = await post('/image', { parent: PARENT, args: params.arguments || {} });
    if (r.error) return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: r.error }], isError: true } });
    const text = `Saved: ${(r.files || []).join('\n')}${r.pixels ? `\nSize: ${r.pixels}` : ''}\nMade by ${r.model} in ${r.seconds} s.${r.note ? `\nNote: ${r.note}` : ''}\nA preview follows. Check it against the request, then give the user the full path.`;
    return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }].concat(r.preview ? [{ type: 'image', data: r.preview, mimeType: 'image/jpeg' }] : []) } });
  }
  if (method === 'tools/call' && params && params.name === 'agent_status') {
    const r = await post('/agents', { parent: PARENT, args: params.arguments || {} });
    return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(r, null, 1) }], isError: !!r.error } });
  }
  if (method === 'tools/call' && params && params.name === 'agent_send') {
    const r = await post('/agent-send', { parent: PARENT, args: params.arguments || {} });
    return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(r, null, 1) }], isError: !!(r.error || r.ok === false) } });
  }
  if (method === 'tools/call' && params && CTOOLS.some((t) => t.name === params.name)) {
    const r = await post('/peers', { parent: PARENT, op: CTOOLS.find((t) => t.name === params.name).op, args: params.arguments || {} });
    return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(r, null, 1) }], isError: !!r.error } });
  }
  if (method === 'tools/call' && ROLE === 'manager' && params && MTOOLS.some((t) => t.name === params.name)) {
    const r = await mcall(MTOOLS.find((t) => t.name === params.name).op, params.arguments || {});
    return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(r, null, 1) }], isError: !!r.error } });
  }
  if (method === 'tools/call' && ROLE === 'task') return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: 'This tool is not available in a task chat.' }], isError: true } });
  if (method === 'tools/call') {
    if (!params || params.name !== 'delegate_task') return send({ jsonrpc: '2.0', id, error: { code: -32602, message: 'unknown tool' } });
    const r = await delegate(params.arguments || {});
    const text = r.error ? `Delegation failed: ${r.error}` : `[${r.session} — ran on ${r.account}, ${r.model}${r.ok ? '' : ', ended with errors'}]\n\n${r.result}`;
    return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }], isError: !!r.error } });
  }
  if (method === 'ping') return send({ jsonrpc: '2.0', id, result: {} });
  if (id !== undefined) send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'method not found' } });
}

let buf = '';
process.stdin.on('data', (d) => {
  buf += d.toString('utf8');
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
    if (!line) continue;
    let m; try { m = JSON.parse(line); } catch { continue; }
    handle(m);
  }
});
process.stdin.on('end', () => process.exit(0));
