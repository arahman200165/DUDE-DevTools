import type { MirrorAgentMethod, MirrorAgentMethodMap } from '@dude-devtools/contracts';
import type { DeviceStoreHost } from '../device-store/agent-host';
import { getDeviceStoreHost } from '../device-store/store-client';
import { MirrorPortError } from './mirror-ports';
import type { MirrorAttachmentSource, MirrorGrantStore, MirrorJournalPort, MirrorLibraryItem, MirrorLibraryPort, MirrorLibrarySnapshot } from './mirror-ports';
import { loadDoc, saveDoc } from '../device-store/device-docs';
import type { MirrorGrant } from './mirror-ports';

/**
 * Everything the Markdown mirror asks of the Device Agent (32-SS3, Milestone 919 part B): the journal (main-only `mirror.*` methods, device store migration 0009) and the local SaveSphere replica
 * (`savesphere.*`: ids, titles, notebooks and attachment bytes; never a document). A failure becomes a `MirrorPortError` with a closed code, never a message that could carry a path or text.
 */
const QUICK_TIMEOUT_MS = 30_000;
const SLICE_TIMEOUT_MS = 10 * 60_000;
export const MIRROR_LIBRARY_PAGE = 500;
export const MIRROR_LIBRARY_MAX_ITEMS = 200_000;

type HostGetter = () => DeviceStoreHost | null;
const hostOf = (host: HostGetter): NonNullable<ReturnType<HostGetter>> => {
  const h = host();
  if (h === null) throw new MirrorPortError('agent-unavailable');
  return h;
};

export function createAgentMirrorJournal(host: HostGetter = getDeviceStoreHost): MirrorJournalPort {
  async function call<M extends MirrorAgentMethod>(method: M, params: MirrorAgentMethodMap[M]['params']): Promise<MirrorAgentMethodMap[M]['result']> {
    try { return await hostOf(host).call(method, params, { timeoutMs: QUICK_TIMEOUT_MS }); } catch (error) {
      throw error instanceof MirrorPortError ? error : new MirrorPortError('agent-unavailable');
    }
  }
  return {
    lookup: (grantId, itemIds, options) => call('mirror.journal.lookup', { grantId, itemIds: [...itemIds], ...(options?.withBase === true ? { withBase: true } : {}) }),
    lookupPath: (grantId, path) => call('mirror.journal.lookupPath', { grantId, path }),
    lookupPaths: (grantId, paths) => call('mirror.journal.lookupPaths', { grantId, paths: [...paths] }),
    page: (grantId, after, limit) => call('mirror.journal.page', { grantId, after, limit }),
    attention: (grantId, limit) => call('mirror.journal.attention', { grantId, limit }),
    record: async (grantId, entries) => { await call('mirror.journal.record', { grantId, entries: [...entries] }); },
    forget: async (grantId, itemId) => (await call('mirror.journal.forget', { grantId, ...(itemId === undefined ? {} : { itemId }) })).removed,
    removed: (grantId, after, limit) => call('mirror.journal.removed', { grantId, after, limit }),
    removedAmong: async (itemIds) => (await call('mirror.items.removed', { itemIds: [...itemIds] })).itemIds,
    counts: (grantId) => call('mirror.journal.counts', { grantId }),
    getCursor: (grantId) => call('mirror.cursor.get', { grantId }),
    setCursor: async (grantId, cursor, done) => { await call('mirror.cursor.set', { grantId, cursor, done }); },
  };
}

