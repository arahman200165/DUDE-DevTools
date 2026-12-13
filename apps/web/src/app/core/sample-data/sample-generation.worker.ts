import { createSampleSession, type SampleRecipe } from '@dude-devtools/sample-data';

// The bootstrap runs the same runner on the page (it yields between batches); this worker is the off-thread option.
addEventListener('message', ({ data }: MessageEvent<SampleRecipe>) => {
  createSampleSession(data, { onProgress: (progress) => postMessage({ progress }) }).run().then(
    ({ dataset }) => postMessage({ dataset }),
    (error: unknown) => postMessage({ error: error instanceof Error ? error.message : 'Sample data generation failed.' }),
  );
});
