// The Agent replica scale run (32-SS6, Milestone 1106): `apps/device-agent/src/savesphere/replica-scale.spec.ts` with DUDE_TEST_BIG=1. It writes a 10,000-item replica
// to temporary disk, so CI runs it (the `backup-scale` job). Usage: npm run test:agent:large
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const result = spawnSync(
  process.execPath,
  [path.join(root, 'node_modules/vitest/vitest.mjs'), 'run', '--config', 'vitest.electron.config.mts', 'apps/device-agent/src/savesphere/replica-scale.spec.ts'],
  { cwd: root, stdio: 'inherit', env: { ...process.env, DUDE_TEST_BIG: '1' } },
);
process.exit(result.status ?? 1);
