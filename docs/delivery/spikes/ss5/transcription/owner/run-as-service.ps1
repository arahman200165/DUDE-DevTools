<#
  Milestone 1003, the service-account proof for the whisper.cpp sidecar (PD-256).

  Run this in an ELEVATED PowerShell (Run as administrator):

      powershell -NoProfile -ExecutionPolicy Bypass -File "C:\Projects\DUDE\docs\delivery\spikes\ss5\transcription\owner\run-as-service.ps1"

  What it does (nothing touches the installed DudeDevToolsHub service, its files or its data):
    1. Stages the whisper.cpp CPU release folder, ggml-base.en.bin, a 20 s sample and probe.ps1 in a new folder under %ProgramData%.
    2. context "service": creates a TEMPORARY Windows service whose log-on account is its own virtual account
       (NT SERVICE\<temp name>). That is the same kind of account the installed Hub service uses
       (NT SERVICE\DudeDevToolsHub: a WinSW service run under a virtual service account), non-interactive, Session 0.
       Like the Hub, the service is a WinSW 2.x wrapper (a copy of the installed Hub's DudeDevToolsHub.exe, which is only
       read) whose child is powershell.exe running probe.ps1; the account is set with "sc config obj=" as the Hub install does.
       (A first version used powershell.exe as the bare service binary: the SCM killed it after 30 s, event 7009, before it ran.)
    3. context "localservice": registers a TEMPORARY scheduled task that runs the same probe as NT AUTHORITY\LOCAL SERVICE
       (service logon, no interactive session): a second comparable context.
    4. In each context probe.ps1 records the account, session and profile, then runs whisper-cli on the sample with a CLEAN environment
       (only SystemRoot, windir, TEMP, TMP) and writes context.json, summary.json and transcript.json. Results are copied to owner\results\svc-<context>\.
    5. In a finally block it deletes the temporary service, the temporary task and the staging folder (only objects it created).

  -Contexts  any of service, localservice, self   (default: service,localservice). "self" runs the probe as the current user
             (needs no elevation) and is only a sanity check of this script.
#>
param([string[]]$Contexts = @('service', 'localservice'))
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$suffix = [guid]::NewGuid().ToString('N').Substring(0, 8)
$svcName = "DudeSpikeWhisper$suffix"
$taskName = "DudeSpikeWhisper$suffix"
$stage = Join-Path $env:ProgramData "DudeSpikeWhisper-$suffix"
$ps51 = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'

$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (($Contexts | Where-Object { $_ -ne 'self' }) -and -not $isAdmin) { throw 'This needs an elevated PowerShell (Run as administrator) to create a temporary service and task.' }

