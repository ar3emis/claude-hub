'use strict';
// The window can always be minimised and brought back from full screen, with keys, the menu or the page's buttons.
const assert = require('assert'), wc = require('../src/engine/winctl');
const win = () => ({ full: false, max: false, min: 0, isDestroyed: () => false, isFullScreen() { return this.full; }, isMaximized() { return this.max; },
  setFullScreen(v) { this.full = v; }, maximize() { this.max = true; }, unmaximize() { this.max = false; }, minimize() { this.min++; } });
const w = win(), down = (key, more) => Object.assign({ type: 'keyDown', key }, more);
assert.strictEqual(wc.key(w, down('F11')), true); assert.strictEqual(w.full, true, 'F11 goes to full screen');
assert.strictEqual(wc.key(w, down('Escape')), false, 'Esc still reaches the page'); assert.strictEqual(w.full, false, 'and leaves full screen');
wc.key(w, down('Escape')); wc.key(w, { type: 'keyUp', key: 'F11' }); wc.key(w, down('F11', { control: true })); assert.strictEqual(w.full, false);
w.full = true; assert.deepStrictEqual(wc.act(w, 'window'), { full: false, max: false });
w.full = true; wc.act(w, 'min'); assert.strictEqual(w.min, 1, 'minimise works in full screen');
assert.deepStrictEqual(wc.act(w, 'max'), { full: false, max: false }, 'from full screen, the size button first gives the window back');
assert.deepStrictEqual(wc.act(w, 'max'), { full: false, max: true }); assert.deepStrictEqual(wc.act(w, 'max'), { full: false, max: false });
assert.deepStrictEqual(wc.act(null, 'min'), { full: false, max: false });
let z = null, q = 0; const m = wc.menu(w, { zoom: (d) => { z = d; }, reload() {}, quit() { q++; } }), item = (l) => m.find((x) => x.label === l);
item('Full screen').click(); assert.strictEqual(w.full, true); assert.strictEqual(wc.menu(w, {}).find((x) => x.label === 'Full screen').checked, true);
item('Minimize').click(); assert.strictEqual(w.min, 2); item('Zoom in').click(); assert.strictEqual(z, 0.05); item('Quit Claude Hub').click(); assert.strictEqual(q, 1);
// The page has the buttons and the bridge has the calls.
const fs = require('fs'), path = require('path'), src = (f) => fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');
for (const id of ['btnApp', 'winBtns', 'btnWinMin', 'btnWinBack']) assert.ok(src('renderer/index.html').includes(`id="${id}"`), id);
const api = require('../src/api-map'); assert.deepStrictEqual([api.winDo, api.onWin], [{ inv: 'win:do' }, { on: 'win:state' }]);
assert.ok(/hostOnly: new Set\(\[[^\]]*'win:do'/.test(src('main.js')), 'another computer cannot move this window');
console.log('WINCTL OK'); process.exit(0);
