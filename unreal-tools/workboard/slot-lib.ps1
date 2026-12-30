# One Unreal slot for the whole PC: who holds it and who waits. Used by ue-guard.ps1 (chats),
# slot-admin.ps1 (Claude Hub) and slot-watchdog.ps1. Rebuilt 2026-12-23 from what Claude Hub expects.
$ErrorActionPreference = 'Stop'
$SlotState = Join-Path $PSScriptRoot 'state'
$SlotFile = Join-Path $SlotState 'unreal-slot.json'
$SlotLog = Join-Path $SlotState 'unreal-slot.log'
if (-not (Test-Path $SlotState)) { New-Item -ItemType Directory -Force $SlotState | Out-Null }

# A turn is this long when other projects wait. It ends only between Unreal runs: nothing is closed or cut off for it.
$SlotTurnMin = 60
# Held only while used: with nothing of its project running for this long while others wait, the slot is lent to them
# (2026-12-25). The lender comes back first in line and goes on with what is left of its turn.
$SlotIdleMin = 3
# While others wait, one headless run may take this long at most; past it, it is taken to be stuck (renders, cooks and
# builds are left alone).
$SlotRunMaxMin = 90
# A background run that uses no processor for this long is stale and closed: sooner when nobody waits for its result.
# Fair shares (2026-12-29: one project marked Priority had 1666 of 2300 held minutes, taking Unreal back after every
# other turn). Minutes each project held it are counted over the last hours; who had less goes first.
$SlotShareHours = 6
# RAM a project is normally started with; after the slot has stood free for a while, less is enough (Windows pages the
# rest), as long as it can still promise that much more memory. A free slot and a full queue help nobody.
$SlotRam = 8
$SlotRamLow = 4
$SlotCommitLow = 8
$SlotPatienceMin = 5
# Priority jumps the queue only while its project has had less than this; a short job (-Need) while under twice this.
$SlotShareMin = 60
$SlotQuickMin = 20
$SlotStaleQuietMin = 30
$SlotOrphanQuietMin = 10
# With a second graphics card a second project may run beside the first, when this much RAM is free for it.
$SlotLaneRam = 20
. (Join-Path $PSScriptRoot 'gpu-lib.ps1')
# The one holder, and on a PC with more cards the further ones ('more').
function Get-Holders($s) { @(@($s.holder) + @($s.more) | Where-Object { $_ }) }
function Remove-Holder($s, $owner) {
  foreach ($h in @(Get-Holders $s | Where-Object { $_.owner -eq $owner })) {
    $s.usage = @(@($s.usage) | Where-Object { $_ -and (Get-AgeMin $_.at) -lt $SlotShareHours * 60 }) +
      @(@{ project = $h.project; min = [int][math]::Min((Get-AgeMin $h.since), 180); at = (Get-Now) })
  }
  if ($s.holder -and $s.holder.owner -eq $owner) { $s.holder = $null }
  $s.more = @($s.more | Where-Object { $_ -and $_.owner -ne $owner })
}
# The card a further project could run on now, or $null: a free card Unreal can be pointed at, RAM, another project.
function Get-Lane($s, $project) {
  $held = @(Get-Holders $s); if (-not $held.Count) { return $null }
  $gpus = @(Get-Gpus); if ($gpus.Count -le $held.Count) { return $null }
  if (@($held | Where-Object { (Get-Norm $_.project) -eq (Get-Norm $project) -or -not $_.gpu }).Count) { return $null }
  if (-not $env:SLOT_DRYRUN -and (Get-FreeGb) -lt $SlotLaneRam) { return $null }
  $used = @($held | ForEach-Object { $_.gpu }); $jobs = @(Get-GpuJobs)
  $free = @($gpus | Where-Object { $used -notcontains $_.id -and $null -ne (Get-AdapterIndex $_ $gpus) })
  Select-Gpu 6 $free $jobs @()
}
function Get-Unique($list) { $seen = @{}; @($list | Where-Object { $_ } | Where-Object { if ($seen[$_.owner]) { $false } else { $seen[$_.owner] = $true; $true } }) }
function Get-Now { (Get-Date).ToUniversalTime().ToString('o') }
function Get-AgeMin($iso) { if (-not $iso) { return 9999 } ((Get-Date).ToUniversalTime() - ([datetime]::Parse($iso, $null, 'RoundtripKind')).ToUniversalTime()).TotalMinutes }
function Write-SlotLog($m) { Add-Content -Path $SlotLog -Value "$(Get-Now) $m" -Encoding UTF8 }

