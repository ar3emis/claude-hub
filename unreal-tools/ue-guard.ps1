# The only way a chat should start Unreal on this PC.
#   ue-guard.ps1 editor   <project.uproject> [editor args...] [-Owner name] [-Wait minutes] [-Need minutes]   opens or reuses the editor, keeps the slot
#   ue-guard.ps1 headless <project.uproject> [commandlet args...] [-Owner name] [-Wait minutes]  runs UnrealEditor-Cmd, keeps the slot
#   ue-guard.ps1 stop     <project.uproject> [-Owner name]   closes what it started and gives the slot to the next chat
#   ue-guard.ps1 status
#   ue-guard.ps1 parallel <project.uproject> <runs.txt> [-Owner name]   headless runs side by side, one per graphics card;
#       one argument line per run. Only runs that do not save the same assets: separate shots, frame ranges, checks.
#   ue-guard.ps1 lean     <project.uproject> [off A,B | on A,B | reset]   what runs of it switch off to save memory
#   -Need: the Unreal time this job still needs. Up to 20 min goes ahead of long jobs, and the turn is cut to about it.
#   UE_RUN_KIND=<name> (environment): the kind of this headless run (import, film ...). Its memory is then judged by earlier
#       runs of that kind only; without it the kind is read from the command.
# Exit 3 = BLOCKED: another chat has Unreal; your place in the queue is kept.
. (Join-Path $PSScriptRoot 'workboard\slot-lib.ps1')
. (Join-Path $PSScriptRoot 'workboard\lean-lib.ps1')
$jobLib = Join-Path $PSScriptRoot 'job-lib.ps1'; if (Test-Path $jobLib) { . $jobLib }
$action = "$($args[0])".ToLower()
$owner = $env:WORKBOARD_OWNER; $wait = 0; $need = 0; $project = ''; $extra = @()
for ($i = 1; $i -lt $args.Count; $i++) {
  $a = "$($args[$i])"
  if ($a -eq '-Owner') { $owner = "$($args[++$i])" }
  elseif ($a -eq '-Wait') { $wait = [int]$args[++$i] }
  elseif ($a -eq '-Need') { $need = [int]$args[++$i] }
  elseif (-not $project -and $a -like '*.uproject') { $project = [IO.Path]::GetFullPath($a) }
  else { $extra += $a }
}
if (-not $owner) { $owner = "shell-$PID" }

if ($action -eq 'status') { Get-Content $SlotFile -Raw -ErrorAction SilentlyContinue; "Free RAM: $(Get-FreeGb) GB"; Get-Gpus | ForEach-Object { "GPU $($_.id): $($_.name), $($_.free) of $($_.total) GB free, $($_.temp) C" }; exit 0 }
if ($action -eq 'lean' -and $project) {
  $verb = "$($extra | Select-Object -First 1)".ToLower()
  $names = @(($extra | Select-Object -Skip 1) -join ',' -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ -match '^\w+$' })
  $l = Read-Lean $project
  if ($verb -eq 'off') { $l.off = @(@($l.off) + $names | Select-Object -Unique); $l.keep = @($l.keep | Where-Object { $names -notcontains $_ }); Save-Lean $l }
  elseif ($verb -eq 'on') { $l.keep = @(@($l.keep) + $names | Select-Object -Unique); $l.off = @($l.off | Where-Object { $names -notcontains $_ }); Save-Lean $l }
  elseif ($verb -eq 'reset') { $l.off = @(); $l.keep = @(); Save-Lean $l }
  Show-Lean $project; exit 0
}
if ($action -notin 'editor', 'headless', 'stop', 'parallel' -or -not $project) { 'usage: ue-guard.ps1 editor|headless|parallel|stop <project.uproject> [args] [-Owner name] [-Wait minutes]'; exit 2 }

if ($action -eq 'stop') {
  Invoke-Slot { param($s)
    $s.queue = @($s.queue | Where-Object { $_.owner -ne $owner })
    $s.lent = @($s.lent | Where-Object { $_.owner -ne $owner })
    $mine = Get-Holders $s | Where-Object { $_.owner -eq $owner } | Select-Object -First 1
    if (-not $mine) { return 'You do not hold the slot; taken out of the queue.' }
    $n = Stop-HolderUnreal $mine; Remove-Holder $s $owner; Write-SlotLog "STOP $owner"
    "Stopped $n Unreal process(es). The slot is free."
  }
  exit 0
}

