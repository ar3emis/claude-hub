'use strict';
// Process tracker: knows every process a Hub task started, including ones whose parent has already exited
// (a guard-launched Unreal, a background ffmpeg, an MCP server's child), so Stop can end all of it at once.
//
// One hidden PowerShell helper (C# via Add-Type) answers two commands on stdin:
//   snap            -> [[pid, ppid, creationTimeMs(since 1601), exeName, hasVisibleWindow], ...]   (CreateToolhelp32Snapshot: ~10 ms)
//   kill pid:start  -> killed | gone | reused | denied          (creation time checked, so a reused pid is never hit)
// Each tracked key ("hub:<sid>", "wb:<task>") has a root pid; every snapshot adds the root's descendants to the key's
// known set. A known process whose parent died stays known, and a new process whose (dead) parent was known is
// adopted too, so orphans are not lost. Keys survive a Hub restart (proctrack.json).
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { EventEmitter } = require('events');

const CS = `
using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class HubPT {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct PE32 { public uint dwSize; public uint cntUsage; public uint pid; public IntPtr heap; public uint mod; public uint threads; public uint ppid; public int pri; public uint flags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string exe; }
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateToolhelp32Snapshot(uint f, uint p);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32FirstW(IntPtr h, ref PE32 e);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32NextW(IntPtr h, ref PE32 e);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint a, bool i, uint pid);
  [DllImport("kernel32.dll")] static extern bool GetProcessTimes(IntPtr h, out long c, out long e, out long k, out long u);
  [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr h, uint code);
  [DllImport("ntdll.dll")] static extern int NtSuspendProcess(IntPtr h);
  [DllImport("ntdll.dll")] static extern int NtResumeProcess(IntPtr h);
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
  static long Start(uint pid) { IntPtr h = OpenProcess(0x1000, false, pid); if (h == IntPtr.Zero) return 0; long c, e, k, u; bool ok = GetProcessTimes(h, out c, out e, out k, out u); CloseHandle(h); return ok ? c / 10000 : 0; }
  public static string Snap() {
    var win = new HashSet<uint>();
    EnumProc cb = (h, l) => { if (IsWindowVisible(h) && GetWindow(h, 4) == IntPtr.Zero) { uint p; GetWindowThreadProcessId(h, out p); win.Add(p); } return true; };
    EnumWindows(cb, IntPtr.Zero);
    var sb = new StringBuilder("["); IntPtr s = CreateToolhelp32Snapshot(2, 0); var e = new PE32(); e.dwSize = (uint)Marshal.SizeOf(typeof(PE32)); bool first = true;
    if (Process32FirstW(s, ref e)) do {
      if (e.pid == 0) continue;
      if (!first) sb.Append(','); first = false;
      sb.Append('[').Append(e.pid).Append(',').Append(e.ppid).Append(',').Append(Start(e.pid)).Append(",\\"").Append((e.exe ?? "").Replace("\\\\", "/").Replace("\\"", "")).Append("\\",").Append(win.Contains(e.pid) ? 1 : 0).Append(']');
    } while (Process32NextW(s, ref e));
    CloseHandle(s); GC.KeepAlive(cb); sb.Append(']'); return sb.ToString();
  }
  public static string Kill(uint pid, long start) {
    IntPtr h = OpenProcess(0x1001, false, pid); if (h == IntPtr.Zero) return "gone";
    long c, e, k, u; GetProcessTimes(h, out c, out e, out k, out u);
    if (start != 0 && c / 10000 != start) { CloseHandle(h); return "reused"; }
    bool ok = TerminateProcess(h, 1); CloseHandle(h); return ok ? "killed" : "denied";
  }
  public static string Suspend(uint pid, long start, bool on) {
    IntPtr h = OpenProcess(0x1800, false, pid); if (h == IntPtr.Zero) return "gone";
    long c, e, k, u; GetProcessTimes(h, out c, out e, out k, out u);
    if (start != 0 && c / 10000 != start) { CloseHandle(h); return "reused"; }
    int r = on ? NtSuspendProcess(h) : NtResumeProcess(h); CloseHandle(h); return r == 0 ? (on ? "suspended" : "resumed") : "denied";
  }
}`;
const PS = `$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @'
${CS}
'@
[Console]::Out.WriteLine('READY'); [Console]::Out.Flush()
while ($true) {
  $l = [Console]::In.ReadLine(); if ($l -eq $null) { break }
  try {
    if ($l -eq 'snap') { $o = [HubPT]::Snap() }
    elseif ($l.StartsWith('suspend ') -or $l.StartsWith('resume ')) { $on = $l.StartsWith('suspend '); $o = (($l.Substring($l.IndexOf(' ') + 1) -split ',') | Where-Object { $_ } | ForEach-Object { $a = $_ -split ':'; $a[0] + ':' + [HubPT]::Suspend([uint32]$a[0], [int64]$a[1], $on) }) -join ',' }
    elseif ($l.StartsWith('kill ')) { $o = (($l.Substring(5) -split ',') | Where-Object { $_ } | ForEach-Object { $a = $_ -split ':'; $a[0] + ':' + [HubPT]::Kill([uint32]$a[0], [int64]$a[1]) }) -join ',' }
    else { $o = 'ERR unknown' }
  } catch { $o = 'ERR ' + ($_.Exception.Message -replace '\\s+', ' ') }
  [Console]::Out.WriteLine($o); [Console]::Out.Flush()
}`;

