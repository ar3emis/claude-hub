# Keeps the queue moving: a holder that is not using Unreal lends it to whoever waits, and loses it after 20 minutes.
. (Join-Path $PSScriptRoot 'slot-lib.ps1')
Invoke-Slot { param($s)
  try { Update-Stale } catch { Write-SlotLog "STALE CHECK failed: $($_.Exception.Message)" }
  foreach ($h in @(Get-Holders $s)) {
    if (Get-NextOwner $s) {
      foreach ($r in @(Get-StuckRuns $h)) {
        Write-SlotLog "STUCK RUN stopped: $($r.pid) of $($h.owner), running $([int](Get-AgeMin $r.started)) min while others wait"
        if (-not $env:SLOT_DRYRUN) { Stop-Process -Id $r.pid -Force -ErrorAction SilentlyContinue }
      }
    }
    $ue = @(Get-UeProcs | Where-Object { (Get-Norm $_.project) -eq (Get-Norm $h.project) })
    if ($ue.Count) { try { Update-Adapters $h.project } catch {} } # learn which number Unreal gives each card
    if ($ue.Count -or (Test-ProjectBusy $h.project)) { $h.lastUse = Get-Now; $h.pid = $(if ($ue.Count) { $ue[0].pid } else { 0 }); $h | Add-Member -NotePropertyName noUeSince -NotePropertyValue $null -Force; continue }
    $h.pid = 0
    if (-not $h.noUeSince) { $h | Add-Member -NotePropertyName noUeSince -NotePropertyValue $h.lastUse -Force }
    $idle = Get-AgeMin $h.lastUse
    $next = Get-NextOwner $s
    $used = [int]((Get-AgeMin $h.since) + $h.used); $turn = if ($h.turnMin) { [int]$h.turnMin } else { $SlotTurnMin }
    if ($next -and $next.owner -ne $h.owner -and $idle -ge $SlotIdleMin) {
      if ($used -ge $turn) { $s.yield = @(@($s.yield) + $h.owner | Select-Object -Unique) }
      if ($used -lt $turn) { $s.lent = @($s.lent | Where-Object { $_.owner -ne $h.owner }) + @(@{ owner = $h.owner; used = $used; at = (Get-Now) }) }
      Write-SlotLog "LENT $($h.owner) (no Unreal for $SlotIdleMin min, others wait)"; Remove-Holder $s $h.owner
    } elseif ($idle -ge 20) { Write-SlotLog "RELEASED $($h.owner) (no Unreal for 20 min)"; Remove-Holder $s $h.owner }
  }
} | Out-Null