if (-not (Test-Path $project)) { "No such project: $project"; exit 2 }
$deadline = (Get-Date).AddMinutes($wait)
while ($true) {
  $why = Invoke-Slot { param($s)
    $now = Get-Now
    $h = Get-Holders $s | Where-Object { $_.owner -eq $owner } | Select-Object -First 1
    if ($h) {
      $had = [int]((Get-AgeMin $h.since) + $h.used); $turn = if ($h.turnMin) { [int]$h.turnMin } else { $SlotTurnMin }
      $pri = Get-Priority; $first = $pri -and (@($pri.items | ForEach-Object { $_.owner }) -contains $owner)
      $open = @(Get-UeProcs | Where-Object { (Get-Norm $_.project) -eq (Get-Norm $h.project) })
      $next = Get-NextOwner $s
      if ($had -lt $turn -or @($open | Where-Object { $_.gui }).Count -or -not $next -or $next.owner -eq $owner) { $h.project = $project; $h.lastUse = $now; return '' }
      if ($first) { $s.yield = @(@($s.yield) + $owner | Select-Object -Unique) } # priority goes first again after one other
      # Runs still going are finished, but no further one starts: otherwise runs that overlap keep the turn for ever.
      if ($open.Count) { return "your turn of $turn min is over and other projects wait; no new run starts until the ones still running have ended" }
      # The turn is over and others wait: to the end of the queue, unfinished work goes on at the next turn.
      $s.queue = @($s.queue) + @(@{ owner = $owner; project = $project; mode = $action; since = $now; lastPoll = $now }); Remove-Holder $s $owner
      Write-SlotLog "TURN OVER $owner after $had min"
      return "your turn of $turn min is over (you had it $had min) and other projects wait; you get Unreal again to finish"
    }
    $q = $s.queue | Where-Object { $_.owner -eq $owner } | Select-Object -First 1
    if ($q) { $q.lastPoll = $now; $q.project = $project }
    else { $s.queue = @($s.queue) + @(@{ owner = $owner; project = $project; mode = $action; since = $now; lastPoll = $now }) }
    if ($need) { $s.queue | Where-Object { $_.owner -eq $owner } | ForEach-Object { if ($_ -is [hashtable]) { $_.need = $need } else { $_ | Add-Member -NotePropertyName need -NotePropertyValue $need -Force } } }
    if ($s.userHold) { return 'you hold Unreal yourself' }
    $lane = $null
    if ($s.holder) {
      $lane = Get-Lane $s $project
      if (-not $lane) { return "held by $($s.holder.owner) for $([IO.Path]::GetFileNameWithoutExtension($s.holder.project))" }
    }
    $next = Get-NextOwner $s
    if (-not $next -or $next.owner -ne $owner) { return 'other chats are ahead of you' }
    if (-not (Test-Room $s)) { $d = Read-Json (Join-Path $SlotState 'dead-procs.json')
      $note = if ($d.count) { ". $($d.count) ended Unreal process(es) still hold $($d.gb) GB that only a restart of the PC frees: tell the user" }
      return "only $(Get-FreeGb) GB of RAM is free ($SlotRam GB, or $SlotRamLow after $SlotPatienceMin min)$note" }
    Set-Holder $s $owner $project $action $lane
    ''
  }
  if (-not $why) { break }
  if ((Get-Date) -ge $deadline) { "BLOCKED (Unreal slot): $why. Your place is kept under owner '$owner'."; exit 3 }
  Start-Sleep -Seconds 15
}

