import * as Y from 'yjs';
import type { InkRecognizerAvailability } from '@dude-devtools/savesphere';
import { currentStrokeHash } from '@dude-devtools/savesphere-doc';
import { InkStore } from '@dude-devtools/savesphere-ink';
import { createJobQueue } from '../../queue/job-queue.js';
import type { JobQueue } from '../../queue/job-queue.js';
import type { AuditInput } from '../../security/audit.js';
import { docFixture, replica } from '../docs/doc-test-helpers.js';
import type { DocFixture, Replica } from '../docs/doc-test-helpers.js';
import { createInkEngineRegistry } from './engine.js';
import type { InkEngineKind, InkEngineRegistry, InkRecognitionEngine } from './engine.js';
import type { OcrEngine } from './ocr-engine.js';
import { createInkRecognitionService } from './ink-recognition-service.js';
import type { InkRecognitionService, InkRecognitionServiceDeps, InkRecognizePayload } from './ink-recognition-service.js';

/** A Hub engine for specs only: nothing is registered in production until Milestones 984 and 985. */
export function fakeEngine(over: Partial<InkRecognitionEngine> & { kind?: InkEngineKind; availability?: InkRecognizerAvailability } = {}): InkRecognitionEngine {
  const { availability = 'ready', ...rest } = over;
  return {
    id: 'fake-ink', version: '1.0', language: 'en', source: 'hub', kind: 'tesseract',
    available: async () => availability,
    recognize: async (set) => ({ lines: [{ text: 'hello world', strokeIds: set.strokes.map((s) => s.id).slice(0, 1) }], confidence: 0.8 }),
    ...rest,
  };
}

/** An OCR engine for specs only: nothing is registered in production until Milestone 985. */
export function fakeOcrEngine(over: Partial<OcrEngine> & { availability?: InkRecognizerAvailability } = {}): OcrEngine {
  const { availability = 'ready', ...rest } = over;
  return {
    id: 'fake-ocr', version: '1.0', language: 'en', source: 'hub', kind: 'tesseract',
    available: async () => availability,
    recognize: async (input) => ({ page: input.page, text: 'recognized words', confidence: 0.9, regions: [] }),
    ...rest,
  };
}

export const penStroke = (id: string, startTime = 1, dx = 0): Parameters<InkStore['add']>[0] => ({
  id, tool: 'pen', brush: 'pressure-pen', size: 2.4, color: 'auto', startTime,
  points: Array.from({ length: 6 }, (_, i) => ({ x: dx + i * 5, y: i * 3, t: i * 8, pressure: 0.5, tilt: 0.7, orientation: 3.9 })),
});

/** Adds an `inkBlock` (block ID `blockId`) to a client replica's note; its strokes go into `ink:<blockId>`. */
export function addInkBlock(r: Replica, blockId: string, strokeIds: readonly string[] = ['s1', 's2']): void {
  r.edit((frag) => {
    const el = new Y.XmlElement('inkBlock');
    frag.insert(frag.length, [el]);
    el.setAttribute('blockId', blockId);
  });
  const store = new InkStore(r.doc, { container: `ink:${blockId}` });
  strokeIds.forEach((id, i) => store.add(penStroke(id, i + 1, i * 40)));
}

export interface RecognitionFixture {
  f: DocFixture;
  queue: JobQueue;
  engines: InkEngineRegistry;
  service: InkRecognitionService;
  audits: AuditInput[];
  /** Creates a note whose body holds one ink block per entry of `blocks` (default one block `ink1` with two strokes), as a client device pushed it. Returns the item ID and the client replica. */
  inkNote(id: string, blocks?: ReadonlyArray<{ blockId: string; strokeIds?: readonly string[] }>): { id: string; client: Replica };
  /** Pushes the client's pending changes to the store as one device update. */
  push(id: string, client: Replica, since?: Uint8Array): void;
  payloadOf(id: string, blockId: string): InkRecognizePayload;
  jobs(): Array<{ kind: string; state: string; payload: InkRecognizePayload; key: string | null }>;
  minutes(n: number): void;
  close(): void;
}

export function openRecognitionFixture(options: { engines?: InkRecognitionEngine[]; docLimits?: { stateBytes?: number; updateBytes?: number; batchBytes?: number }; service?: Partial<InkRecognitionServiceDeps> } = {}): RecognitionFixture {
  const f = docFixture(options.docLimits === undefined ? {} : { limits: options.docLimits });
  const now = (): number => f.clock.t;
  const queue = createJobQueue({ db: f.db, now });
  const engines = createInkEngineRegistry(options.engines ?? []);
  const audits: AuditInput[] = [];
  const service = createInkRecognitionService({ db: f.db, docs: f.store, engines, enqueue: (input) => queue.enqueue(input), audit: (input) => { audits.push(input); }, now, ...options.service });
  const sent = new WeakMap<Replica, Uint8Array>();
  return {
    f, queue, engines, service, audits,
    inkNote(id, blocks = [{ blockId: 'ink1' }]) {
      f.note(id);
      const client = replica();
      for (const block of blocks) addInkBlock(client, block.blockId, block.strokeIds);
      const full = Y.encodeStateAsUpdate(client.doc);
      f.store.applyUpdate(id, full, 'device-a');
      sent.set(client, Y.encodeStateVector(client.doc));
      return { id, client };
    },
    push(id, client, since) {
      f.store.applyUpdate(id, Y.encodeStateAsUpdate(client.doc, since ?? sent.get(client)), 'device-a');
      sent.set(client, Y.encodeStateVector(client.doc));
    },
    payloadOf(id, blockId) {
      const doc = new Y.Doc();
      Y.applyUpdate(doc, f.store.getState(id).state);
      const strokeHash = currentStrokeHash(doc, blockId);
      doc.destroy();
      return { itemId: id, docId: `note-body:${id}`, blockId, strokeHash };
    },
    jobs() {
      const rows = f.db.prepare('SELECT kind, state, payload_json, idempotency_key FROM jobs ORDER BY created_at, rowid').all() as Array<{ kind: string; state: string; payload_json: string; idempotency_key: string | null }>;
      return rows.map((r) => ({ kind: r.kind, state: r.state, payload: JSON.parse(r.payload_json) as InkRecognizePayload, key: r.idempotency_key }));
    },
    minutes: (n) => { f.clock.t += n * 60_000; },
    close: () => f.close(),
  };
}