function Read-Slot {
  $s = @{ holder = $null; more = @(); queue = @(); dropped = @(); lent = @(); pausedOwners = @(); yield = @(); usage = @(); manual = @(); userHold = $null; paused = $false }
  if (Test-Path $SlotFile) {
    $j = Get-Content $SlotFile -Raw -Encoding UTF8 | ConvertFrom-Json
    $s.holder = $j.holder; $s.more = @($j.more | Where-Object { $_ }); $s.userHold = $j.userHold; $s.paused = [bool]$j.paused
    $s.yield = @($j.yield | Where-Object { $_ })
    $s.usage = @($j.usage | Where-Object { $_ }); $s.manual = @($j.manual | Where-Object { $_ })
    $s.queue = @(Get-Unique $j.queue); $s.dropped = @(Get-Unique $j.dropped); $s.pausedOwners = @($j.pausedOwners | Where-Object { $_ })
    $s.lent = @(Get-Unique $j.lent | Where-Object { (Get-AgeMin $_.at) -lt 180 })
  }
  $s
}
function Save-Slot($s) {
  if (-not $s.holder -and @($s.more).Count) { $s.holder = @($s.more)[0]; $s.more = @(@($s.more) | Select-Object -Skip 1) }
  $tmp = "$SlotFile.tmp"
  [IO.File]::WriteAllText($tmp, (ConvertTo-Json $s -Depth 6), (New-Object Text.UTF8Encoding $false))
  # Another process may be reading the file at this moment: try again for up to about 5 s before giving up.
  for ($i = 1; ; $i++) { try { Move-Item -Force $tmp $SlotFile; break } catch { if ($i -ge 25) { throw }; Start-Sleep -Milliseconds 200 } }
}
# Runs a change while holding the machine-wide mutex, so two chats never take the slot together.
function Invoke-Slot([scriptblock]$Body) {
  $m = New-Object Threading.Mutex($false, "Global\ClaudeUnrealSlot$(if ($env:SLOT_DRYRUN) { 'Test' })")
  # A lock that stays busy (an overloaded disk) is tried again instead of ending the caller's wait.
  $ms = if ($env:SLOT_LOCK_MS) { [int]$env:SLOT_LOCK_MS } else { 60000 }
  try { $got = $false
    for ($i = 0; -not $got -and $i -lt 10; $i++) { try { $got = $m.WaitOne($ms) } catch [Threading.AbandonedMutexException] { $got = $true } }
    if (-not $got) { throw 'the slot is locked by another process' }
    $s = Read-Slot; $r = & $Body $s; Save-Slot $s; $r
  } finally { if ($got) { $m.ReleaseMutex() }; $m.Dispose() }
}
function Get-UeProcs {
  if ($env:SLOT_DRYRUN -and $env:SLOT_FAKE_UE) { return @(ConvertFrom-Json $env:SLOT_FAKE_UE | ForEach-Object { $_ }) }
  # A process that has ended can stay listed (a thread stuck in a driver until the PC restarts): it is not running.
  @(Get-CimInstance Win32_Process -Filter "Name LIKE 'UnrealEditor%'" | Where-Object { $g = Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue; $g -and -not $g.HasExited } | ForEach-Object {
    $p = ''; if ($_.CommandLine -match '([A-Za-z]:[^"]*?\.uproject)') { $p = $Matches[1] }
    $born = $_.CreationDate
    @{ pid = [int]$_.ProcessId; gui = ($_.Name -notmatch 'Cmd'); project = $p; mb = [int]($_.WorkingSetSize / 1MB)
       cpu = [math]::Round(($_.KernelModeTime + $_.UserModeTime) / 1e7, 1); started = $_.CreationDate.ToUniversalTime().ToString('o'); cmd = "$($_.CommandLine)"
       orphan = -not (Get-CimInstance Win32_Process -Filter "ProcessId = $($_.ParentProcessId)" | Where-Object { $_.CreationDate -le $born }) } })
}
function Get-Norm($p) { ("$p" -replace '/', '\').ToLower() }
function Get-FreeGb { [math]::Round((Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory / 1MB, 1) }
# Is there memory to start one more now?
function Test-Room($s) {
  if ($env:SLOT_DRYRUN) { if (-not $env:SLOT_FAKE_RAM) { return $true }; $free, $commit = $env:SLOT_FAKE_RAM -split ',' | ForEach-Object { [double]$_ } }
  else { $os = Get-CimInstance Win32_OperatingSystem; $free = $os.FreePhysicalMemory / 1MB; $commit = $os.FreeVirtualMemory / 1MB }
  if ($free -ge $SlotRam) { return $true }
  $last = @($s.usage | Where-Object { $_ }) | Select-Object -Last 1
  [bool](-not @(Get-Holders $s).Count -and $free -ge $SlotRamLow -and $commit -ge $SlotCommitLow -and (-not $last -or (Get-AgeMin $last.at) -ge $SlotPatienceMin))
}
function Get-Priority {
  $f = Join-Path $SlotState 'slot-priority.json'
  if (Test-Path $f) { try { return Get-Content $f -Raw | ConvertFrom-Json } catch {} }
  $null
}
function Test-Allowed($owner) {
  $p = Get-Priority
  if (-not $p -or -not $p.only -or $p.onlyUntil -lt [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()) { return $true }
  [bool](@($p.only) | Where-Object { $_.owner -eq $owner })
}
function Get-Share($s, $project) {
  $n = 0; foreach ($u in @($s.usage)) { if ($u -and (Get-Norm $u.project) -eq (Get-Norm $project) -and (Get-AgeMin $u.at) -lt $SlotShareHours * 60) { $n += [int]$u.min } }
  $n
}
# The queue in the order it is served: what the user dragged to the top; priority chats of a project that has not had
# much; short jobs; a lent turn being finished; then whose project had the least. One that has just used up its turn
# ('yield') lets another go before it. Priority means going first, never holding Unreal for good.
function Get-Ordered($s) {
  $p = Get-Priority; $pri = @(); if ($p) { $pri = @($p.items | ForEach-Object { $_.owner } | Where-Object { $_ }) }
  $back = @($s.lent | ForEach-Object { $_.owner }); $last = @($s.yield); $manual = @($s.manual); $i = 0
  $rows = @(foreach ($q in @($s.queue | Where-Object { $_ })) {
    $share = Get-Share $s $q.project; $first = $pri -contains $q.owner
    $class = if ($manual -contains $q.owner) { 0 } elseif ($first -and $share -lt $SlotShareMin) { 1 }
      elseif ($q.need -and $q.need -le $SlotQuickMin -and $share -lt 2 * $SlotShareMin) { 2 } elseif ($back -contains $q.owner) { 3 } else { 4 }
    [pscustomobject]@{ q = $q; y = [int]($last -contains $q.owner); c = $class; m = [array]::IndexOf($manual, $q.owner)
      u = $(if ($class -eq 4) { $share } else { 0 }); p = [int](-not $first); i = ($i++) }
  })
  @($rows | Sort-Object y, c, m, u, p, i | ForEach-Object { $_.q })
}
function Get-NextOwner($s) {
  $held = @($s.pausedOwners | ForEach-Object { $_.owner })
  Get-Ordered $s | Where-Object { $held -notcontains $_.owner -and (Test-Allowed $_.owner) } | Select-Object -First 1
}
function Set-Holder($s, $owner, $project, $mode, $gpu) {
  $now = Get-Now
  if (-not $gpu) { $all = @(Get-Gpus); $gpu = Select-Gpu 0 $all @(Get-GpuJobs) @(); if (-not $gpu -and $all.Count) { $gpu = $all[0] } }
  $h = @{ owner = $owner; project = $project; mode = $mode; since = $now; lastUse = $now; pid = 0; started = @(); turnMin = $SlotTurnMin; idleMin = $SlotIdleMin
                 members = @(@{ owner = $owner; mode = $mode; since = $now }); gpu = $gpu.id; gpuName = $gpu.name }
  $need = ($s.queue | Where-Object { $_.owner -eq $owner } | Select-Object -First 1).need
  if ($need) { $h.turnMin = [int][math]::Min($SlotTurnMin, [math]::Max($SlotQuickMin, 1.5 * $need)) }
  $l = $s.lent | Where-Object { $_.owner -eq $owner } | Select-Object -First 1
  if ($l) { $h.used = $l.used }
  if ($s.holder) { $s.more = @($s.more) + @($h) } else { $s.holder = $h }
  $s.lent = @($s.lent | Where-Object { $_.owner -ne $owner })
  $s.yield = @()
  $s.manual = @($s.manual | Where-Object { $_ -ne $owner })
  $s.queue = @($s.queue | Where-Object { $_.owner -ne $owner })
  $s.dropped = @($s.dropped | Where-Object { $_.owner -ne $owner })
  Write-SlotLog "GRANTED $owner $project"
}
# Unreal itself, or a build, cook or packaged run of the project (those have no UnrealEditor process).
function Test-ProjectBusy($project) {
  if (@(Get-UeProcs | Where-Object { (Get-Norm $_.project) -eq (Get-Norm $project) }).Count) { return $true }
  $dir = (Get-Norm (Split-Path $project)) + '\'
  [bool]@(Get-CimInstance Win32_Process | Where-Object {
    ((Get-Norm $_.ExecutablePath).StartsWith($dir)) -or
    ($_.Name -match '^(AutomationTool|UnrealBuildTool|dotnet|cl|link|ShaderCompileWorker)\.exe$' -and (Get-Norm $_.CommandLine).Contains($dir)) }).Count
}
# Headless runs of the holder's project that have gone on too long: ones the slot started for it, or ones whose launcher
# is gone (nobody is waiting for their result). Never an open editor, a render, a cook or a build.
function Get-StuckRuns($h) {
  @(Get-UeProcs | Where-Object { -not $_.gui -and (Get-Norm $_.project) -eq (Get-Norm $h.project) -and
    (@($h.started) -contains $_.pid -or $_.orphan) -and (Get-AgeMin $_.started) -ge $SlotRunMaxMin -and
    "$($_.cmd)" -notmatch '(?i)MoviePipeline|MovieRenderPipeline|MovieSceneCapture|-run=(Cook|DerivedDataCache|ResavePackages)|BuildCookRun' })
}
function Read-Json($f) { if (Test-Path $f) { try { return Get-Content $f -Raw -Encoding UTF8 | ConvertFrom-Json } catch {} }; $null }
function Write-Json($f, $v) { [IO.File]::WriteAllText($f, (ConvertTo-Json $v -Depth 4), (New-Object Text.UTF8Encoding $false)) }
# Processes that have ended but that Windows cannot free (a thread stuck in a driver): they keep their memory until the
# PC restarts. Unreal itself and packaged builds of a game.
function Get-DeadProcs {
  if ($env:SLOT_DRYRUN) { return @(if ($env:SLOT_FAKE_DEAD) { ConvertFrom-Json $env:SLOT_FAKE_DEAD | ForEach-Object { $_ } }) }
  @(Get-CimInstance Win32_Process -Filter "Name LIKE 'UnrealEditor%' OR Name LIKE '%-Win64-%'" | ForEach-Object {
    $g = Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue
    if ($g -and $g.HasExited) { @{ pid = [int]$_.ProcessId; started = $_.CreationDate.ToUniversalTime().ToString('o'); gb = [math]::Round($g.PrivateMemorySize64 / 1GB, 1) } } })
}
# Every background Unreal on this PC, whoever started it (never an editor window): closed when it has gone stale.
# What has ended and still holds memory is written to state\dead-procs.json for Claude Hub to tell the user.
function Update-Stale {
  $file = Join-Path $SlotState 'stale.json'; $old = Read-Json $file; $now = Get-Now
  $runs = @{}; $seen = @{}
  foreach ($u in @(Get-UeProcs | Where-Object { -not $_.gui })) {
    $key = "$($u.pid)|$($u.started)"; $was = if ($old -and $old.runs) { $old.runs.$key }
    $quietSince = $now
    # Under half a percent of one core since the last look counts as doing nothing.
    if ($was -and ([double]$u.cpu - [double]$was.cpu) -le (0.3 * (Get-AgeMin $was.at))) { $quietSince = $was.quietSince }
    $quiet = Get-AgeMin $quietSince; $age = Get-AgeMin $u.started
    $render = "$($u.cmd)" -match '(?i)MoviePipeline|MovieRenderPipeline|MovieSceneCapture|-run=(Cook|DerivedDataCache|ResavePackages)|BuildCookRun'
    $why = ''
    if ($quiet -ge $SlotStaleQuietMin) { $why = "idle for $([int]$quiet) min" }
    elseif ($u.orphan -and $quiet -ge $SlotOrphanQuietMin) { $why = "its launcher is gone, idle for $([int]$quiet) min" }
    elseif ($u.orphan -and -not $render -and $age -ge $SlotRunMaxMin) { $why = "its launcher is gone, running $([int]$age) min" }
    if ($why) {
      Write-SlotLog "STALE RUN closed: $($u.pid) $($u.project) ($why)"
      if (-not $env:SLOT_DRYRUN) { Stop-Process -Id $u.pid -Force -ErrorAction SilentlyContinue }
    } else { $runs[$key] = @{ cpu = $u.cpu; at = $now; quietSince = $quietSince } }
  }
  # Ending takes a moment: only what was already dead at an earlier look, 45 s or more ago, is reported.
  $dead = @()
  foreach ($d in @(Get-DeadProcs)) {
    $key = "$($d.pid)|$($d.started)"; $at = if ($old -and $old.dead) { $old.dead.$key }
    if (-not $at) { $at = $now }
    $seen[$key] = $at
    if ((Get-AgeMin $at) -ge 0.75) { $dead += $d }
  }
  Write-Json $file @{ runs = $runs; dead = $seen }
  $gb = 0.0; foreach ($d in $dead) { $gb += $d.gb }
  Write-Json (Join-Path $SlotState 'dead-procs.json') @{ count = $dead.Count; gb = [math]::Round($gb, 1); pids = @($dead | ForEach-Object { $_.pid }); at = $now }
}
# Closes only the Unreal processes this slot started for its holder.
function Stop-HolderUnreal($h) {
  $mine = @($h.started | Where-Object { $_ })
  $live = @(Get-UeProcs | Where-Object { $mine -contains $_.pid })
  if ($env:SLOT_DRYRUN) { return $live.Count }
  foreach ($u in $live) {
    $p = Get-Process -Id $u.pid -ErrorAction SilentlyContinue; if (-not $p) { continue }
    if ($u.gui -and $p.CloseMainWindow()) { if ($p.WaitForExit(90000)) { continue } }
    Stop-Process -Id $u.pid -Force -ErrorAction SilentlyContinue
  }
  $live.Count
}
