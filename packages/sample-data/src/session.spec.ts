import { describe, expect, it } from 'vitest';
import {
  createSampleRecipe, createSampleSession, generateSampleDataset, SampleCancelledError, type SampleProgress,
} from './index.js';

describe('sample session runner', () => {
  it('reports monotonic per-group progress that ends complete and matches direct generation', async () => {
    const recipe = createSampleRecipe('developer-showcase', 7, '2026-12-12');
    const events: SampleProgress[] = [];
    const session = createSampleSession(recipe, { onProgress: (progress) => events.push(progress), batchSize: 20, yieldControl: () => Promise.resolve() });
    expect(session.state).toBe('idle');
    const { dataset, report } = await session.run();
    expect(session.state).toBe('completed');
    expect(report).toBe(dataset.report);
    expect(dataset).toEqual(generateSampleDataset(recipe));
    for (let index = 1; index < events.length; index++) expect(events[index].completed).toBeGreaterThanOrEqual(events[index - 1].completed);
    const last = events[events.length - 1];
    expect(last).toMatchObject({ phase: 'verifying', completed: last.total });
    expect(last.total).toBe(Object.values(recipe.quantities).reduce((sum, count) => sum + count, 0));
    expect(new Set(events.flatMap(({ group }) => (group ? [group] : []))).size).toBeGreaterThan(5);
    expect(events.map(({ phase }) => phase)).toEqual([...events.map(({ phase }) => phase)].sort((a, b) => ['generating', 'materializing', 'verifying'].indexOf(a) - ['generating', 'materializing', 'verifying'].indexOf(b)));
  });

  it('yields to the event loop between batches and returns the same promise when run twice', async () => {
    let yields = 0;
    const session = createSampleSession(createSampleRecipe('everyday-developer'), { batchSize: 50, yieldControl: () => { yields++; return Promise.resolve(); } });
    const first = session.run();
    expect(session.run()).toBe(first);
    await first;
    expect(yields).toBeGreaterThanOrEqual(10);
  });

  it('cancels mid-run without producing a result', async () => {
    const events: SampleProgress[] = [];
    let session!: ReturnType<typeof createSampleSession>;
    session = createSampleSession(createSampleRecipe('power-user'), {
      batchSize: 50,
      onProgress: (progress) => {
        events.push(progress);
        if (progress.completed >= 100) session.cancel();
      },
    });
    await expect(session.run()).rejects.toBeInstanceOf(SampleCancelledError);
    expect(session.state).toBe('cancelled');
    expect(events.some(({ phase }) => phase === 'verifying')).toBe(false);
    expect(events[events.length - 1].completed).toBeLessThan(events[events.length - 1].total);
  });

  it('honours an abort signal before and during a run', async () => {
    const early = new AbortController();
    early.abort();
    await expect(createSampleSession(createSampleRecipe(), { signal: early.signal }).run()).rejects.toBeInstanceOf(SampleCancelledError);
    const live = new AbortController();
    const session = createSampleSession(createSampleRecipe('power-user'), {
      signal: live.signal, batchSize: 25, onProgress: ({ completed }) => { if (completed >= 50) live.abort(); },
    });
    await expect(session.run()).rejects.toMatchObject({ name: 'SampleCancelledError' });
    expect(session.state).toBe('cancelled');
  });

  it('rejects an invalid recipe and yields identical datasets for identical recipes', async () => {
    const recipe = createSampleRecipe('edge-cases', 99);
    const invalid = createSampleSession({ ...recipe, seed: -1 });
    await expect(invalid.run()).rejects.toThrow(/Seed/);
    expect(invalid.state).toBe('failed');
    const [first, second] = await Promise.all([createSampleSession(recipe).run(), createSampleSession(JSON.parse(JSON.stringify(recipe))).run()]);
    expect(second.dataset).toEqual(first.dataset);
  });

  it('sets the duration only when a clock is injected', async () => {
    let tick = 0;
    const { report } = await createSampleSession(createSampleRecipe('new-user'), { now: () => (tick += 5) }).run();
    expect(report.durationMs).toBe(5);
    expect((await createSampleSession(createSampleRecipe('new-user')).run()).report.durationMs).toBeUndefined();
  });

  it('generates the 5,000-record Stress Test without blocking: bounded time and many yields', async () => {
    let yields = 0;
    const started = Date.now();
    const session = createSampleSession(createSampleRecipe('stress-test', 5), { yieldControl: () => { yields++; return Promise.resolve(); } });
    const { dataset } = await session.run();
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(yields).toBeGreaterThanOrEqual(20);
    expect(Object.values(dataset.records).reduce((sum, records) => sum + records.length, 0)).toBe(5_000);
    // The default yielder uses a real timer, so a timer scheduled before the run fires while it is in flight.
    let timerFired = false;
    setTimeout(() => { timerFired = true; }, 0);
    await createSampleSession(createSampleRecipe('stress-test', 6), { batchSize: 100 }).run();
    expect(timerFired).toBe(true);
  }, 20_000);
});
