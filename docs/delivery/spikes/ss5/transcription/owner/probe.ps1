# Runs inside the temporary service / task account: records who it is, then transcribes a 20 s sample with whisper-cli under a CLEAN environment
# (only SystemRoot, windir, TEMP, TMP) and writes context.json, summary.json, transcript.json and done.flag into -Out.
param([Parameter(Mandatory)][string]$Out)
$ErrorActionPreference = 'Continue'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$id = [Security.Principal.WindowsIdentity]::GetCurrent()
[pscustomobject]@{ account = $id.Name; sessionId = (Get-Process -Id $PID).SessionId; userInteractive = [Environment]::UserInteractive; userProfile = $env:USERPROFILE } | ConvertTo-Json | Set-Content -Encoding UTF8 (Join-Path $Out 'context.json')
$psi = New-Object Diagnostics.ProcessStartInfo
$psi.FileName = Join-Path $here 'whisper\whisper-cli.exe'; $psi.UseShellExecute = $false; $psi.CreateNoWindow = $true
$psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true
$q = { param($s) '"' + $s + '"' }
$psi.Arguments = (@('-m', (Join-Path $here 'ggml-base.en.bin'), '-f', (Join-Path $here 'sample20.wav'), '-t', '4', '-oj', '-of', (Join-Path $Out 'transcript')) | ForEach-Object { & $q $_ }) -join ' '
$tmp = Join-Path $Out 'tmp'; New-Item -ItemType Directory -Force $tmp | Out-Null
$sr = $env:SystemRoot; $psi.EnvironmentVariables.Clear(); $psi.EnvironmentVariables['SystemRoot'] = $sr; $psi.EnvironmentVariables['windir'] = $sr; $psi.EnvironmentVariables['TEMP'] = $tmp; $psi.EnvironmentVariables['TMP'] = $tmp
$sw = [Diagnostics.Stopwatch]::StartNew()
$p = [Diagnostics.Process]::Start($psi); $e = $p.StandardError.ReadToEndAsync(); $o = $p.StandardOutput.ReadToEndAsync(); $p.WaitForExit()
[pscustomobject]@{ name = 'whisper-clean-env'; ok = ($p.ExitCode -eq 0); exitCode = $p.ExitCode; wallMs = $sw.ElapsedMilliseconds; error = $(if ($p.ExitCode -ne 0) { $e.Result.Substring(0, [Math]::Min(300, $e.Result.Length)) }) ; text = ($o.Result -replace '\s+', ' ') } | ConvertTo-Json | Set-Content -Encoding UTF8 (Join-Path $Out 'summary.json')
'x' | Set-Content (Join-Path $Out 'done.flag')
