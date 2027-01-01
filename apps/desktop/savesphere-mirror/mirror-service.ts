import { basename } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { DesktopMirrorAttentionRow, DesktopMirrorGrantPreview, DesktopMirrorGrantStatus, DesktopMirrorIncomingStatus, DesktopMirrorInitialBatch, DesktopMirrorPushPayload, DesktopMirrorPushResult, DesktopMirrorScope, DesktopMirrorStatus } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import { planMirrorLayout } from '@dude-devtools/savesphere';
import type { MirrorNotebook, MirrorScope } from '@dude-devtools/savesphere';
import { ConfirmationStore, digestOf } from '../mutation-core';
import type { StoredPlanBase } from '../mutation-core';
import { normalizeRoot, resolveInRoot } from '../fs-paths';
import type { MirrorRemovedRecord } from '@dude-devtools/contracts';
import type { MirrorEngine } from './mirror-engine';
import { mirrorRootKey, mirrorRootRefusal, mirrorRootsOverlap } from './mirror-paths';
import { MirrorPortError } from './mirror-ports';
import type { MirrorFs, MirrorGrant, MirrorGrantStore, MirrorJournalPort, MirrorLibraryPort, MirrorLibrarySnapshot } from './mirror-ports';

/**
 * The standing grant and the orchestration around the outgoing engine (32-SS3, Milestone 919 part B, PD-195). No Electron here.
 *
 * **Granting is a previewed two-step action of class `filesystem-write`** (Destructive-Action Contract): `preview` reads the library structure (ids, titles, notebooks) and the folder's names, counts
 * what would be written, writes NOTHING and returns a single-use, 60 second token bound to the calling window and to the counted result (a random nonce makes a new preview replace the old one);
 * only `confirm(token)` creates the grant. A folder that already has a grant is changed the same way: new notebooks mean a new preview and a new confirmation. `revoke` only removes authority, so
 * it is one step; the files stay and nothing is deleted. One grant per folder and device; two grants never overlap. The grant lives in the device doc `savesphere-mirror` (per device, never synced).
 *
 * **The initial sync is driven by the renderer** (only it can turn a document into Markdown: Yjs never enters the main process): `initialSync` hands out the next in-scope item ids that have no journal
 * row, after a cursor kept in the journal, in bounded batches; the renderer pushes them with `push` and reports the last id it finished.
 */

export const MIRROR_CONSEQUENCE_CLASS = 'filesystem-write' as const;
export const MIRROR_TOKEN_TTL_MS = 60_000;
export const MIRROR_PREVIEW_COLLISION_CHECK_MAX = 2000;
export const MIRROR_ID_CACHE_MS = 30_000;
export const MIRROR_ATTENTION_DEFAULT = 20;
export const MIRROR_ATTENTION_MAX = 50;
const MIRROR_REMOVED_PAGE = 200;

/** What the incoming side (Milestone 920) gives the grant: it follows the grants and reports its own status. */
export interface MirrorIncomingHooks {
  attach(grant: MirrorGrant): void;
  detach(grantId: string): void;
  status(grantId: string): { incoming: DesktopMirrorIncomingStatus; tooLarge: number };
}
const SAMPLE_COUNT = 10;
const NAME_SAMPLE_COUNT = 20;

export type MirrorServiceCode = 'bad-request' | 'forbidden' | 'unavailable' | 'not-granted' | 'folder-unusable' | 'overlap' | 'empty' | 'confirmation-required' | 'not-found' | 'too-large' | 'replica-unavailable';
export const MIRROR_SERVICE_MESSAGES: Readonly<Record<MirrorServiceCode, string>> = {
  'bad-request': 'That request was not valid.',
  forbidden: 'Not allowed.',
  unavailable: 'The Markdown mirror is not available.',
  'not-granted': 'Pick the folder with the folder picker first.',
  'folder-unusable': 'That folder cannot be used for the mirror. Choose a regular folder that is not a drive root and not a link.',
  overlap: 'That folder overlaps another mirrored folder.',
  empty: 'There is nothing to mirror.',
  'confirmation-required': 'Preview the folder first. The preview expired or was already used.',
  'not-found': 'That mirror was not found.',
  'too-large': 'Your library is too large to preview here.',
  'replica-unavailable': 'The SaveSphere copy on this device is not ready. Turn it on in Settings, Sync, SaveSphere.',
};
export class MirrorServiceError extends Error {
  constructor(readonly code: MirrorServiceCode) { super(MIRROR_SERVICE_MESSAGES[code]); this.name = 'MirrorServiceError'; }
}

