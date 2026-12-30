import { createHash, randomBytes } from 'node:crypto';
import { SHARING_LIMITS, parseShareTarget, publicLinkExpiresAt, publicLinkState, shareState } from '@dude-devtools/savesphere';
import type { PublicLinkState, ShareTarget } from '@dude-devtools/savesphere';
import { hashPassword } from '../../auth/password.js';
import type { PasswordParams, StoredPassword } from '../../auth/password.js';
import { SaveSphereError, auditEvent, commit, iso } from '../context.js';
import type { SaveSphereActor, SaveSphereContext } from '../context.js';
import { checkShareTarget, requireShareableItem, shareTargetColumn, targetOf } from './share-service.js';
import type { ShareRow } from './share-service.js';

/**
 * Public links, the OWNER's writes over `savesphere.db` (32-SS6, Milestone 1061, PD-277, PD-279). Owner only; the routes (`server/routes/savesphere-links.ts`) check the credential and the step-up. Each write is
 * one transaction with its `audit_outbox` row. A link is ended by `revoked_at`, never deleted. Only the SHA-256 of the token and an Argon2id hash of the password are stored; the token is returned by `create`
 * alone. A link's target never changes, and an expired or revoked link stays dead. What a visitor may do is `link-visits.ts`.
 */
export const hashLinkSecret = (value: string): string => createHash('sha256').update(value).digest('hex');

export interface PublicLinkRow {
  id: string;
  target_kind: ShareRow['target_kind'];
  item_id: string | null;
  collection_id: string | null;
  saved_search_id: string | null;
  view_id: string | null;
  password_params: string | null;
  password_salt: Uint8Array | null;
  password_hash: Uint8Array | null;
  expires_at: string | null;
  view_limit: number | null;
  view_count: number;
  last_viewed_at: string | null;
  strip_metadata: number;
  hide_downloads: number;
  revision: number;
  created_at: string;
  updated_at: string;
  revoked_at: string | null;
}

export const PUBLIC_LINK_COLUMNS = 'id, target_kind, item_id, collection_id, saved_search_id, view_id, password_params, password_salt, password_hash, expires_at, view_limit, view_count, last_viewed_at, strip_metadata, hide_downloads, revision, created_at, updated_at, revoked_at';

export interface PublicLinkRecord {
  id: string;
  target: ShareTarget;
  includedItemIds: string[];
  hasPassword: boolean;
  expiresAt: string | null;
  viewLimit: number | null;
  viewCount: number;
  lastViewedAt: string | null;
  stripMetadata: boolean;
  hideDownloads: boolean;
  state: PublicLinkState;
  revision: number;
  createdAt: string;
  updatedAt: string;
  revokedAt: string | null;
}

export const publicLinkLifetime = (row: PublicLinkRow) => ({ expiresAt: row.expires_at, revokedAt: row.revoked_at, viewLimit: row.view_limit, viewCount: row.view_count });

/** A password as it is stored, or 400: 8 to 256 characters after NFKC, not all whitespace. */
export async function hashLinkPassword(password: string, params?: PasswordParams): Promise<StoredPassword> {
  const normalized = password.normalize('NFKC');
  const length = [...normalized].length;
  if (/^\s*$/u.test(normalized) || length < SHARING_LIMITS.publicPasswordMinLength || length > SHARING_LIMITS.publicPasswordMaxLength) {
    throw new SaveSphereError('invalid', `A link password has ${SHARING_LIMITS.publicPasswordMinLength} to ${SHARING_LIMITS.publicPasswordMaxLength} characters.`);
  }
  return hashPassword(password, params);
}

export interface CreatePublicLinkInput {
  target: ShareTarget;
  /** Linked items the owner ticked (PD-273). */
  includedItemIds?: readonly string[] | undefined;
  password?: StoredPassword | undefined;
  /** Omitted: 30 days. Null: never. */
  expiresInDays?: number | null | undefined;
  viewLimit?: number | null | undefined;
  stripMetadata?: boolean | undefined;
  hideDownloads?: boolean | undefined;
}

