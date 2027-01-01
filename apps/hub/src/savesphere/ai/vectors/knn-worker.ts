import { Worker } from 'node:worker_threads';

/**
 * The off-thread scan (32-SS6, Milestone 1091). `node:sqlite` is synchronous and a `vec0` scan is linear (about 0.65 ms per 1,000 rows), so the scans a request makes run in ONE long-lived worker thread and never stall
 * the Hub's event loop. The worker is inline CommonJS source (`eval`), so it needs no second bundle entry in the SEA, the Docker image or a spec run. It opens `vectors.db` read-only for each request (so it holds no
 * handle between requests and a reset or a delete of the file is never blocked), loads the library the store already verified against its pin, and reads inside one transaction.
 */
const SOURCE = `
const { parentPort } = require('node:worker_threads');
const { DatabaseSync } = require('node:sqlite');
parentPort.on('message', ({ id, file, library, queries, k }) => {
  let db;
  try {
    db = new DatabaseSync(file, { readOnly: true, allowExtension: true, timeout: 5000 });
    db.loadExtension(library);
    db.enableLoadExtension(false);
    db.exec('BEGIN');
    const scan = db.prepare('SELECT rowid, distance FROM block_vec WHERE embedding MATCH vec_int8(?) AND k = ?');
    const lookup = db.prepare('SELECT item_id, block_id, seq, chunk, kind, content_hash FROM block_vec_map WHERE vec_rowid = ?');
    const results = queries.map((bytes) => {
      const hits = [];
      for (const hit of scan.all(bytes, k)) {
        const row = lookup.get(Number(hit.rowid));
        if (row === undefined) continue;
        hits.push({ rowid: Number(hit.rowid), distance: hit.distance, itemId: row.item_id, blockId: row.block_id, seq: Number(row.seq), chunk: Number(row.chunk), kind: row.kind, contentHash: row.content_hash });
      }
      return hits.sort((a, b) => a.distance - b.distance || a.rowid - b.rowid);
    });
    db.exec('COMMIT');
    parentPort.postMessage({ id, results });
  } catch (error) {
    parentPort.postMessage({ id, error: String(error && error.message ? error.message : error) });
  } finally {
    if (db !== undefined) db.close();
  }
});
`;

export interface KnnScanRequest { file: string; library: string; queries: Uint8Array[]; k: number }

export interface KnnWorker<Hit> {
  scan(request: KnnScanRequest): Promise<Hit[][]>;
  /** Ends the thread; a scan in flight is rejected. The next scan starts a fresh one. */
  close(): void;
}

export function createKnnWorker<Hit>(): KnnWorker<Hit> {
  interface Pending { resolve: (results: Hit[][]) => void; reject: (error: Error) => void }
  let current: { worker: Worker; pending: Map<number, Pending> } | undefined;
  let nextId = 0;

  function start(): NonNullable<typeof current> {
    const worker = new Worker(SOURCE, { eval: true });
    const pending = new Map<number, Pending>();
    const state = { worker, pending };
    const failAll = (error: Error): void => {
      if (current === state) current = undefined;
      for (const waiting of pending.values()) waiting.reject(error);
      pending.clear();
    };
    worker.on('message', (message: { id: number; results?: Hit[][]; error?: string }) => {
      const waiting = pending.get(message.id);
      if (waiting === undefined) return;
      pending.delete(message.id);
      // An idle worker never keeps the process alive.
      if (pending.size === 0) worker.unref();
      if (message.results === undefined) waiting.reject(new Error(`The vector scan failed: ${message.error ?? 'unknown error'}`));
      else waiting.resolve(message.results);
    });
    worker.on('error', (error) => { failAll(error instanceof Error ? error : new Error(String(error))); });
    worker.on('exit', () => { failAll(new Error('The vector scan worker stopped.')); });
    return state;
  }

  return {
    scan(request) {
      return new Promise<Hit[][]>((resolve, reject) => {
        current ??= start();
        const id = ++nextId;
        current.pending.set(id, { resolve, reject });
        current.worker.ref();
        current.worker.postMessage({ id, ...request });
      });
    },
    close() {
      const state = current;
      current = undefined;
      if (state !== undefined) void state.worker.terminate();
    },
  };
}
