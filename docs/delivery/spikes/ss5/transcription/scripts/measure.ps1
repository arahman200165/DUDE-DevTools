<#
  Runs one process (arguments as a JSON array in -ArgsB64, base64 of a UTF-8 JSON array) and records wall time, peak working set and peak private bytes (polled every 50 ms from the live process),
  exit code, and (optionally) kills it after -KillAfterMs. Writes a JSON result to -Json.
  -CleanEnv starts it with an EMPTY environment except SystemRoot, windir, TEMP and TMP (the Hub worker allowlist style).
  -Cwd sets the working directory.  Output of the child goes to -StdoutFile / -StderrFile.
#>
param(
  [Parameter(Mandatory)][string]$Exe,
  [string]$ArgsB64 = '',
  [string]$StdoutFile, [string]$StderrFile, [string]$Json,
  [switch]$CleanEnv, [string]$Cwd, [int]$KillAfterMs = 0, [string]$Label = ''
)
$psi = New-Object System.Diagnostics.ProcessStartInfo
$psi.FileName = $Exe
$psi.UseShellExecute = $false
$psi.CreateNoWindow = $true
$psi.RedirectStandardOutput = $true
$psi.RedirectStandardError = $true
$psi.RedirectStandardInput = $true
$argv = if ($ArgsB64) { @(ConvertFrom-Json ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($ArgsB64)))) } else { @() }
foreach ($a in $argv) { $psi.ArgumentList.Add($a) }
if ($Cwd) { $psi.WorkingDirectory = $Cwd }
if ($CleanEnv) {
  $keep = @{ SystemRoot = $env:SystemRoot; windir = $env:SystemRoot; TEMP = $env:TEMP; TMP = $env:TEMP }
  $psi.Environment.Clear()
  foreach ($k in $keep.Keys) { $psi.Environment[$k] = $keep[$k] }
}
$sw = [Diagnostics.Stopwatch]::StartNew()
$p = [System.Diagnostics.Process]::Start($psi)
$p.StandardInput.Close()
$outTask = $p.StandardOutput.ReadToEndAsync()
$errTask = $p.StandardError.ReadToEndAsync()
$peakWs = 0L; $peakPriv = 0L; $killed = $false; $pid0 = $p.Id
while (-not $p.HasExited) {
  try { $p.Refresh(); if ($p.PeakWorkingSet64 -gt $peakWs) { $peakWs = $p.PeakWorkingSet64 }; if ($p.PeakPagedMemorySize64 -gt $peakPriv) { $peakPriv = $p.PeakPagedMemorySize64 } } catch {}
  if ($KillAfterMs -gt 0 -and $sw.ElapsedMilliseconds -ge $KillAfterMs -and -not $killed) { $killed = $true; try { $p.Kill($true) } catch {} }
  Start-Sleep -Milliseconds 50
}
$p.WaitForExit()
$sw.Stop()
$exit = $p.ExitCode
if ($StdoutFile) { [IO.File]::WriteAllText($StdoutFile, $outTask.Result) }
if ($StderrFile) { [IO.File]::WriteAllText($StderrFile, $errTask.Result) }
$alive = @(Get-Process -Id $pid0 -ErrorAction SilentlyContinue).Count
$r = [ordered]@{ label = $Label; exe = (Split-Path $Exe -Leaf); wallMs = $sw.ElapsedMilliseconds; peakWorkingSetMB = [math]::Round($peakWs / 1MB, 1); peakPagedMB = [math]::Round($peakPriv / 1MB, 1); exitCode = $exit; killed = $killed; pid = $pid0; pidStillAlive = ($alive -gt 0) }
$j = $r | ConvertTo-Json -Compress
if ($Json) { [IO.File]::WriteAllText($Json, $j) }
$j
