import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { VECTORS_DB_FILE } from './vector-constants.js';
import { createVectorStore } from './vector-store.js';

/**
 * The self-test's probe of the off-thread vector scan (32-SS6, Milestone 1091): a throwaway store in a temporary directory, scanned in the worker thread. It proves that the packaged Hub (the single executable, the Docker image)
 * can start the thread and load the library in it. It never opens the Hub's own store. Throws when the scan fails.
 */
export async function probeVectorScanWorker(): Promise<string> {
  const dir = mkdtempSync(path.join(tmpdir(), 'dude-self-test-'));
  const store = createVectorStore({ file: path.join(dir, VECTORS_DB_FILE) });
  try {
    store.ensureModel({ modelId: 'self-test', dimension: 8, quantization: 'int8', scale: 127, tokenizerHash: 'self-test' });
    const vector = [1, 0, 0, 0, 0, 0, 0, 0];
    store.upsert([{ itemId: 'self-test', blockId: 'b', seq: 0, chunk: 0, kind: 'paragraph', contentHash: 'h', vector }]);
    const hits = await store.knnBatch([vector], 1);
    if (hits[0]?.[0]?.itemId !== 'self-test') throw new Error('the worker scan returned no hit');
    return 'one row scanned in a worker thread';
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}
