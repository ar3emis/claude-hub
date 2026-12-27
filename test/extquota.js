'use strict';
// The limits of the other AIs, read from what their apps answer.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.CLAUDEHUB_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'hubq-'));
const x = require('../src/engine/extaccounts');

const g = x.agyUsage('Gemini Models\tWeekly Limit Remaining\t98%\t2030-01-02T10:00:00Z\nGemini Models\tFive Hour Limit Remaining\t40%\t2030-01-01T10:00:00Z\nOther Models\tWeekly Limit Remaining\t5%\t2030-01-02T10:00:00Z\n');
assert.equal(g.week.pct, 2); assert.equal(g.five.pct, 60); assert.equal(g.five.resetsAt, Date.parse('2030-01-01T10:00:00Z'));
assert.equal(x.agyUsage('not signed in'), null);
const c = x.codexUsage({ rateLimits: { planType: 'plus', primary: { usedPercent: 10, windowDurationMins: 10080, resetsAt: 1900000000 }, secondary: { usedPercent: 33, windowDurationMins: 300, resetsAt: 1900000100 } } });
assert.equal(c.week.pct, 10); assert.equal(c.week.resetsAt, 1900000000000); assert.equal(c.five.pct, 33);
assert.equal(x.codexUsage({ rateLimits: { primary: null, secondary: null } }), null);
fs.rmSync(process.env.CLAUDEHUB_DATA, { recursive: true, force: true });
console.log('extquota ok');
