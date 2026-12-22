'use strict';
// Offline: after a restart a chat that holds the Unreal slot with its own editor open continues at once; a real leftover job is
// waited for. A stand-in replaces the Claude CLI.
const os = require('os'), path = require('path'), fs = require('fs'), assert = require('assert');
process.env.CLAUDEHUB_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-rec-'));
const life = require('../src/engine/lifecycle');
assert.deepStrictEqual(life.resumeBlockers([{ name: 'UnrealEditor.exe', pid: 1 }, { name: 'ShaderCompileWorker.exe', pid: 2 }]), []);
assert.strictEqual(life.resumeBlockers([{ name: 'UnrealEditor-Cmd.exe', pid: 3 }, { name: 'ffmpeg.exe', pid: 4 }]).length, 2);
assert.strictEqual(life.resumeBlockers(null), null);
const store = require('../src/engine/store'), runner = require('../src/engine/runner');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  let live = { editor: [{ name: 'UnrealEditor.exe', pid: 11 }], job: [{ name: 'ffmpeg.exe', pid: 12 }] };
  life.workers = (pt, sid) => live[(store.session(sid) || {}).title];
  runner.listClaudeProcs = async () => [];
  runner.slotOf = (s) => (s.title === 'editor' ? { state: 'holding', pid: 11, owner: 'hub-x', project: 'P' } : null);
  const sent = []; runner.send = async (sid, p, o) => { sent.push([store.session(sid).title, p, o]); return { ok: true }; };
  for (const title of ['editor', 'job']) { const s = runner.createSession({ title }); Object.assign(s, { started: true, cliSessionId: title, interrupted: true, currentPrompt: 'work' }); }
  runner.resumeInterrupted(); await wait(6000);
  assert.deepStrictEqual(sent.map((x) => x[0]), ['editor'], 'the editor holder continued, the one with a real job waits');
  assert.ok(/still hold the Unreal slot/.test(sent[0][1]) && sent[0][2].recovery);
  console.log('RECOVER OK'); process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
