'use strict';
// What is on screen and typed but not sent, kept in a file the moment it changes. The window's own storage writes to disk
// late, so a restart lost what had just been typed or dictated (2026-12-25). An update also asks here whether the person
// is in the middle of writing, and waits.
const fs = require('fs'), path = require('path');
const file = (dir) => path.join(dir, 'ui-state.json');
function save(dir, data) {
  try { fs.writeFileSync(file(dir) + '.tmp', JSON.stringify(data)); fs.renameSync(file(dir) + '.tmp', file(dir)); return true; } catch { return false; }
}
function load(dir) { try { return JSON.parse(fs.readFileSync(file(dir), 'utf8')); } catch { return null; } }
const IDLE_TYPING = 3 * 60e3, JUST_NOW = 20e3, BEAT = 20e3;
// Dictating (and the window still reports it), text in the box touched in the last 3 minutes, or anything typed or sent
// in the last 20 seconds. Older unsent text does not hold an update back: it is there again afterwards.
function busy(ui, now = Date.now()) {
  if (!ui) return false;
  if (ui.mic && now - (ui.beat || 0) < BEAT) return true;
  const since = now - (ui.editedAt || 0);
  return since < JUST_NOW || (!!ui.typing && since < IDLE_TYPING);
}
module.exports = { save, load, busy, file };
