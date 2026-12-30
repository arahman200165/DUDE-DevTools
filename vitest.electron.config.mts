import { defineConfig } from 'vitest/config';

// `apps/desktop/` is deliberately outside `tsconfig.app.json`/the main `ng test` Vitest project
// (its own tsconfig, CommonJS + Node types — see apps/desktop/AGENTS.md), so this is a small,
// separate Vitest project rather than folding it into the app's test scope. Covers
// DUDE_PRD.md §21 Phase 23 Item 9's Electron contextIsolation/preload-boundary regression check.
//
// Usage: npm run test:electron
// The Windows CI runner has 4 vCPUs and these suites spawn their own Hub, Agent and SQLite processes, so 4 workers oversubscribe it:
// tests that take ~0.3 s here took 15-38 s there and some passed the timeout. Windows CI runs 2 workers with a 60 s budget; elsewhere
// (Linux CI, developer machines) the 4 workers and 30 s stay.
const windowsCi = process.platform === 'win32' && Boolean(process.env.CI);

export default defineConfig({
  test: {
    environment: 'node',
    globalSetup: ['tests/vitest-temp.ts'],
    // `tests/savesphere-*.spec.ts` drive the Agent's opaque update log with real Yjs, which the Agent itself may never import.
    include: ['apps/desktop/**/*.spec.ts', 'apps/device-agent/**/*.spec.ts', 'tests/savesphere-*.spec.ts'],
    globals: true,
    setupFiles: ['tests/engine-host.setup.ts'],
    maxWorkers: windowsCi ? 2 : 4,
    // Windows runners are slow enough for Hub-backed Agent specs to pass the 5 s default.
    testTimeout: windowsCi ? 60000 : 30000,
    hookTimeout: 90000,
  },
});
