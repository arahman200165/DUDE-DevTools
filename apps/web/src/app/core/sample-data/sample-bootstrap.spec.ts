import { describe, expect, it } from 'vitest';
import { createSampleRecipe, SampleCancelledError, type SampleProgress, type SampleRecipe } from '@dude-devtools/sample-data';
import {
  describeSampleProgress, isSampleCancelled, sampleGenerationFailureMessage, startSampleGeneration,
} from './sample-generation-run';

describe('sample generation run', () => {
  const recipe = createSampleRecipe('new-user');

  it('reports per-group progress and resolves with the dataset', async () => {
    const events: SampleProgress[] = [];
    const run = startSampleGeneration(recipe, { onProgress: (event) => events.push(event), batchSize: 10 });
    const dataset = await run.dataset;

    expect(dataset.report.created).toBeDefined();
    expect(run.session.state).toBe('completed');
    expect(events.length).toBeGreaterThan(1);
    expect(events.some((event) => event.group !== undefined)).toBe(true);
    expect(events.at(-1)?.phase).toBe('verifying');
    expect(events.every((event) => event.completed <= event.total)).toBe(true);
  });

  it('cancels with SampleCancelledError and produces no dataset', async () => {
    const run = startSampleGeneration(recipe, { batchSize: 1 });
    run.cancel();
    const error: unknown = await run.dataset.then(() => null, (caught: unknown) => caught);

    expect(error).toBeInstanceOf(SampleCancelledError);
    expect(isSampleCancelled(error)).toBe(true);
    expect(run.session.state).toBe('cancelled');
  });

  it('cancels through an abort signal', async () => {
    const controller = new AbortController();
    const run = startSampleGeneration(recipe, { signal: controller.signal, batchSize: 1 });
    controller.abort();
    const error: unknown = await run.dataset.then(() => null, (caught: unknown) => caught);

    expect(isSampleCancelled(error)).toBe(true);
  });

  it('rejects an invalid recipe with an actionable, non-cancel failure', async () => {
    const invalid = { ...recipe, version: 99 } as unknown as SampleRecipe;
    const run = startSampleGeneration(invalid);
    const error: unknown = await run.dataset.then(() => null, (caught: unknown) => caught);

    expect(error).toBeInstanceOf(Error);
    expect(isSampleCancelled(error)).toBe(false);
    expect(run.session.state).toBe('failed');
    const message = sampleGenerationFailureMessage(error);
    expect(message).toContain('could not be generated');
    expect(message).toContain('Settings → Sample Data');
  });

  it('describes each phase for the live status line', () => {
    expect(describeSampleProgress({ phase: 'generating', completed: 3, total: 10, group: 'projects' }))
      .toBe('Generating fictional projects (3 of 10 records)…');
    expect(describeSampleProgress({ phase: 'generating', completed: 0, total: 0 })).toBe('Generating fictional…');
    expect(describeSampleProgress({ phase: 'materializing', completed: 10, total: 10 })).toContain('Assembling');
    expect(describeSampleProgress({ phase: 'verifying', completed: 10, total: 10 })).toContain('Verifying');
  });
});
