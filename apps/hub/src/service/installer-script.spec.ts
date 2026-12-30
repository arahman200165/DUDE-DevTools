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
