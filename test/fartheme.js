'use strict';
// Another computer's page takes this computer's theme; this app's own page and other sites are left alone.
const assert = require('assert'), vm = require('vm'), fs = require('fs'), path = require('path');
const { paint } = require('../src/engine/fartheme');
const frame = (url) => { const f = { url, page: { stored: {}, document: { documentElement: { dataset: { theme: 'sky' } } } } }; f.page.localStorage = { setItem: (k, v) => { f.page.stored[k] = v; } }; f.executeJavaScript = async (s) => vm.runInNewContext(s, f.page); return f; };
const own = frame('file:///app/index.html'), far = frame('http://100.64.0.7:47120/?embed=1&chat=x'), web = frame('http://100.64.0.7.example.com/'), gone = { get url() { throw new Error('disposed'); } };
const theme = (f) => f.page.document.documentElement.dataset.theme;
assert.strictEqual(paint([own, far, web, gone, null], ['http://100.64.0.7:47120/'], 'mint'), 1);
assert.deepStrictEqual([theme(own), theme(far), theme(web)], ['sky', 'mint', 'sky']); assert.strictEqual(far.page.stored.theme, 'mint', 'right from the first paint next time');
assert.strictEqual(paint([far], ['http://100.64.0.7:47120/'], "x');alert('"), 0); assert.strictEqual(paint([far], ['http://100.64.0.7:47120/'], undefined), 0); assert.strictEqual(theme(far), 'mint');
const src = (f) => fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8'), ids = [.../const THEMES = \[([\s\S]*?)\n\];/.exec(src('renderer/ui2.js'))[1].matchAll(/^\s*\['([^']+)'/gm)].map((m) => m[1]);
assert.ok(ids.length > 2 && ids.every(require('../src/engine/fartheme').ok), 'every theme can be passed on: ' + ids);
console.log('FARTHEME OK');
