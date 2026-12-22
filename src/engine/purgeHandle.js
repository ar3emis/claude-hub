'use strict';
const { spawn } = require('child_process');
const path = require('path');

// Node unlink is path-based. Keep the two exact Windows files open without
// write/delete sharing during the final job check, then dispose by handle.
const script = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;
public static class Quarantined {
  [StructLayout(LayoutKind.Sequential)]
  struct Info {
    public uint attr, createdLo, createdHi, accessLo, accessHi, writeLo, writeHi;
    public uint volume, sizeHi, sizeLo, links, indexHi, indexLo;
  }
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern SafeFileHandle CreateFile(string path, uint access, uint share, IntPtr sa, uint disposition, uint flags, IntPtr template);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool GetFileInformationByHandle(SafeFileHandle h, out Info i);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern uint GetFinalPathNameByHandle(SafeFileHandle h, StringBuilder path, uint length, uint flags);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool SetFileInformationByHandle(SafeFileHandle h, int kind, ref int info, uint size);
  static ulong Pair(uint hi, uint lo) { return ((ulong)hi << 32) | lo; }
  static long Ns(uint hi, uint lo) { return ((long)Pair(hi,lo)-116444736000000000L)*100L; }
  public static void Check(SafeFileHandle h, string p, string stamp) {
    Info i;
    StringBuilder b = new StringBuilder(32768);
    uint len = GetFinalPathNameByHandle(h,b,32768,0);
    if (len==0 || len>=32768 || !String.Equals(b.ToString(),@"\\?\"+p,StringComparison.OrdinalIgnoreCase)
        || !GetFileInformationByHandle(h,out i) || (i.attr & 0x410)!=0 || i.links!=1)
      throw new Exception("Path or link changed");
    string id = i.volume+"/"+Pair(i.indexHi,i.indexLo)+"/"+Ns(i.createdHi,i.createdLo)+"/"+Ns(i.writeHi,i.writeLo)+"/"+Pair(i.sizeHi,i.sizeLo);
    if (id!=stamp) throw new Exception("File changed");
  }
  public static SafeFileHandle Lock(string p,string stamp) {
    SafeFileHandle h=CreateFile(p,0x10080,1,IntPtr.Zero,3,0x200000,IntPtr.Zero);
    if (h.IsInvalid) throw new Win32Exception();
    try { Check(h,p,stamp); return h; } catch { h.Dispose(); throw; }
  }
  public static void Remove(SafeFileHandle h) {
    int delete=1;
    if (!SetFileInformationByHandle(h,4,ref delete,4)) throw new Win32Exception();
  }
}
"@
try {
  $r = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::ReadLine())) | ConvertFrom-Json
  $j = [Quarantined]::Lock($r.journal,$r.journalStamp)
  $f = [Quarantined]::Lock($r.payload,$r.stamp)
  [Console]::WriteLine('READY')
  if ([Console]::ReadLine() -ceq 'COMMIT') {
    [Quarantined]::Check($j,$r.journal,$r.journalStamp)
    [Quarantined]::Check($f,$r.payload,$r.stamp)
    [Quarantined]::Remove($f)
    $f.Dispose()
    try { [Quarantined]::Remove($j) } catch { [Console]::WriteLine('JOURNAL') }
    [Console]::WriteLine('DONE')
  }
} catch { [Console]::WriteLine('ERROR '+$_.Exception.Message) }
finally { if ($f) { $f.Dispose() }; if ($j) { $j.Dispose() } }
`;

module.exports = function purgeHandle(vault, row, validate) {
  if (process.platform !== 'win32' || !/^[a-z]:\\/i.test(vault) || path.basename(vault) !== 'media-quarantine' ||
      !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(row.key)) throw Error('Invalid local quarantine');
  const request = { journal:path.join(vault,row.key+'.json'), payload:path.join(vault,row.key+'.held'),
    stamp:row.stamp, journalStamp:row.journalStamp };
  return new Promise((resolve,reject) => {
    const exe = path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
    const child = spawn(exe,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],
      { windowsHide:true, stdio:['pipe','pipe','ignore'] });
    let failure, committed = false, done = false, leftover = false;
    const timer = setTimeout(() => { if (!committed) child.stdin.end(); },30000);
    child.once('error',e => { failure = e; });
    child.stdin.on('error',e => { failure = e; });
    require('readline').createInterface({input:child.stdout}).on('line',async line => {
      if (line === 'READY' && !committed) {
        try {
          await validate();
          if (child.stdin.writableEnded || child.stdin.destroyed) throw Error('Confirmation expired');
          committed = true;
          child.stdin.end('COMMIT\n');
        } catch (e) { failure = e; child.stdin.end(); }
      } else if (line === 'DONE') done = true;
      else if (line === 'JOURNAL') leftover = true;
      else if (line.startsWith('ERROR ')) failure = Error(line.slice(6));
    });
    child.once('close',() => {
      clearTimeout(timer);
      if (done && committed) resolve(leftover);
      else reject(failure || Error('Purge could not be verified. Refresh quarantine.'));
    });
    child.stdin.write(Buffer.from(JSON.stringify(request)).toString('base64')+'\n');
  });
};
