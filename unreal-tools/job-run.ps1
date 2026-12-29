# Runs one heavy job when there is room for it, and waits in line when there is not.
#   job-run.ps1 -Ram GB [-Vram GB] [-Wait minutes] [-Name text] -- program arguments...
#   job-run.ps1 status
# Exit 3 = no room in time (call again with -Wait). Exit 2 = it can never fit, or wrong use.
. (Join-Path $PSScriptRoot 'job-lib.ps1')
$ram = 4.0; $vram = 0.0; $wait = 9.0; $name = ''; $i = 0
if ($args.Count -eq 1 -and "$($args[0])" -eq 'status') {
  "RAM free: $(Get-JobFreeRam) GB (floor $($script:JobFloor) GB)"
  Invoke-Jobs { foreach ($j in $script:Jobs) { "{0}  {1}  RAM {2} GB  VRAM {3} GB  since {4}" -f $(if ($j.running) { 'running' } else { 'waiting' }), $j.name, $j.ram, $j.vram, $j.since } }
  exit 0
}
while ($i -lt $args.Count) {
  $a = "$($args[$i])"
  if ($a -eq '-Ram') { $ram = [double]$args[$i + 1]; $i += 2 }
  elseif ($a -eq '-Vram') { $vram = [double]$args[$i + 1]; $i += 2 }
  elseif ($a -eq '-Wait') { $wait = [double]$args[$i + 1]; $i += 2 }
  elseif ($a -eq '-Name') { $name = "$($args[$i + 1])"; $i += 2 }
  elseif ($a -eq '--') { $i++; break }
  else { break }
}
if ($i -ge $args.Count) { 'usage: job-run.ps1 -Ram GB [-Vram GB] [-Wait minutes] -- program arguments...'; exit 2 }
$exe = "$($args[$i])"; $rest = @(); if ($i + 1 -lt $args.Count) { $rest = @($args[($i + 1)..($args.Count - 1)]) }
if (-not $name) { $name = Split-Path $exe -Leaf }
if (-not $env:CLAUDEHUB_FAKE_FREE_GB) {
  $total = (Get-CimInstance Win32_OperatingSystem).TotalVisibleMemorySize / 1MB
  if ($ram -gt $total - $script:JobFloor) { "TOO BIG: $ram GB can never fit beside the $($script:JobFloor) GB kept free. Split the job."; exit 2 }
}
$id = "$PID-$(Get-Random)"
if (-not (Wait-JobRoom $id $ram $vram $name $wait)) { "BLOCKED (memory): $($script:JobWhy). Call again with -Wait, and do other work meanwhile."; exit 3 }
$card = Invoke-Jobs { @($script:Jobs | Where-Object { $_.id -eq $id })[0].card }
if ($card -ge 0) { $env:CUDA_DEVICE_ORDER = 'PCI_BUS_ID'; $env:CUDA_VISIBLE_DEVICES = "$card" }
$code = 1
try {
  $ErrorActionPreference = 'Continue'
  & $exe @rest
  $code = $LASTEXITCODE; if ($null -eq $code) { $code = 0 }
} finally { Remove-JobEntry $id }
exit $code