type NormalizedScope = { all: true } | { all?: false; notebookIds: readonly string[] };
interface GrantPlan extends StoredPlanBase { nonce: string; root: string; scope: NormalizedScope; existingId: string | null; files: number; notes: number; bookmarks: number; canvases: number; collisions: number }

export interface MirrorServiceDeps {
  engine: MirrorEngine;
  journal: MirrorJournalPort;
  library: MirrorLibraryPort;
  grants: MirrorGrantStore;
  /** Read-only: only `lstat` is used (folder checks, the preview's collision count). */
  fs: Pick<MirrorFs, 'lstat'>;
  /** The folder was picked in the native dialog this session. */
  isRootGranted(path: string): boolean;
  /** Folders the mirror must never be pointed at (the app's own data directory). */
  forbiddenRoots?(): readonly string[];
  workDevice?(): boolean | Promise<boolean>;
  onChange(): void;
  now?: () => number;
  newId?: () => string;
  yieldNow?(): Promise<void>;
}

const normalizeScope = (scope: DesktopMirrorScope): NormalizedScope => (scope.all === true ? { all: true } : { notebookIds: [...new Set(scope.notebookIds)].sort() });
const toLayoutScope = (scope: NormalizedScope): MirrorScope => (scope.all === true ? { all: true } : { notebookIds: scope.notebookIds });
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;