$ver = (Get-Content $project -Raw | ConvertFrom-Json).EngineAssociation
# Where engines are: the launcher's usual folder, what Windows has on record (also engines built from source, by their
# id), and an "Epic Games" folder on any other drive (an engine installed on a second or external drive).
# UE_ENGINE_ROOTS (folders that hold UE_<version>, separated by ;) adds more.
function Get-Engines {
  $found = [ordered]@{}
  $add = { param($name, $dir) if ($name -and $dir -and -not $found.Contains("$name") -and (Test-Path (Join-Path $dir 'Engine\Binaries\Win64\UnrealEditor-Cmd.exe'))) { $found["$name"] = Join-Path $dir 'Engine\Binaries\Win64' } }
  $roots = @("$env:UE_ENGINE_ROOTS" -split ';' | Where-Object { $_ }) + @("$env:ProgramFiles\Epic Games")
  foreach ($d in [IO.DriveInfo]::GetDrives()) { if ($d.IsReady -and $d.DriveType -in 'Fixed', 'Removable') { $roots += "$($d.Name)Epic Games", "$($d.Name)Program Files\Epic Games" } }
  foreach ($r in $roots | Select-Object -Unique) { foreach ($e in @(Get-ChildItem $r -Directory -Filter 'UE_*' -ErrorAction SilentlyContinue)) { & $add ($e.Name -replace '^UE_', '') $e.FullName } }
  foreach ($k in @(Get-ChildItem 'HKLM:\SOFTWARE\EpicGames\Unreal Engine' -ErrorAction SilentlyContinue)) { & $add $k.PSChildName (Get-ItemProperty $k.PSPath -ErrorAction SilentlyContinue).InstalledDirectory }
  $b = Get-ItemProperty 'HKCU:\Software\Epic Games\Unreal Engine\Builds' -ErrorAction SilentlyContinue
  if ($b) { foreach ($p in $b.PSObject.Properties) { if ($p.Name -notlike 'PS*') { & $add $p.Name ("$($p.Value)" -replace '/', '\') } } }
  $found
}
$engines = Get-Engines; $bin = $engines["$ver"]
if (-not $bin) { "Engine for this project not found ($ver). Installed: $(@($engines.GetEnumerator() | ForEach-Object { "$($_.Key) ($($_.Value -replace '\\Engine\\Binaries\\Win64$', ''))" }) -join ', ')"; Invoke-Slot { param($s) Remove-Holder $s $owner }; exit 2 }
# Quote the value of an argument that holds spaces: -ExecCmds="py script.py"
$line = @("`"$project`"") + @($extra | ForEach-Object { if ($_ -match '\s' -and $_ -match '^(-[^=]+=)(.*)$') { "$($Matches[1])`"$($Matches[2])`"" } elseif ($_ -match '\s') { "`"$_`"" } else { $_ } })

$runsFile = ''; if ($action -eq 'parallel') { $runsFile = "$($extra | Select-Object -First 1)"; $extra = @(); $line = @("`"$project`"") }
$lean = @(Get-LeanArgs $project $extra); $kind = Get-RunKind $extra
$line += $lean
# With more than one card, this project stays on the card it was given.
$gpus = @(Get-Gpus)
$mine = Invoke-Slot { param($s) Get-Holders $s | Where-Object { $_.owner -eq $owner } | Select-Object -First 1 }
if ($gpus.Count -gt 1 -and $action -ne 'parallel' -and "$extra" -notmatch '(?i)graphicsadapter=') {
  $card = $gpus | Where-Object { $_.id -eq $mine.gpu } | Select-Object -First 1
  if ($card -and $null -ne (Get-AdapterIndex $card $gpus)) { $line += "-graphicsadapter=$(Get-AdapterIndex $card $gpus)" }
}

function Add-Started($id) { Invoke-Slot { param($s) foreach ($h in (Get-Holders $s)) { if ($h.owner -eq $owner) { $h.pid = $id; $h.started = @($h.started) + @($id); $h.lastUse = Get-Now } } } | Out-Null }
# Waiting for memory is not leaving Unreal unused: the slot is not lent meanwhile (it was, after 3 minutes).
function Set-Waiting { Invoke-Slot { param($s) foreach ($h in (Get-Holders $s)) { if ($h.owner -eq $owner) { $h.lastUse = Get-Now } } } | Out-Null }
function Set-Used { Invoke-Slot { param($s) foreach ($h in (Get-Holders $s)) { if ($h.owner -eq $owner) { $h.lastUse = Get-Now; $h.pid = 0 } } } | Out-Null }

if ($action -eq 'parallel') {
  if (-not (Test-Path $runsFile)) { "No such file: $runsFile (one line of Unreal arguments per run)"; exit 2 }
  $runs = @(Get-Content $runsFile | Where-Object { $_.Trim() })
  # Cards nobody else's Unreal is on.
  $others = Invoke-Slot { param($s) Get-Holders $s | Where-Object { $_.owner -ne $owner } | ForEach-Object { $_.gpu } }
  $cards = @($gpus | Where-Object { @($others) -notcontains $_.id -and ($gpus.Count -eq 1 -or $null -ne (Get-AdapterIndex $_ $gpus)) })
  if (-not $cards.Count) { $cards = @($null) }
  $busy = @{}; $next = 0; $failed = 0
  while ($next -lt $runs.Count -or $busy.Count) {
    for ($c = 0; $c -lt $cards.Count -and $next -lt $runs.Count; $c++) {
      if ($busy.ContainsKey($c) -or ($busy.Count -and -not $env:SLOT_DRYRUN -and (Get-FreeGb) -lt 12)) { continue }
      $adapter = ''; if ($gpus.Count -gt 1 -and $cards[$c]) { $adapter = "-graphicsadapter=$(Get-AdapterIndex $cards[$c] $gpus)" }
      $log = Join-Path (Split-Path $project) "Saved\Logs\parallel-$($next + 1).log"
      $cmd = "$($line -join ' ') $($runs[$next]) $adapter -abslog=`"$log`""
      if ($env:SLOT_DRYRUN) { "RUN $($next + 1) (dry run) $($runs[$next]) $adapter"; $next++; continue }
      $p = Start-Process "$bin\UnrealEditor-Cmd.exe" -ArgumentList $cmd -PassThru -WindowStyle Hidden
      $null = $p.Handle; Add-Started $p.Id
      $busy[$c] = @{ p = $p; n = $next + 1; log = $log }; $next++
    }
    Start-Sleep -Seconds 2
    foreach ($c in @($busy.Keys)) { $b = $busy[$c]; if ($b.p.HasExited) { "RUN $($b.n): exit $($b.p.ExitCode), log $($b.log)"; if ($b.p.ExitCode -ne 0) { $failed++ }; $busy.Remove($c) } }
  }
  Set-Used
  "$($runs.Count) run(s) done, $failed failed. ue-guard.ps1 stop when your Unreal work is done."
  exit ([int]($failed -gt 0))
}

# Said with every grant: a slow run is then not taken for a fault of the project.
function Get-DeadNote {
  $d = Read-Json (Join-Path $SlotState 'dead-procs.json')
  if ($d.count) { " $($d.count) ended Unreal process(es) (pid $(@($d.pids) -join ', ')) still hold $($d.gb) GB of memory, and graphics memory too, until the PC restarts: rendering may be very slow. Tell the user; do not restart the PC yourself." }
}
if (Get-DeadNote) { "NOTE:$(Get-DeadNote)" }
if ($action -eq 'editor') {
  $open = Get-UeProcs | Where-Object { $_.gui -and (Get-Norm $_.project) -eq (Get-Norm $project) } | Select-Object -First 1
  if ($open) { "REUSE: the editor is already open (pid $($open.pid)). You hold the slot."; exit 0 }
  if ($env:SLOT_DRYRUN) { "STARTED GUI editor (dry run) $($line | Select-Object -Skip 1)"; exit 0 }
  # Unreal starts only when the RAM floor stays free with it (job-lib.ps1); it gives its room back when it ends.
  $ram = ''
  if (Get-Command Wait-JobRoom -ErrorAction SilentlyContinue) {
    $ram = "$PID-ue-$(Get-Random)"
    if (-not (Wait-JobRoom $ram 12 0 "Unreal editor $(Split-Path $project -Leaf)" 5 0 { Set-Waiting })) { "BLOCKED (memory): $($script:JobWhy).$(Get-DeadNote) Call again in a few minutes and do other work meanwhile."; exit 3 }
  }
  $p = Start-Process "$bin\UnrealEditor.exe" -ArgumentList $line -PassThru
  if ($ram) { Move-JobEntry $ram $p.Id }
  Add-Started $p.Id
  "STARTED GUI editor (pid $($p.Id)). Run ue-guard.ps1 stop when your Unreal work is done."
  exit 0
}
if ($env:SLOT_DRYRUN) { "EXIT 0 (dry run) $($line | Select-Object -Skip 1)"; exit 0 }
# Unreal starts only when the RAM floor stays free with it (job-lib.ps1); it gives its room back when it ends.
$ram = ''
if (Get-Command Wait-JobRoom -ErrorAction SilentlyContinue) {
  $ram = "$PID-ue-$(Get-Random)"
  # As much as runs of this kind have really used: RAM, and all they reserve (Windows backs that with the page file).
  $need1 = Get-RunNeed $project $kind; $size = $need1.ram; $all = $need1.all
  if (-not (Wait-JobRoom $ram $size 0 "Unreal headless $(Split-Path $project -Leaf)" 5 $all { Set-Waiting })) { "BLOCKED (memory): $($script:JobWhy).$(Get-DeadNote) Sized as a run of the kind '$kind'$(if ($need1.guess) { ', a guess from other runs of the project as none of this kind is on record' }) (set UE_RUN_KIND to name it yourself: each kind is sized from its own runs). Call again in a few minutes and do other work meanwhile."; exit 3 }
}
$p = Start-Process "$bin\UnrealEditor-Cmd.exe" -ArgumentList $line -PassThru -NoNewWindow
if ($ram) { Move-JobEntry $ram $p.Id }
$null = $p.Handle
Add-Started $p.Id
$peak = 0; $commit = 0
while (-not $p.WaitForExit(2000)) { try { $p.Refresh(); $peak = [math]::Max($peak, [int]($p.PeakWorkingSet64 / 1MB)); $commit = [math]::Max($commit, [int]($p.PeakPagedMemorySize64 / 1MB)) } catch {} }
$p.WaitForExit()
try { Add-LeanRun $project $peak $p.ExitCode ([bool]$lean.Count) $commit $kind } catch { "LEAN: not recorded: $($_.Exception.Message)" }
if ($peak) { 'Peak memory {0:n1} GB. ue-guard.ps1 lean <project> shows what else can be switched off.' -f ($peak / 1024) }
Set-Used
try { Update-Adapters $project } catch {}
"EXIT $($p.ExitCode). Run your next Unreal step now, or ue-guard.ps1 stop when your Unreal work is done. After $SlotIdleMin min without Unreal the slot goes to waiting projects; call ue-guard.ps1 again and you are first in line."
exit $p.ExitCode