export interface UpdatePublicLinkInput {
  basedOnRevision: number;
  /** Null removes it. */
  password?: StoredPassword | null | undefined;
  /** Replaces the whole list. */
  includedItemIds?: readonly string[] | undefined;
  expiresInDays?: number | null | undefined;
  viewLimit?: number | null | undefined;
  stripMetadata?: boolean | undefined;
  hideDownloads?: boolean | undefined;
}

export interface PublicLinkAccessDay { day: string; visits: number; passwordFailures: number }

export interface PublicLinkService {
  get(id: string): PublicLinkRecord | undefined;
  list(options?: { includeRevoked?: boolean }): PublicLinkRecord[];
  /** The raw token is returned here only. */
  create(input: CreatePublicLinkInput, actor: SaveSphereActor): { link: PublicLinkRecord; token: string };
  /**
   * A password change ends every visit. `confirmWidening` is called, inside the transaction and before anything is written, when the change lets more in than the link does now
   * (`widensPublicLink`); it throws to refuse, so the route's password check holds for the very row it changes.
   */
  update(id: string, input: UpdatePublicLinkInput, actor: SaveSphereActor, confirmWidening?: () => void): PublicLinkRecord;
  /** Ends a link and its visits. Already revoked is a no-op. */
  revoke(id: string, actor: SaveSphereActor): PublicLinkRecord;
  access(id: string): PublicLinkAccessDay[];
}

/**
 * Whether a change gives a visitor more than the link gives now: an added included item, a removed or replaced password (adding the first one narrows), a later expiry or a higher view limit (none at all is
 * the most), or metadata stripping or download hiding turned off.
 */
function widensPublicLink(row: PublicLinkRow, included: readonly string[], input: UpdatePublicLinkInput, expiresAt: string | null | undefined, viewLimit: number | null | undefined): boolean {
  const have = new Set(included);
  const until = (value: string | null): number => (value === null ? Number.POSITIVE_INFINITY : Date.parse(value));
  const atMost = (value: number | null): number => value ?? Number.POSITIVE_INFINITY;
  return (input.password !== undefined && row.password_hash !== null)
    || (input.includedItemIds?.some((itemId) => !have.has(itemId)) ?? false)
    || (expiresAt !== undefined && until(expiresAt) > until(row.expires_at))
    || (viewLimit !== undefined && atMost(viewLimit) > atMost(row.view_limit))
    || (input.stripMetadata === false && row.strip_metadata === 1)
    || (input.hideDownloads === false && row.hide_downloads === 1);
}

