'use strict';
// The model box: the list of the other AIs' models is rebuilt after every pick, and the pick has to survive it
// (2026-12-27: choosing a GPT model put the box back on "Auto model"). Runs the page's own function on a small stand-in for the box.
const fs = require('fs'), path = require('path'), assert = require('assert');
const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'app.js'), 'utf8');
const fn = (/^function extModelOptions\(\) \{[\s\S]*?^\}/m.exec(src) || [])[0]; assert.ok(fn, 'extModelOptions not found');

function box(ids) { // like a real <select>: the chosen option removed = the first one; a value that is not listed = ''
  const sel = { options: [], at: 0, get value() { return this.at < 0 ? '' : this.options[this.at].value; }, set value(v) { this.at = this.options.findIndex((o) => o.value === v); } };
  const opt = (value) => ({ value, dataset: {},
    after(o) { const now = sel.options[sel.at]; sel.options.splice(sel.options.indexOf(this) + 1, 0, o); sel.at = now ? sel.options.indexOf(now) : -1; },
    remove() { const now = sel.options[sel.at]; sel.options = sel.options.filter((o) => o !== this); sel.at = now ? Math.max(0, sel.options.indexOf(now)) : -1; } });
  sel.options = ids.map(opt);
  const group = { querySelectorAll: () => sel.options.filter((o) => o.dataset.sub), querySelector: (q) => sel.options.find((o) => q === `option[value="${o.value}"]`) };
  sel.querySelector = () => group;
  return { sel, document: { createElement: () => opt('') } };
}
const GPT = { id: 'codex', accounts: 1, models: [{ id: '', name: 'newest' }, { id: 'gpt-a', name: 'A' }, { id: 'gpt-b', name: 'B' }] };
const { sel, document } = box(['auto', 'opus', 'ext:gemini', 'ext:codex']);
let synced = 0;
const rebuild = (EXTP, cur, chat) => new Function('$', 'sess', 'document', 'EXTP', 'cur', 'syncControls', fn + '\nextModelOptions();')(() => sel, (id) => (id === cur ? chat : undefined), document, EXTP, cur, () => { synced++; });
const list = () => sel.options.map((o) => o.value).join(' ');

rebuild([GPT], null); assert.equal(list(), 'auto opus ext:gemini ext:codex ext:codex:gpt-a ext:codex:gpt-b'); assert.equal(sel.value, 'auto');
sel.value = 'ext:codex:gpt-b'; rebuild([GPT], null); assert.equal(sel.value, 'ext:codex:gpt-b', 'new chat: the pick stays');
rebuild([GPT], 'c1', { modelMode: 'opus' }); assert.equal(sel.value, 'ext:codex:gpt-b', 'open chat: the pick stays while the chat still reports the old model');
sel.value = 'opus'; rebuild([GPT], 'c1', { modelMode: 'ext:codex:gpt-b' }); assert.equal(sel.value, 'opus', 'back to Claude stays too');
assert.equal(synced, 0);
rebuild([], null); sel.value = 'ext:codex:gpt-a'; assert.equal(sel.value, ''); // a chat opened before the list was there
rebuild([GPT], 'c1', { modelMode: 'ext:codex:gpt-a' }); assert.equal(sel.value, 'ext:codex:gpt-a', 'the chat\'s model appears with the list'); assert.equal(synced, 1);
rebuild([{ ...GPT, models: GPT.models.slice(0, 1) }], null); assert.equal(sel.value, 'ext:codex', 'a model that is gone: that AI\'s default');
console.log('modelbox ok');
