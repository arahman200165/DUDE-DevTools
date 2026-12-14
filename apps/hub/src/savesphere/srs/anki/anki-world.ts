import { createImporterRegistry } from '../../import/importer-registry.js';
import { createImportRunService } from '../../import/import-run-service.js';
import type { ImportRunPrincipal, ImportRunService } from '../../import/import-run-service.js';
import { openCaptureFixture } from '../../capture/capture-fixture.js';
import type { EnqueueInput } from '../../../queue/job-queue.js';
import type { WorkerRunner } from '../../../workers/worker-pool.js';
import { createCardsService } from '../cards-service.js';
import type { CardsService } from '../cards-service.js';
import { createAnkiImportEngine } from './anki-import.js';
import type { AnkiImportDeps } from './anki-import.js';
import { ankiApkgImporter } from './anki-importer.js';
import { runApkgParse } from './apkg-worker.js';
import type { ApkgParsePayload } from './apkg-worker.js';

/**
 * Spec support for the Anki importer (32-SS5, Milestone 1019): a real Hub library (the capture fixture, so a real document store, blob store and attachments) with the cards service, the Anki engine and the import run service
 * over the `anki-apkg` importer, the parse worker run in process (the real child process is proven by the 68-case corpus). Never imported by production code.
 */
export const OWNER_PRINCIPAL: ImportRunPrincipal = { kind: 'owner', id: 'owner-1' };

export interface AnkiWorld {
  fx: ReturnType<typeof openCaptureFixture>;
  cards: CardsService;
  service: ImportRunService;
  queued: EnqueueInput[];
  /** Uploads `bytes`, stages a run of `anki-apkg` and parses it; returns the run id (previewed, or failed). */
  previewed(bytes: Uint8Array, fileName?: string): Promise<string>;
  /** Previews, then commits the run to its end. */
  commit(runId: string): Promise<void>;
  /** The whole pipeline: stage, parse, preview, commit. */
  importAll(bytes: Uint8Array, fileName?: string): Promise<string>;
  run(runId: string): NonNullable<ReturnType<ImportRunService['get']>>;
  count(table: string, where?: string, ...params: Array<string | number>): number;
  close(): void;
}

export const inProcessApkgWorkers = (): WorkerRunner => ({
  async run(request) {
    const data = await runApkgParse(request.payload as ApkgParsePayload);
    return { summary: 'ok', data: { ...data } as unknown as Record<string, unknown> };
  },
  async shutdown() { /* nothing to stop */ },
});

export function ankiWorld(options: { limits?: AnkiImportDeps['limits']; hooks?: AnkiImportDeps['hooks']; batchMax?: number; workers?: WorkerRunner } = {}): AnkiWorld {
  const fx = openCaptureFixture();
  const queued: EnqueueInput[] = [];
  const enqueue = (input: EnqueueInput): { id: string; created: boolean } => { queued.push(input); return { id: `job-${queued.length}`, created: true }; };
  const cards = createCardsService(fx.ctx, { items: fx.items, collections: fx.collections, links: fx.links, itemProperties: fx.structure.itemProperties, docs: fx.docs });
  const workers = options.workers ?? inProcessApkgWorkers();
  const anki = createAnkiImportEngine({
    ctx: fx.ctx, cards, collections: fx.collections, tags: fx.tags, items: fx.items, attachments: fx.attachments, docs: fx.docs, blobs: fx.blobs, workers,
    ...(options.limits === undefined ? {} : { limits: options.limits }), ...(options.hooks === undefined ? {} : { hooks: options.hooks }), ...(options.batchMax === undefined ? {} : { batchMax: options.batchMax }),
  });
  const registry = createImporterRegistry([ankiApkgImporter]);
  const service = createImportRunService(fx.ctx, {
    items: fx.items, collections: fx.collections, tags: fx.tags, attachments: fx.attachments, docs: fx.docs, blobs: fx.blobs, registry, workers, workDir: `${fx.paths.workersDir}/import`, enqueue, anki,
  });
  const world: AnkiWorld = {
    fx, cards, service, queued,
    async previewed(bytes, fileName = 'deck.apkg') {
      const uploadId = await fx.upload(bytes, { name: fileName });
      const id = service.stage({ uploadId, sourceKind: ankiApkgImporter.kind, fileName }, OWNER_PRINCIPAL).id;
      await service.runParse({ runId: id }, 1);
      return id;
    },
    async commit(runId) {
      const digest = service.preview(runId).digest;
      service.startCommit(runId, digest, OWNER_PRINCIPAL);
      await service.runCommit({ runId }, 1);
    },
    async importAll(bytes, fileName) {
      const id = await world.previewed(bytes, fileName);
      await world.commit(id);
      return id;
    },
    run: (runId) => service.get(runId)!,
    count: (table, where, ...params) => fx.count(table, where ?? '', ...params),
    close: () => fx.close(),
  };
  return world;
}