class Tracker extends EventEmitter {
  constructor() {
    super();
    this.keys = new Map();      // key -> {meta, root:{pid,start}, known: Map("pid:start" -> {pid,start,name,win,seen,dead})}
    this.procs = new Map();     // last snapshot: pid -> {pid,ppid,start,name,win}
    this.snapAt = 0;
    this.helper = null; this.waiters = []; this.buf = ''; this.ready = null;
    this.file = null; this.timer = null; this.ticking = false;
  }
  init(dir) {
    this.file = path.join(dir, 'proctrack.json');
    try {
      const j = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      for (const [k, v] of Object.entries(j.keys || {})) this.keys.set(k, { meta: v.meta || {}, root: v.root || null, known: new Map((v.known || []).map((x) => [x.pid + ':' + x.start, x])) });
    } catch {}
    this.schedule();
  }
  // ---- helper process --------------------------------------------------------------------------------------------
  start() {
    if (this.ready) return this.ready;
    this.ready = new Promise((resolve, reject) => {
      const enc = Buffer.from(PS, 'utf16le').toString('base64');
      const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', enc], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      this.helper = p;
      let ok = false;
      const fail = (e) => { if (!ok) reject(e); this.helper = null; this.ready = null; for (const w of this.waiters.splice(0)) w.reject(e); };
      p.on('error', fail);
      p.on('exit', () => fail(new Error('process helper exited')));
      p.stderr.on('data', () => {});
      p.stdout.on('data', (d) => {
        this.buf += d.toString('utf8');
        let i;
        while ((i = this.buf.indexOf('\n')) >= 0) {
          const line = this.buf.slice(0, i).replace(/\r$/, ''); this.buf = this.buf.slice(i + 1);
          if (!ok) { if (line === 'READY') { ok = true; resolve(); } continue; }
          const w = this.waiters.shift(); if (w) w.resolve(line);
        }
      });
      setTimeout(() => { if (!ok) { try { p.kill(); } catch {} fail(new Error('process helper did not start')); } }, 60000);
    });
    return this.ready;
  }
  async cmd(line) {
    await this.start();
    return new Promise((resolve, reject) => {
      // A late answer still belongs to this waiter: it stays in line (marked done) so the replies never shift.
      const w = { done: false, resolve: (x) => { clearTimeout(t); if (!w.done) { w.done = true; resolve(x); } }, reject: (e) => { clearTimeout(t); if (!w.done) { w.done = true; reject(e); } } };
      const t = setTimeout(() => w.reject(new Error('process helper timed out')), 20000);
      this.waiters.push(w);
      this.helper.stdin.write(line + '\n');
    });
  }
  stopHelper() { if (this.helper) { try { this.helper.stdin.end(); this.helper.kill(); } catch {} } }

