import { SHARING_LIMITS, isGuestAiPolicy, isShareableItemType, parseShareTarget, parseStoredCapabilities, shareState, validateShareCapabilities } from '@dude-devtools/savesphere';
import type { GuestAiPolicy, ShareCapability, ShareTarget, ShareTargetKind } from '@dude-devtools/savesphere';
import type { Db } from '@dude-devtools/sqlite-store';
import { SaveSphereError, auditEvent, commit, iso } from '../context.js';
import type { SaveSphereActor, SaveSphereContext } from '../context.js';
import { purgeForPolicyChange } from './ai-purge.js';
import { readSharingSettings } from './sharing-settings.js';

/**
 * Shares, their explicit members (included items) and their guests (32-SS6, Milestone 1056, PD-271 to PD-273): the writes over `savesphere.db`. Owner only; the routes (`server/routes/savesphere-sharing.ts`) check the
 * credential, so nothing here does. Each write is one transaction with its `audit_outbox` row (PD-281: share create, change and revoke are lifecycle events). A share is ended by `revoked_at`, never deleted. What a
 * share REACHES is not decided here: `grant-resolver.ts` is the only reader for guests.
 */
export interface ShareRecord {
  id: string;
  target: ShareTarget;
  capabilities: ShareCapability[];
  aiPolicy: GuestAiPolicy;
  expiresAt: string | null;
  includedItemIds: string[];
  memberGuestIds: string[];
  revision: number;
  createdAt: string;
  updatedAt: string;
  revokedAt: string | null;
}

export interface ShareRow {
  id: string;
  target_kind: ShareTargetKind;
  item_id: string | null;
  collection_id: string | null;
  saved_search_id: string | null;
  view_id: string | null;
  capabilities: string;
  ai_policy: GuestAiPolicy;
  expires_at: string | null;
  revision: number;
  created_at: string;
  updated_at: string;
  revoked_at: string | null;
}

export const SHARE_COLUMNS = 'id, target_kind, item_id, collection_id, saved_search_id, view_id, capabilities, ai_policy, expires_at, revision, created_at, updated_at, revoked_at';

export interface CreateShareInput {
  target: ShareTarget;
  capabilities: readonly ShareCapability[];
  /** Omitted: the owner's global default. */
  aiPolicy?: GuestAiPolicy;
  expiresAt?: string | null;
  includedItemIds?: readonly string[];
  memberGuestIds?: readonly string[];
}

export interface UpdateShareInput {
  basedOnRevision: number;
  capabilities?: readonly ShareCapability[];
  aiPolicy?: GuestAiPolicy;
  expiresAt?: string | null;
  includedItemIds?: readonly string[];
  memberGuestIds?: readonly string[];
}

export interface ShareServiceOptions {
  /** Whether `guestId` names a guest that is not revoked (`dude-devtools.db`; the two databases are never attached). */
  isLiveGuest(guestId: string): boolean;
  /** A share's AI policy changed: these items may hold vectors it no longer allows (PD-280). */
  onAiPurge?(itemIds: readonly string[]): void;
}

export interface ShareService {
  get(id: string): ShareRecord | undefined;
  list(): ShareRecord[];
  create(input: CreateShareInput, actor: SaveSphereActor): ShareRecord;
  /**
   * `confirmWidening` (here, `addMembers` and `addIncludedItems`) is called, inside the transaction and before anything is written, when the change gives anyone more than the stored share does
   * (`widensShare`); it throws to refuse, so the route's password check holds for the very row it changes.
   */
  update(id: string, input: UpdateShareInput, actor: SaveSphereActor, confirmWidening?: () => void): ShareRecord;
  /** Ends a share. Already revoked is a no-op. */
  revoke(id: string, actor: SaveSphereActor): ShareRecord;
  addMembers(id: string, guestIds: readonly string[], actor: SaveSphereActor, confirmWidening?: () => void): ShareRecord;
  /** A redeemed invite takes effect: adds the guest to each of these shares that still exists and is not revoked. */
  joinInvited(guestId: string, shareIds: readonly string[], actor: SaveSphereActor): void;
  removeMembers(id: string, guestIds: readonly string[], actor: SaveSphereActor): ShareRecord;
  addIncludedItems(id: string, itemIds: readonly string[], actor: SaveSphereActor, confirmWidening?: () => void): ShareRecord;
  removeIncludedItems(id: string, itemIds: readonly string[], actor: SaveSphereActor): ShareRecord;
  /** The live shares a guest is a member of. */
  shareIdsOf(guestId: string): string[];
  /** Takes a removed guest out of every share that is not revoked. */
  removeGuest(guestId: string, actor: SaveSphereActor): void;
}

