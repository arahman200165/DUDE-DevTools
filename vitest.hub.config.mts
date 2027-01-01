import { configDefaults, defineConfig } from 'vitest/config';

// The Hub (`apps/hub/`) is plain Node TypeScript with its own tsconfig, outside the Angular test project.
//
// Usage: npm run test:hub
export default defineConfig({
  test: {
    environment: 'node',
    globalSetup: ['tests/vitest-temp.ts'],
    include: ['apps/hub/**/*.spec.ts', 'workers/**/*.spec.ts', 'tests/vitest-temp.spec.ts'],
    // `*.perf.spec.ts` are wall-clock benchmarks that take minutes: they run through `vitest.perf.config.mts` only (`npm run test:perf`).
    exclude: [...configDefaults.exclude, 'apps/hub/**/*.perf.spec.ts'],
    globals: true,
    testTimeout: 30000,
    // Starting a Hub in a `beforeAll` can pass the 10 s default on a loaded Windows CI runner.
    hookTimeout: 90000,
    maxWorkers: 4,
  },
});
