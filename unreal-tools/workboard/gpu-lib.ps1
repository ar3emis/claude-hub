# Which graphics card a job gets (2026-12-26). One card: jobs only wait until it has room. Two or more: Unreal projects
# and other GPU jobs are spread over them. NVIDIA cards are read from nvidia-smi, AMD ones from the driver's registry
# entry (their free memory is unknown, so only what was given out here is counted).
$GpuState = Join-Path $PSScriptRoot 'state'
$GpuMin = 8      # GB: smaller adapters (the processor's own graphics) get no jobs
$GpuHot = 84     # degrees: no new job on a card this hot
function Get-Gpus {
  if ($env:CLAUDEHUB_FAKE_GPUS) { return @($env:CLAUDEHUB_FAKE_GPUS | ConvertFrom-Json | ForEach-Object { $_ }) }
  $all = @()
  try {
    $all += @(& nvidia-smi --query-gpu=index,name,memory.total,memory.free,temperature.gpu --format=csv,noheader,nounits 2>$null | Where-Object { $_ -match ',' } | ForEach-Object {
      $f = $_ -split ',' | ForEach-Object { $_.Trim() }
      [pscustomobject]@{ id = "nv$($f[0])"; vendor = 'nvidia'; index = [int]$f[0]; name = $f[1]; total = [math]::Round([double]$f[2] / 1024, 1); free = [math]::Round([double]$f[3] / 1024, 1); temp = [int]$f[4] } })
  } catch {}
  $n = 0
  Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}\0*' -ErrorAction SilentlyContinue |
    Where-Object { $_.DriverDesc -match 'Radeon|AMD' -and $_.'HardwareInformation.qwMemorySize' } | ForEach-Object {
      $gb = [math]::Round($_.'HardwareInformation.qwMemorySize' / 1GB, 1)
      if ($gb -ge $GpuMin) { $all += [pscustomobject]@{ id = "amd$n"; vendor = 'amd'; index = $n; name = $_.DriverDesc; total = $gb; free = $gb; temp = 0 }; $n++ } }
  @($all | Where-Object { $_.total -ge $GpuMin })
}
# Unreal numbers the cards its own way (-graphicsadapter=N). Its log says which number is which card; that is kept.
function Update-Adapters($project) {
  $log = Join-Path (Split-Path $project) "Saved\Logs\$([IO.Path]::GetFileNameWithoutExtension($project)).log"
  if (-not (Test-Path $log)) { return }
  $found = @{}
  foreach ($line in @(Get-Content $log -TotalCount 3000 -ErrorAction SilentlyContinue)) {
    if ($line -match 'Found D3D1\d adapter (\d+): (.+?) \(VendorId') { $i = [int]$Matches[1]; $nm = $Matches[2].Trim(); if (@($found[$nm]) -notcontains $i) { $found[$nm] = @(@($found[$nm]) | Where-Object { $null -ne $_ }) + $i } }
  }
  if (-not $found.Count) { return }
  New-Item -ItemType Directory -Force $GpuState | Out-Null
  [IO.File]::WriteAllText((Join-Path $GpuState 'gpus.json'), (ConvertTo-Json $found -Depth 3))
}
function Get-AdapterIndex($gpu, $gpus) {
  $f = Join-Path $GpuState 'gpus.json'; if (-not (Test-Path $f)) { return $null }
  $list = @((Get-Content $f -Raw | ConvertFrom-Json).($gpu.name) | Where-Object { $null -ne $_ })
  $same = @($gpus | Where-Object { $_.name -eq $gpu.name } | ForEach-Object { $_.id })
  $k = [array]::IndexOf($same, $gpu.id)
  if ($k -ge 0 -and $k -lt $list.Count) { [int]$list[$k] } else { $null }
}
# Jobs given a card by gpu-run.ps1 that are still running.
function Get-GpuJobs {
  $f = Join-Path $GpuState 'gpu-jobs.json'; if (-not (Test-Path $f)) { return @() }
  try { @(Get-Content $f -Raw | ConvertFrom-Json | ForEach-Object { $_ } | Where-Object { $_ -and (Get-Process -Id $_.pid -ErrorAction SilentlyContinue) }) } catch { @() }
}
function Save-GpuJobs($jobs) {
  New-Item -ItemType Directory -Force $GpuState | Out-Null
  [IO.File]::WriteAllText((Join-Path $GpuState 'gpu-jobs.json'), (ConvertTo-Json @($jobs) -Depth 3))
}
# The card for a job that needs $need GB: one with room that is not hot; the least occupied first (Unreal counts as
# occupying), then the one with most room. $null = no card has room now.
function Select-Gpu($need, $gpus, $jobs, $unrealOn) {
  $rows = foreach ($g in $gpus) {
    $mine = @($jobs | Where-Object { $_.gpu -eq $g.id })
    $given = ($mine | Measure-Object -Property vram -Sum).Sum; if (-not $given) { $given = 0 }
    $room = [math]::Min($g.free, $g.total - $given - 0.5)
    if ($room -ge $need -and $g.temp -lt $GpuHot) { [pscustomobject]@{ gpu = $g; load = $mine.Count + @($unrealOn | Where-Object { $_ -eq $g.id }).Count; room = $room } }
  }
  ($rows | Sort-Object load, @{ Expression = 'room'; Descending = $true } | Select-Object -First 1).gpu
}
