'use strict';
// Every script of the app parses. A window script with a syntax error leaves the window empty, and no other test loads it
// (2026-12-24: a comment swallowed a closing brace and it was published).
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert');
const bad = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'vendor') walk(f); }
    else if (f.endsWith('.js')) { try { new vm.Script('(async function () {' + fs.readFileSync(f, 'utf8').replace(/^#!.*/, '') + '\n})', { filename: f }); } catch (x) { bad.push(path.relative(path.join(__dirname, '..'), f) + ': ' + x.message); } }
  }
})(path.join(__dirname, '..', 'src'));
assert.deepStrictEqual(bad, []);
console.log('SYNTAX OK');
