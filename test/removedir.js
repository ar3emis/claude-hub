'use strict';
// A folder a chat may not remove itself: empty goes, files go to the bin, system and in-use folders are refused.
const os = require('os'), path = require('path'), fs = require('fs'), assert = require('assert');
const R = require('../src/engine/removedir');
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-rm-')), at = (...p) => path.join(D, ...p);
fs.mkdirSync(at('empty')); fs.mkdirSync(at('full')); fs.writeFileSync(at('full', 'a'), 'a'); fs.mkdirSync(at('used', 'in'), { recursive: true });
fs.mkdirSync(at('mine')); fs.writeFileSync(at('mine', 'x'), 'x'); fs.symlinkSync(at('mine'), at('link'), 'junction');
const binned = [], o = { keep: [at('used', 'in')], trash: async (p) => { binned.push(p); } };
(async () => {
  const root = path.parse(D).root;
  for (const bad of [root, path.join(root, 'Windows'), path.join(root, 'Program Files', 'x'), path.join(root, 'Users'), os.homedir(), 'relative', at('used'), at('used', 'in')]) assert.ok((await R.remove({ path: bad }, o)).error, bad);
  assert.strictEqual(R.refused(path.join(root, 'stray'), [os.homedir()]), '', 'a folder directly on a drive may go');
  assert.ok((await R.remove({ path: at('empty') }, o)).ok && !fs.existsSync(at('empty')));
  assert.ok((await R.remove({ path: at('full') }, o)).ok && binned.length === 1 && fs.existsSync(at('full', 'a')), 'files go to the bin');
  assert.ok((await R.remove({ path: at('link') }, o)).ok && fs.existsSync(at('mine', 'x')), 'a link is not followed');
  assert.ok((await R.remove({ path: at('full'), permanent: true }, o)).ok && !fs.existsSync(at('full')));
  fs.rmSync(D, { recursive: true, force: true }); console.log('removedir ok'); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
