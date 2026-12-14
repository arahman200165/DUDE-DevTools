import type { BlobStore } from '../blobs/blob-store.js';
import { ensureLayout } from '../config/data-dir.js';
import { openSaveSphereDb } from '../savesphere-db/open.js';
import type { SaveSphereDb } from '../savesphere-db/open.js';
import { createHubSaveSphere } from '../savesphere/docs/wire.js';
import type { HubSaveSphere } from '../savesphere/docs/wire.js';
import { audit } from '../security/audit.js';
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
  bearer: string;
  device: string;
  call(method: string, path: string, body?: unknown, who?: Signed): Promise<ApiResult>;
  ok(method: string, path: string, body?: unknown, status?: number, who?: Signed): Promise<any>;
  rows(sql: string): any[];
  close(): Promise<void>;
}

export const B = '/savesphere';
export const reasonOf = (res: ApiResult): unknown => (res.json as { error?: { reason?: string } }).error?.reason;

export async function startStructureHub(options: { rateLimit?: NonNullable<Parameters<typeof startAuthHub>[0]>['rateLimit']; blobs?: BlobStore; decksExportDir?: string } = {}): Promise<StructureHub> {
  const root = tempDir('hub-savesphere-structure-');
  const opened = openSaveSphereDb(ensureLayout(root));
  if (opened.status !== 'ready') throw new Error('savesphere.db not ready');
  const sdb = opened.store;
  let h: AuthHub;
  const ss = createHubSaveSphere({ db: sdb.db, hubDb: () => h.hub.hub.db, auditWriter: (input) => audit(h.hub.hub.db, input) });
  h = await startAuthHub({ dataRoot: root, saveSphereDocs: { store: ss.docs }, saveSphereNotes: { services: ss.notes, ...(options.blobs === undefined ? {} : { blobs: options.blobs }) }, ...(options.decksExportDir === undefined ? {} : { saveSphereDecksExport: { dir: options.decksExportDir } }), ...(options.rateLimit === undefined ? {} : { rateLimit: options.rateLimit }) });
  const owner = await h.signIn();
  const device = (await enrolled(h, owner)).token;
  const bearer = (await h.call('POST', '/auth/owner/bearer', { bearer: device, body: { password: 'a very long password' } })).json.accessToken as string;
  const call = (method: string, path: string, body?: unknown, who: Signed = owner): Promise<ApiResult> =>
    h.call(method, path, { cookie: who.cookie, csrf: who.csrf, ...(body === undefined ? {} : { body }) });
  return {
    h, owner, sdb, ss, bearer, device, call,
    ok: async (method, path, body, status = 200, who) => {
      const res = await call(method, path, body, who);
      if (res.status !== status) throw new Error(`${method} ${path} -> ${res.status} (wanted ${status}): ${res.raw.body.slice(0, 400)}`);
      return res.json;
    },
    rows: (sql) => sdb.db.prepare(sql).all() as any[],
    close: async () => { await h.close(); ss.docs.dispose(); sdb.close(); },
  };
}
