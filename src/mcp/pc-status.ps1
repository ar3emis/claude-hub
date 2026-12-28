# What the PC is busy with right now, as one JSON line. Only reads.
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$cores = [Environment]::ProcessorCount
$cmd = @{}; Get-CimInstance Win32_Process -Property ProcessId, Name, CommandLine | % { $cmd[[int]$_.ProcessId] = $_ }
$all = Get-CimInstance Win32_PerfFormattedData_PerfProc_Process -Property Name, IDProcess, PercentProcessorTime, WorkingSetPrivate, IODataBytesPersec | ? { $_.IDProcess -gt 4 }
$gpu = @{}; Get-CimInstance -Query 'select Name,UtilizationPercentage from Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine where UtilizationPercentage>0' | % { if ($_.Name -match 'pid_(\d+)_') { $gpu[[int]$matches[1]] += [int]$_.UtilizationPercentage } }
$top = @($all | sort PercentProcessorTime -desc | select -first 5) + @($all | sort WorkingSetPrivate -desc | select -first 4) + @($all | sort IODataBytesPersec -desc | select -first 3) + @($all | ? { $gpu[[int]$_.IDProcess] -gt 5 })
$rows = $top | sort IDProcess -Unique | % {
  $w = $cmd[[int]$_.IDProcess]; $job = $null; if ($w.CommandLine -match '([^\\/"\s]+\.(py|js|uproject|blend|ps1))') { $job = $matches[1] }
  [pscustomobject]@{ name = $(if ($w) { $w.Name } else { $_.Name }); job = $job; cpuPercent = [math]::Round($_.PercentProcessorTime / $cores); memoryGB = [math]::Round($_.WorkingSetPrivate / 1GB, 1); diskMBs = [math]::Round($_.IODataBytesPersec / 1MB, 1); gpuPercent = [int]$gpu[[int]$_.IDProcess] } }
$disks = Get-CimInstance Win32_PerfFormattedData_PerfDisk_PhysicalDisk | ? { $_.Name -ne '_Total' } | % { [pscustomobject]@{ disk = $_.Name; busyPercent = [math]::Max(0, 100 - [int]$_.PercentIdleTime); waiting = $_.CurrentDiskQueueLength } }
$low = Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | ? { $_.FreeSpace -lt 15GB } | % { [pscustomobject]@{ drive = $_.DeviceID; freeGB = [math]::Round($_.FreeSpace / 1GB) } }
$os = Get-CimInstance Win32_OperatingSystem
$card = (& nvidia-smi '--query-gpu=utilization.gpu,memory.used,memory.total,temperature.gpu' '--format=csv,noheader') -join '; '
[pscustomobject]@{ cpuPercent = [int](Get-CimInstance Win32_PerfFormattedData_PerfOS_Processor -Filter "Name='_Total'").PercentProcessorTime; memoryFreeGB = [math]::Round($os.FreePhysicalMemory / 1MB); memoryTotalGB = [math]::Round($os.TotalVisibleMemorySize / 1MB); graphicsCard = $card; disks = @($disks); drivesAlmostFull = @($low); processes = @($rows) } | ConvertTo-Json -Depth 4 -Compress
