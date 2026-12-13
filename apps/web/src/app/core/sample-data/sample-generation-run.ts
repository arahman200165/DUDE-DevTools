import {
  createSampleSession, SampleCancelledError,
  type SampleDataset, type SampleGenerationOptions, type SampleGenerationSession, type SampleProgress, type SampleRecipe,
} from '@dude-devtools/sample-data';

const GROUP_LABELS: Readonly<Record<string, string>> = {
  workbench: 'workbench history', projects: 'projects', pipelines: 'pipelines', notes: 'notes',
  captures: 'captures', files: 'files', ink: 'ink', processing: 'processing results',
};

/** The live status line for the preparing panel. */
export function describeSampleProgress(progress: SampleProgress): string {
  if (progress.phase === 'materializing') return 'Assembling the sample dataset…';
  if (progress.phase === 'verifying') return 'Verifying the sample dataset…';
  const group = progress.group ? ` ${GROUP_LABELS[progress.group] ?? progress.group}` : '';
  const count = progress.total > 0 ? ` (${progress.completed} of ${progress.total} records)` : '';
  return `Generating fictional${group}${count}…`;
}

/** An actionable message for a generation that did not finish. Cancellation is not a failure and is handled by the caller. */
export function sampleGenerationFailureMessage(error: unknown): string {
  const detail = error instanceof Error && error.message ? ` (${error.message})` : '';
  return `The sample data could not be generated${detail}. Launch another session from Settings → Sample Data and choose a smaller recipe.`;
}

export function isSampleCancelled(error: unknown): boolean {
  return error instanceof SampleCancelledError;
}

export interface SampleGenerationRun {
  readonly session: SampleGenerationSession;
  /** Resolves with the dataset; rejects with `SampleCancelledError` after `cancel()`, or the validation/generation error. */
  readonly dataset: Promise<SampleDataset>;
  cancel(): void;
}

/** Runs the portable runner, which yields between batches so the page stays responsive. */
export function startSampleGeneration(
  recipe: SampleRecipe,
  options: Pick<SampleGenerationOptions, 'onProgress' | 'signal' | 'batchSize' | 'yieldControl'> = {},
): SampleGenerationRun {
  const session = createSampleSession(recipe, options);
  return { session, dataset: session.run().then(({ dataset }) => dataset), cancel: () => session.cancel() };
}