export function createMirrorService(deps: MirrorServiceDeps) {
  const now = deps.now ?? ((): number => Date.now());
  const newId = deps.newId ?? ((): string => randomUUID().replace(/-/g, ''));
  const yieldNow = deps.yieldNow ?? ((): Promise<void> => new Promise((resolve) => setImmediate(resolve)));
  const confirmations = new ConfirmationStore<GrantPlan>({ tokenTtlMs: MIRROR_TOKEN_TTL_MS, maxPlans: 20, maxTokens: 20 });
  let grants: MirrorGrant[] = [];
  let incomingHooks: MirrorIncomingHooks | null = null;
  let loaded: Promise<void> | null = null;
  const queues = new Map<string, Promise<unknown>>();
  const lastError = new Map<string, DesktopMirrorGrantStatus['lastError']>();
  const idCache = new Map<string, { at: number; ids: string[] }>();

  const ensureLoaded = (): Promise<void> => (loaded ??= deps.grants.load().then((list) => { grants = [...list]; }));
  const planId = (ownerId: number): string => `mirror-grant-${ownerId}`;

  function queued<T>(grantId: string, work: () => Promise<T>): Promise<T> {
    const run = (queues.get(grantId) ?? Promise.resolve()).then(work, work);
    queues.set(grantId, run.catch(() => undefined));
    return run;
  }

  async function snapshotOf(): Promise<MirrorLibrarySnapshot> {
    try { return await deps.library.snapshot(); } catch { throw new MirrorServiceError('replica-unavailable'); }
  }

  /** Validates a folder for a grant: picked this session, absolute, deep enough, not the app's own data, a real directory (never a link). */
  async function checkFolder(rootPath: string, exceptId: string | null): Promise<{ root: string; existing: MirrorGrant | null }> {
    if (!deps.isRootGranted(rootPath)) throw new MirrorServiceError('not-granted');
    const root = normalizeRoot(rootPath);
    if (mirrorRootRefusal(root) !== null) throw new MirrorServiceError('folder-unusable');
    for (const forbidden of deps.forbiddenRoots?.() ?? []) if (mirrorRootsOverlap(root, forbidden)) throw new MirrorServiceError('folder-unusable');
    let stat;
    try { stat = await deps.fs.lstat(root); } catch { stat = null; }
    if (stat === null || stat.kind !== 'dir') throw new MirrorServiceError('folder-unusable');
    const key = mirrorRootKey(root);
    const existing = grants.find((g) => mirrorRootKey(g.root) === key) ?? null;
    for (const other of grants) if (other.id !== (existing?.id ?? exceptId) && mirrorRootsOverlap(root, other.root)) throw new MirrorServiceError('overlap');
    return { root, existing };
  }

  function notebooksInScope(notebooks: readonly MirrorNotebook[], scope: NormalizedScope): MirrorNotebook[] {
    const live = notebooks.filter((n) => n.trashed !== true);
    if (scope.all === true) return live;
    const byId = new Map(live.map((n) => [n.id, n] as const));
    const chosen = new Set(scope.notebookIds);
    return live.filter((n) => {
      let cur: MirrorNotebook | undefined = n;
      for (let hops = 0; cur !== undefined && hops < 32; hops++) {
        if (chosen.has(cur.id)) return true;
        cur = cur.parentId === null ? undefined : byId.get(cur.parentId);
      }
      return false;
    });
  }

  const layoutOf = (snapshot: MirrorLibrarySnapshot, scope: NormalizedScope, root: string) =>
    planMirrorLayout(snapshot.items.map((i) => ({ id: i.id, type: i.type, title: i.title, trashed: i.trashed, collectionIds: i.collectionIds })), snapshot.notebooks, { scope: toLayoutScope(scope), rootPathLength: root.length });

  // ---- the two-step grant ------------------------------------------------------------------------------------------------------------

  async function preview(ownerId: number, params: { rootPath: string; scope: DesktopMirrorScope }): Promise<DesktopMirrorGrantPreview> {
    await ensureLoaded();
    const { root, existing } = await checkFolder(params.rootPath, null);
    const scope = normalizeScope(params.scope);
    const snapshot = await snapshotOf();
    if (snapshot.truncated) throw new MirrorServiceError('too-large');
    if (scope.all !== true) {
      const known = new Set(snapshot.notebooks.filter((n) => n.trashed !== true).map((n) => n.id));
      if (!scope.notebookIds.every((id) => known.has(id))) throw new MirrorServiceError('bad-request');
    }
    const layout = layoutOf(snapshot, scope, root);
    const typeOf = new Map(snapshot.items.map((i) => [i.id, i.type] as const));
    let notes = 0; let bookmarks = 0; let canvases = 0; let fileItems = 0; let lengthened = 0; let flattened = 0;
    for (const file of layout.files) {
      const type = typeOf.get(file.itemId);
      if (type === 'bookmark') bookmarks++; else if (type === 'canvas') canvases++; else if (type === 'file') fileItems++; else notes++;
      if (file.idSuffix.length > 8) lengthened++;
      if (file.flattened) flattened++;
    }
        // collisions: planned paths that already exist in the folder (read-only lstat inside the folder; nothing outside is touched)
    const checkPaths = layout.files.slice(0, MIRROR_PREVIEW_COLLISION_CHECK_MAX);
    let collisions = 0;
    for (let i = 0; i < checkPaths.length; i++) {
      const absolute = resolveInRoot(root, checkPaths[i]!.path);
      try { if (absolute === null || (await deps.fs.lstat(absolute)) !== null) collisions++; } catch { collisions++; } // an unreadable path counts as occupied
      if (i % 200 === 199) await yieldNow();
    }
    const scoped = notebooksInScope(snapshot.notebooks, scope);
    const id = planId(ownerId);
    const expires = now() + MIRROR_TOKEN_TTL_MS;
    const nonce = randomUUID();
    confirmations.deletePlan(id);
    const plan: GrantPlan = {
      id, ownerId, expires, nonce, root, scope, existingId: existing?.id ?? null, files: layout.files.length, notes, bookmarks, canvases, collisions,
      digest: digestOf({ nonce, root, scope, existingId: existing?.id ?? null, files: layout.files.length, notes, bookmarks, canvases, collisions }),
    };
    confirmations.addPlan(plan);
    const issued = confirmations.issueToken(ownerId, id);
    if (!issued.ok) throw new MirrorServiceError('confirmation-required');
    return {
      token: issued.token, expiresAt: issued.expiresAt, folderName: basename(root) || root, change: existing !== null, scope: scope.all === true ? { all: true } : { notebookIds: scope.notebookIds },
      notebookCount: scoped.length, notebookNames: scoped.slice(0, NAME_SAMPLE_COUNT).map((n) => n.name), files: layout.files.length, notes, bookmarks, canvases, fileItems, collisions,
      collisionsChecked: checkPaths.length, lengthenedNames: lengthened, flattened, samples: layout.files.slice(0, SAMPLE_COUNT).map((f) => f.path), truncated: layout.files.length > MIRROR_PREVIEW_COLLISION_CHECK_MAX,
      consequence: MIRROR_CONSEQUENCE_CLASS,
    };
  }

  async function confirm(ownerId: number, token: unknown): Promise<DesktopMirrorStatus> {
    await ensureLoaded();
    let plan: GrantPlan;
    try { plan = confirmations.consume(ownerId, planId(ownerId), token); } catch { throw new MirrorServiceError('confirmation-required'); }
    confirmations.deletePlan(plan.id);
    if (digestOf({ nonce: plan.nonce, root: plan.root, scope: plan.scope, existingId: plan.existingId, files: plan.files, notes: plan.notes, bookmarks: plan.bookmarks, canvases: plan.canvases, collisions: plan.collisions }) !== plan.digest) throw new MirrorServiceError('confirmation-required');
    // the world may have moved since the preview: check the folder and the grants again
    const { root, existing } = await checkFolder(plan.root, plan.existingId);
    if ((existing?.id ?? null) !== plan.existingId) throw new MirrorServiceError('confirmation-required');
    const grant: MirrorGrant = { id: existing?.id ?? newId(), root, folderName: basename(root) || root, scope: plan.scope, grantedAt: existing?.grantedAt ?? new Date(now()).toISOString() };
    grants = existing === null ? [...grants, grant] : grants.map((g) => (g.id === grant.id ? grant : g));
    await deps.grants.save(grants);
    idCache.delete(grant.id);
    lastError.delete(grant.id);
    try { await deps.journal.setCursor(grant.id, null, false); } catch { lastError.set(grant.id, 'agent-unavailable'); }
    incomingHooks?.attach(grant); // a changed scope restarts the watch with the new grant
    deps.onChange();
    return status();
  }

  async function revoke(grantId: string): Promise<DesktopMirrorStatus> {
    await ensureLoaded();
    if (!SAFE_ID.test(grantId) || !grants.some((g) => g.id === grantId)) throw new MirrorServiceError('not-found');
    grants = grants.filter((g) => g.id !== grantId);
    await deps.grants.save(grants);
    incomingHooks?.detach(grantId);
    deps.engine.forgetGrant(grantId);
    idCache.delete(grantId);
    lastError.delete(grantId);
    queues.delete(grantId);
    try { await deps.journal.forget(grantId); } catch { /* an orphaned journal is harmless and cleared by the next Clear data */ }
    deps.onChange();
    return status();
  }

  // ---- outgoing writes -----------------------------------------------------------------------------------------------------------------

  async function push(payload: DesktopMirrorPushPayload): Promise<DesktopMirrorPushResult> {
    await ensureLoaded();
    // a push built before the item was vaulted or permanently removed must not write its copies again
    const gone = await deps.journal.removedAmong([payload.itemId]).catch(() => []);
    if (gone.length > 0) return { grants: grants.map((g) => ({ grantId: g.id, outcome: 'skipped' as const, reason: 'not-mirrored' })) };
    const results: Array<DesktopMirrorPushResult['grants'][number]> = [];
    for (const grant of [...grants]) {
      const result = await queued(grant.id, async () => {
        if (!grants.some((g) => g.id === grant.id)) return { outcome: 'skipped' as const, reason: 'revoked' };
        try {
          const outcome = await deps.engine.push(grant, payload);
          if (outcome.outcome === 'refused') {
            const reason = outcome.reason;
            lastError.set(grant.id, reason === 'folder-unavailable' ? 'folder-unavailable' : reason === 'recycle-unavailable' ? 'recycle-unavailable' : 'write-failed');
          } else if (outcome.outcome === 'written' || outcome.outcome === 'moved' || outcome.outcome === 'recycled') lastError.delete(grant.id);
          return outcome;
        } catch (error) {
          if (error instanceof MirrorPortError) { lastError.set(grant.id, 'agent-unavailable'); return { outcome: 'refused' as const, reason: 'agent-unavailable' }; }
          lastError.set(grant.id, 'write-failed');
          return { outcome: 'refused' as const, reason: 'write-failed' };
        }
      });
      results.push({ grantId: grant.id, outcome: result.outcome, ...(result.reason === undefined ? {} : { reason: result.reason }) });
    }
    deps.onChange();
    return { grants: results };
  }

  /**
   * Deletes the copies of items that were moved to the vault or permanently removed (Milestone 1116). Driven by the journal, so a removal made while the app was closed is found too. An item that is only missing from the
   * replica is never listed (`journal.removed`). A failure is tried again at the next sweep.
   */
  async function sweepRemoved(): Promise<void> {
    await ensureLoaded();
    let handled = 0;
    for (const grant of [...grants]) {
      await queued(grant.id, async () => {
        let after: string | null = null;
        do {
          const page: { entries: MirrorRemovedRecord[]; next: string | null } = await deps.journal.removed(grant.id, after, MIRROR_REMOVED_PAGE);
          for (const row of page.entries) {
            if (!grants.some((g) => g.id === grant.id)) return;
            const result = await deps.engine.removeCopies(grant, row);
            if (result.outcome === 'removed' || row.reason !== 'removed-kept') handled += 1;
          }
          after = page.next;
        } while (after !== null);
      }).catch(() => undefined);
    }
    if (handled > 0) deps.onChange();
  }

  // ---- initial sync ----------------------------------------------------------------------------------------------------------------------

  async function inScopeIds(grant: MirrorGrant): Promise<string[]> {
    const cached = idCache.get(grant.id);
    if (cached !== undefined && now() - cached.at < MIRROR_ID_CACHE_MS) return cached.ids;
    const snapshot = await snapshotOf();
    const ids = layoutOf(snapshot, grant.scope as NormalizedScope, grant.root).files.map((f) => f.itemId).sort();
    idCache.set(grant.id, { at: now(), ids });
    return ids;
  }

  async function initialSync(params: { grantId: string; completedThrough?: string; limit: number; restart: boolean }): Promise<DesktopMirrorInitialBatch> {
    await ensureLoaded();
    const grant = grants.find((g) => g.id === params.grantId);
    if (grant === undefined) throw new MirrorServiceError('not-found');
    return queued(grant.id, async () => {
      try {
        if (params.restart) { idCache.delete(grant.id); await deps.journal.setCursor(grant.id, null, false); }
        else if (params.completedThrough !== undefined) await deps.journal.setCursor(grant.id, params.completedThrough, false);
        const cursor = await deps.journal.getCursor(grant.id);
        const ids = await inScopeIds(grant);
        const start = cursor.cursor === null ? 0 : lowerBound(ids, cursor.cursor, true);
        const pending: string[] = [];
        let index = start;
        while (index < ids.length && pending.length < params.limit) {
          const chunk = ids.slice(index, index + 200);
          const known = new Set((await deps.journal.lookup(grant.id, chunk)).map((r) => r.itemId));
          for (let i = 0; i < chunk.length && pending.length < params.limit; i++) { if (!known.has(chunk[i]!)) pending.push(chunk[i]!); index += 1; }
          await yieldNow();
        }
        const done = index >= ids.length && pending.length === 0;
        if (done && !cursor.done) await deps.journal.setCursor(grant.id, cursor.cursor, true);
        deps.onChange();
        return { itemIds: pending, processed: Math.min(start, ids.length), total: ids.length, done };
      } catch (error) {
        if (error instanceof MirrorServiceError) throw error;
        if (error instanceof MirrorPortError) { lastError.set(grant.id, 'agent-unavailable'); throw new MirrorServiceError('unavailable'); }
        throw new MirrorServiceError('unavailable');
      }
    });
  }

  // ---- status ----------------------------------------------------------------------------------------------------------------------------

  async function grantStatus(grant: MirrorGrant, workDevice: boolean): Promise<DesktopMirrorGrantStatus> {
    let folderAvailable = true;
    try { const stat = await deps.fs.lstat(grant.root); folderAvailable = stat !== null && stat.kind === 'dir'; } catch { folderAvailable = false; }
    let counts = { written: 0, 'needs-attention': 0, recycled: 0, released: 0, gone: 0 } as Record<string, number>;
    let conflicts = 0;
    let lastWrittenAt: number | null = null;
    let cursorDone = false;
    let error = lastError.get(grant.id) ?? null;
    try {
      const c = await deps.journal.counts(grant.id);
      counts = { ...c.byState };
      conflicts = c.byReason?.conflict ?? 0;
      lastWrittenAt = c.lastWrittenAt;
      cursorDone = (await deps.journal.getCursor(grant.id)).done;
    } catch { error = 'agent-unavailable'; }
    const cached = idCache.get(grant.id);
    const processed = (counts['written'] ?? 0) + (counts['needs-attention'] ?? 0) + (counts['recycled'] ?? 0) + (counts['released'] ?? 0) + (counts['gone'] ?? 0);
    const watch = incomingHooks?.status(grant.id) ?? { incoming: { phase: 'off' as const, pending: 0, lastScanAt: null, progress: null, lastError: null }, tooLarge: 0 };
    return {
      grantId: grant.id, folderName: grant.folderName, scope: grant.scope.all === true ? { all: true } : { notebookIds: [...(grant.scope as { notebookIds: readonly string[] }).notebookIds] }, grantedAt: grant.grantedAt,
      phase: !folderAvailable ? 'unavailable' : cursorDone ? 'idle' : 'catching-up', folderAvailable, written: counts['written'] ?? 0, needsAttention: counts['needs-attention'] ?? 0,
      recycled: counts['recycled'] ?? 0, released: counts['released'] ?? 0, gone: counts['gone'] ?? 0, conflicts, tooLarge: watch.tooLarge, incoming: watch.incoming, lastWrittenAt: lastWrittenAt === null ? null : new Date(lastWrittenAt).toISOString(),
      initialSync: { done: cursorDone, processed, total: cached === undefined ? null : cached.ids.length }, workDevice,
      lastError: !folderAvailable ? 'folder-unavailable' : error,
    };
  }

  async function status(): Promise<DesktopMirrorStatus> {
    await ensureLoaded();
    const work = (await deps.workDevice?.()) === true;
    return { grants: await Promise.all(grants.map((g) => grantStatus(g, work))) };
  }

  // ---- incoming (Milestone 920) ------------------------------------------------------------------------------------------------------------

  /** The needs-attention rows of a grant as data (conflicts first). */
  async function attention(grantId: string, limit: number): Promise<{ entries: DesktopMirrorAttentionRow[]; total: number }> {
    await ensureLoaded();
    if (!SAFE_ID.test(grantId) || !grants.some((g) => g.id === grantId)) throw new MirrorServiceError('not-found');
    try {
      const page = await deps.journal.attention(grantId, Math.min(Math.max(1, limit), MIRROR_ATTENTION_MAX));
      const rows = page.entries.map((e) => ({ itemId: e.itemId, path: e.path, reason: e.reason, conflictPath: e.conflictPath, at: new Date(e.writtenAt).toISOString() }));
      rows.sort((a, b) => Number(b.reason === 'conflict') - Number(a.reason === 'conflict'));
      return { entries: rows, total: page.total };
    } catch { throw new MirrorServiceError('unavailable'); }
  }

  /** The absolute path of an item's conflict copy, resolved HERE from the journal (the renderer never supplies a path); null when there is none or it is gone. */
  async function conflictFile(grantId: string, itemId: string): Promise<string | null> {
    await ensureLoaded();
    const grant = grants.find((g) => g.id === grantId);
    if (grant === undefined || !SAFE_ID.test(itemId)) throw new MirrorServiceError('not-found');
    let row;
    try { row = (await deps.journal.lookup(grantId, [itemId]))[0]; } catch { throw new MirrorServiceError('unavailable'); }
    if (row === undefined || row.conflictPath === null) return null;
    const absolute = resolveInRoot(grant.root, row.conflictPath);
    if (absolute === null) return null;
    try { const stat = await deps.fs.lstat(absolute); return stat !== null && stat.kind === 'file' ? absolute : null; } catch { return null; }
  }

  /** Starts the incoming side of every grant (the app started, or the Agent came back). */
  async function startIncoming(): Promise<void> {
    await ensureLoaded();
    for (const grant of grants) incomingHooks?.attach(grant);
  }

  return {
    preview, confirm, revoke, push, sweepRemoved, initialSync, status, attention, conflictFile, startIncoming,
    /** Runs `work` after everything queued for the grant (the outgoing pushes and the incoming answers share one queue). */
    exclusive: <T>(grantId: string, work: () => Promise<T>): Promise<T> => queued(grantId, work),
    setIncoming(hooks: MirrorIncomingHooks): void { incomingHooks = hooks; },
    /** The incoming side's own status moved (it asks for a status broadcast). */
    notifyStatus(): void { deps.onChange(); },
    grantsSnapshot: async (): Promise<readonly MirrorGrant[]> => { await ensureLoaded(); return grants; },
  };
}

/** The index of the first element greater than `value` (`after`) or not less than it. */
function lowerBound(sorted: readonly string[], value: string, after: boolean): number {
  let lo = 0; let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const less = after ? sorted[mid]! <= value : sorted[mid]! < value;
    if (less) lo = mid + 1; else hi = mid;
  }
  return lo;
}

export type MirrorService = ReturnType<typeof createMirrorService>;
