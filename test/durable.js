'use strict';
// Saved files survive damage: a file of zeros (what a power cut leaves) comes back from the newest readable copy.
const os = require('os'), path = require('path'), fs = require('fs'), assert = require('assert');
process.env.CLAUDEHUB_BACKUP_MS = '1';
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-durable-')), F = path.join(D, 'state.json');
const durable = require('../src/engine/durable');
const zero = (f) => fs.writeFileSync(f, Buffer.alloc(64));
const wait = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);

assert.strictEqual(durable.read(F), null, 'never saved');
durable.write(F, '{"n":1}'); wait(); durable.write(F, '{"n":2}');
assert.strictEqual(durable.read(F).n, 2);
zero(F);
assert.strictEqual(durable.read(F).n, 2, 'zeros: newest copy');
assert.strictEqual(durable.read(F).n, 2, 'and written back');
assert.ok(fs.readdirSync(D).some((n) => n.startsWith('state.json.damaged-')), 'the damaged file is kept');
zero(F); zero(path.join(D, 'backups', durable.copies(F)[0]));
assert.strictEqual(durable.read(F).n, 1, 'a damaged copy is skipped');
fs.unlinkSync(F);
assert.strictEqual(durable.read(F).n, 1, 'gone: from a copy');
for (let i = 0; i < 40; i++) { wait(); durable.write(F, `{"n":${i}}`); }
assert.ok(durable.copies(F).length <= 25, 'old copies are removed');

process.env.CLAUDEHUB_DATA = D; zero(F);
assert.ok(require('../src/engine/store').state.v, 'the store starts from a copy');
fs.rmSync(D, { recursive: true, force: true });
console.log('DURABLE OK');
