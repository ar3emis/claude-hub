'use strict';
// The Unreal queue and graphics card scripts travel with the app (unreal-tools/), so a new computer has them. A computer
// that has its own ue-guard.ps1 keeps it: only copies the Hub put there itself (marked) are brought up to date.
const fs = require('fs'), path = require('path'), os = require('os');
const FROM = path.join(__dirname, '..', '..', 'unreal-tools');
function install(to = path.join(os.homedir(), '.claude', 'tools'), from = FROM) {
  const mark = path.join(to, 'workboard', 'from-hub.txt');
  if (fs.existsSync(path.join(to, 'ue-guard.ps1')) && !fs.existsSync(mark)) return [];
  const done = [];
  for (const rel of ['.', 'workboard']) {
    for (const f of fs.readdirSync(path.join(from, rel)).filter((x) => x.endsWith('.ps1'))) {
      const src = fs.readFileSync(path.join(from, rel, f)), dst = path.join(to, rel, f);
      let cur = null; try { cur = fs.readFileSync(dst); } catch {}
      if (cur && cur.equals(src)) continue;
      fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.writeFileSync(dst, src); done.push(f);
    }
  }
  if (!fs.existsSync(mark)) { fs.mkdirSync(path.dirname(mark), { recursive: true }); fs.writeFileSync(mark, 'These scripts come from Claude Hub and are updated with it. Delete this file to keep your own changes.\n'); }
  return done;
}
module.exports = { install };
