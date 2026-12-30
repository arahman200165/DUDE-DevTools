import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

interface TempProject {
  config: { env?: NodeJS.ProcessEnv };
  onTestsRerun(callback: () => void): void;
}

// Fixtures can allocate at import time, and several specs share a database or worker
// bundle across tests. Give the workers a private temp root before they start.
export function setup(project: TempProject) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'dude-vitest-'));
  project.config.env = { ...project.config.env, TEMP: root, TMP: root, TMPDIR: root };

  function cleanup() {
    if (realpathSync(root) !== root) throw new Error(`Test temp directory changed: ${root}`);
    rmSync(root, { recursive: true, maxRetries: 5, retryDelay: 100 });
  }

  // Watch mode keeps the project alive between runs.
  project.onTestsRerun(() => {
    cleanup();
    mkdirSync(root, { mode: 0o700 });
  });
  return cleanup;
}
