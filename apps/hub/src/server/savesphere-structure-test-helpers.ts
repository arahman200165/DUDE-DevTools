import type { BlobStore } from '../blobs/blob-store.js';
import { ensureLayout } from '../config/data-dir.js';
import { openSaveSphereDb } from '../savesphere-db/open.js';
import type { SaveSphereDb } from '../savesphere-db/open.js';
import { createContextAudit, createHubAi } from '../savesphere/ai/index.js';
import type { HubAi, HubAiOptions } from '../savesphere/ai/index.js';
import { createAiPipeline } from '../savesphere/ai/pipeline/pipeline.js';
import type { AiPipeline } from '../savesphere/ai/pipeline/pipeline.js';
import { JOB_KINDS } from '../queue/job-kinds.js';
import { createJobQueue } from '../queue/job-queue.js';
import { createHubSaveSphere } from '../savesphere/docs/wire.js';
import type { HubSaveSphere } from '../savesphere/docs/wire.js';
import { audit } from '../security/audit.js';
import { hubLoggerOptions } from './logger.js';
import { startAuthHub } from './auth-test-helpers.js';
import type { ApiResult, AuthHub, Signed } from './auth-test-helpers.js';
import { enrolled } from './device-test-helpers.js';
import { tempDir } from './test-helpers.js';

/** A real Hub over a real `savesphere.db` with the notes services (which carry the structure services): the harness of the structure route specs (32-SS5, Milestone 1007). */
export interface StructureHub {
  h: AuthHub;
  owner: Signed;
  sdb: SaveSphereDb;
  ss: HubSaveSphere;
  /** The AI foundation over an in-memory key store (`startStructureHub({ ai: true })`, Milestone 1025); undefined otherwise. */
  ai: HubAi | undefined;
  /** The AI pipeline over a real job queue on the same database (`startStructureHub({ ai: true, aiPipeline: true })`, Milestone 1027); undefined otherwise. */
  pipeline: AiPipeline | undefined;
  /** The in-memory provider-key store behind `ai` (provider id to key): what a spec inspects to prove a key was stored and never echoed. */
  keyStore: Map<string, string>;
  bearer: string;
  device: string;
  call(method: string, path: string, body?: unknown, who?: Signed): Promise<ApiResult>;
  ok(method: string, path: string, body?: unknown, status?: number, who?: Signed): Promise<any>;
  rows(sql: string): any[];
  close(): Promise<void>;
}

export const B = '/savesphere';
export const reasonOf = (res: ApiResult): unknown => (res.json as { error?: { reason?: string } }).error?.reason;

export async function startStructureHub(options: { rateLimit?: NonNullable<Parameters<typeof startAuthHub>[0]>['rateLimit']; blobs?: BlobStore; decksExportDir?: string; ai?: boolean; aiPipeline?: boolean; /** The `fetch` and resolver seams of the AI adapters (Milestone 1026). */ aiOptions?: Pick<HubAiOptions, 'fetch' | 'resolveAll'>; logLines?: string[] } = {}): Promise<StructureHub> {
  const root = tempDir('hub-savesphere-structure-');
  const opened = openSaveSphereDb(ensureLayout(root));
  if (opened.status !== 'ready') throw new Error('savesphere.db not ready');
  const sdb = opened.store;
  let h: AuthHub;
  const ss = createHubSaveSphere({ db: sdb.db, hubDb: () => h.hub.hub.db, auditWriter: (input) => audit(h.hub.hub.db, input) });
  const keyStore = new Map<string, string>();
  const queue = createJobQueue({ db: sdb.db, now: ss.notes.ctx.now, kinds: [...JOB_KINDS] });
  const ai = options.ai === true ? createHubAi({ db: sdb.db, audit: createContextAudit(ss.notes.ctx), now: ss.notes.ctx.now, ...(options.aiOptions ?? {}), secrets: { has: (id) => keyStore.has(id), get: (id) => keyStore.get(id) ?? null, put: (id, key) => { keyStore.set(id, key); }, delete: (id) => keyStore.delete(id) } }) : undefined;
  const pipeline = ai !== undefined && options.aiPipeline === true
    ? createAiPipeline({ ctx: ss.notes.ctx, ai, audit: createContextAudit(ss.notes.ctx), enqueue: (input) => queue.enqueue(input), cancelQueued: (kinds, o) => queue.cancelQueued(kinds, o), hubBusy: () => false })
    : undefined;
  h = await startAuthHub({ dataRoot: root, ...(pipeline === undefined ? {} : { saveSphereAiPipeline: { pipeline, maintenance: false as const } }), ...(options.logLines === undefined ? {} : { logger: hubLoggerOptions({ write: (chunk: string) => { options.logLines!.push(chunk); } }, { DUDE_HUB_LOG_LEVEL: 'trace' }) }), ...(ai === undefined ? {} : { saveSphereAi: { ai } }), saveSphereDocs: { store: ss.docs }, saveSphereNotes: { services: ss.notes, ...(options.blobs === undefined ? {} : { blobs: options.blobs }) }, ...(options.decksExportDir === undefined ? {} : { saveSphereDecksExport: { dir: options.decksExportDir } }), ...(options.rateLimit === undefined ? {} : { rateLimit: options.rateLimit }) });
  const owner = await h.signIn();
  const device = (await enrolled(h, owner)).token;
  const bearer = (await h.call('POST', '/auth/owner/bearer', { bearer: device, body: { password: 'a very long password' } })).json.accessToken as string;
  const call = (method: string, path: string, body?: unknown, who: Signed = owner): Promise<ApiResult> =>
    h.call(method, path, { cookie: who.cookie, csrf: who.csrf, ...(body === undefined ? {} : { body }) });
  return {
    h, owner, sdb, ss, ai, pipeline, keyStore, bearer, device, call,
    ok: async (method, path, body, status = 200, who) => {
      const res = await call(method, path, body, who);
      if (res.status !== status) throw new Error(`${method} ${path} -> ${res.status} (wanted ${status}): ${res.raw.body.slice(0, 400)}`);
      return res.json;
    },
    rows: (sql) => sdb.db.prepare(sql).all() as any[],
    close: async () => { await h.close(); ss.docs.dispose(); sdb.close(); },
  };
}
