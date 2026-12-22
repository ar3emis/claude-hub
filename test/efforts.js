'use strict';
// Offline: the chat's effort becomes a level the answering AI really has, and reaches its command line.
const os = require('os'), path = require('path'), fs = require('fs'), assert = require('assert');
process.env.CLAUDEHUB_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-eff-'));
process.env.CODEX_HOME = path.join(process.env.CLAUDEHUB_DATA, 'codex'); fs.mkdirSync(process.env.CODEX_HOME);
const lv = (...x) => x.map((effort) => ({ effort, description: 'about ' + effort }));
fs.writeFileSync(path.join(process.env.CODEX_HOME, 'models_cache.json'), JSON.stringify({ models: [{ slug: 'gpt-b', priority: 2, supported_reasoning_levels: lv('low', 'medium') }, { slug: 'gpt-a', priority: 1, supported_reasoning_levels: lv('low', 'medium', 'high', 'xhigh', 'max', 'ultra') }] }));
const { fit, CLAUDE } = require('../src/engine/efforts'), pr = require('../src/engine/providers'), { P, effortFor } = pr._test;
assert.equal(fit('ultra', CLAUDE), 'max'); assert.equal(fit(undefined, CLAUDE), 'medium'); assert.equal(fit('low', ['medium', 'high']), 'medium'); assert.equal(fit('high', []), '');
const by = (id) => pr.status().providers.find((p) => p.id === id);
assert.deepEqual(by('codex').efforts.map((e) => e.id), ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']); assert.equal(by('codex').efforts[0].desc, 'about low');
assert.deepEqual(by('cursor').efforts, []); assert.equal(effortFor('cursor', 'high'), ''); assert.equal(effortFor('gemini', 'max'), 'xhigh'); assert.equal(effortFor('codex', 'ultra'), 'ultra');
pr.set({ models: { codex: 'gpt-b', gemini: 'gemini-helium-high' } });
assert.equal(effortFor('codex', 'ultra'), 'medium'); assert.equal(by('gemini').model, 'gemini-helium', 'an older saved choice keeps its family');
assert(P.codex.args({ cwd: '.', effort: 'high' }).includes('model_reasoning_effort="high"'));
assert.equal(P.gemini.modelFor('gemini-helium-high', 'low'), 'gemini-helium-low'); assert(P.gemini.args({ effort: 'low' }).includes('--effort'));
console.log('EFFORTS OK'); process.exit(0);
