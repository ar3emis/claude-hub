'use strict';
// Free RAM and graphics memory, watched all the time. The sidebar always shows both, and the Hub warns when less than
// the floor of RAM is free (10 GB unless set) or the graphics card is over 93% full: a PC that runs into either starts
// swapping and every chat, render and editor on it slows to a crawl.
const os = require('os'), { execFile } = require('child_process');
const gb = (b) => Math.round((b / 2 ** 30) * 10) / 10;

function gpu() {
  return new Promise((resolve) => {
    try {
      execFile('nvidia-smi', ['--query-gpu=memory.used,memory.total', '--format=csv,noheader,nounits'], { windowsHide: true, timeout: 8000 }, (e, so) => {
        if (e) return resolve(null);
        let used = 0, total = 0;
        for (const l of String(so).split(/\r?\n/)) { const m = l.match(/^\s*(\d+)\s*,\s*(\d+)/); if (m) { used += +m[1]; total += +m[2]; } }
        resolve(total ? { usedGb: Math.round(used / 102.4) / 10, totalGb: Math.round(total / 102.4) / 10, pct: Math.round((used / total) * 100) } : null);
      });
    } catch { resolve(null); }
  });
}

// One reading against the limits. A warning comes when a limit is first crossed, again every `again` minutes while it
// stays crossed, and only once more after it has clearly recovered (2 GB above the floor, 5 points under the limit).
function judge(st, m, o, now) {
  const floor = +o.ramFloorGb > 0 ? +o.ramFloorGb : 10, cap = +o.vramWarnPct > 0 ? +o.vramWarnPct : 93, again = (o.againMin || 10) * 60e3;
  const notes = [];
  const lowRam = m.freeGb < floor, highV = m.vram ? m.vram.pct > cap : false;
  if (lowRam) { if (!st.ram || now - st.ramAt >= again) { st.ram = true; st.ramAt = now; notes.push({ title: `Low memory: ${m.freeGb} GB of RAM free`, body: `Less than ${floor} GB is free. Chats that start by themselves and heavy jobs wait until there is room; close what you do not need.`, kind: 'warn' }); } }
  else if (m.freeGb >= floor + 2) st.ram = false;
  if (highV) { if (!st.vram || now - st.vramAt >= again) { st.vram = true; st.vramAt = now; notes.push({ title: `Graphics memory ${m.vram.pct}% full`, body: `${m.vram.usedGb} of ${m.vram.totalGb} GB is in use (limit ${cap}%). Renders and Unreal slow down or fail when it fills up.`, kind: 'warn' }); } }
  else if (m.vram && m.vram.pct <= cap - 5) st.vram = false;
  return Object.assign({}, m, { floorGb: floor, vramCapPct: cap, lowRam, highVram: highV, notes });
}

let last = null; const state = {};
async function read() { return { freeGb: gb(os.freemem()), totalGb: gb(os.totalmem()), vram: await gpu(), at: Date.now() }; }
function start(settings, push, notify, everyMs = 20e3) {
  let busy = false;
  const tick = async () => {
    if (busy) return; busy = true;
    try { const r = judge(state, await read(), settings() || {}, Date.now()); last = r; for (const n of r.notes) notify(n); push(r); } catch {} finally { busy = false; }
  };
  setTimeout(tick, 3000); return setInterval(tick, everyMs);
}
module.exports = { start, judge, read, gpu, last: () => last };
