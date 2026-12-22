'use strict';
// Offline: a rate-limited usage check must not turn into "no free reset left"; the known grant is redeemed.
const os = require('os'), path = require('path'), fs = require('fs'), assert = require('assert');
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-reset-')); process.env.CLAUDEHUB_DATA = D;
fs.writeFileSync(path.join(D, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 't', expiresAt: Date.now() + 3600e3 } }));
let usage = () => [429, {}], posted = [];
global.fetch = async (url, o) => {
  const [status, body] = /oauth\/usage/.test(url) ? usage() : /oauth\/profile/.test(url) ? [200, { organization: { uuid: 'org' } }] : (posted.push(JSON.parse(o.body)), [200, { result: 'reset' }]);
  return { ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body), headers: { get: () => null } };
};
const { redeemReset } = require('../src/engine/usage');
(async () => {
  const a = { label: 'a', configDir: D, usage: { resets: { grants: [{ id: 'g1', left: 1, endsAt: Date.now() + 1e7 }] } } };
  assert.deepStrictEqual(await redeemReset(a), { ok: true }); assert.strictEqual(posted[0].grant_id, 'g1');
  usage = () => [200, { cedar_ember: { grants: [{ id: 'g1', resets_left: 0, usable_now: false }] } }];
  assert.ok(/no free reset/.test((await redeemReset(a)).error)); assert.strictEqual(posted.length, 1, 'a used reset is not sent');
  console.log('RESET OK'); process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