  // ---- snapshots -------------------------------------------------------------------------------------------------
  async snap() {
    const out = await this.cmd('snap');
    if (!out.startsWith('[')) throw new Error(out);
    const m = new Map();
    for (const [pid, ppid, start, name, win] of JSON.parse(out)) m.set(pid, { pid, ppid, start, name, win: !!win });
    this.procs = m; this.snapAt = Date.now();
    this.update();
    return m;
  }
  alive(x) { const p = this.procs.get(x.pid); return !!(p && (!x.start || !p.start || p.start === x.start)); }
  update() {
    const now = Date.now();
    const kids = new Map(); for (const p of this.procs.values()) { if (!kids.has(p.ppid)) kids.set(p.ppid, []); kids.get(p.ppid).push(p); }
    let changed = false;
    for (const [key, k] of this.keys) {
      if (k.root) { // the root itself is the first known process (also when it was already running when tracked)
        const p = this.procs.get(k.root.pid);
        if (p && (!k.root.start || p.start === k.root.start)) {
          if (!k.root.start) { k.root.start = p.start; changed = true; }
          const id = p.pid + ':' + p.start;
          if (!k.known.has(id)) { k.known.set(id, { pid: p.pid, start: p.start, name: p.name, win: p.win, seen: now }); changed = true; }
        }
      }
      const queue = [];
      for (const x of k.known.values()) {
        const live = this.alive(x);
        if (live) { x.seen = now; x.dead = 0; const p = this.procs.get(x.pid); x.win = p.win; queue.push(x); }
        else if (!x.dead) { x.dead = now; changed = true; }
        // An exited process's children are still its children (orphans), unless its pid now belongs to someone else.
        if (!live && !this.procs.has(x.pid)) queue.push(x);
      }
      while (queue.length) {
        const par = queue.shift();
        for (const c of kids.get(par.pid) || []) {
          if (!c.start || (par.start && c.start < par.start)) continue; // older than its "parent": a reused pid, not a child
          const id = c.pid + ':' + c.start;
          if (k.known.has(id)) continue;
          const x = { pid: c.pid, start: c.start, name: c.name, win: c.win, seen: now, ppid: par.pid };
          k.known.set(id, x); queue.push(x); changed = true;
        }
      }
      for (const [id, x] of k.known) if (x.dead && now - x.dead > 15 * 60e3) k.known.delete(id); // long gone: nothing left to adopt
      const any = [...k.known.values()].some((x) => !x.dead);
      if (!any && (!k.root || this.snapAt - (k.meta.at || 0) > 30e3)) { this.keys.delete(key); changed = true; }
    }
    if (changed) { this.save(); this.emit('change'); }
  }
  save() {
    if (!this.file) return;
    const o = { keys: {} };
    for (const [k, v] of this.keys) o.keys[k] = { meta: v.meta, root: v.root, known: [...v.known.values()].filter((x) => !x.dead || Date.now() - x.dead < 15 * 60e3) };
    try { fs.writeFileSync(this.file + '.tmp', JSON.stringify(o)); fs.renameSync(this.file + '.tmp', this.file); } catch {}
  }
  schedule() {
    if (this.timer) return;
    const tick = async () => {
      if (this.ticking) return; this.ticking = true;
      try { if (this.keys.size || Date.now() - this.snapAt > 20e3) await this.snap(); } catch {} finally { this.ticking = false; }
    };
    this.timer = setInterval(tick, 2000);
    setTimeout(tick, 500);
  }

