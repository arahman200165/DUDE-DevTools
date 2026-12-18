import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { deepLinkGolden, payloadGolden, plannerGolden } from './alarm-golden';

/**
 * Drift guard between the portable rules and the Kotlin module (32-SS5, Milestone 1040). The three tables under `modules/dude-devtools-alarms/fixtures/` are generated from the portable code; the module's JVM
 * tests read the same files. A change to the payload builder, the deep-link rule or the delivery rules fails here until the tables are regenerated (`UPDATE_GOLDEN=1 npx vitest run ... alarm-golden`), and then the
 * JVM tests fail until the Kotlin twin follows.
 */
const fixtures = path.resolve(__dirname, '../../../modules/dude-devtools-alarms/fixtures');
const pretty = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

function matches(file: string, value: unknown): void {
  const full = path.join(fixtures, file);
  if (process.env['UPDATE_GOLDEN'] === '1') writeFileSync(full, pretty(value));
  expect(existsSync(full), `${file} is missing: run with UPDATE_GOLDEN=1`).toBe(true);
  expect(JSON.parse(readFileSync(full, 'utf8')), `${file} drifted from the portable rules: run with UPDATE_GOLDEN=1 and update the Kotlin twin`).toEqual(JSON.parse(JSON.stringify(value)));
}

describe('cross-language golden tables', () => {
  it('the content-free payload text, title, public text and deep link', () => { matches('notify-payload-golden.json', payloadGolden()); });
  it('the deep link accept and reject strings', () => { matches('deep-link-golden.json', deepLinkGolden()); });
  it('the alarm plan: delivery instants, quiet-hours deferral, due set, exclusions and the cap', () => { matches('planner-golden.json', plannerGolden()); });
  it('has no title, text or property in any table (ids, instants and fixed sentences only)', () => {
    for (const file of ['notify-payload-golden.json', 'deep-link-golden.json', 'planner-golden.json']) expect(readFileSync(path.join(fixtures, file), 'utf8')).not.toMatch(/"title":\s*"(?!DUDE-DevTools")/);
  });
});
