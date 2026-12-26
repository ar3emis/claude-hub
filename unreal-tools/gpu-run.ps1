# Runs a GPU job (Blender, AI generation, video encoding) on the graphics card that has room, and waits when none has.
#   gpu-run.ps1 [-Vram GB] [-Ram GB] [-Wait minutes] [-Name text] -- program arguments...
# The job sees only its card (CUDA_VISIBLE_DEVICES / HIP_VISIBLE_DEVICES). Exit 3 = no card had room in time.
. (Join-Path $PSScriptRoot 'workboard\slot-lib.ps1')
$vram = 4.0; $ram = 4.0; $wait = 0; $name = ''; $i = 0
while ($i -lt $args.Count) {
  $a = "$($args[$i])"
  if ($a -eq '-Vram') { $vram = [double]$args[$i + 1]; $i += 2 }
  elseif ($a -eq '-Ram') { $ram = [double]$args[$i + 1]; $i += 2 }
  elseif ($a -eq '-Wait') { $wait = [int]$args[$i + 1]; $i += 2 }
  elseif ($a -eq '-Name') { $name = "$($args[$i + 1])"; $i += 2 }
  elseif ($a -eq '--') { $i++; break }
  else { break }
}
if ($i -ge $args.Count) { 'usage: gpu-run.ps1 [-Vram GB] [-Ram GB] [-Wait minutes] -- program arguments...'; exit 2 }
$exe = "$($args[$i])"; $rest = @(); if ($i + 1 -lt $args.Count) { $rest = @($args[($i + 1)..($args.Count - 1)]) }
$id = "$PID-$(Get-Random)"; $deadline = (Get-Date).AddMinutes($wait); $card = $null; $none = $false
while ($true) {
  $why = Invoke-Slot { param($s)
    $gpus = @(Get-Gpus)
    if (-not $gpus.Count) { $script:none = $true; return '' }
    if (-not @($gpus | Where-Object { $_.total - 0.5 -ge $vram }).Count) { return "no card here has $vram GB" }
    if ((Get-FreeGb) -lt $ram -and -not $env:SLOT_DRYRUN) { return "only $(Get-FreeGb) GB of RAM is free ($ram GB wanted)" }
    $jobs = @(Get-GpuJobs)
    $on = @(Get-Holders $s | ForEach-Object { if ($_.gpu) { $_.gpu } elseif (@(Get-UeProcs).Count) { $gpus[0].id } })
    $g = Select-Gpu $vram $gpus $jobs $on
    if (-not $g) { return "every card is full or hot ($(($gpus | ForEach-Object { "$($_.name): $($_.free) GB free, $($_.temp) C" }) -join '; '))" }
    $script:card = $g
    Save-GpuJobs (@($jobs) + @([pscustomobject]@{ id = $id; pid = $PID; gpu = $g.id; vram = $vram; name = $name; since = (Get-Now) }))
    ''
  }
  if (-not $why) { break }
  if ((Get-Date) -ge $deadline) { "BLOCKED (GPU): $why. Call again with -Wait, and do other work meanwhile."; exit 3 }
  Start-Sleep -Seconds 15
}
if ($card) {
  $env:CUDA_DEVICE_ORDER = 'PCI_BUS_ID'
  if ($card.vendor -eq 'nvidia') { $env:CUDA_VISIBLE_DEVICES = "$($card.index)"; $env:HIP_VISIBLE_DEVICES = '-1' }
  else { $env:HIP_VISIBLE_DEVICES = "$($card.index)"; $env:CUDA_VISIBLE_DEVICES = '-1' }
  $env:CLAUDEHUB_GPU = $card.id
  "GPU: $($card.name) ($($card.id)) for $vram GB"
}
$code = 1
try {
  $ErrorActionPreference = 'Continue'
  & $exe @rest
  $code = $LASTEXITCODE; if ($null -eq $code) { $code = 0 }
} finally {
  Invoke-Slot { param($s) Save-GpuJobs @(Get-GpuJobs | Where-Object { $_.id -ne $id }) } | Out-Null
}
exit $code
