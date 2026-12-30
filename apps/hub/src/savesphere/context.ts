import { randomBytes } from 'node:crypto';
import { createUuidv7Generator } from '@dude-devtools/savesphere';
import type { QueryIssue } from '@dude-devtools/savesphere';
import { transaction } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';
import type { HubAuditEvent, HubAuditOutcome } from '@dude-devtools/contracts/hub';
import { appendAuditOutbox } from '../savesphere-db/audit-outbox.js';

/**
 * What the notes-core services share (32-SS2, Milestone 865): the open `savesphere.db`, one clock, one strictly increasing UUIDv7 source and
 * the audit hand-over. Every mutating service call is one transaction that writes the content, its `change_feed` row (and tombstone) and its
 * `audit_outbox` row together; the drain into `dude-devtools.db` runs after the commit.
 */
export interface SaveSphereContext {
  db: Db;
  now(): number;
  newId(): string;
  /** Marks that the transaction in flight appended an audit row, so `commit` drains once after it. */
  noteAudit(): void;
  drainAudit?: () => void;
}

export interface SaveSphereContextOptions {
  /** The open `savesphere.db`. */
  db: Db;
  now?: () => number;
  /** Replaces the UUIDv7 source (specs). */
  newId?: () => string;
  /** Writes drained `audit_outbox` rows into `dude-devtools.db` (called after a commit that appended some). */
  drainAudit?: () => void;
}

export function createSaveSphereContext(options: SaveSphereContextOptions): SaveSphereContext {
  const now = options.now ?? Date.now;
  const newId = options.newId ?? createUuidv7Generator(now, (length) => randomBytes(length));
  let auditPending = false;
  const ctx: SaveSphereContext = {
    db: options.db,
    now,
    newId,
    noteAudit: () => { auditPending = true; },
  };
  if (options.drainAudit !== undefined) {
    const drain = options.drainAudit;
    ctx.drainAudit = () => {
      if (!auditPending) return;
      auditPending = false;
      drain();
    };
  }
  return ctx;
}

/** Who made a change. A device actor's id is the feed's `device_id`; an owner (browser), system or guest change has none. A guest (Milestone 1069) never triages the inbox, pins a field or resolves a link by title. */
export interface SaveSphereActor {
  kind: 'owner' | 'device' | 'system' | 'guest';
  id?: string;
}

export const SYSTEM_ACTOR: SaveSphereActor = { kind: 'system' };

export const deviceIdOf = (actor: SaveSphereActor): string | null => (actor.kind === 'device' && actor.id !== undefined ? actor.id : null);

export type SaveSphereErrorCode =
  | 'invalid'
  | 'not-found'
  | 'exists'
  | 'vault-type'
  | 'type-immutable'
  | 'cycle'
  | 'depth-exceeded'
  | 'limit-exceeded'
  | 'stale-revision'
  | 'tag-exists'
  | 'upload-not-complete'
  // The structure services (32-SS5, Milestone 1007): types, property definitions, property values.
  | 'name-taken'
  | 'builtin-protected'
  | 'type-has-items'
  | 'invalid-config'
  | 'invalid-formula'
  | 'kind-change-requires-preview'
  | 'unknown-property'
  | 'computed-property'
  | 'invalid-value'
  | 'stale-plan'
  // The views and query routes (32-SS5, Milestone 1011): a query that does not validate; the closed issues travel on `InvalidQueryError`.
  | 'invalid-query'
  // The saved searches and smart collections (32-SS5, Milestone 1013, PD-246): a smart collection is read-only as a membership list, a plain collection has no smart membership, a saved search a smart collection uses.
  | 'smart-collection-readonly'
  | 'not-smart-collection'
  | 'saved-search-in-use'
  // The organization proposals (32-SS5, Milestone 1032, PD-257): a proposal made from content that has since changed, and one that was already decided.
  | 'stale-proposal'
  | 'proposal-decided';

/** A refused request. The routes map `code` to a status; the message never carries titles or content. */
export class SaveSphereError extends Error {
  constructor(readonly code: SaveSphereErrorCode, message: string) {
    super(message);
    this.name = 'SaveSphereError';
  }
}

/** A query (ad hoc or stored in a view) that did not validate: every problem with its closed code and path. The routes answer 400 `invalid-query` with `issues`; no value of the query is in the message. */
export class InvalidQueryError extends SaveSphereError {
  constructor(readonly issues: readonly QueryIssue[]) {
    super('invalid-query', issues[0]?.message ?? 'The query is not valid.');
    this.name = 'InvalidQueryError';
  }
}

export const iso = (ms: number): string => new Date(ms).toISOString();

/** One transaction, then the audit drain when it appended any audit row (a call nested in another service call leaves the drain to the outer one). */
export function commit<T>(ctx: SaveSphereContext, fn: () => T): T {
  const result = transaction(ctx.db, fn);
  if (!ctx.db.isTransaction) ctx.drainAudit?.();
  return result;
}

export interface AuditSpec {
  event: HubAuditEvent;
  /** Default `success`. */
  outcome?: HubAuditOutcome;
  actor: SaveSphereActor;
  at: number;
  dedupeKey: string;
  /** Identifiers and counts only; never a title, a name, a tag or content. */
  detail: Record<string, string | number | boolean>;
}

export function auditEvent(ctx: SaveSphereContext, spec: AuditSpec): void {
  appendAuditOutbox(ctx.db, {
    event: spec.event,
    ...(spec.outcome === undefined ? {} : { outcome: spec.outcome }),
    actorKind: spec.actor.kind,
    ...(spec.actor.id === undefined ? {} : { actorId: spec.actor.id }),
    dedupeKey: spec.dedupeKey,
    now: spec.at,
    detail: spec.detail,
  });
  ctx.noteAudit();
}

/** Keyset cursors are opaque to clients: base64url JSON of the last row's sort key and id. */
export function encodeCursor(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

export function decodeCursor<T>(cursor: string | undefined, valid: (value: unknown) => value is T): T | undefined {
  if (cursor === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (valid(parsed)) return parsed;
  } catch { /* fall through */ }
  throw new SaveSphereError('invalid', 'The page cursor is not valid.');
}

export function clampLimit(limit: number | undefined, fallback: number, max: number): number {
  if (limit === undefined || !Number.isFinite(limit)) return fallback;
  return Math.min(Math.max(Math.trunc(limit), 1), max);
}
