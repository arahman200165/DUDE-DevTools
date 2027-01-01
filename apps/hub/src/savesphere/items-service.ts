import { enterInbox, isInboxReason, isItemId, isItemType, isItemTypeId, isValidTitle, isVaultItemType, leaveInbox, mergeItemMeta, NOT_IN_INBOX, isNoteLikeItemType, parsePins, pinsEqual, pinsMerge, parseResurface, resurfaceEqual } from '@dude-devtools/savesphere';
import type { InboxReason, InboxState, ItemMeta, ItemRecord, ItemType, PinField, Pins, ResurfaceAttr } from '@dude-devtools/savesphere';
import { appendFeed } from './change-feed.js';
import { announceBuiltinProperties } from './structure/builtin-seed.js';
import { SaveSphereError, auditEvent, clampLimit, commit, decodeCursor, deviceIdOf, encodeCursor, iso } from './context.js';
import type { SaveSphereActor, SaveSphereContext } from './context.js';
import { relinkUnresolved, insertSystemLink } from './links-service.js';
import { isAiActor, markOwnerEdited, parsePinsText, pinsOnManualChange, pinsText } from './item-pins.js';
import { parseResurfaceText } from './resurface/resurface-attr.js';
import {
  bumpItem, isEmptyDiff, leaveInboxRow, loadCollectionIds, loadTagNames, memberDiff, tagDiff, writeMemberChanges, writeTagChanges,
} from './memberships.js';

/**
 * Items (32-SS2, Milestone 865, PD-156, PD-158, PD-159, PD-160, PD-167). Metadata only: the document body is the document store's. A note
 * or a file is created here; the vault types are refused (`vault-type`, they live in their own encrypted tables, PD-176) and the type
 * never changes. Every mutation is one transaction that writes the row, its feed row and its audit row, and moves `revision` by one.
 *
 * A metadata edit names the revision it was based on. At the current revision it applies as written. At an older one it is merged with
 * `mergeItemMeta` (the base the client knew, or none): title, pin and archive are last-writer-wins, tags and collections are add-wins, and a
 * union past the tag or collection limit becomes a linked `conflict-of` copy flagged `needs_review`. An edit that reaches an item in the
 * trash, stale or not, applies and keeps it in the trash with its clock reset, `deleted_edit` and `needs_review` set: nothing is dropped.
 * Nothing here deletes an item or purges it; trash expiry only marks `purge_eligible` (the purge service is Milestone 874). A new note gets
 * its empty body and a conflict copy of a note gets the original's body through the late-bound `ItemDocs` (Milestone 867), in the same transaction.
 */
export interface ItemView extends ItemRecord {
  deletedEdit: boolean;
  /** The item this one is a conflict copy of; null once the original is purged. */
  conflictOf: string | null;
  createdByDevice: string | null;
  /** The inbox fields (PD-183, Milestone 895): untriaged when `inboxAt` is set; `inboxReason` only with it; `snoozedUntil` hides it from the inbox list until then. */
  inboxAt: string | null;
  inboxReason: InboxReason | null;
  snoozedUntil: string | null;
  /** The owner-defined type row (32-SS5, Milestone 1006); present only when set. Absent means the built-in type of the base kind. Always base kind `note`. */
  typeId?: string;
  /** Set (true) only when a text-extraction artifact says some pages await text recognition (Milestone 917, PD-198); omitted otherwise. */
  awaitingTextRecognition?: boolean;
  /** With `awaitingTextRecognition` (Milestone 986, PD-230): why recognition has not produced text for the pages it tried. Omitted while the pages are only waiting. */
  awaitingReason?: 'nothing-recognized' | 'page-not-rendered' | 'not-readable';
  /** Set (true) only when a recognized page is below the owner's confidence threshold (Milestone 986, PD-230); omitted otherwise. */
  lowConfidenceRecognition?: boolean;
  /** Set when a recovered handwritten page set was settled as "not recognizable" with a reason (Milestone 987, PD-231): the third outcome beside recognized and low confidence. */
  notRecognizableReason?: 'nothing-recognized' | 'not-readable';
}

export interface CreateItemInput {
  /** A replica's own id for an item it created offline (a UUIDv7); minted here when absent. */
  id?: string;
  /** `note` or `file`. */
  type: string;
  title?: string;
  pinned?: boolean;
  archived?: boolean;
  tags?: string[];
  collectionIds?: string[];
  /** The type row of the new item (Milestone 1009, PD-243): a built-in row id (`builtin:<kind>`, which must be the item's own base kind) or an owner type (the item is then a `note`). The type's default notebook is added to the item's collections. */
  typeId?: string;
}

/**
 * Fields a metadata edit may set. `tags` and `collectionIds` are the full wanted sets; the type never changes. The three inbox fields (PD-183, Milestone 898) are last-writer-wins: `inboxAt: null`
 * leaves the inbox; an `inboxAt` string re-enters it at that instant and needs `inboxReason`; `snoozedUntil` alone sets or (null) ends a snooze of an item that is in the inbox. A change applies only
 * if the item has not entered the inbox again AFTER the edit was made, and none applies to an item in the trash. Adding a tag or a collection or archiving also leaves the inbox, by the same rule.
 */
export interface ItemMetaPatch {
  title?: string;
  pinned?: boolean;
  archived?: boolean;
  tags?: string[];
  collectionIds?: string[];
  inboxAt?: string | null;
  inboxReason?: InboxReason | null;
  snoozedUntil?: string | null;
  /** The pins to ADD (Milestone 1032; a set union, never a removal). Internal: no HTTP or replica schema carries it. */
  pins?: Pins;
}

export interface UpdateItemInput {
  /** The revision the editor saw. Required: it decides between applying as written and merging. */
  basedOnRevision: number;
  patch: ItemMetaPatch;
  /** The metadata the editor based the edit on, when it knows it; makes removals of tags and collections survive a merge. */
  base?: ItemMeta;
  /** When the edit was made on its device (ISO-8601 UTC); defaults to now. */
  at?: string;
}

export type UpdateItemStatus = 'applied' | 'merged' | 'conflict-copied' | 'unchanged';

export interface UpdateItemResult {
  status: UpdateItemStatus;
  item: ItemView;
  /** The new `conflict-of` item when the merge could not settle; the caller (the document store) copies the body into it. */
  conflictCopyId?: string;
}

/**
 * An item made by a capture (32-SS3, Milestone 894, PD-182, PD-183). It differs from `CreateItemInput` in three ways: the type may be `bookmark` (which only a capture or an import
 * makes; the create route and a replica's `item.create` still refuse it until Milestone 895 and 898), it enters the inbox, and it may carry the importer or channel JSON.
 */
export interface CreateCapturedItemInput extends Omit<CreateItemInput, 'type'> {
  type: 'note' | 'file' | 'bookmark';
  /** Why the item is in the inbox; `capture` for a new capture. Absent: the item skips the inbox (an import's items, Milestone 912, PD-197). */
  inboxReason?: InboxReason;
  /** Channel and importer fields (`source_meta`); content, so never audited. A plain JSON object. */
  sourceMeta?: Record<string, unknown>;
}

