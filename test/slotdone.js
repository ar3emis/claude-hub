'use strict';
// A queued chat is only taken off the list as "finished with Unreal" when it got Unreal after it queued.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'hubd-'));
process.env.CLAUDEHUB_DATA = D; process.env.CLAUDEHUB_SLOTDIR = D;
const { grantedSince } = require('../src/engine/slots');

const log = '2030-01-01 09:00:00  granted: hub-a headless c:\\p (asked)\r\n2030-01-01 09:30:00  joined: hub-b gui c:\\p (same project)\r\n2030-01-01 10:00:00  queued: hub-a headless c:\\p (wait)\r\n';
assert.equal(grantedSince('hub-a', '2030-01-01T09:45:00', log), false, 'an earlier grant does not finish a new entry');
assert.equal(grantedSince('hub-a', '2030-01-01T08:00:00', log), true);
assert.equal(grantedSince('hub-b', '2030-01-01T09:00:00', log), true);
assert.equal(grantedSince('hub', '2030-01-01T08:00:00', log), false, 'the whole owner name');
assert.equal(grantedSince('hub-a', '2030-01-01T08:00:00', ''), false);
fs.rmSync(D, { recursive: true, force: true });
console.log('slotdone ok');
process.exit(0);