$spike = Split-Path -Parent $here
$rel = Join-Path $spike 'bin\b5907\Release'
$model = Join-Path $spike 'models\ggml-base.en.bin'
$sample = Join-Path $spike 'build\s20.wav'
foreach ($f in @($rel, $model, $sample)) { if (-not (Test-Path -LiteralPath $f)) { throw "Missing $f (run the spike steps in RESULTS.md first; make build\s20.wav with: node scripts\wavtool.mjs slice corpus\speech-10min.wav build\s20.wav 0 20)" } }
$overall = @()
try {
  New-Item -ItemType Directory -Path "$stage\samples" -Force | Out-Null
  New-Item -ItemType Directory -Path "$stage\whisper" -Force | Out-Null
  Copy-Item -Path (Join-Path $rel '*') -Destination "$stage\whisper" -Recurse
  Copy-Item -LiteralPath $model -Destination $stage
  Copy-Item -LiteralPath $sample -Destination (Join-Path $stage 'sample20.wav')
  Copy-Item -LiteralPath (Join-Path $here 'probe.ps1') -Destination $stage
  # The service account must read the stage and write its outputs there.
  & icacls.exe $stage /grant 'BUILTIN\Users:(OI)(CI)RX' | Out-Null

  function Wait-ForFlag([string]$Dir, [int]$Seconds) {
    $end = (Get-Date).AddSeconds($Seconds)
    while ((Get-Date) -lt $end) { if (Test-Path -LiteralPath (Join-Path $Dir 'done.flag')) { return $true }; Start-Sleep -Milliseconds 500 }
    return $false
  }

  foreach ($ctx in $Contexts) {
    $out = Join-Path $stage "out-$ctx"
    New-Item -ItemType Directory -Path $out -Force | Out-Null
    $probe = Join-Path $stage 'probe.ps1'
    $argLine = "-NoProfile -ExecutionPolicy Bypass -File `"$probe`" -Out `"$out`""
    Write-Host "== context: $ctx"
    switch ($ctx) {
      'self' { & $ps51 -NoProfile -ExecutionPolicy Bypass -File $probe -Out $out }
      'service' {
        # Mirror the installed Hub exactly: a WinSW 2.x wrapper (a COPY of the Hub's own DudeDevToolsHub.exe, read only)
        # registered with "install", then "sc config obj= NT SERVICE\<id>" as apps/hub/src/service/install.ts does.
        # A bare powershell.exe service never answers the SCM, which kills it after 30 s (event 7009) before it runs.
        $winsw = Join-Path $env:ProgramFiles 'DUDE-DevTools Hub\DudeDevToolsHub.exe'
        if (-not (Test-Path -LiteralPath $winsw)) { throw "Missing $winsw (the installed Hub's WinSW wrapper)." }
        $wrapper = Join-Path $stage "$svcName.exe"
        Copy-Item -LiteralPath $winsw -Destination $wrapper
        $xmlArgs = [Security.SecurityElement]::Escape($argLine)
        @(
          '<service>', "  <id>$svcName</id>", "  <name>$svcName</name>", '  <description>Temporary DUDE spike probe (deleted by run-as-service.ps1).</description>',
          "  <executable>$ps51</executable>", "  <arguments>$xmlArgs</arguments>", '  <startmode>Manual</startmode>',
          '  <onfailure action="none"/>', '  <stoptimeout>5 sec</stoptimeout>', '  <logmode>reset</logmode>', '</service>'
        ) -join "`r`n" | Set-Content -Encoding UTF8 -LiteralPath (Join-Path $stage "$svcName.xml")
        & $wrapper install | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "WinSW install failed ($LASTEXITCODE)" }
        & sc.exe config $svcName obj= "NT SERVICE\$svcName" | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "sc config obj= failed ($LASTEXITCODE)" }
        & icacls.exe $stage /grant "NT SERVICE\${svcName}:(OI)(CI)M" | Out-Null
        & sc.exe start $svcName | Out-Null
        if (-not (Wait-ForFlag $out 120)) { Write-Warning 'service probe did not finish within 120 s' }
      }
      'localservice' {
        & icacls.exe $stage /grant '*S-1-5-19:(OI)(CI)M' | Out-Null
        $action = New-ScheduledTaskAction -Execute $ps51 -Argument $argLine
        $principal = New-ScheduledTaskPrincipal -UserId 'NT AUTHORITY\LOCAL SERVICE' -LogonType ServiceAccount -RunLevel Limited
        Register-ScheduledTask -TaskName $taskName -Action $action -Principal $principal | Out-Null
        Start-ScheduledTask -TaskName $taskName
        if (-not (Wait-ForFlag $out 90)) { Write-Warning 'task probe did not finish within 90 s' }
      }
      default { throw "unknown context $ctx" }
    }
    $dest = Join-Path $here "results\svc-$ctx"
    New-Item -ItemType Directory -Path $dest -Force | Out-Null
    if (Test-Path -LiteralPath $out) { Copy-Item -Path (Join-Path $out '*') -Destination $dest -Force }
    # WinSW's own logs (<id>.wrapper.log, .out.log, .err.log) explain a service that never reached the probe.
    Get-ChildItem -LiteralPath $stage -Filter "$svcName*.log" -ErrorAction SilentlyContinue | Copy-Item -Destination $dest -Force
    $ctxFile = Join-Path $dest 'context.json'
    $sumFile = Join-Path $dest 'summary.json'
    if (Test-Path -LiteralPath $ctxFile) {
      $c = Get-Content -Raw -LiteralPath $ctxFile | ConvertFrom-Json
      Write-Host ("   ran as: {0}  session: {1}  interactive: {2}" -f $c.account, $c.sessionId, $c.userInteractive)
      if (Test-Path -LiteralPath $sumFile) {
        $rows = Get-Content -Raw -LiteralPath $sumFile | ConvertFrom-Json
        foreach ($r in $rows) { $t = ([string]$r.text) -replace "\s+", " "; if ($t.Length -gt 60) { $t = $t.Substring(0, 60) + '...' }; Write-Host ("   {0,-26} ok={1,-5} exit={2,-11} {3,7} ms  {4}{5}" -f $r.name, $r.ok, $r.exitCode, $r.wallMs, $t, $(if ($r.error) { ' [' + $r.error + ']' })) }
        $overall += [pscustomobject]@{ context = $ctx; account = $c.account; session = $c.sessionId; allOk = (@($rows | Where-Object { -not $_.ok }).Count -eq 0) }
      }
    } else {
      Write-Warning "no result from context $ctx (the probe produced no context.json): the account could not start or read the stage folder"
      $overall += [pscustomobject]@{ context = $ctx; account = '?'; session = '?'; allOk = $false }
    }
  }
} finally {
  # Clean up only what this script created.
  & sc.exe stop $svcName 2>$null | Out-Null
  & sc.exe delete $svcName 2>$null | Out-Null
  if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) { Unregister-ScheduledTask -TaskName $taskName -Confirm:$false }
  if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue }
  Write-Host "cleaned up temporary service '$svcName', task '$taskName' and $stage"
}
$overall | Format-Table -AutoSize
($overall | ConvertTo-Json) | Set-Content -Encoding UTF8 -LiteralPath (Join-Path $here 'results\svc-overall.json')
Write-Host 'Results are in results\svc-*\ (summary.json per context) and results\svc-overall.json. Please send these back.'