export type InboxChange = { kind: 'leave'; resolveReview?: boolean } | { kind: 'snooze'; until: string | null };

export type ItemSort = 'updated' | 'created' | 'title' | 'trashed';

export interface ListItemsQuery {
  collectionId?: string;
  /** With `collectionId`: include the items of every nested collection. */
  includeDescendants?: boolean;
  /** A tag name (any case). */
  tag?: string;
  /** Only titles containing this text (ASCII case-insensitive, literal). */
  title?: string;
  type?: ItemType;
  pinned?: boolean;
  /** Default `false`: archived items are hidden. `true` lists only archived items, `'any'` both. Listing the trash defaults to both. */
  archived?: boolean | 'any';
  /** Default `false`: the trash is hidden. `true` lists only trashed items, `'any'` both. */
  trashed?: boolean | 'any';
  needsReview?: boolean;
  /** Default `updated`; `trashed` needs `trashed: true`. */
  sort?: ItemSort;
  direction?: 'asc' | 'desc';
  limit?: number;
  cursor?: string;
}

export interface ItemPage {
  items: ItemView[];
  nextCursor: string | null;
}

export interface MarkPurgeEligibleResult {
  /** Items newly marked. Nothing is deleted. */
  marked: string[];
}

export const TRASH_RETENTION_MS = 30 * 24 * 3600_000;
const LIST_DEFAULT = 50;
const LIST_MAX = 200;

interface ItemRow {
  id: string;
  type: string;
  title: string;
  pinned: number;
  archived: number;
  needs_review: number;
  purge_eligible: number;
  deleted_edit: number;
  trashed_at: string | null;
  revision: number;
  created_at: string;
  updated_at: string;
  created_by_device: string | null;
  conflict_of: string | null;
  inbox_at: string | null;
  inbox_reason: string | null;
  snoozed_until: string | null;
  type_id: string | null;
  pins: string;
  owner_edited: number;
  resurface: string;
}

const COLUMNS = 'i.id, i.type, i.title, i.pinned, i.archived, i.needs_review, i.purge_eligible, i.deleted_edit, i.trashed_at, i.revision, i.created_at, i.updated_at, i.created_by_device, i.conflict_of, i.inbox_at, i.inbox_reason, i.snoozed_until, i.type_id, i.pins, i.owner_edited, i.resurface';

export interface ItemsService {
  /** Creates a note or a file (`vault-type` for a vault type, `invalid` for anything else). Resolves wikilinks that were waiting for this title. */
  create(input: CreateItemInput, actor: SaveSphereActor): ItemView;
  /**
   * Creates a canvas item (32-SS4, Milestone 990, PD-218, PD-233) and its empty `canvas` document in the same transaction. A canvas is never a vault item and takes no file. One feed row for the item, and
   * the audit event `savesphere.canvas-created` (item id, tag count, collection count; never the title).
   */
  createCanvas(input: Omit<CreateItemInput, 'type'>, actor: SaveSphereActor): ItemView;
  /**
   * Creates the item of a capture (Milestone 894): a note, a file or a bookmark that enters the inbox now. A note or a bookmark gets its empty body. One feed row; no
   * `savesphere.item-created` row, because the capture's own audit event describes the same change.
   */
  createCaptured(input: CreateCapturedItemInput, actor: SaveSphereActor): ItemView;
  /**
   * Puts an existing LIVE item back into the inbox for `reason` (a repeated capture of it, PD-185): `inbox_at` is now, the snooze ends, the revision moves by one and a feed row
   * is written, because the inbox fields are last-writer-wins metadata. A trashed item is refused (`invalid`); the capture creates a new item instead of resurfacing the trash.
   */
  returnToInbox(id: string, reason: InboxReason, actor: SaveSphereActor): ItemView;
  /**
   * The inbox service's primitive (Milestone 898, PD-183): `leave` takes the item out of the inbox (and, with `resolveReview`, clears `needs_review` and `deleted_edit`: the owner has dealt with
   * it; an item in the trash stays there); `snooze` sets (a string) or ends (null) the snooze of an item that is in the inbox. One revision and one feed row for the whole change, no `updated_at`
   * move (it is not a content or title edit) and no audit row of its own: the caller audits the triage. `changed` is false, and nothing is written, when the item was already in that state.
   */
  setInbox(id: string, change: InboxChange, actor: SaveSphereActor): { changed: boolean; item: ItemView };
  /**
   * ADDS pins to an item (Milestone 1032, PD-257; a union, never a removal): the owner's explicit pin, and the pin a rejected suggestion makes. One revision and one feed row (so the pin syncs), no `updated_at` move (a pin
   * is not a content edit) and no audit row of its own: the caller audits. `changed` is false, and nothing is written, when every pin was already set. A vault or unknown item is `not-found`.
   */
  setPins(id: string, pins: Pins, actor: SaveSphereActor): { changed: boolean; item: ItemView };
  /** Removes the named pins (Milestone 1080, PD-287: one field at a time). One revision and one feed row. */
  unsetPins(id: string, fields: readonly (keyof Pins)[], actor: SaveSphereActor): { changed: boolean; item: ItemView };
  /**
   * Replaces (or, with `null`, clears) the owner's resurfacing choice of an item (Milestone 1038, PD-259). One revision and one feed row (the optional `resurface` attribute rides the item entity), no `updated_at` move
   * (it is not a content edit) and no audit row of its own: the caller audits. `changed` is false, and nothing is written, when the value is the same. A vault or unknown item is `not-found`.
   */
  setResurface(id: string, attr: ResurfaceAttr | null, actor: SaveSphereActor): { changed: boolean; item: ItemView };
  /**
   * The owner opened the item (Milestone 1097), for resurfacing. Written at most once a UTC day, with its audit row; no revision, no feed row and no `updated_at` move. A trashed item is not recorded; a vault or
   * unknown item is `not-found`.
   */
  markOpened(id: string, actor: SaveSphereActor): { recorded: boolean };
  get(id: string): ItemView | undefined;
  /** Several items in the order of `ids` (an unknown id is skipped): one query for the rows, one for their tags and one for their collections. */
  getMany(ids: readonly string[]): ItemView[];
  list(query?: ListItemsQuery): ItemPage;
  /** The needs-review list (PD-160): conflict copies and items edited after they were deleted elsewhere, trashed ones included. */
  needsReviewList(query?: Pick<ListItemsQuery, 'limit' | 'cursor'>): ItemPage;
  update(id: string, input: UpdateItemInput, actor: SaveSphereActor): UpdateItemResult;
  /** Pin or unpin at the current revision. */
  setPinned(id: string, pinned: boolean, actor: SaveSphereActor): UpdateItemResult;
  /** Archive or unarchive at the current revision. */
  setArchived(id: string, archived: boolean, actor: SaveSphereActor): UpdateItemResult;
  /** Soft delete: sets `trashed_at` (the 30-day clock). Already trashed is a no-op. */
  trash(id: string, actor: SaveSphereActor): ItemView;
  /** Leaves the trash and clears `purge_eligible` and `deleted_edit`; `needs_review` stays until `resolveReview`. Not trashed is a no-op. */
  restore(id: string, actor: SaveSphereActor): ItemView;
  /** The owner has looked at a needs-review item: clears `needs_review` and `deleted_edit`. */
  resolveReview(id: string, actor: SaveSphereActor): ItemView;
  /**
   * A document edit reached the item (called by the document store). In the trash it applies the edit-to-deleted rule (stays trashed, clock
   * reset, flagged) and moves the revision; otherwise only `updated_at` moves, with no feed row and no revision, so a keystroke save does not
   * make every metadata edit stale. Returns whether the item was in the trash.
   */
  touchContent(id: string, actor: SaveSphereActor, at?: string): { trashEdited: boolean };
  /**
   * The `savesphere.trash-mark` job's one write (Milestone 874): marks trashed items older than `retentionMs` as `purge_eligible`.
   * It only marks. Each marked item moves one revision and writes a feed row; the caller audits the count.
   */
  markPurgeEligible(options?: { retentionMs?: number }): MarkPurgeEligibleResult;
}

