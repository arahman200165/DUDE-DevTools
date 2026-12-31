import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const script = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../build/hub-installer/dude-devtools-hub-setup.nsi'), 'utf8');

describe('Hub installer script', () => {
  it('runs install and update from the unpacked payload, never from the program being replaced', () => {
    const runs = script.split(/\r?\n/).filter((line) => /ExecToLog .*service (install|update) /.test(line));
    expect(runs.length).toBeGreaterThanOrEqual(3);
    for (const line of runs) expect(line).toContain('"$PLUGINSDIR\\payload\\dude-devtools-hub.exe" service');
  });
});

describe('Hub update that leaves SaveSphere unavailable', () => {
  const desktop = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../build/installer.nsh'), 'utf8');

  it('is reported with its own exit code by both installers, naming the copy', () => {
    expect(script).toMatch(/\$\{If\} \$0 == "4"\s+SetErrorLevel 4\s+MessageBox [^\n]*pre-migration\\savesphere[^\n]*\/SD IDOK\s+\$\{ElseIf\} \$0 != "0"/);
    expect(desktop).toMatch(/\$\{If\} \$1 == "4"\s+MessageBox [^\n]*and the Hub were updated[^\n]*pre-migration\\savesphere/);
  });
});

describe('Desktop installer: Hub page (PD-025 amendment 2026-12-31)', () => {
  const desktop = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../build/installer.nsh'), 'utf8').replace(/\r\n/g, '\n');
  const body = (from: string, to: string): string => desktop.slice(desktop.indexOf(from), desktop.indexOf(to, desktop.indexOf(from)));
  const page = body('Function DudeDevToolsHubCreate', 'FunctionEnd');
  const update = body('Function DudeUpdateHub', 'FunctionEnd');
  const install = body('!macro customInstall\n', '!macroend');

  it('offers the update only when the recorded Hub version is older than the bundled one, ticked by default', () => {
    expect(page).toContain('ReadRegStr $2 HKLM "Software\\DUDE-DevTools\\Hub" "Version"');
    expect(page).toContain('${VersionCompare} "$2" "${VERSION}" $3');
    // 2 = the bundled version is newer; same, older-bundled and unknown versions abort the page, so nothing downgrades.
    expect(page).toMatch(/\$\{If\} \$3 != "2"\n\s+Abort/);
    expect(page).toMatch(/\$\{If\} \$2 == ""\n\s+Abort/);
    expect(page).toContain('Update the Hub too');
    expect(page).toContain('${NSD_Check} $DudeDevToolsHubCheck');
    expect(page).toContain('guests and devices are disconnected briefly');
    expect(page).toContain('Installed Hub: $2');
    expect(page).toMatch(/\$\{If\} \$\{Silent\}\n\s+\$\{OrIf\} \$DudeUpdatedRun == "1"\n\s+Abort/);
  });

  it('updates silently in place, keeping the network settings, only after an interactive ticked page', () => {
    expect(update).toContain('ExecWait \'"$INSTDIR\\resources\\DUDE-DevTools-Hub-Setup.exe" /S /UPDATE\' $1');
    expect(update).not.toMatch(/ExecWait[^\n]*\/LAN/);
    expect(install).toMatch(/\$\{IfNot\} \$\{Silent\}\n\s+\$\{AndIfNot\} \$\{isUpdated\}\n\s+\$\{AndIf\} \$DudeDevToolsHubUpdate == "1"\n\s+Call DudeUpdateHub/);
    expect(desktop).toContain('StrCpy $DudeDevToolsHubUpdate ""');
  });

  it('the desktop uninstaller never runs or removes the Hub', () => {
    const uninstall = body('!macro customUnInstall', '!macroend');
    expect(uninstall).not.toMatch(/Hub/);
  });
});
