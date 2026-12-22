'use strict';
// One effort choice per chat, fitted to whatever AI answers: each has its own levels (Claude low-max, Gemini low-xhigh,
// GPT what its model lists, Cursor none). A level the AI does not have becomes the nearest lower one it has.
const ORDER = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'];
const CLAUDE = ['low', 'medium', 'high', 'xhigh', 'max'];
function fit(want, levels) {
  if (!levels || !levels.length) return '';
  if (!ORDER.includes(want)) want = 'medium';
  if (levels.includes(want)) return want;
  const known = levels.filter((l) => ORDER.includes(l)).sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));
  return known.filter((l) => ORDER.indexOf(l) <= ORDER.indexOf(want)).pop() || known[0] || '';
}
module.exports = { ORDER, CLAUDE, fit };