/** What the items service needs from the document store (bound late, see `NotesServices.bindDocs`); absent in specs that have no bodies. */
export interface ItemDocs {
  /** Creates the empty body of a new note. Runs inside the creating transaction. */
  ensureDoc(itemId: string): number;
  /** Creates the empty `canvas` document of a new canvas item (Milestone 990). Runs inside the creating transaction; absent, the document is created on first use. */
  ensureCanvasDoc?(itemId: string): number;
  /** Gives a conflict copy the body of its original (a note without a body yet gets an empty one). Runs inside the merging transaction. */
  copyDoc(fromItemId: string, toItemId: string, kind?: 'note-body' | 'canvas'): void;
}

/** A client instant as the canonical ISO-8601 UTC text (so inbox instants compare as strings), or `invalid`. */
function canonicalInstant(value: unknown, what: string): string {
  const ms = typeof value === 'string' && value.length <= 40 ? Date.parse(value) : Number.NaN;
  if (Number.isNaN(ms)) throw new SaveSphereError('invalid', `${what} is not a valid date.`);
  return iso(ms);
}

/** The inbox fields of a patch (PD-183): shapes and the rule that an `inboxAt` string needs its reason and a `null` one carries nothing else. */
function checkInboxPatch(patch: ItemMetaPatch): void {
  const { inboxAt, inboxReason, snoozedUntil } = patch;
  if (inboxAt === undefined && inboxReason === undefined && snoozedUntil === undefined) return;
  if (inboxReason !== undefined && inboxReason !== null && !isInboxReason(inboxReason)) throw new SaveSphereError('invalid', 'Unknown inbox reason.');
  if (typeof inboxAt === 'string') {
    canonicalInstant(inboxAt, 'inboxAt');
    if (inboxReason === undefined || inboxReason === null) throw new SaveSphereError('invalid', 'Entering the inbox needs a reason.');
  } else if (inboxAt === null) {
    if ((inboxReason ?? null) !== null || (snoozedUntil ?? null) !== null) throw new SaveSphereError('invalid', 'Leaving the inbox carries no reason or snooze.');
  } else if (inboxAt === undefined) {
    if ((inboxReason ?? null) !== null) throw new SaveSphereError('invalid', 'An inbox reason needs inboxAt.');
  } else {
    throw new SaveSphereError('invalid', 'inboxAt must be a date or null.');
  }
  if (typeof snoozedUntil === 'string') canonicalInstant(snoozedUntil, 'snoozedUntil');
  else if (snoozedUntil !== undefined && snoozedUntil !== null) throw new SaveSphereError('invalid', 'snoozedUntil must be a date or null.');
}

/**
 * The inbox state an edit leaves (PD-183, Milestone 898), or undefined for no change. Last-writer-wins without a clock of its own: an edit made at `editedAt` does not touch an item that entered
 * the inbox AFTER it (a later capture, a conflict) because that entry is the newer fact. `implicitLeave` is "this edit filed, tagged or archived the item".
 */
function planInbox(current: InboxState, patch: ItemMetaPatch, implicitLeave: boolean, editedAt: string): InboxState | undefined {
  const reEntered = current.inboxAt !== null && current.inboxAt > editedAt;
  let next = current;
  let entered = false;
  if (implicitLeave && current.inboxAt !== null && !reEntered) next = leaveInbox(next);
  if (patch.inboxAt === null) {
    if (next.inboxAt !== null && !reEntered) next = leaveInbox(next);
  } else if (typeof patch.inboxAt === 'string') {
    const at = iso(Date.parse(patch.inboxAt));
    if (next.inboxAt === null || at > next.inboxAt) {
      next = enterInbox(next, patch.inboxReason as InboxReason, at);
      entered = true;
    }
  }
  if (patch.snoozedUntil !== undefined && next.inboxAt !== null && (entered || !reEntered)) {
    next = { ...next, snoozedUntil: patch.snoozedUntil === null ? null : iso(Date.parse(patch.snoozedUntil)) };
  }
  return next.inboxAt === current.inboxAt && next.inboxReason === current.inboxReason && next.snoozedUntil === current.snoozedUntil ? undefined : next;
}

const TIMED_ITEM_FIELDS = ['title', 'pinned', 'archived'] as const;
type TimedItemField = (typeof TIMED_ITEM_FIELDS)[number];

