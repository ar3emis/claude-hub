'use strict';
// The voice companion's listener: sentence ends, whose voice, and that sound without a break never makes it deaf again.
const { spawnSync } = require('child_process'), path = require('path');
const py = process.env.HUB_PYTHON || require('../src/engine/voice').findPython('sherpa_onnx');
if (!py) { console.log('EAR SKIPPED (no Python with sherpa-onnx here)'); process.exit(0); }
for (const t of ['companion_ear_test.py', 'companionlang.py']) {
  const r = spawnSync(py, [path.join(__dirname, t)], { encoding: 'utf8', windowsHide: true, timeout: 60000 });
  process.stdout.write(r.stdout || ''); if (r.status !== 0) { console.error('FAIL', r.stderr); process.exit(1); }
}
process.exit(0);
