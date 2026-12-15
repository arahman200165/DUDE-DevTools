import { INBOX_SNOOZE_MAX_MS, INBOX_TAGS_MAX, isInboxMember } from './inbox.js';
import type { InboxMember, InboxState } from './inbox.js';
import { COLLECTIONS_PER_ITEM_MAX, TAGS_PER_ITEM_MAX } from './limits.js';
import { normalizeTagName } from './item.js';

/**
 * The replica side of inbox triage (32-SS5, Milestone 1022, PD-261): pure planners that, from the rows a replica holds, decide what a triage action does and produce BOTH the outbox operations it needs (the existing
 * replica operations of the Hub's `metadata-ops.ts`: `item.update` carrying the inbox fields of PD-183, `item.trash`, `item.restore`, `item.create` and `link.create`; NO operation is new) AND the optimistic local
 * change, so the Device Agent and the Android app cannot drift from each other or from the Hub's `inbox-service.ts`. A step names the item and the payload; the host stamps `basedOnRevision` and `base` on an
 * `item.update` (it holds the confirmed revision) and writes the optimistic rows with its own edit function (`editItem`, `trashItem`, ...), which folds and queues the operation. Nothing here reads a clock or a
 * random source: `now` is an ISO instant and the new task's id is minted by the caller.
 *
 * What a replica CANNOT do, by the Hub's own rules: an item's base kind never changes (PD-158, `type-immutable`), so "convert to task" is NOT a type change. It creates a NEW task item titled like the inbox
 * item, links it back with a `source` link, and the inbox item leaves the inbox: three operations that already exist. A trashed deleted-edit item (PD-159) that the owner files, tags or archives is restored first
 * (the owner decided to keep it); marking it done, trashing it again or snoozing it is a Hub action (`hub-only`), because a replica operation cannot name a trashed item's inbox fields.
 */

export type InboxPlanRefusalCode = 'not-found' | 'invalid' | 'limit-exceeded' | 'hub-only' | 'already-task';

export interface InboxPlanRefused { ok: false; code: InboxPlanRefusalCode; message: string }
const refuse = (code: InboxPlanRefusalCode, message: string): InboxPlanRefused => ({ ok: false, code, message });

/** The metadata patch an `item.update` carries (the inbox fields and the sets a triage changes; `SaveSphereItemPatch` of the Hub contract is a superset). */
export interface InboxStepPatch {
  archived?: boolean;
  tags?: string[];
  collectionIds?: string[];
  inboxAt?: string | null;
  inboxReason?: 'capture' | 'duplicate' | 'needs-review' | 'import-report' | null;
  snoozedUntil?: string | null;
}

export type InboxStep =
  | { type: 'item.update'; id: string; patch: InboxStepPatch }
  | { type: 'item.trash'; id: string }
  | { type: 'item.restore'; id: string }
  | { type: 'item.create'; id: string; itemType: 'task'; title: string }
  | { type: 'link.create'; fromItemId: string; toItemId: string; kind: 'source' };

/** The item as the planners read it. */
export interface InboxPlanItem extends InboxMember {
  id: string;
  type: string;
  title: string;
  archived: boolean;
  tags: readonly string[];
  collectionIds: readonly string[];
}

/** What the item looks like locally after the plan: the inbox state, and the fields the action moved. */
export interface InboxLocalChange {
  inbox: InboxState;
  archived?: boolean;
  trashedAt?: string | null;
  tags?: string[];
  collectionIds?: string[];
  /** The new task of a conversion. */
  createdTask?: { id: string; title: string };
}

export type InboxPlan = { ok: true; changed: boolean; steps: InboxStep[]; local: InboxLocalChange } | InboxPlanRefused;

const LEFT: InboxState = { inboxAt: null, inboxReason: null, snoozedUntil: null };
const stateOf = (item: InboxMember): InboxState => ({ inboxAt: item.inboxAt, inboxReason: item.inboxReason, snoozedUntil: item.snoozedUntil });
const sortedUnique = (values: readonly string[]): string[] => [...new Set(values)].sort();
const sameSet = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((value, index) => value === b[index]);