export function createPublicLinkService(ctx: SaveSphereContext): PublicLinkService {
  const { db } = ctx;
  const rowOf = (id: string): PublicLinkRow | undefined => db.prepare(`SELECT ${PUBLIC_LINK_COLUMNS} FROM public_links WHERE id = ?`).get(id) as PublicLinkRow | undefined;
  const requireRow = (id: string): PublicLinkRow => {
    const row = rowOf(id);
    if (row === undefined) throw new SaveSphereError('not-found', 'That link does not exist.');
    return row;
  };
  const includedOf = (id: string): string[] => (db.prepare('SELECT item_id FROM public_link_included_items WHERE link_id = ? ORDER BY added_at, item_id').all(id) as unknown as Array<{ item_id: string }>).map((r) => r.item_id);

  /** Makes the included list the one given. Items already on it are kept unchecked (one may be in the trash). */
  function setIncluded(linkId: string, itemIds: readonly string[], at: number): void {
    const wanted = new Set(itemIds);
    if (wanted.size > SHARING_LIMITS.includedItemsPerShare) throw new SaveSphereError('limit-exceeded', `A link includes at most ${SHARING_LIMITS.includedItemsPerShare} items.`);
    const have = new Set(includedOf(linkId));
    const remove = db.prepare('DELETE FROM public_link_included_items WHERE link_id = ? AND item_id = ?');
    for (const itemId of have) if (!wanted.has(itemId)) remove.run(linkId, itemId);
    const insert = db.prepare('INSERT INTO public_link_included_items(link_id, item_id, added_at) VALUES(?, ?, ?)');
    for (const itemId of wanted) {
      if (have.has(itemId)) continue;
      requireShareableItem(db, itemId);
      insert.run(linkId, itemId, iso(at));
    }
  }

  const recordOf = (row: PublicLinkRow): PublicLinkRecord => ({
    id: row.id, target: targetOf(row), includedItemIds: includedOf(row.id), hasPassword: row.password_hash !== null, expiresAt: row.expires_at, viewLimit: row.view_limit, viewCount: row.view_count, lastViewedAt: row.last_viewed_at,
    stripMetadata: row.strip_metadata === 1, hideDownloads: row.hide_downloads === 1, state: publicLinkState(publicLinkLifetime(row), ctx.now()), revision: row.revision,
    createdAt: row.created_at, updatedAt: row.updated_at, revokedAt: row.revoked_at,
  });
  const dropVisits = (id: string): number => Number(db.prepare('DELETE FROM public_visits WHERE link_id = ?').run(id).changes);

  function viewLimitOf(value: number | null | undefined): number | null {
    if (value === null || value === undefined) return null;
    if (!Number.isInteger(value) || value < 1 || value > SHARING_LIMITS.publicViewLimitMax) throw new SaveSphereError('invalid', 'The view limit is not valid.');
    return value;
  }

  function expiryOf(days: number | null | undefined, at: number): string | null {
    if (typeof days === 'number' && (!Number.isInteger(days) || days < 1 || days > SHARING_LIMITS.publicLinkMaxExpiryDays)) throw new SaveSphereError('invalid', 'The expiry is not valid.');
    return publicLinkExpiresAt(days, at);
  }

  function checkLiveLimit(at: number): void {
    const rows = db.prepare('SELECT expires_at, revoked_at FROM public_links WHERE revoked_at IS NULL').all() as unknown as Array<{ expires_at: string | null; revoked_at: string | null }>;
    if (rows.filter((r) => shareState({ expiresAt: r.expires_at, revokedAt: r.revoked_at }, at) === 'live').length >= SHARING_LIMITS.publicLinks) {
      throw new SaveSphereError('limit-exceeded', `At most ${SHARING_LIMITS.publicLinks} public links can be live.`);
    }
  }

  function audited(row: PublicLinkRow, event: 'public-link.created' | 'public-link.updated' | 'public-link.revoked', actor: SaveSphereActor, at: number, visitsEnded: number): void {
    auditEvent(ctx, {
      event, actor, at, dedupeKey: `${event}:${row.id}:${row.revision}`,
      // No key may read as a credential (the audit sanitizer refuses "password" and "token").
      detail: { linkId: row.id, targetKind: row.target_kind, revision: row.revision, protected: row.password_hash !== null, neverExpires: row.expires_at === null, includedItems: includedOf(row.id).length, visitsEnded },
    });
  }

  return {
    get(id) {
      const row = rowOf(id);
      return row === undefined ? undefined : recordOf(row);
    },

    list(options) {
      const rows = db.prepare(`SELECT ${PUBLIC_LINK_COLUMNS} FROM public_links ORDER BY created_at, id`).all() as unknown as PublicLinkRow[];
      return rows.filter((row) => options?.includeRevoked === true || row.revoked_at === null).map(recordOf);
    },

    create(input, actor) {
      const target = parseShareTarget(input.target);
      if (target === null) throw new SaveSphereError('invalid', 'The link target is not valid.');
      const token = randomBytes(32).toString('base64url');
      const link = commit(ctx, () => {
        const at = ctx.now();
        checkShareTarget(db, target);
        checkLiveLimit(at);
        const id = ctx.newId();
        db.prepare(
          `INSERT INTO public_links(id, token_hash, target_kind, ${shareTargetColumn(target)}, password_params, password_salt, password_hash, expires_at, view_limit, strip_metadata, hide_downloads, created_at, updated_at)
           VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          id, hashLinkSecret(token), target.kind, target.id, input.password?.paramsJson ?? null, input.password?.salt ?? null, input.password?.hash ?? null, expiryOf(input.expiresInDays, at),
          viewLimitOf(input.viewLimit), input.stripMetadata === false ? 0 : 1, input.hideDownloads === true ? 1 : 0, iso(at), iso(at),
        );
        setIncluded(id, input.includedItemIds ?? [], at);
        const row = requireRow(id);
        audited(row, 'public-link.created', actor, at, 0);
        return recordOf(row);
      });
      return { link, token };
    },

    update(id, input, actor, confirmWidening) {
      return commit(ctx, () => {
        const row = requireRow(id);
        const at = ctx.now();
        if (shareState({ expiresAt: row.expires_at, revokedAt: row.revoked_at }, at) !== 'live') throw new SaveSphereError('invalid', 'That link has ended.');
        if (row.revision !== input.basedOnRevision) throw new SaveSphereError('stale-revision', 'The link changed since it was read.');
        const expiresAt = input.expiresInDays === undefined ? undefined : expiryOf(input.expiresInDays, at);
        const viewLimit = input.viewLimit === undefined ? undefined : viewLimitOf(input.viewLimit);
        if (confirmWidening !== undefined && widensPublicLink(row, includedOf(id), input, expiresAt, viewLimit)) confirmWidening();
        const set = (sql: string, ...values: Array<string | number | Uint8Array | null>): void => void db.prepare(`UPDATE public_links SET ${sql} WHERE id = ?`).run(...values, id);
        let visitsEnded = 0;
        if (input.password !== undefined && !(input.password === null && row.password_hash === null)) {
          set('password_params = ?, password_salt = ?, password_hash = ?', input.password?.paramsJson ?? null, input.password?.salt ?? null, input.password?.hash ?? null);
          // Whoever got in under the old rule gets in again under the new one.
          visitsEnded = dropVisits(id);
        }
        if (input.includedItemIds !== undefined) setIncluded(id, input.includedItemIds, at);
        if (expiresAt !== undefined) set('expires_at = ?', expiresAt);
        if (viewLimit !== undefined) set('view_limit = ?', viewLimit);
        if (input.stripMetadata !== undefined) set('strip_metadata = ?', input.stripMetadata ? 1 : 0);
        if (input.hideDownloads !== undefined) set('hide_downloads = ?', input.hideDownloads ? 1 : 0);
        set('revision = revision + 1, updated_at = ?', iso(at));
        const next = requireRow(id);
        audited(next, 'public-link.updated', actor, at, visitsEnded);
        return recordOf(next);
      });
    },

    revoke(id, actor) {
      return commit(ctx, () => {
        const row = requireRow(id);
        if (row.revoked_at !== null) return recordOf(row);
        const at = ctx.now();
        db.prepare('UPDATE public_links SET revoked_at = ?, revision = revision + 1, updated_at = ? WHERE id = ?').run(iso(at), iso(at), id);
        const next = requireRow(id);
        audited(next, 'public-link.revoked', actor, at, dropVisits(id));
        return recordOf(next);
      });
    },

    access(id) {
      requireRow(id);
      return (db.prepare('SELECT day, visits, password_failures AS passwordFailures FROM public_link_days WHERE link_id = ? ORDER BY day DESC LIMIT ?')
        .all(id, SHARING_LIMITS.publicAccessDays) as unknown as PublicLinkAccessDay[]).map((d) => ({ day: d.day, visits: d.visits, passwordFailures: d.passwordFailures }));
    },
  };
}
