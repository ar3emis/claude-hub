# Claude Hub's side of the Unreal slot: state | kick | release | remove | order | pause | pausegroup | resume
. (Join-Path $PSScriptRoot 'slot-lib.ps1')
$cmd = "$($args[0])"
$names = @(); if ($args.Count -gt 1) { $names = @(($args[1..($args.Count - 1)] -join ',') -split ',' | Where-Object { $_ }) }

switch ($cmd) {
  'state' {
    $slot = Invoke-Slot { param($s)
      # Chats that Claude Hub keeps waiting (it wakes them) keep their place without asking again.
      foreach ($q in $s.queue) { if ($names -contains $q.owner) { $q.lastPoll = Get-Now } }
      $old = @($s.queue | Where-Object { (Get-AgeMin $_.lastPoll) -gt 30 })
      foreach ($q in $old) { $s.dropped = @($s.dropped) + @(@{ owner = $q.owner; project = $q.project; mode = $q.mode; since = $q.since; at = (Get-Now); reason = 'stopped waiting' }) }
      $s.queue = @($s.queue | Where-Object { (Get-AgeMin $_.lastPoll) -le 30 })
      $s.dropped = @($s.dropped | Where-Object { (Get-AgeMin $_.at) -lt 1440 })
      if (-not $s.holder -and -not $s.userHold) {
        $n = Get-NextOwner $s
        if ($n -and $names -contains $n.owner -and (Test-Room $s)) { Set-Holder $s $n.owner $n.project $n.mode }
      }
      $s
    }
    $slot.order = @(Get-Ordered $slot | ForEach-Object { $_.owner })
    $procs = @(Get-CimInstance Win32_Process -Filter "Name='claude.exe'" | ForEach-Object {
      $sid = ''; if ($_.CommandLine -match '(?:--resume|--session-id)[ =]"?([0-9a-f-]{36})') { $sid = $Matches[1] }
      @{ pid = [int]$_.ProcessId; sid = $sid } })
    # Short of memory: the panel names what holds the most, seen or not.
    $top = @(if ((Get-FreeGb) -lt $SlotRam) { Get-Process | Where-Object { -not $_.HasExited } | Group-Object ProcessName |
      ForEach-Object { @{ name = $_.Name; gb = [math]::Round(($_.Group | Measure-Object PrivateMemorySize64 -Sum).Sum / 1GB, 1) } } |
      Sort-Object { $_.gb } -Descending | Select-Object -First 4 })
    ConvertTo-Json @{ slot = $slot; ue = @(Get-UeProcs); procs = $procs; top = $top } -Depth 7 -Compress
  }
  'kick' { 'ok' }
  'release' {
    Invoke-Slot { param($s)
      $h = Get-Holders $s | Where-Object { $_.owner -eq $names[0] } | Select-Object -First 1
      if (-not $h) { return "$($names[0]) is not the holder" }
      $n = Stop-HolderUnreal $h; Write-SlotLog "RELEASED $($names[0]) (by Claude Hub)"; Remove-Holder $s $names[0]
      "Released. Stopped $n Unreal process(es)."
    }
  }
  'remove' {
    Invoke-Slot { param($s)
      foreach ($k in 'queue', 'dropped', 'pausedOwners', 'lent') { $s[$k] = @($s[$k] | Where-Object { $names -notcontains $_.owner }) }
      foreach ($h in @(Get-Holders $s | Where-Object { $names -contains $_.owner })) { Stop-HolderUnreal $h | Out-Null; Remove-Holder $s $h.owner }
      Write-SlotLog "REMOVED $($names -join ', ')"; 'Removed.'
    }
  }
  'order' {
    Invoke-Slot { param($s)
      $first = @(foreach ($o in $names) { $s.queue | Where-Object { $_.owner -eq $o } })
      $s.queue = @($first) + @($s.queue | Where-Object { $names -notcontains $_.owner }); $s.manual = @($names); 'Order saved.'
    }
  }
  { $_ -in 'pause', 'pausegroup' } {
    Invoke-Slot { param($s)
      $o = $names[0]; $targets = @($o)
      if ($cmd -eq 'pausegroup') {
        $e = @($s.holder) + @($s.queue) | Where-Object { $_ -and $_.owner -eq $o } | Select-Object -First 1
        if ($e) { $targets = @(@($s.holder) + @($s.queue) | Where-Object { $_ -and (Get-Norm $_.project) -eq (Get-Norm $e.project) } | ForEach-Object { $_.owner }) }
      }
      foreach ($h in @(Get-Holders $s | Where-Object { $targets -contains $_.owner })) {
        Stop-HolderUnreal $h | Out-Null
        $s.queue = @(@{ owner = $h.owner; project = $h.project; mode = $h.mode; since = $h.since; lastPoll = (Get-Now) }) + @($s.queue); Remove-Holder $s $h.owner
      }
      $have = @($s.pausedOwners | ForEach-Object { $_.owner })
      foreach ($t in $targets) { if ($have -notcontains $t) { $s.pausedOwners = @($s.pausedOwners) + @(@{ owner = $t; at = (Get-Now) }) } }
      Write-SlotLog "PAUSED $($targets -join ', ')"; 'Paused.'
    }
  }
  'resume' {
    Invoke-Slot { param($s)
      $s.pausedOwners = @($s.pausedOwners | Where-Object { $names -notcontains $_.owner })
      foreach ($d in @($s.dropped | Where-Object { $names -contains $_.owner })) {
        $s.queue = @($s.queue) + @(@{ owner = $d.owner; project = $d.project; mode = $d.mode; since = $d.since; lastPoll = (Get-Now) }) }
      $s.dropped = @($s.dropped | Where-Object { $names -notcontains $_.owner })
      foreach ($q in $s.queue) { if ($names -contains $q.owner) { $q.lastPoll = Get-Now } }
      Write-SlotLog "RESUMED $($names -join ', ')"; 'Resumed.'
    }
  }
  default { Write-Error "unknown command '$cmd'"; exit 1 }
}