/** An instant as canonical ISO-8601 UTC, or null. */
export function canonicalInboxInstant(value: unknown): string | null {
  const ms = typeof value === 'string' && value.length <= 40 ? Date.parse(value) : Number.NaN;
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

/** Checks a snooze end like the Hub: a valid instant, in the future, at most a year (366 days) away. Returns the canonical instant. */
export function checkSnoozeUntil(until: unknown, now: string): { ok: true; until: string } | InboxPlanRefused {
  const at = canonicalInboxInstant(until);
  if (at === null) return refuse('invalid', 'Snoozing needs a time to come back.');
  const nowMs = Date.parse(now);
  if (Date.parse(at) <= nowMs) return refuse('invalid', 'A snooze must end in the future.');
  if (Date.parse(at) > nowMs + INBOX_SNOOZE_MAX_MS) return refuse('invalid', 'A snooze lasts at most a year.');
  return { ok: true, until: at };
}

/** A trashed item takes no edit unless it is a deleted-edit item (PD-159), which a keeping action restores first. */
function keepSteps(item: InboxPlanItem): InboxPlanRefused | InboxStep[] {
  if (item.trashedAt === null) return [];
  if (!item.deletedEdit) return refuse('invalid', 'An item in the trash cannot be edited; restore it first.');
  return [{ type: 'item.restore', id: item.id }];
}

const hubOnlyTrashed = (item: InboxPlanItem): InboxPlanRefused | null =>
  item.trashedAt !== null ? refuse('hub-only', 'This item was edited after it was deleted elsewhere. File, tag or archive it to keep it; the other choices need the Hub.') : null;

/** Leaving the inbox is its own `item.update` field; an item that is not in the inbox needs none. */
const leave = (item: InboxPlanItem): { patch: InboxStepPatch; inbox: InboxState } => (item.inboxAt === null ? { patch: {}, inbox: LEFT } : { patch: { inboxAt: null }, inbox: LEFT });

function finish(item: InboxPlanItem, steps: InboxStep[], patch: InboxStepPatch, local: InboxLocalChange, extraChanged: boolean): InboxPlan {
  const out = [...steps];
  if (Object.keys(patch).length > 0) out.push({ type: 'item.update', id: item.id, patch });
  return { ok: true, changed: extraChanged || out.length > 0, steps: out, local: { ...local, ...(item.trashedAt !== null && steps.length > 0 ? { trashedAt: null } : {}) } };
}

/** Files the item into a notebook or collection (a live one) and takes it out of the inbox. */
export function planFile(item: InboxPlanItem, collection: { id: string; trashed: boolean } | undefined): InboxPlan {
  if (collection === undefined) return refuse('not-found', 'That notebook or collection does not exist.');
  if (collection.trashed) return refuse('invalid', 'A trashed collection takes no new items.');
  const keep = keepSteps(item);
  if (!Array.isArray(keep)) return keep;
  const added = !item.collectionIds.includes(collection.id);
  const collectionIds = sortedUnique([...item.collectionIds, collection.id]);
  if (added && collectionIds.length > COLLECTIONS_PER_ITEM_MAX) return refuse('limit-exceeded', `An item belongs to at most ${COLLECTIONS_PER_ITEM_MAX} collections.`);
  const left = leave(item);
  return finish(item, keep, { ...(added ? { collectionIds } : {}), ...left.patch }, { inbox: left.inbox, ...(added ? { collectionIds } : {}) }, false);
}

/** Adds tags (1 to 20 names, normalized like the Hub) and takes the item out of the inbox. */
export function planTag(item: InboxPlanItem, names: readonly string[]): InboxPlan {
  if (names.length === 0 || names.length > INBOX_TAGS_MAX) return refuse('invalid', `Tagging needs 1 to ${INBOX_TAGS_MAX} tag names.`);
  const wanted: string[] = [];
  for (const raw of names) {
    const name = normalizeTagName(raw);
    if (name === null) return refuse('invalid', `"${raw}" is not a usable tag name.`);
    wanted.push(name);
  }
  const keep = keepSteps(item);
  if (!Array.isArray(keep)) return keep;
  const tags = sortedUnique([...item.tags, ...wanted]);
  if (tags.length > TAGS_PER_ITEM_MAX) return refuse('limit-exceeded', `An item holds at most ${TAGS_PER_ITEM_MAX} tags.`);
  const added = !sameSet(tags, sortedUnique(item.tags));
  const left = leave(item);
  return finish(item, keep, { ...(added ? { tags } : {}), ...left.patch }, { inbox: left.inbox, ...(added ? { tags } : {}) }, false);
}

/** Archives the item and takes it out of the inbox. */
export function planArchive(item: InboxPlanItem): InboxPlan {
  const keep = keepSteps(item);
  if (!Array.isArray(keep)) return keep;
  const left = leave(item);
  return finish(item, keep, { ...(item.archived ? {} : { archived: true }), ...left.patch }, { inbox: left.inbox, ...(item.archived ? {} : { archived: true }) }, false);
}

/** Moves the item to the trash (the existing soft delete; a purge is the Hub's confirmed step). Trashing takes it out of the inbox. */
export function planTrash(item: InboxPlanItem, now: string): InboxPlan {
  const refused = hubOnlyTrashed(item);
  if (refused !== null) return refused;
  return { ok: true, changed: true, steps: [{ type: 'item.trash', id: item.id }], local: { inbox: LEFT, trashedAt: now } };
}

/** Done: out of the inbox, nothing else changes. */
export function planDone(item: InboxPlanItem): InboxPlan {
  const refused = hubOnlyTrashed(item);
  if (refused !== null) return refused;
  const left = leave(item);
  return finish(item, [], left.patch, { inbox: left.inbox }, false);
}

/** Snoozes an item that is in the inbox until `until` (checked like the Hub: in the future, at most a year); an item that is not in the inbox has nothing to hide (unchanged). */
export function planSnooze(item: InboxPlanItem, until: unknown, now: string): InboxPlan {
  const checked = checkSnoozeUntil(until, now);
  if (!checked.ok) return checked;
  const refused = hubOnlyTrashed(item);
  if (refused !== null) return refused;
  if (!isInboxMember(item)) return { ok: true, changed: false, steps: [], local: { inbox: stateOf(item) } };
  if (item.snoozedUntil === checked.until) return { ok: true, changed: false, steps: [], local: { inbox: stateOf(item) } };
  return finish(item, [], { snoozedUntil: checked.until }, { inbox: { ...stateOf(item), snoozedUntil: checked.until } }, false);
}

/** Ends a snooze early. */
export function planUnsnooze(item: InboxPlanItem): InboxPlan {
  const refused = hubOnlyTrashed(item);
  if (refused !== null) return refused;
  if (!isInboxMember(item) || item.snoozedUntil === null) return { ok: true, changed: false, steps: [], local: { inbox: stateOf(item) } };
  return finish(item, [], { snoozedUntil: null }, { inbox: { ...stateOf(item), snoozedUntil: null } }, false);
}

/** An item the owner triaged goes back into the inbox with reason `capture`; one that is already in it just loses its snooze. */
export function planReturn(item: InboxPlanItem, now: string): InboxPlan {
  const refused = hubOnlyTrashed(item);
  if (refused !== null) return refused;
  if (item.inboxAt !== null) return planUnsnooze(item);
  return finish(item, [], { inboxAt: now, inboxReason: 'capture' }, { inbox: { inboxAt: now, inboxReason: 'capture', snoozedUntil: null } }, false);
}

/**
 * Converts an inbox item to a task: a NEW task item (`item.create`, the id minted by the caller) titled like the item, a `source` link from the task to the item (`link.create`) and the item leaves the inbox. The
 * item itself is not changed otherwise (its base kind cannot be, PD-158). A task, or a trashed item, is refused.
 */
export function planConvertToTask(item: InboxPlanItem, taskId: string): InboxPlan {
  if (item.type === 'task') return refuse('already-task', 'That item is already a task.');
  if (item.trashedAt !== null) return refuse('invalid', 'An item in the trash cannot be converted; restore it first.');
  const title = item.title.trim().slice(0, 300);
  const left = leave(item);
  const steps: InboxStep[] = [
    { type: 'item.create', id: taskId, itemType: 'task', title },
    { type: 'link.create', fromItemId: taskId, toItemId: item.id, kind: 'source' },
  ];
  if (Object.keys(left.patch).length > 0) steps.push({ type: 'item.update', id: item.id, patch: left.patch });
  return { ok: true, changed: true, steps, local: { inbox: left.inbox, createdTask: { id: taskId, title } } };
}

export type InboxTriageRequestAction = 'file' | 'tag' | 'archive' | 'trash' | 'done' | 'snooze' | 'unsnooze' | 'return' | 'convert-to-task';

export interface InboxTriageInput {
  action: InboxTriageRequestAction;
  /** `file`: the notebook or collection as the replica knows it. */
  collection?: { id: string; trashed: boolean };
  /** `tag`: the names to add. */
  tags?: readonly string[];
  /** `snooze`: when the item comes back. */
  until?: string;
  /** `convert-to-task`: the new task's id. */
  taskId?: string;
}

const ACTIONS: readonly string[] = ['file', 'tag', 'archive', 'trash', 'done', 'snooze', 'unsnooze', 'return', 'convert-to-task'];

/** Checks a request as a whole, before any item is touched (the Hub's `prepare`): a refusal here is the answer for the call, never a per-item failure. */
export function checkInboxTriageRequest(input: InboxTriageInput, now: string): InboxPlanRefused | null {
  if (!ACTIONS.includes(input.action)) return refuse('invalid', 'Unknown triage action.');
  if (input.action === 'file' && input.collection === undefined) return refuse('not-found', 'Filing needs a notebook or collection that exists.');
  if (input.action === 'file' && input.collection?.trashed === true) return refuse('invalid', 'A trashed collection takes no new items.');
  if (input.action === 'tag' && (input.tags === undefined || input.tags.length === 0 || input.tags.length > INBOX_TAGS_MAX)) return refuse('invalid', `Tagging needs 1 to ${INBOX_TAGS_MAX} tag names.`);
  if (input.action === 'snooze') { const checked = checkSnoozeUntil(input.until, now); if (!checked.ok) return checked; }
  if (input.action === 'convert-to-task' && input.taskId === undefined) return refuse('invalid', 'Converting needs the id of the new task.');
  return null;
}

/** Plans one triage action for one item (the dispatcher the Agent and the Android app both call). */
export function planInboxTriage(item: InboxPlanItem, input: InboxTriageInput, now: string): InboxPlan {
  switch (input.action) {
    case 'file': return planFile(item, input.collection);
    case 'tag': return planTag(item, input.tags ?? []);
    case 'archive': return planArchive(item);
    case 'trash': return planTrash(item, now);
    case 'done': return planDone(item);
    case 'snooze': return planSnooze(item, input.until, now);
    case 'unsnooze': return planUnsnooze(item);
    case 'return': return planReturn(item, now);
    case 'convert-to-task': return planConvertToTask(item, input.taskId ?? '');
    default: return refuse('invalid', 'Unknown triage action.');
  }
}
