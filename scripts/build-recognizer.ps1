# Builds build\dude-recognizer.exe, the Hub's ink-recognizer helper (Phase 32-SS4, Milestone 984, PD-229), with the same toolchain discovery and flags as
# scripts/build-network-helper.ps1: vswhere -> vcvars64, /std:c++20 (C++/WinRT under C++17 pulls <experimental/coroutine>, a hard error from MSVC 14.51), windowsapp.lib.
# json_read.cpp is the windows-sys JSON reader, compiled in rather than copied.
# `npm run hub:recognizer` runs this; `npm run hub:stage` runs it before staging, and stage-hub.mjs copies the result beside dude-devtools-hub.exe.
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$locator = 'C:\Program Files (x86)\Microsoft Visual Studio\Installer\vswhere.exe'
if (-not (Test-Path -LiteralPath $locator)) { throw 'Visual Studio Build Tools locator is missing.' }
$env:PATH = (Split-Path -Parent $locator) + ';' + $env:PATH
$installation = & $locator -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (-not $installation) { throw 'MSVC x64 build tools are required to build the ink-recognizer helper.' }
$vcvars = Join-Path $installation 'VC\Auxiliary\Build\vcvars64.bat'
if (-not (Test-Path -LiteralPath $vcvars)) { throw 'MSVC x64 environment script is missing.' }
New-Item -ItemType Directory -Path (Join-Path $projectRoot 'build\dude-recognizer') -Force | Out-Null
Push-Location $projectRoot
try {
  $compile = '"{0}" >nul && cl /nologo /std:c++20 /EHsc /O2 /W4 /GS /guard:cf /Fo:build\dude-recognizer\ /Fe:build\dude-recognizer.exe native\dude-recognizer\dude-recognizer.cpp native\windows-sys\json_read.cpp /link /DYNAMICBASE /NXCOMPAT /guard:cf windowsapp.lib shell32.lib ole32.lib' -f $vcvars
  & cmd.exe /c $compile
  if ($LASTEXITCODE -ne 0) { throw "Ink-recognizer helper compilation failed with code $LASTEXITCODE." }
  if (-not (Test-Path -LiteralPath 'build\dude-recognizer.exe')) { throw 'Ink-recognizer helper output is missing.' }
  Write-Host "built $projectRoot\build\dude-recognizer.exe"
} finally { Pop-Location }
