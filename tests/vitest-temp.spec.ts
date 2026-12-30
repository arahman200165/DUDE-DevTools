import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { expect, it } from 'vitest';
import { setup } from './vitest-temp';

it('starts workers inside the run directory before specs can allocate fixtures', () => {
  expect(basename(tmpdir())).toMatch(/^dude-vitest-[a-zA-Z0-9]{6}$/);
  for (const key of ['TEMP', 'TMP', 'TMPDIR']) expect(process.env[key]).toBe(tmpdir());
});

it('removes only the current run’s fixtures on rerun and teardown', () => {
  const config = { env: { KEEP: 'yes' } as NodeJS.ProcessEnv };
  let rerun!: () => void;
  const cleanup = setup({ config, onTestsRerun: (callback) => { rerun = callback; } });
  const root = config.env['TEMP']!;
  const sibling = mkdtempSync(join(tmpdir(), 'ss-attach-'));
  try {
    expect(config.env['KEEP']).toBe('yes');
    expect(root).not.toBe(tmpdir());
    const fixture = mkdtempSync(join(root, 'ss-attach-'));
    writeFileSync(join(fixture, 'savesphere.db'), 'fixture');
    rerun();
    expect(existsSync(fixture)).toBe(false);
    mkdtempSync(join(root, 'hub-data-'));
  } finally {
    cleanup();
  }
  expect(existsSync(root)).toBe(false);
  expect(existsSync(sibling)).toBe(true);
});
