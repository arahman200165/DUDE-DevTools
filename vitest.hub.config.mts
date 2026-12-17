import { configDefaults, defineConfig } from 'vitest/config';

// The Hub (`apps/hub/`) is plain Node TypeScript with its own tsconfig, outside the Angular test project.
//
// Usage: npm run test:hub
export default defineConfig({
  test: {
    environment: 'node',
    include: ['apps/hub/**/*.spec.ts', 'workers/**/*.spec.ts'],
    // `*.perf.spec.ts` are wall-clock benchmarks that take minutes: they run through `vitest.perf.config.mts` only (`npm run test:perf`).
    exclude: [...configDefaults.exclude, 'apps/hub/**/*.perf.spec.ts'],
    globals: true,
    testTimeout: 30000,
    maxWorkers: 4,
  },
});