/** The structure of the local replica: every live note and bookmark with its notebook memberships, and the notebook tree. Pages of 500, bounded at 200,000 items. */
export function createAgentMirrorLibrary(host: HostGetter = getDeviceStoreHost): MirrorLibraryPort {
  return {
    async snapshot(): Promise<MirrorLibrarySnapshot> {
      try {
        const h = hostOf(host);
        const collections = await h.call('savesphere.collections.list', { includeTrashed: true }, { timeoutMs: QUICK_TIMEOUT_MS });
        const notebooks = collections.filter((c) => c.kind === 'notebook').map((c) => ({ id: c.id, name: c.name, parentId: c.parentId, trashed: c.trashedAt !== null }));
        const items: MirrorLibraryItem[] = [];
        let truncated = false;
        for (let offset = 0; ; offset += MIRROR_LIBRARY_PAGE) {
          if (offset >= MIRROR_LIBRARY_MAX_ITEMS) { truncated = true; break; }
          const page = await h.call('savesphere.items.list', { filter: { trashed: false, archived: 'any', sort: 'created', direction: 'asc', limit: MIRROR_LIBRARY_PAGE, offset } }, { timeoutMs: QUICK_TIMEOUT_MS });
          for (const item of page) items.push({ id: item.id, type: item.type, title: item.title, trashed: item.trashedAt !== null, collectionIds: item.collectionIds });
          if (page.length < MIRROR_LIBRARY_PAGE) break;
        }
        return { items, notebooks, truncated };
      } catch (error) {
        throw error instanceof MirrorPortError ? error : new MirrorPortError('replica-unavailable');
      }
    },
  };
}

export function createAgentMirrorAttachments(host: HostGetter = getDeviceStoreHost): MirrorAttachmentSource {
  return {
    async read(attachmentId, start, length) {
      try {
        const slice = await hostOf(host).call('savesphere.attachments.read', { attachmentId, start, length }, { timeoutMs: SLICE_TIMEOUT_MS });
        return { bytes: new Uint8Array(Buffer.from(slice.base64, 'base64')), size: slice.size };
      } catch { return null; }
    },
  };
}

// ---- grants: the device doc `savesphere-mirror` (per device, never synced) --------------------------------------------------------------------------

export const MIRROR_GRANTS_DOC = 'savesphere-mirror';
const GRANT_ID = /^[A-Za-z0-9_-]{1,128}$/;
export const MIRROR_GRANTS_MAX = 8;

/** Decodes the stored doc; an entry that is not a well-formed grant is dropped (never repaired), so a damaged doc can only remove authority, never invent it. */
export function decodeMirrorGrants(raw: unknown): MirrorGrant[] | null {
  if (typeof raw !== 'object' || raw === null || (raw as { version?: unknown }).version !== 1 || !Array.isArray((raw as { grants?: unknown }).grants)) return null;
  const out: MirrorGrant[] = [];
  for (const g of (raw as { grants: unknown[] }).grants.slice(0, MIRROR_GRANTS_MAX)) {
    if (typeof g !== 'object' || g === null) continue;
    const o = g as Record<string, unknown>;
    if (typeof o['id'] !== 'string' || !GRANT_ID.test(o['id']) || typeof o['root'] !== 'string' || o['root'].length < 1 || o['root'].length > 1024 || typeof o['folderName'] !== 'string' || typeof o['grantedAt'] !== 'string') continue;
    const scope = o['scope'] as { all?: unknown; notebookIds?: unknown } | null;
    let parsed: MirrorGrant['scope'] | null = null;
    if (scope !== null && typeof scope === 'object') {
      if (scope.all === true) parsed = { all: true };
      else if (Array.isArray(scope.notebookIds) && scope.notebookIds.length > 0 && scope.notebookIds.length <= 500 && scope.notebookIds.every((id) => typeof id === 'string' && id.length <= 64)) parsed = { notebookIds: [...(scope.notebookIds as string[])] };
    }
    if (parsed === null) continue;
    out.push({ id: o['id'], root: o['root'], folderName: o['folderName'].slice(0, 255), scope: parsed, grantedAt: o['grantedAt'].slice(0, 64) });
  }
  return out;
}

export function createMirrorGrantStore(): MirrorGrantStore {
  return {
    load: () => loadDoc<MirrorGrant[]>(MIRROR_GRANTS_DOC, decodeMirrorGrants, []),
    save: (grants) => saveDoc(MIRROR_GRANTS_DOC, { version: 1, grants }),
  };
}
