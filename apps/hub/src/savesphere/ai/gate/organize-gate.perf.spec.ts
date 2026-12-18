import { describe, expect, it } from 'vitest';
import { openFuzzWorld, runHostileFuzz } from './organize-fuzz-fixture.js';

/**
 * The apply-layer allowlist fuzz at the Hub boundary (32-SS5, Milestone 1034, PD-257, PD-265): at least 5,000 SEEDED hostile proposals pushed through the real apply service (`accept` with every field, a subset and
 * the owner's edits, the automatic apply and `reject`), with a snapshot of EVERY table of `savesphere.db` before and after each batch of 100. A table outside the services' write set must be byte-identical; in the tables
 * that may change only the allowlisted columns and the pool's rows may (`organize-fuzz-fixture.ts`). Long-running, so it is a perf spec (`npm run test:perf`); `organize-gate.spec.ts` runs the same harness at 400.
 */
describe('the allowlist fuzz at the Hub boundary, 5,000 hostile proposals', () => {
  it('changes only allowlisted columns and leaves every other table byte-identical, and a hostile proposal is refused with a closed code, never a crash', async () => {
    const world = openFuzzWorld(100);
    try {
      const report = await runHostileFuzz(world, { iterations: 5_400, seed: 0x5ee5_5000 });
      expect(report.problems).toEqual([]);
      expect(report.pushed).toBeGreaterThanOrEqual(5_000);
      expect(report.applied).toBeGreaterThan(500);
      expect(report.refused).toBeGreaterThan(200);
      expect(report.unreadable).toBeGreaterThan(200);
      expect(report.autoApplied).toBeGreaterThan(100);
      expect([...report.changedItemColumns].sort()).toEqual(expect.arrayContaining(['title']));
      expect(report.changedItemColumns.has('type')).toBe(false);
    } finally { world.f.close(); }
  }, 900_000);
});