export function targetOf(row: Pick<ShareRow, 'target_kind' | 'item_id' | 'collection_id' | 'saved_search_id' | 'view_id'>): ShareTarget {
  if (row.target_kind === 'task-list') {
    return row.collection_id !== null ? { kind: 'task-list', source: 'notebook', id: row.collection_id } : { kind: 'task-list', source: 'view', id: row.view_id! };
  }
  return { kind: row.target_kind, id: (row.item_id ?? row.collection_id ?? row.saved_search_id ?? row.view_id)! };
}

const invalid = (message: string): SaveSphereError => new SaveSphereError('invalid', message);
const present = (db: Db, sql: string, id: string): boolean => db.prepare(sql).get(id) !== undefined;

/** An item that may be shared or published now, else 404 or 400: a share's and a link's included items. */
export function requireShareableItem(db: Db, itemId: string): void {
  const row = db.prepare('SELECT type, trashed_at FROM items WHERE id = ?').get(itemId) as { type: string; trashed_at: string | null } | undefined;
  if (row === undefined || row.trashed_at !== null) throw new SaveSphereError('not-found', 'That item does not exist.');
  if (!isShareableItemType(row.type)) throw invalid('That kind of item cannot be shared.');
}

function requireNotebook(db: Db, collectionId: string): void {
  if (!present(db, 'SELECT 1 FROM collections WHERE id = ? AND trashed_at IS NULL', collectionId)) throw new SaveSphereError('not-found', 'That notebook does not exist.');
  if (present(db, 'SELECT 1 FROM saved_searches WHERE smart_collection_of = ? AND deleted_at IS NULL AND conflict_of IS NULL', collectionId)) throw invalid('A smart collection is shared through its saved search.');
}

/** A target that may be shared or published now, else 404 or 400 (PD-271): used by shares and public links. */
export function checkShareTarget(db: Db, target: ShareTarget): void {
  switch (target.kind) {
    case 'item': requireShareableItem(db, target.id); return;
    case 'notebook': requireNotebook(db, target.id); return;
    case 'saved-search':
      if (!present(db, 'SELECT 1 FROM saved_searches WHERE id = ? AND deleted_at IS NULL', target.id)) throw new SaveSphereError('not-found', 'That saved search does not exist.');
      return;
    case 'view':
      if (!present(db, 'SELECT 1 FROM views WHERE id = ? AND deleted_at IS NULL', target.id)) throw new SaveSphereError('not-found', 'That view does not exist.');
      return;
    case 'task-list':
      if (target.source === 'notebook') requireNotebook(db, target.id);
      else if (!present(db, 'SELECT 1 FROM views WHERE id = ? AND deleted_at IS NULL', target.id)) throw new SaveSphereError('not-found', 'That view does not exist.');
      return;
  }
}

/** Which of the four typed target columns holds the id. */
export function shareTargetColumn(target: ShareTarget): 'item_id' | 'collection_id' | 'saved_search_id' | 'view_id' {
  return target.kind === 'item' ? 'item_id'
    : target.kind === 'saved-search' ? 'saved_search_id'
      : target.kind === 'view' || (target.kind === 'task-list' && target.source === 'view') ? 'view_id' : 'collection_id';
}

/** How much a guest AI policy lets providers read: a higher number is a looser protection. */
export const AI_POLICY_OPENNESS: Readonly<Record<GuestAiPolicy, number>> = { excluded: 0, read: 1, full: 2 };

const addsTo = (have: readonly string[], wanted: readonly string[] | undefined): boolean => {
  const set = new Set(have);
  return wanted?.some((value) => !set.has(value)) ?? false;
};

