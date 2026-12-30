'use strict';
// Computers > Copy link: the page may copy, the link carries the whole key, and the button is wired through to the app.
const os = require('os'), path = require('path'), fs = require('fs'), assert = require('assert');
process.env.CLAUDEHUB_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-copylink-'));
os.networkInterfaces = () => ({ Tailscale: [{ family: 'IPv4', internal: false, address: '100.64.0.7' }] });
const perms = require('../src/engine/perms'), store = require('../src/engine/store'), remote = require('../src/engine/remote');
for (const f of [perms.own, perms.far]) { assert.ok(f('clipboard-sanitized-write'), 'copy buttons work'); assert.ok(!f('clipboard-read'), 'reading the clipboard stays off'); assert.ok(!f('geolocation')); }
assert.ok(perms.own('media', { mediaTypes: ['audio'] }) && !perms.own('media', { mediaTypes: ['video'] }));
store.state.settings.remoteOn = false; assert.strictEqual(remote.info().link, null, 'off: no link');
store.state.settings.remoteOn = true; delete store.state.settings.remoteKey;
const link = remote.info().link; assert.match(link, /^http:\/\/100\.64\.0\.7:\d+\/#k=[0-9a-f]{64}$/); assert.strictEqual(remote.info().link, link, 'the same key each time');
const src = (f) => fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8'), main = src('main.js');
assert.strictEqual(require('../src/api-map').remoteCopy.inv, 'remote:copy'); assert.ok(main.includes("H('remote:copy'")); assert.ok(/hostOnly: new Set\([^)]*'remote:copy'/.test(main), 'not from another computer');
const m = /const m = (\/\^\(https.*?\/i)\.exec/.exec(main); assert.ok(eval(m[1]).test(link), 'the other computer accepts it');
console.log('COPYLINK OK'); process.exit(0);
