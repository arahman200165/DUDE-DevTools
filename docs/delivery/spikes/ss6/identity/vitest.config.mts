import { defineConfig } from 'vitest/config';
import path from 'node:path';

// Spike only. From the repository root:
//   npx vitest run --config docs/delivery/spikes/ss6/identity/vitest.config.mts
export default defineConfig({
  root: path.resolve(import.meta.dirname, '../../../../..'),
  test: { environment: 'node', include: ['docs/delivery/spikes/ss6/identity/*.probe.spec.ts'], globals: true, testTimeout: 120000 },
});