/** Whether a change to a share gives anyone more: a new capability, member or included item, a later expiry (none at all is the latest) or a looser AI policy. */
function widensShare(current: ShareRecord, input: Omit<UpdateShareInput, 'basedOnRevision'>): boolean {
  const until = (value: string | null): number => (value === null ? Number.POSITIVE_INFINITY : Date.parse(value));
  return addsTo(current.capabilities, input.capabilities)
    || addsTo(current.memberGuestIds, input.memberGuestIds)
    || addsTo(current.includedItemIds, input.includedItemIds)
    || (input.expiresAt !== undefined && until(input.expiresAt) > until(current.expiresAt))
    || (input.aiPolicy !== undefined && AI_POLICY_OPENNESS[input.aiPolicy] > AI_POLICY_OPENNESS[current.aiPolicy]);
}

export function createShareService(ctx: SaveSphereContext, options: ShareServiceOptions): ShareService {
  const { db } = ctx;

  const rowOf = (id: string): ShareRow | undefined => db.prepare(`SELECT ${SHARE_COLUMNS} FROM shares WHERE id = ?`).get(id) as ShareRow | undefined;
  const requireRow = (id: string): ShareRow => {
    const row = rowOf(id);
    if (row === undefined) throw new SaveSphereError('not-found', 'That share does not exist.');
    return row;
  };
  const includedOf = (id: string): string[] => (db.prepare('SELECT item_id FROM share_included_items WHERE share_id = ? ORDER BY added_at, item_id').all(id) as unknown as Array<{ item_id: string }>).map((r) => r.item_id);
  const membersOf = (id: string): string[] => (db.prepare('SELECT guest_id FROM share_members WHERE share_id = ? ORDER BY added_at, guest_id').all(id) as unknown as Array<{ guest_id: string }>).map((r) => r.guest_id);
  const recordOf = (row: ShareRow): ShareRecord => ({
    id: row.id, target: targetOf(row), capabilities: parseStoredCapabilities(row.capabilities), aiPolicy: row.ai_policy, expiresAt: row.expires_at,
    includedItemIds: includedOf(row.id), memberGuestIds: membersOf(row.id), revision: row.revision, createdAt: row.created_at, updatedAt: row.updated_at, revokedAt: row.revoked_at,
  });

  function capabilitiesOf(values: readonly ShareCapability[]): string {
    const set = validateShareCapabilities(values);
    if (set === null) throw invalid('The capabilities are not valid.');
    return JSON.stringify(set);
  }

  function policyOf(value: GuestAiPolicy): GuestAiPolicy {
    if (!isGuestAiPolicy(value)) throw invalid('The AI policy is not valid.');
    return value;
  }

  function expiryOf(value: string | null | undefined, at: number): string | null {
    if (value === null || value === undefined) return null;
    const ms = Date.parse(value);
    if (!Number.isFinite(ms) || ms <= at) throw invalid('The expiry must be a time in the future.');
    return iso(ms);
  }

  const distinct = (ids: readonly string[]): string[] => [...new Set(ids)];

  function checkLiveLimit(at: number, excluding?: string): void {
    const rows = db.prepare('SELECT id, expires_at, revoked_at FROM shares WHERE revoked_at IS NULL').all() as unknown as Array<{ id: string; expires_at: string | null; revoked_at: string | null }>;
    const live = rows.filter((r) => r.id !== excluding && shareState({ expiresAt: r.expires_at, revokedAt: r.revoked_at }, at) === 'live').length;
    if (live >= SHARING_LIMITS.shares) throw new SaveSphereError('limit-exceeded', `At most ${SHARING_LIMITS.shares} shares can be live.`);
  }

  function insertIncluded(shareId: string, itemIds: readonly string[], at: number): number {
    const insert = db.prepare('INSERT INTO share_included_items(share_id, item_id, added_at) VALUES(?, ?, ?) ON CONFLICT DO NOTHING');
    let added = 0;
    for (const itemId of distinct(itemIds)) {
      requireShareableItem(db, itemId);
      added += Number(insert.run(shareId, itemId, iso(at)).changes);
    }
    const n = Number((db.prepare('SELECT COUNT(*) AS n FROM share_included_items WHERE share_id = ?').get(shareId) as { n: number | bigint }).n);
    if (n > SHARING_LIMITS.includedItemsPerShare) throw new SaveSphereError('limit-exceeded', `A share includes at most ${SHARING_LIMITS.includedItemsPerShare} items.`);
    return added;
  }

  function insertMembers(shareId: string, guestIds: readonly string[], at: number): number {
    const insert = db.prepare('INSERT INTO share_members(share_id, guest_id, added_at) VALUES(?, ?, ?) ON CONFLICT DO NOTHING');
    let added = 0;
    for (const guestId of distinct(guestIds)) {
      if (!options.isLiveGuest(guestId)) throw new SaveSphereError('not-found', 'That guest does not exist.');
      added += Number(insert.run(shareId, guestId, iso(at)).changes);
    }
    const n = Number((db.prepare('SELECT COUNT(*) AS n FROM share_members WHERE share_id = ?').get(shareId) as { n: number | bigint }).n);
    if (n > SHARING_LIMITS.guests) throw new SaveSphereError('limit-exceeded', `A share has at most ${SHARING_LIMITS.guests} guests.`);
    return added;
  }

  function audited(row: ShareRow, event: 'share.created' | 'share.updated' | 'share.revoked', actor: SaveSphereActor, at: number): void {
    const count = (table: string): number => Number((db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE share_id = ?`).get(row.id) as { n: number | bigint }).n);
    auditEvent(ctx, {
      event, actor, at, dedupeKey: `${event}:${row.id}:${row.revision}`,
      detail: { shareId: row.id, targetKind: row.target_kind, revision: row.revision, guests: count('share_members'), includedItems: count('share_included_items') },
    });
  }

  /** A change to a share that is not revoked: `apply` returns false when nothing changed (no revision, no audit). */
  function change(id: string, actor: SaveSphereActor, apply: (row: ShareRow, at: number) => boolean): ShareRecord {
    return commit(ctx, () => {
      const row = requireRow(id);
      if (row.revoked_at !== null) throw invalid('That share has been revoked.');
      const at = ctx.now();
      if (!apply(row, at)) return recordOf(row);
      db.prepare('UPDATE shares SET revision = revision + 1, updated_at = ? WHERE id = ?').run(iso(at), id);
      const next = requireRow(id);
      audited(next, 'share.updated', actor, at);
      return recordOf(next);
    });
  }

  const sharesOfGuest = (guestId: string): Array<{ id: string; expires_at: string | null }> =>
    db.prepare('SELECT s.id, s.expires_at FROM share_members m JOIN shares s ON s.id = m.share_id WHERE m.guest_id = ? AND s.revoked_at IS NULL ORDER BY s.created_at, s.id').all(guestId) as unknown as Array<{ id: string; expires_at: string | null }>;

  const removeMembers: ShareService['removeMembers'] = (id, guestIds, actor) => change(id, actor, () => {
    const remove = db.prepare('DELETE FROM share_members WHERE share_id = ? AND guest_id = ?');
    return distinct(guestIds).reduce((n, guestId) => n + Number(remove.run(id, guestId).changes), 0) > 0;
  });

  return {
    get(id) {
      const row = rowOf(id);
      return row === undefined ? undefined : recordOf(row);
    },

    list: () => (db.prepare(`SELECT ${SHARE_COLUMNS} FROM shares ORDER BY created_at, id`).all() as unknown as ShareRow[]).map(recordOf),

    create(input, actor) {
      const target = parseShareTarget(input.target);
      if (target === null) throw invalid('The share target is not valid.');
      return commit(ctx, () => {
        const at = ctx.now();
        checkShareTarget(db, target);
        checkLiveLimit(at);
        const id = ctx.newId();
        const column = shareTargetColumn(target);
        const aiPolicy = policyOf(input.aiPolicy ?? readSharingSettings(db).aiGuestDefault);
        db.prepare(`INSERT INTO shares(id, target_kind, ${column}, capabilities, ai_policy, expires_at, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(id, target.kind, target.id, capabilitiesOf(input.capabilities), aiPolicy, expiryOf(input.expiresAt, at), iso(at), iso(at));
        insertIncluded(id, input.includedItemIds ?? [], at);
        insertMembers(id, input.memberGuestIds ?? [], at);
        const row = requireRow(id);
        audited(row, 'share.created', actor, at);
        return recordOf(row);
      });
    },

    update(id, input, actor, confirmWidening) {
      let purged: string[] = [];
      const record = change(id, actor, (row, at) => {
        if (row.revision !== input.basedOnRevision) throw new SaveSphereError('stale-revision', 'The share changed since it was read.');
        if (confirmWidening !== undefined && widensShare(recordOf(row), input)) confirmWidening();
        if (input.capabilities !== undefined) db.prepare('UPDATE shares SET capabilities = ? WHERE id = ?').run(capabilitiesOf(input.capabilities), id);
        if (input.aiPolicy !== undefined && input.aiPolicy !== row.ai_policy) {
          db.prepare('UPDATE shares SET ai_policy = ? WHERE id = ?').run(policyOf(input.aiPolicy), id);
          purged = purgeForPolicyChange(ctx, id);
        }
        if (input.expiresAt !== undefined) {
          const expiresAt = expiryOf(input.expiresAt, at);
          // Giving an expired share time again makes it live, so it counts against the limit again.
          if (shareState({ expiresAt: row.expires_at, revokedAt: null }, at) !== 'live') checkLiveLimit(at, id);
          db.prepare('UPDATE shares SET expires_at = ? WHERE id = ?').run(expiresAt, id);
        }
        if (input.includedItemIds !== undefined) {
          // Items already included are kept as they are (one of them may be in the trash), so only new ones are checked.
          const wanted = new Set(input.includedItemIds);
          const have = new Set(includedOf(id));
          const remove = db.prepare('DELETE FROM share_included_items WHERE share_id = ? AND item_id = ?');
          for (const itemId of have) if (!wanted.has(itemId)) remove.run(id, itemId);
          insertIncluded(id, [...wanted].filter((itemId) => !have.has(itemId)), at);
        }
        if (input.memberGuestIds !== undefined) {
          const wanted = new Set(input.memberGuestIds);
          const have = new Set(membersOf(id));
          const remove = db.prepare('DELETE FROM share_members WHERE share_id = ? AND guest_id = ?');
          for (const guestId of have) if (!wanted.has(guestId)) remove.run(id, guestId);
          insertMembers(id, [...wanted].filter((guestId) => !have.has(guestId)), at);
        }
        return true;
      });
      if (purged.length > 0) options.onAiPurge?.(purged);
      return record;
    },

    revoke(id, actor) {
      return commit(ctx, () => {
        const row = requireRow(id);
        if (row.revoked_at !== null) return recordOf(row);
        const at = ctx.now();
        db.prepare('UPDATE shares SET revoked_at = ?, revision = revision + 1, updated_at = ? WHERE id = ?').run(iso(at), iso(at), id);
        const next = requireRow(id);
        audited(next, 'share.revoked', actor, at);
        return recordOf(next);
      });
    },

    addMembers: (id, guestIds, actor, confirmWidening) => change(id, actor, (_row, at) => {
      if (addsTo(membersOf(id), guestIds)) confirmWidening?.();
      return insertMembers(id, guestIds, at) > 0;
    }),
    joinInvited(guestId, shareIds, actor) {
      for (const id of shareIds) {
        if (rowOf(id)?.revoked_at === null) change(id, actor, (_row, at) => insertMembers(id, [guestId], at) > 0);
      }
    },
    removeMembers,
    shareIdsOf: (guestId) => sharesOfGuest(guestId).filter((s) => shareState({ expiresAt: s.expires_at, revokedAt: null }, ctx.now()) === 'live').map((s) => s.id),
    removeGuest(guestId, actor) {
      for (const share of sharesOfGuest(guestId)) removeMembers(share.id, [guestId], actor);
    },
    addIncludedItems: (id, itemIds, actor, confirmWidening) => change(id, actor, (_row, at) => {
      if (addsTo(includedOf(id), itemIds)) confirmWidening?.();
      return insertIncluded(id, itemIds, at) > 0;
    }),
    removeIncludedItems: (id, itemIds, actor) => change(id, actor, () => {
      const remove = db.prepare('DELETE FROM share_included_items WHERE share_id = ? AND item_id = ?');
      return distinct(itemIds).reduce((n, itemId) => n + Number(remove.run(id, itemId).changes), 0) > 0;
    }),
  };
}