  // Look again soon (a tool call just started): catches launchers that exit within a second, whose children
  // would otherwise be orphans nobody can trace back to their chat.
  poke() {
    if (!this.keys.size || this.poked) return; this.poked = true;
    const at = (ms) => setTimeout(() => { this.snap().catch(() => {}); }, ms);
    at(250); at(700); setTimeout(() => { this.poked = false; this.snap().catch(() => {}); }, 1300);
  }
  // ---- API -------------------------------------------------------------------------------------------------------
  track(key, pid, meta = {}) {
    const k = this.keys.get(key) || { meta: {}, known: new Map() };
    k.meta = Object.assign({}, k.meta, meta, { at: Date.now() });
    k.root = { pid, start: 0 };
    const p = this.procs.get(pid);
    if (p) { k.root.start = p.start; }
    this.keys.set(key, k);
    this.save();
    this.snap().catch(() => {});
  }
  has(key) { const k = this.keys.get(key); return !!(k && [...k.known.values()].some((x) => !x.dead)); }
  // Live processes of a key (or of every key), newest snapshot.
  live(key) {
    const k = this.keys.get(key); if (!k) return [];
    return [...k.known.values()].filter((x) => !x.dead && this.alive(x)).map((x) => ({ pid: x.pid, start: x.start, name: x.name, win: !!x.win, root: !!(k.root && k.root.pid === x.pid) }));
  }
  list() { return [...this.keys.entries()].map(([key, k]) => ({ key, meta: k.meta, procs: this.live(key) })).filter((x) => x.procs.length); }
  // Children of any pid right now (for things the Hub did not start but the user asks to stop).
  async treeOf(pid) {
    await this.snap();
    const root = this.procs.get(pid); if (!root) return [];
    const out = [root]; const q = [root];
    while (q.length) { const par = q.shift(); for (const c of this.procs.values()) if (c.ppid === par.pid && c.start && c.start >= par.start && !out.includes(c)) { out.push(c); q.push(c); } }
    return out;
  }
  async killList(list) {
    if (!list.length) return [];
    const r = await this.cmd('kill ' + list.map((x) => `${x.pid}:${x.start || 0}`).join(','));
    return r.split(',').map((s) => { const [pid, st] = s.split(':'); return { pid: +pid, result: st, name: (list.find((x) => x.pid === +pid) || {}).name }; });
  }
  async suspendList(list, on) {
    if (!list.length) return [];
    const r = await this.cmd((on ? 'suspend ' : 'resume ') + list.map((x) => `${x.pid}:${x.start || 0}`).join(','));
    return r.split(',').map((s) => { const [pid, st] = s.split(':'); return { pid: +pid, result: st }; });
  }
  // End everything a key started. keep(x) -> true leaves a process running (a shared Unreal, a windowed app the
  // user may be using). Repeats until nothing new appears (a dying parent can still start a child).
  async stop(key, keep = () => false) {
    const killed = [], kept = [];
    for (let pass = 0; pass < 4; pass++) {
      try { await this.snap(); } catch { break; }
      const k = this.keys.get(key); if (!k) break;
      const live = [...k.known.values()].filter((x) => !x.dead && this.alive(x));
      const todo = [];
      // Console hosts are never killed: one closes by itself once its programs are gone, and killing it would also end
      // a program that is kept open but shares that console.
      for (const x of live) { if (keep(x)) { if (!kept.some((y) => y.pid === x.pid)) kept.push({ pid: x.pid, name: x.name }); } else if (!CON.test(x.name)) todo.push(x); }
      if (!todo.length) break;
      todo.sort((a, b) => (b.root ? 1 : 0) - (a.root ? 1 : 0)); // the root first, so it cannot start anything new
      const rootFirst = k.root ? [...todo.filter((x) => x.pid === k.root.pid), ...todo.filter((x) => x.pid !== k.root.pid)] : todo;
      for (const r of await this.killList(rootFirst)) if (r.result === 'killed') killed.push({ pid: r.pid, name: r.name });
      await new Promise((res) => setTimeout(res, 300));
    }
    try { await this.snap(); } catch {}
    const k = this.keys.get(key);
    if (k && ![...k.known.values()].some((x) => !x.dead && this.alive(x) && !CON.test(x.name) && !kept.some((y) => y.pid === x.pid))) { this.keys.delete(key); this.save(); } // what was left open is the user's now
    this.emit('change');
    return { killed, kept };
  }
}

const CON = /^(conhost|openconsole)\.exe$/i;
module.exports = new Tracker();
