import { PRODUCTION_WORKER_JOB_HANDLERS } from '../../workers/worker-job-handlers.js';
import { runInternalWorkerIfRequested } from '../../workers/worker-mode.js';

// esbuild entry for the OCR specs (never imported by `main.ts`, so never in a release bundle): the real worker host and the REAL production handlers (so a real child runs the real Tesseract core and model), plus
// one misbehaving kind that honours the runner's file contract, to prove the 120 s kill path with a short timeout.
const spin = async (): Promise<never> => { for (;;) { /* a CPU hang: only the wall-clock kill ends it */ } };

void runInternalWorkerIfRequested(process.argv.slice(2), {
  jobHandlers: { ...PRODUCTION_WORKER_JOB_HANDLERS, 'test.ocr-spin': spin },
}).then((code) => process.exit(code ?? 2));