export function createItemsService(ctx: SaveSphereContext, hooks: { docs?: () => ItemDocs | undefined } = {}): ItemsService {
  const { db } = ctx;
  const selectRow = db.prepare(`SELECT ${COLUMNS} FROM items i WHERE i.id = ?`);

  const rowOf = (id: string): ItemRow | undefined => selectRow.get(id) as ItemRow | undefined;
  const requireRow = (id: string): ItemRow => {
    const row = rowOf(id);
    if (row === undefined) throw new SaveSphereError('not-found', 'That item does not exist.');
    return row;
  };

  function viewsOf(rows: ItemRow[]): ItemView[] {
    if (rows.length === 0) return [];
    const marks = rows.map(() => '?').join(', ');
    const ids = rows.map((row) => row.id);
    const tags = new Map<string, string[]>();
    for (const row of db.prepare(`SELECT it.item_id AS item_id, t.name AS name FROM item_tags it JOIN tags t ON t.id = it.tag_id WHERE it.item_id IN (${marks}) ORDER BY t.name`).all(...ids) as unknown as { item_id: string; name: string }[]) {
      (tags.get(row.item_id) ?? tags.set(row.item_id, []).get(row.item_id)!).push(row.name);
    }
    const collections = new Map<string, string[]>();
    for (const row of db.prepare(`SELECT item_id, collection_id FROM collection_members WHERE item_id IN (${marks}) ORDER BY collection_id`).all(...ids) as unknown as { item_id: string; collection_id: string }[]) {
      (collections.get(row.item_id) ?? collections.set(row.item_id, []).get(row.item_id)!).push(row.collection_id);
    }
    const awaiting = new Set((db.prepare(`SELECT DISTINCT item_id FROM derived_artifacts WHERE item_id IN (${marks}) AND kind = 'awaiting-text-recognition' AND state = 'ok'`).all(...ids) as unknown as { item_id: string }[]).map((row) => row.item_id));
    // Recognition (Milestone 986): the low-confidence pages, and for an item still awaiting, the reason its tried pages gave (a page that needs the rendering component outranks a failure, which outranks an empty read).
    const lowConfidence = new Set((db.prepare(`SELECT DISTINCT item_id FROM recognition_pages WHERE item_id IN (${marks}) AND state = 'low-confidence'`).all(...ids) as unknown as { item_id: string }[]).map((row) => row.item_id));
    const reasons = new Map<string, NonNullable<ItemView['awaitingReason']>>();
    if (awaiting.size > 0) {
      const rank = { 'nothing-recognized': 1, 'not-readable': 2, 'page-not-rendered': 3 } as const;
      for (const row of db.prepare(`SELECT item_id, state, reason FROM recognition_pages WHERE item_id IN (${marks}) AND state IN ('empty', 'failed', 'skipped')`).all(...ids) as unknown as { item_id: string; state: string; reason: string | null }[]) {
        if (!awaiting.has(row.item_id)) continue;
        const reason = row.state === 'skipped' ? (row.reason === 'needs-renderer' ? 'page-not-rendered' : undefined) : row.state === 'failed' ? 'not-readable' : 'nothing-recognized';
        const prior = reasons.get(row.item_id);
        if (reason !== undefined && (prior === undefined || rank[reason] > rank[prior])) reasons.set(row.item_id, reason);
      }
    }
    // "Not recognizable" (Milestone 987): the awaiting marker of a source the Samsung recovery settled with nothing read is kept as a FAILED row whose error is the closed reason. It is not "awaiting" any more.
    const notRecognizable = new Map<string, NonNullable<ItemView['notRecognizableReason']>>();
    for (const row of db.prepare(`SELECT item_id, error FROM derived_artifacts WHERE item_id IN (${marks}) AND kind = 'awaiting-text-recognition' AND state = 'failed'`).all(...ids) as unknown as { item_id: string; error: string | null }[]) {
      if (awaiting.has(row.item_id)) continue;
      const reason = row.error === 'not-readable' ? 'not-readable' : 'nothing-recognized';
      if (notRecognizable.get(row.item_id) !== 'not-readable') notRecognizable.set(row.item_id, reason);
    }
    return rows.map((row) => ({
      id: row.id,
      type: row.type as ItemType,
      title: row.title,
      pinned: row.pinned === 1,
      archived: row.archived === 1,
      needsReview: row.needs_review === 1,
      trashedAt: row.trashed_at,
      purgeEligible: row.purge_eligible === 1,
      revision: row.revision,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      collectionIds: collections.get(row.id) ?? [],
      tags: tags.get(row.id) ?? [],
      deletedEdit: row.deleted_edit === 1,
      conflictOf: row.conflict_of,
      createdByDevice: row.created_by_device,
      inboxAt: row.inbox_at,
      inboxReason: row.inbox_reason as InboxReason | null,
      snoozedUntil: row.snoozed_until,
      ...(row.type_id === null ? {} : { typeId: row.type_id }),
      ...(row.pins === '{}' ? {} : nonEmptyPins(row.pins)),
      ...nonEmptyResurface(row.resurface),
      ...(awaiting.has(row.id) ? { awaitingTextRecognition: true } : {}),
      ...(reasons.has(row.id) ? { awaitingReason: reasons.get(row.id)! } : {}),
      ...(lowConfidence.has(row.id) ? { lowConfidenceRecognition: true } : {}),
      ...(notRecognizable.has(row.id) ? { notRecognizableReason: notRecognizable.get(row.id)! } : {}),
    }));
  }

  const viewOf = (id: string): ItemView => viewsOf([requireRow(id)])[0]!;

  const nonEmptyPins = (text: string): { pins?: Pins } => {
    const pins = parsePinsText(text);
    return Object.keys(pins).length === 0 ? {} : { pins };
  };

  const nonEmptyResurface = (text: string): { resurface?: ResurfaceAttr } => {
    if (text === '{}') return {};
    const attr = parseResurfaceText(text);
    return Object.keys(attr).length === 0 ? {} : { resurface: attr };
  };

  function metaOf(row: ItemRow): ItemMeta {
    return {
      type: row.type as ItemType,
      title: row.title,
      pinned: row.pinned === 1,
      archived: row.archived === 1,
      needsReview: row.needs_review === 1,
      trashedAt: row.trashed_at,
      collectionIds: loadCollectionIds(ctx, row.id),
      tags: loadTagNames(ctx, row.id),
      ...nonEmptyPins(row.pins),
      ...nonEmptyResurface(row.resurface),
    };
  }

  function checkPatch(patch: ItemMetaPatch): void {
    if (patch.title !== undefined && !isValidTitle(patch.title)) throw new SaveSphereError('invalid', 'The title is too long.');
    for (const flag of [patch.pinned, patch.archived]) if (flag !== undefined && typeof flag !== 'boolean') throw new SaveSphereError('invalid', 'A flag must be true or false.');
    checkInboxPatch(patch);
    if (patch.pins !== undefined && Object.keys(patch.pins).length !== Object.keys(parsePins(patch.pins)).length) throw new SaveSphereError('invalid', 'A pin is title, type, tags or destination.');
  }

  function inserted(
    input: Omit<CreateItemInput, 'type'>, id: string, type: ItemType, extra: { needsReview: boolean; conflictOf: string | null; inboxReason?: InboxReason; sourceMeta?: Record<string, unknown>; typeId?: string; noRelink?: boolean }, at: number, deviceId: string | null,
  ): void {
    const stamp = iso(at);
    const inbox = extra.inboxReason === undefined ? NOT_IN_INBOX : enterInbox(NOT_IN_INBOX, extra.inboxReason, stamp);
    db.prepare(
      `INSERT INTO items(id, type, title, pinned, archived, needs_review, revision, created_at, updated_at, created_by_device, conflict_of, inbox_at, inbox_reason, source_meta, type_id)
       VALUES(?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id, type, input.title ?? '', input.pinned === true ? 1 : 0, input.archived === true ? 1 : 0, extra.needsReview ? 1 : 0, stamp, stamp, deviceId, extra.conflictOf,
      inbox.inboxAt, inbox.inboxReason, extra.sourceMeta === undefined ? null : JSON.stringify(extra.sourceMeta), extra.typeId ?? null,
    );
    writeTagChanges(ctx, id, tagDiff(ctx, id, input.tags ?? []), 1, at, deviceId);
    writeMemberChanges(ctx, id, memberDiff(ctx, id, input.collectionIds ?? []), 1, at, deviceId);
    appendFeed(db, { kind: 'item', id, op: 'upsert', revision: 1, at, deviceId });
    // A guest's title never makes one of the owner's unresolved links point at their item (Milestone 1069).
    if (extra.noRelink !== true) relinkUnresolved(ctx, id, input.title ?? '', at, deviceId);
  }

  /**
   * Checks the type row a new item is put in (Milestone 1009, PD-243): it must exist and be live (`not-found`), and its base kind must be the item's (`type-immutable`: a base kind never changes, so a note cannot be a
   * task and an owner type, always base kind note, takes no other kind). A built-in row is addressed by the kind itself (the item keeps `type_id` NULL); `notebookId` is the type's default notebook while it still exists.
   */
  function placeInType(typeId: string, kind: ItemType): { rowTypeId?: string; notebookId?: string } {
    const row = db.prepare('SELECT base_kind, builtin, default_notebook_id, deleted_at, conflict_of FROM item_types WHERE id = ?').get(typeId) as
      { base_kind: string; builtin: number; default_notebook_id: string | null; deleted_at: string | null; conflict_of: string | null } | undefined;
    if (row === undefined || row.deleted_at !== null || row.conflict_of !== null) throw new SaveSphereError('not-found', 'That type does not exist.');
    if (row.base_kind !== kind) throw new SaveSphereError('type-immutable', 'An item keeps its base kind: the type must be of the same base kind.');
    const notebook = row.default_notebook_id !== null && db.prepare('SELECT 1 AS x FROM collections WHERE id = ?').get(row.default_notebook_id) !== undefined ? row.default_notebook_id : undefined;
    return { ...(row.builtin === 1 ? {} : { rowTypeId: typeId }), ...(notebook === undefined ? {} : { notebookId: notebook }) };
  }

  function list(query: ListItemsQuery, forceReview: boolean): ItemPage {
    const sort: ItemSort = query.sort ?? 'updated';
    const direction = query.direction ?? 'desc';
    const trashed = query.trashed ?? (forceReview ? 'any' : false);
    if (sort === 'trashed' && trashed !== true) throw new SaveSphereError('invalid', 'Sorting by trash time needs trashed: true.');
    const limit = clampLimit(query.limit, LIST_DEFAULT, LIST_MAX);
    const column = { updated: 'i.updated_at', created: 'i.created_at', title: 'i.title COLLATE NOCASE', trashed: 'i.trashed_at' }[sort];
    const after = decodeCursor(query.cursor, (v): v is { k: string; id: string } => typeof v === 'object' && v !== null && typeof (v as { k?: unknown }).k === 'string' && typeof (v as { id?: unknown }).id === 'string');

    const where: string[] = [];
    const params: (string | number)[] = [];
    let cte = '';
    if (trashed === true) where.push('i.trashed_at IS NOT NULL');
    else if (trashed === false) where.push('i.trashed_at IS NULL');
    const archived = query.archived ?? (trashed === true || forceReview ? 'any' : false);
    if (archived === true) where.push('i.archived = 1');
    else if (archived === false) where.push('i.archived = 0');
    if (query.pinned !== undefined) where.push(`i.pinned = ${query.pinned ? 1 : 0}`);
    if (forceReview || query.needsReview === true) where.push('i.needs_review = 1');
    else if (query.needsReview === false) where.push('i.needs_review = 0');
    if (query.type !== undefined) {
      if (!isItemType(query.type)) throw new SaveSphereError('invalid', 'Unknown item type.');
      where.push('i.type = ?');
      params.push(query.type);
    }
    if (query.tag !== undefined) {
      where.push('EXISTS (SELECT 1 FROM item_tags it JOIN tags t ON t.id = it.tag_id WHERE it.item_id = i.id AND t.name = ?)');
      params.push(query.tag.normalize('NFC').trim().replace(/^#/, '').replace(/\s+/g, ' ').toLowerCase());
    }
    if (query.title !== undefined) {
      where.push("i.title LIKE ? ESCAPE '\\'");
      params.push(`%${query.title.normalize('NFC').replace(/[\\%_]/g, '\\$&')}%`);
    }
    if (query.collectionId !== undefined) {
      if (query.includeDescendants === true) {
        cte = 'WITH RECURSIVE sub(id) AS (SELECT ? UNION ALL SELECT c.id FROM collections c JOIN sub ON c.parent_id = sub.id) ';
        params.unshift(query.collectionId);
        where.push('i.id IN (SELECT m.item_id FROM collection_members m WHERE m.collection_id IN (SELECT id FROM sub))');
      } else {
        where.push('i.id IN (SELECT m.item_id FROM collection_members m WHERE m.collection_id = ?)');
        params.push(query.collectionId);
      }
    }
    if (after !== undefined) {
      const cmp = direction === 'asc' ? '>' : '<';
      where.push(`(${column} ${cmp} ? OR (${column} = ? AND i.id ${cmp} ?))`);
      params.push(after.k, after.k, after.id);
    }
    const sql = `${cte}SELECT ${COLUMNS} FROM items i${where.length === 0 ? '' : ` WHERE ${where.join(' AND ')}`} ORDER BY ${column} ${direction}, i.id ${direction} LIMIT ?`;
    const rows = db.prepare(sql).all(...params, limit + 1) as unknown as ItemRow[];
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    const key = (row: ItemRow): string => ({ updated: row.updated_at, created: row.created_at, title: row.title, trashed: row.trashed_at ?? '' }[sort]);
    return {
      items: viewsOf(page),
      nextCursor: rows.length > limit && last !== undefined ? encodeCursor({ k: key(last), id: last.id }) : null,
    };
  }

  function update(id: string, input: UpdateItemInput, actor: SaveSphereActor): UpdateItemResult {
    checkPatch(input.patch);
    if (!Number.isSafeInteger(input.basedOnRevision) || input.basedOnRevision < 1) throw new SaveSphereError('invalid', 'basedOnRevision must be a positive integer.');
    const editedAt = input.at === undefined ? ctx.now() : Date.parse(input.at);
    if (Number.isNaN(editedAt)) throw new SaveSphereError('invalid', 'The edit time is not a valid date.');
    const deviceId = deviceIdOf(actor);
    return commit(ctx, () => {
      const row = requireRow(id);
      if (input.basedOnRevision > row.revision) throw new SaveSphereError('invalid', 'basedOnRevision is newer than the item.');
      const current = metaOf(row);
      // When each last-writer-wins field was set (Milestone 1089): a later body edit must not make an older title look newer than it is.
      const stamps = db.prepare('SELECT field_times, created_at FROM items WHERE id = ?').get(id) as { field_times: string | null; created_at: string };
      const held = JSON.parse(stamps.field_times ?? '{}') as Partial<Record<TimedItemField, string>>;
      const fieldTimes = Object.fromEntries(TIMED_ITEM_FIELDS.map((field) => [field, held[field] ?? stamps.created_at])) as Record<TimedItemField, string>;
      const apply = (meta: Pick<ItemMeta, 'title' | 'pinned' | 'archived' | 'tags' | 'collectionIds'> & { pins?: Pins }): ItemMeta => ({
        ...current,
        ...(meta.pins === undefined && input.patch.pins === undefined ? {} : { pins: pinsMerge(meta.pins, input.patch.pins) }),
        title: input.patch.title ?? meta.title,
        pinned: input.patch.pinned ?? meta.pinned,
        archived: input.patch.archived ?? meta.archived,
        tags: input.patch.tags ?? meta.tags,
        collectionIds: input.patch.collectionIds ?? meta.collectionIds,
      });

      let status: UpdateItemStatus = 'applied';
      let wanted: ItemMeta;
      let copyOf: ItemMeta | undefined;
      if (input.basedOnRevision === row.revision) {
        wanted = apply(current);
      } else {
        if (input.base !== undefined && input.base.type !== row.type) throw new SaveSphereError('type-immutable', 'The item type cannot change.');
        const local = apply(input.base ?? current);
        const outcome = mergeItemMeta(
          input.base ?? null,
          { meta: { ...local, trashedAt: current.trashedAt, needsReview: current.needsReview }, updatedAt: iso(editedAt), deviceId: deviceId ?? '' },
          { meta: current, updatedAt: row.updated_at, deviceId: row.created_by_device ?? '', fieldTimes },
        );
        if (outcome.kind === 'rejected') throw new SaveSphereError('type-immutable', 'The item type cannot change.');
        wanted = outcome.meta;
        status = 'merged';
        if (outcome.kind === 'conflict') {
          copyOf = outcome.copy.meta;
          status = 'conflict-copied';
        }
      }

      // What a device set, and when (never later than now): stamped even when the value already stands, so a third, older edit cannot undo it.
      const asserted = input.at === undefined ? [] : TIMED_ITEM_FIELDS.filter((field) => input.patch[field] !== undefined && input.patch[field] !== (input.base ?? current)[field] && wanted[field] === input.patch[field]);
      const stampFields = (): void => {
        for (const field of asserted) {
          const at = iso(Math.min(editedAt, ctx.now()));
          db.prepare('UPDATE items SET field_times = json_set(COALESCE(field_times, \'{}\'), ?, ?) WHERE id = ?').run(`$.${field}`, held[field] !== undefined && held[field] > at ? held[field] : at, id);
        }
      };

      const tags = tagDiff(ctx, id, wanted.tags);
      const collections = memberDiff(ctx, id, wanted.collectionIds);
      // Filing, tagging and archiving triage an untriaged item (PD-183). An item in the trash is the deleted-edit rule's (bumpItem), never this one.
      // The AI's own apply (Milestone 1032) never triages: an item it tags or files stays in the inbox for the owner to confirm.
      const inboxNext = row.trashed_at !== null || isAiActor(actor) || actor.kind === 'guest' ? undefined : planInbox(
        { inboxAt: row.inbox_at, inboxReason: row.inbox_reason as InboxReason | null, snoozedUntil: row.snoozed_until }, input.patch,
        tags.add.length > 0 || collections.add.length > 0 || (wanted.archived && row.archived === 0), iso(editedAt),
      );
      // The owner's own manual change pins what it set (Milestone 1032, PD-257): a title, a tag set (any add or remove) and a destination (any add or remove). An import's, the AI's, a device's and the system's never do.
      const manual: PinField[] = pinsOnManualChange(actor)
        ? [...(wanted.title !== row.title ? ['title' as const] : []), ...(tags.add.length + tags.remove.length > 0 ? ['tags' as const] : []), ...(collections.add.length + collections.remove.length > 0 ? ['destination' as const] : [])]
        : [];
      const pinsNow = pinsMerge(parsePinsText(row.pins), pinsMerge(wanted.pins, Object.fromEntries(manual.map((field) => [field, true])) as Pins));
      const pinsChanged = !pinsEqual(pinsNow, parsePinsText(row.pins));
      const changed = [wanted.title !== row.title, wanted.pinned !== (row.pinned === 1), wanted.archived !== (row.archived === 1), tags.add.length + tags.remove.length > 0, collections.add.length + collections.remove.length > 0, inboxNext !== undefined]
        .filter(Boolean).length;
      // A pin the edit added is a side effect of the edit (it is not counted in the audit's `changed`); a change of pins alone still moves the revision.
      if (changed === 0 && !pinsChanged && copyOf === undefined) {
        stampFields();
        return { status: 'unchanged', item: viewOf(id) };
      }

      const at = ctx.now();
      let revision = row.revision;
      if (changed > 0 || pinsChanged) {
        const bumped = bumpItem(ctx, id, at);
        revision = bumped.revision;
        db.prepare('UPDATE items SET title = ?, pinned = ?, archived = ? WHERE id = ?').run(wanted.title, wanted.pinned ? 1 : 0, wanted.archived ? 1 : 0, id);
        if (pinsChanged) db.prepare('UPDATE items SET pins = ? WHERE id = ?').run(pinsText(pinsNow), id);
        if (manual.length > 0 || (pinsOnManualChange(actor) && (wanted.pinned !== (row.pinned === 1) || wanted.archived !== (row.archived === 1)))) markOwnerEdited(ctx, id);
        if (inboxNext !== undefined && !bumped.trashEdited) db.prepare('UPDATE items SET inbox_at = ?, inbox_reason = ?, snoozed_until = ? WHERE id = ?').run(inboxNext.inboxAt, inboxNext.inboxReason, inboxNext.snoozedUntil, id);
        // Last-writer-wins (PD-158) compares when an edit was MADE. A device's own `at` is that time, so it stamps the row (never later than now, never earlier than the
        // item already says); otherwise the first operation to reach the Hub would stamp the Hub's receipt time and win every later same-field conflict, whichever
        // edit was actually later.
        if (input.at !== undefined) db.prepare('UPDATE items SET updated_at = ? WHERE id = ?').run(iso(Math.max(Date.parse(row.updated_at), Math.min(editedAt, at))), id);
        stampFields();
        if (!isEmptyDiff(tags)) writeTagChanges(ctx, id, tags, revision, at, deviceId);
        if (!isEmptyDiff(collections)) writeMemberChanges(ctx, id, collections, revision, at, deviceId);
        appendFeed(db, { kind: 'item', id, op: 'upsert', revision, at, deviceId });
        if (wanted.title !== row.title && !bumped.trashEdited && actor.kind !== 'guest') relinkUnresolved(ctx, id, wanted.title, at, deviceId);
        auditEvent(ctx, { event: 'savesphere.item-updated', actor, at, dedupeKey: `item.updated:${id}:${revision}`, detail: { itemId: id, revision, changed } });
      }

      let conflictCopyId: string | undefined;
      if (copyOf !== undefined) {
        conflictCopyId = ctx.newId();
        inserted(
          { title: copyOf.title, pinned: copyOf.pinned, archived: copyOf.archived, tags: copyOf.tags, collectionIds: copyOf.collectionIds },
          conflictCopyId, row.type as ItemType, { needsReview: true, conflictOf: id, inboxReason: 'needs-review' }, at, deviceId,
        );
        insertSystemLink(ctx, { kind: 'conflict-of', fromItemId: conflictCopyId, toItemId: id }, at, deviceId);
        if (isNoteLikeItemType(row.type)) hooks.docs?.()?.copyDoc(id, conflictCopyId);
        else if (row.type === 'canvas') hooks.docs?.()?.copyDoc(id, conflictCopyId, 'canvas'); // Milestone 994: the copy is a canvas with the original's document
        auditEvent(ctx, { event: 'savesphere.item-conflict-copied', actor, at, dedupeKey: `item.conflict-copied:${conflictCopyId}`, detail: { itemId: id, copyId: conflictCopyId, revision } });
      }
      return { status: copyOf === undefined && changed === 0 ? 'unchanged' : status, item: viewOf(id), ...(conflictCopyId === undefined ? {} : { conflictCopyId }) };
    });
  }

  function setTrashed(id: string, trashed: boolean, actor: SaveSphereActor): ItemView {
    return commit(ctx, () => {
      const row = requireRow(id);
      if ((row.trashed_at !== null) === trashed) return viewOf(id);
      const at = ctx.now();
      const stamp = iso(at);
      const revision = row.revision + 1;
      if (trashed) {
        // Trashing triages an untriaged item (PD-183): the inbox fields go in the same revision as the trash.
        db.prepare('UPDATE items SET trashed_at = ?, purge_eligible = 0, inbox_at = NULL, inbox_reason = NULL, snoozed_until = NULL, revision = ?, updated_at = ? WHERE id = ?').run(stamp, revision, stamp, id);
      } else {
        db.prepare('UPDATE items SET trashed_at = NULL, purge_eligible = 0, deleted_edit = 0, revision = ?, updated_at = ? WHERE id = ?').run(revision, stamp, id);
        if (actor.kind !== 'guest') relinkUnresolved(ctx, id, row.title, at, deviceIdOf(actor));
      }
      appendFeed(db, { kind: 'item', id, op: 'upsert', revision, at, deviceId: deviceIdOf(actor) });
      auditEvent(ctx, {
        event: trashed ? 'savesphere.item-trashed' : 'savesphere.item-restored', actor, at, dedupeKey: `${trashed ? 'savesphere.item-trashed' : 'savesphere.item-restored'}:${id}:${revision}`, detail: { itemId: id, revision },
      });
      return viewOf(id);
    });
  }

  return {
    create(input, actor) {
      if (isVaultItemType(input.type)) throw new SaveSphereError('vault-type', 'Vault items are created through the vault.');
      if (!isItemType(input.type) || (input.type !== 'file' && !isNoteLikeItemType(input.type))) throw new SaveSphereError('invalid', 'The item type must be note, file, task, journal, flashcard, person or event.');
      if (input.typeId !== undefined && !isItemTypeId(input.typeId)) throw new SaveSphereError('invalid', 'The type id is not valid.');
      const type: ItemType = input.type;
      if (input.title !== undefined && !isValidTitle(input.title)) throw new SaveSphereError('invalid', 'The title is too long.');
      if (input.id !== undefined && !isItemId(input.id)) throw new SaveSphereError('invalid', 'The item id must be a UUIDv7.');
      return commit(ctx, () => {
        const id = input.id ?? ctx.newId();
        if (rowOf(id) !== undefined) throw new SaveSphereError('exists', 'An item with that id already exists.');
        const placed = input.typeId === undefined ? undefined : placeInType(input.typeId, type);
        const withNotebook = placed?.notebookId === undefined || (input.collectionIds ?? []).includes(placed.notebookId) ? input : { ...input, collectionIds: [...(input.collectionIds ?? []), placed.notebookId] };
        const at = ctx.now();
        inserted(withNotebook, id, type, { needsReview: false, conflictOf: null, ...(actor.kind === 'guest' ? { noRelink: true } : {}), ...(placed?.rowTypeId === undefined ? {} : { typeId: placed.rowTypeId }) }, at, deviceIdOf(actor));
        if (type !== 'file') hooks.docs?.()?.ensureDoc(id);
        // An item of a built-in kind is the first thing a replica needs that type's seeded property definitions for (Milestone 1009): announce them in the same transaction.
        if (type !== 'note' && type !== 'file') announceBuiltinProperties(db, `builtin:${type}`, at);
        const view = viewOf(id);
        auditEvent(ctx, { event: 'savesphere.item-created', actor, at, dedupeKey: `item.created:${id}`, detail: { itemId: id, type, tags: view.tags.length, collections: view.collectionIds.length } });
        return view;
      });
    },

    createCanvas(input, actor) {
      if (input.title !== undefined && !isValidTitle(input.title)) throw new SaveSphereError('invalid', 'The title is too long.');
      if (input.id !== undefined && !isItemId(input.id)) throw new SaveSphereError('invalid', 'The item id must be a UUIDv7.');
      return commit(ctx, () => {
        const id = input.id ?? ctx.newId();
        if (rowOf(id) !== undefined) throw new SaveSphereError('exists', 'An item with that id already exists.');
        const at = ctx.now();
        inserted(input, id, 'canvas', { needsReview: false, conflictOf: null }, at, deviceIdOf(actor));
        hooks.docs?.()?.ensureCanvasDoc?.(id);
        const view = viewOf(id);
        auditEvent(ctx, { event: 'savesphere.canvas-created', actor, at, dedupeKey: `canvas.created:${id}`, detail: { itemId: id, tags: view.tags.length, collections: view.collectionIds.length } });
        return view;
      });
    },

    createCaptured(input, actor) {
      if (!['note', 'file', 'bookmark'].includes(input.type)) throw new SaveSphereError('invalid', 'A capture makes a note, a file or a bookmark.');
      if (input.title !== undefined && !isValidTitle(input.title)) throw new SaveSphereError('invalid', 'The title is too long.');
      if (input.id !== undefined && !isItemId(input.id)) throw new SaveSphereError('invalid', 'The item id must be a UUIDv7.');
      return commit(ctx, () => {
        const id = input.id ?? ctx.newId();
        if (rowOf(id) !== undefined) throw new SaveSphereError('exists', 'An item with that id already exists.');
        const at = ctx.now();
        inserted(input, id, input.type, { needsReview: false, conflictOf: null, ...(input.inboxReason === undefined ? {} : { inboxReason: input.inboxReason }), ...(input.sourceMeta === undefined ? {} : { sourceMeta: input.sourceMeta }) }, at, deviceIdOf(actor));
        if (input.type !== 'file') hooks.docs?.()?.ensureDoc(id);
        return viewOf(id);
      });
    },

    returnToInbox(id, reason, actor) {
      return commit(ctx, () => {
        const row = requireRow(id);
        if (row.trashed_at !== null) throw new SaveSphereError('invalid', 'An item in the trash cannot return to the inbox.');
        const at = ctx.now();
        const bumped = bumpItem(ctx, id, at);
        const next = enterInbox(NOT_IN_INBOX, reason, iso(at));
        db.prepare('UPDATE items SET inbox_at = ?, inbox_reason = ?, snoozed_until = NULL WHERE id = ?').run(next.inboxAt, next.inboxReason, id);
        appendFeed(db, { kind: 'item', id, op: 'upsert', revision: bumped.revision, at, deviceId: deviceIdOf(actor) });
        return viewOf(id);
      });
    },

    setInbox(id, change, actor) {
      return commit(ctx, () => {
        const row = requireRow(id);
        const resolves = change.kind === 'leave' && change.resolveReview === true && (row.needs_review === 1 || row.deleted_edit === 1);
        let touched = false;
        if (change.kind === 'leave') {
          if (row.inbox_at !== null) touched = leaveInboxRow(ctx, id);
          if (resolves) {
            db.prepare('UPDATE items SET needs_review = 0, deleted_edit = 0 WHERE id = ?').run(id);
            touched = true;
          }
        } else {
          const until = change.until === null ? null : canonicalInstant(change.until, 'until');
          if (row.inbox_at !== null && row.snoozed_until !== until) {
            db.prepare('UPDATE items SET snoozed_until = ? WHERE id = ?').run(until, id);
            touched = true;
          }
        }
        if (!touched) return { changed: false, item: viewOf(id) };
        const at = ctx.now();
        const revision = row.revision + 1;
        db.prepare('UPDATE items SET revision = ? WHERE id = ?').run(revision, id);
        appendFeed(db, { kind: 'item', id, op: 'upsert', revision, at, deviceId: deviceIdOf(actor) });
        return { changed: true, item: viewOf(id) };
      });
    },

    setPins(id, pins, actor) {
      const wanted = parsePins(pins);
      return commit(ctx, () => {
        const row = requireRow(id);
        const current = parsePinsText(row.pins);
        const next = pinsMerge(current, wanted);
        if (pinsEqual(current, next)) return { changed: false, item: viewOf(id) };
        const at = ctx.now();
        const revision = row.revision + 1;
        db.prepare('UPDATE items SET pins = ?, revision = ? WHERE id = ?').run(pinsText(next), revision, id);
        appendFeed(db, { kind: 'item', id, op: 'upsert', revision, at, deviceId: deviceIdOf(actor) });
        return { changed: true, item: viewOf(id) };
      });
    },

    unsetPins(id, fields, actor) {
      return commit(ctx, () => {
        const row = requireRow(id);
        const current = parsePinsText(row.pins);
        const next = Object.fromEntries(Object.entries(current).filter(([field]) => !(fields as readonly string[]).includes(field))) as Pins;
        if (pinsEqual(current, next)) return { changed: false, item: viewOf(id) };
        const at = ctx.now();
        const revision = row.revision + 1;
        db.prepare('UPDATE items SET pins = ?, revision = ? WHERE id = ?').run(pinsText(next), revision, id);
        appendFeed(db, { kind: 'item', id, op: 'upsert', revision, at, deviceId: deviceIdOf(actor) });
        return { changed: true, item: viewOf(id) };
      });
    },

    markOpened(id, actor) {
      const row = db.prepare('SELECT trashed_at, last_opened_at FROM items WHERE id = ? AND NOT EXISTS (SELECT 1 FROM vault_items v WHERE v.id = items.id)').get(id) as { trashed_at: string | null; last_opened_at: string | null } | undefined;
      if (row === undefined) throw new SaveSphereError('not-found', 'That item does not exist.');
      const now = ctx.now();
      const at = iso(now);
      if (row.trashed_at !== null || row.last_opened_at?.slice(0, 10) === at.slice(0, 10)) return { recorded: false };
      commit(ctx, () => {
        db.prepare('UPDATE items SET last_opened_at = ? WHERE id = ?').run(at, id);
        auditEvent(ctx, { event: 'savesphere.item-opened', actor, at: now, dedupeKey: `item.opened:${id}:${at.slice(0, 10)}`, detail: { itemId: id } });
      });
      return { recorded: true };
    },

    setResurface(id, attr, actor) {
      const wanted = parseResurface(attr);
      return commit(ctx, () => {
        const row = requireRow(id);
        if (resurfaceEqual(parseResurfaceText(row.resurface), wanted)) return { changed: false, item: viewOf(id) };
        const at = ctx.now();
        const revision = row.revision + 1;
        db.prepare('UPDATE items SET resurface = ?, revision = ? WHERE id = ?').run(JSON.stringify(wanted), revision, id);
        appendFeed(db, { kind: 'item', id, op: 'upsert', revision, at, deviceId: deviceIdOf(actor) });
        return { changed: true, item: viewOf(id) };
      });
    },

    get: (id) => {
      const row = rowOf(id);
      return row === undefined ? undefined : viewsOf([row])[0];
    },

    getMany: (ids) => {
      if (ids.length === 0) return [];
      const rows = db.prepare(`SELECT ${COLUMNS} FROM items i WHERE i.id IN (${ids.map(() => '?').join(', ')})`).all(...ids) as unknown as ItemRow[];
      const views = new Map(viewsOf(rows).map((view) => [view.id, view]));
      return ids.flatMap((id) => { const view = views.get(id); return view === undefined ? [] : [view]; });
    },

    list: (query = {}) => list(query, false),
    needsReviewList: (query = {}) => list({ ...query }, true),

    update,
    setPinned: (id, pinned, actor) => update(id, { basedOnRevision: requireRow(id).revision, patch: { pinned } }, actor),
    setArchived: (id, archived, actor) => update(id, { basedOnRevision: requireRow(id).revision, patch: { archived } }, actor),

    trash: (id, actor) => setTrashed(id, true, actor),
    restore: (id, actor) => setTrashed(id, false, actor),

    resolveReview(id, actor) {
      return commit(ctx, () => {
        const row = requireRow(id);
        if (row.needs_review === 0 && row.deleted_edit === 0) return viewOf(id);
        const at = ctx.now();
        const revision = row.revision + 1;
        db.prepare('UPDATE items SET needs_review = 0, deleted_edit = 0, revision = ? WHERE id = ?').run(revision, id);
        appendFeed(db, { kind: 'item', id, op: 'upsert', revision, at, deviceId: deviceIdOf(actor) });
        auditEvent(ctx, { event: 'savesphere.item-updated', actor, at, dedupeKey: `item.updated:${id}:${revision}`, detail: { itemId: id, revision, changed: 1 } });
        return viewOf(id);
      });
    },

    touchContent(id, actor, atIso) {
      const editedAt = atIso === undefined ? ctx.now() : Date.parse(atIso);
      if (Number.isNaN(editedAt)) throw new SaveSphereError('invalid', 'The edit time is not a valid date.');
      return commit(ctx, () => {
        const row = requireRow(id);
        const at = Math.max(editedAt, Date.parse(row.updated_at));
        if (row.trashed_at === null) {
          db.prepare('UPDATE items SET updated_at = ? WHERE id = ?').run(iso(at), id);
          return { trashEdited: false };
        }
        const bumped = bumpItem(ctx, id, at);
        appendFeed(db, { kind: 'item', id, op: 'upsert', revision: bumped.revision, at, deviceId: deviceIdOf(actor) });
        auditEvent(ctx, { event: 'savesphere.item-updated', actor, at, dedupeKey: `item.updated:${id}:${bumped.revision}`, detail: { itemId: id, revision: bumped.revision, changed: 1 } });
        return { trashEdited: true };
      });
    },

    markPurgeEligible(options = {}) {
      const at = ctx.now();
      const cutoff = iso(at - (options.retentionMs ?? TRASH_RETENTION_MS));
      return commit(ctx, () => {
        const rows = db.prepare('SELECT id FROM items WHERE trashed_at IS NOT NULL AND purge_eligible = 0 AND trashed_at <= ? ORDER BY trashed_at, id').all(cutoff) as unknown as { id: string }[];
        const mark = db.prepare('UPDATE items SET purge_eligible = 1, revision = revision + 1 WHERE id = ? RETURNING revision');
        for (const { id } of rows) {
          const { revision } = mark.get(id) as { revision: number };
          appendFeed(db, { kind: 'item', id, op: 'upsert', revision, at, deviceId: null });
        }
        return { marked: rows.map((row) => row.id) };
      });
    },
  };
}
