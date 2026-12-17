import { COLLECTIONS_PER_ITEM_MAX, LINKS_PER_ITEM_MAX, TAGS_PER_ITEM_MAX, TITLE_MAX_LENGTH } from '../limits.js';
import { isItemBaseKind, isValidCollectionName, normalizeTagName } from '../item.js';
import type { ItemBaseKind } from '../item.js';
import { isComputedPropertyKind, structureNameKey } from '../structure.js';
import type { ItemPropertyValue, PropertyDefKind } from '../structure.js';
import { validatePropertyValue, propertyValuesEqual } from '../property-value.js';
import { ORGANIZE_FIELD_KINDS, ORGANIZE_LINK_KINDS, PROPOSAL_LIMITS, cutChars, isConfidence, isFieldKind, ownValue, sanitizeReason } from './proposal.js';
import type { FieldKind, OrganizeLinkKind, Proposal } from './proposal.js';
import { isPinned, parsePins, pinForField, pinsMerge } from './pins.js';
import type { Pins } from './pins.js';

/**
 * The apply layer (32-SS5, Milestone 1032, PD-257). `applyProposal` is a PURE function from an item snapshot, a proposal and a policy to an `ItemPatch`, the list of what was applied and the list of what was skipped and
 * why. It is the ONLY way a proposal changes an item, and its safety is structural, not a matter of prompting:
 *
 * - The output type has only the allowlisted keys (`ITEM_PATCH_KEYS`). Each is built by explicit per-field code from values that were re-validated here; no input is spread into the patch and no key is ever taken
 *   from the input. The patch has no body, document, deletion, trash, merge or ID field, so no proposal, however hostile, can make one.
 * - A proposal is read by own-property access only, every list is capped before it is walked, and every field is handled in its own `try`: a hostile value becomes a `skipped` entry, never a throw and never a patch.
 * - The item snapshot and the proposal are never mutated.
 * - The patch is only ever ADDITIVE for tags, links and collections (the AI adds; it never removes a tag, a link or a notebook). The Hub applies it as one undoable revision attributed to "AI" (the `item_revisions` actor),
 *   in this order: the type move, then the property values (validated here against the NEW type), then tags, the notebook and links.
 *
 * Modes. `suggest`: the owner accepted what is in `acceptFields` (the inbox "accept"), so those fields apply whatever the confidence. `auto`: nothing was asked for, so a field applies only when ALL hold: the item is in the
 * inbox and the owner never edited it, the field kind is in the owner's opt-in set (`acceptFields`; `'all'` means every kind that may be automatic), the field's confidence is at least the threshold (default 0.85, clamped to
 * [0.5, 0.99]), and the kind is not `links` (an AI link is a derived link, drawn dashed and never accepted automatically). A field that does not pass stays a suggestion and shows in `skipped`.
 */
export const ITEM_PATCH_KEYS = ['title', 'typeId', 'addTags', 'createTags', 'addToCollectionId', 'createCollection', 'addLinks', 'setProperties'] as const;

export interface ItemPatch {
  /** The new title, trimmed, control characters removed, at most 300 characters, never empty. */
  title?: string;
  /** The `item_types` row to move the item to. Always of the item's own base kind. */
  typeId?: string;
  /** Normalised tag names to add (known and new). */
  addTags?: readonly string[];
  /** The subset of `addTags` that do not exist yet and are to be created (each was marked new, and the policy allowed it). */
  createTags?: readonly string[];
  /** A known notebook or collection to file the item into. */
  addToCollectionId?: string;
  /** A notebook to create and file the item into (the policy allowed it; no collection of that name exists). */
  createCollection?: { readonly name: string };
  /** Links to add from this item (kind `related` or `source`, never a system kind). */
  addLinks?: readonly { readonly targetItemId: string; readonly kind: OrganizeLinkKind }[];
  /** Property values to set: stored kinds only, validated against the type the item will have. */
  setProperties?: readonly { readonly propertyId: string; readonly value: ItemPropertyValue }[];
}

export type ApplyMode = 'suggest' | 'auto';

export const AUTO_THRESHOLD_DEFAULT = 0.85;
export const AUTO_THRESHOLD_MIN = 0.5;
export const AUTO_THRESHOLD_MAX = 0.99;

/** The owner's threshold as it is used: a number in [0.5, 0.99], 0.85 when absent or not a finite number. */
export function clampThreshold(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return AUTO_THRESHOLD_DEFAULT;
  return Math.min(AUTO_THRESHOLD_MAX, Math.max(AUTO_THRESHOLD_MIN, value));
}

export interface ItemPropertyEntry {
  propertyId: string;
  value: ItemPropertyValue;
}

/** What the apply layer reads of an item. */
export interface ItemSnapshot {
  id: string;
  /** The item's base kind (immutable). A vault type is refused. */
  baseKind: ItemBaseKind;
  /** The item's type row (`itemTypeRowId`): `builtin:<kind>` or an owner type. */
  typeRowId: string | null;
  title: string;
  /** Normalised tag names. */
  tags: readonly string[];
  collectionIds: readonly string[];
  /** Items this item already links to (typed links), so a suggestion is not added twice. */
  linkedItemIds?: readonly string[];
  /** The stored property values. */
  properties?: readonly ItemPropertyEntry[];
  /** True while the item is in the inbox (`inboxAt` set). */
  inInbox: boolean;
  /** True when the owner ever edited the item's content or metadata after capture. Anything but `false` counts as edited. */
  ownerEdited: boolean;
  trashed?: boolean;
  /** Set for a vault item; the layer refuses it (the vault is never organized, PD-264). */
  vault?: boolean;
  /** The hash of the content the proposal must have been made from; when present and different the proposal is stale. */
  contentHash?: string;
  /** The item's own pins (merged with the policy's). */
  pins?: Pins;
}

export interface CollectionRef {
  id: string;
  name: string;
  kind?: 'notebook' | 'collection';
  /** A flashcard deck is never a destination for an AI suggestion. */
  deck?: boolean;
  trashed?: boolean;
}

export interface PropertyDefRef {
  id: string;
  kind: PropertyDefKind;
  config: Record<string, unknown>;
}

/** One type row the policy knows, with the property definitions of that type. */
export interface TypeProps {
  typeId: string;
  baseKind: ItemBaseKind;
  properties: readonly PropertyDefRef[];
}
export type PropertyDefsOfItemType = readonly TypeProps[];

/** An item a link may point at. The caller leaves vault items out; the flags are a second guard. */
export interface KnownItemRef {
  id: string;
  typeRowId?: string | null;
  vault?: boolean;
  trashed?: boolean;
}

export interface OrganizePolicy {
  mode: ApplyMode;
  /** `suggest`: the fields the owner accepted. `auto`: the field kinds the owner opted into. `'all'` is every kind (links excepted in `auto`). */
  acceptFields: readonly FieldKind[] | 'all';
  /** `auto` only. Clamped to [0.5, 0.99]; default 0.85. */
  threshold?: number;
  /** Extra pins (the item's own are merged in). */
  pins?: Pins;
  /** Normalised names of the tags that exist. */
  knownTags: readonly string[];
  /** Tags the owner said never to suggest (normalised); skipped. */
  blockedTags?: readonly string[];
  /** Create a tag the model marked new. Default false. */
  allowNewTags?: boolean;
  knownCollections: readonly CollectionRef[];
  /** Create a notebook the model named. Default false. */
  allowNewCollections?: boolean;
  /** The items a link may name (the owner's visible items; never the vault). */
  knownItems: readonly KnownItemRef[];
  /** The type rows the policy knows and their property definitions. */
  typeProps: PropertyDefsOfItemType;
}

export const SKIP_REASONS = [
  'not-accepted', 'pinned', 'not-auto-eligible', 'link-never-auto', 'below-threshold', 'invalid', 'unchanged', 'duplicate', 'limit', 'blocked',
  'unknown-type', 'type-crosses-base-kind', 'unknown-collection', 'new-not-allowed', 'unknown-tag', 'unknown-item', 'self-link', 'unknown-property', 'computed-property', 'already-set', 'empty-title',
  'wrong-item', 'stale', 'not-organizable', 'error',
] as const;
export type SkipReason = (typeof SKIP_REASONS)[number];

export interface AppliedField {
  field: FieldKind;
  /** What was applied, short and safe to show (a tag name, a collection ID, a property ID); never body text. */
  detail: string;
  confidence: number;
  reason: string;
}

export interface SkippedField {
  field: FieldKind | 'proposal';
  reason: SkipReason;
  detail?: string;
}

export interface ApplyResult {
  patch: ItemPatch;
  applied: AppliedField[];
  skipped: SkippedField[];
}

const CONTROL_RUN = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g;

function cleanTitle(value: string): string {
  return cutChars(value.replace(CONTROL_RUN, ' ').replace(/\s+/g, ' ').trim(), TITLE_MAX_LENGTH).trim();
}

function toSet(values: readonly string[] | undefined): Set<string> {
  const out = new Set<string>();
  if (Array.isArray(values)) for (const value of values) if (typeof value === 'string') out.add(value);
  return out;
}

/** Reads an array field of a proposal, at most `max` entries; `over` says more were there. A non-array is "not usable". */
function readList(value: unknown, max: number): { entries: unknown[]; over: boolean } | null {
  if (!Array.isArray(value)) return null;
  return { entries: value.slice(0, max), over: value.length > max };
}

type MutablePatch = {
  -readonly [K in keyof ItemPatch]: ItemPatch[K] extends readonly (infer E)[] | undefined ? E[] | undefined : ItemPatch[K];
};

function refMap(refs: readonly KnownItemRef[] | undefined): Map<string, KnownItemRef> {
  const known = new Map<string, KnownItemRef>();
  if (Array.isArray(refs)) for (const ref of refs) if (ref !== null && typeof ref === 'object' && typeof ref.id === 'string') known.set(ref.id, ref);
  return known;
}

/**
 * Apply `proposal` to `item` under `policy`. Pure and total: it does not throw, mutate its arguments or read anything but its arguments. See the module comment for the rules.
 */
export function applyProposal(item: ItemSnapshot, proposal: Proposal, policy: OrganizePolicy): ApplyResult {
  const patch: MutablePatch = {};
  const applied: AppliedField[] = [];
  const skipped: SkippedField[] = [];
  const skip = (field: FieldKind | 'proposal', reason: SkipReason, detail?: string): void => {
    skipped.push(detail === undefined ? { field, reason } : { field, reason, detail: detail.slice(0, 80) });
  };

  try {
    // ---- Whole-proposal refusals --------------------------------------------------------------------------------------------------------------------
    if (item === null || typeof item !== 'object' || proposal === null || typeof proposal !== 'object' || policy === null || typeof policy !== 'object') {
      skip('proposal', 'invalid');
      return { patch, applied, skipped };
    }
    if (item.vault === true || item.trashed === true || !isItemBaseKind(item.baseKind) || typeof item.id !== 'string') {
      skip('proposal', 'not-organizable');
      return { patch, applied, skipped };
    }
    if (proposal.itemId !== item.id) {
      skip('proposal', 'wrong-item');
      return { patch, applied, skipped };
    }
    if (item.contentHash !== undefined && item.contentHash !== proposal.contentHash) {
      skip('proposal', 'stale');
      return { patch, applied, skipped };
    }
    const mode: ApplyMode = policy.mode === 'auto' ? 'auto' : 'suggest';
    const fields = ownValue(proposal, 'fields');
    if (typeof fields !== 'object' || fields === null) {
      skip('proposal', 'invalid');
      return { patch, applied, skipped };
    }

    // ---- Policy, normalised ---------------------------------------------------------------------------------------------------------------------------
    const pins = pinsMerge(parsePins(item.pins), parsePins(policy.pins));
    const threshold = clampThreshold(policy.threshold);
    const accepted: ReadonlySet<string> = policy.acceptFields === 'all' ? new Set<string>(ORGANIZE_FIELD_KINDS) : new Set<string>(Array.isArray(policy.acceptFields) ? policy.acceptFields.filter(isFieldKind) : []);
    const autoEligible = item.inInbox === true && item.ownerEdited === false;
    const knownTags = new Set<string>();
    for (const tag of toSet(policy.knownTags)) {
      const normal = normalizeTagName(tag);
      if (normal !== null) knownTags.add(normal);
    }
    const blockedTags = new Set<string>();
    for (const tag of toSet(policy.blockedTags)) {
      const normal = normalizeTagName(tag);
      if (normal !== null) blockedTags.add(normal);
    }

    /** The shared gate of a field kind: accepted, not pinned, automatic only where allowed. Returns false (and records why) when the field may not apply at all. */
    const open = (kind: FieldKind): boolean => {
      if (!accepted.has(kind)) {
        skip(kind, 'not-accepted');
        return false;
      }
      const pin = pinForField(kind);
      if (pin !== null && isPinned(pins, pin)) {
        skip(kind, 'pinned');
        return false;
      }
      if (mode === 'auto') {
        if (kind === 'links') {
          skip(kind, 'link-never-auto');
          return false;
        }
        if (!autoEligible) {
          skip(kind, 'not-auto-eligible');
          return false;
        }
      }
      return true;
    };
    /** The per-entry gate: a valid confidence and, in `auto`, at or above the threshold. Returns the confidence, or null after recording the skip. */
    const confident = (kind: FieldKind, entry: unknown, detail: string): number | null => {
      const confidence = ownValue(entry, 'confidence');
      if (!isConfidence(confidence)) {
        skip(kind, 'invalid', detail);
        return null;
      }
      if (mode === 'auto' && confidence < threshold) {
        skip(kind, 'below-threshold', detail);
        return null;
      }
      return confidence;
    };
    const reasonOf = (entry: unknown): string => {
      const reason = ownValue(entry, 'reason');
      return typeof reason === 'string' ? sanitizeReason(reason.slice(0, PROPOSAL_LIMITS.reasonInputChars)) : '';
    };
    const field = (name: string): unknown => ownValue(fields, name);
    const guard = (kind: FieldKind, body: () => void): void => {
      try {
        body();
      } catch {
        skip(kind, 'error');
      }
    };

    const typeById = new Map<string, TypeProps>();
    if (Array.isArray(policy.typeProps)) for (const type of policy.typeProps) if (type !== null && typeof type === 'object' && typeof type.typeId === 'string') typeById.set(type.typeId, type);
    let effectiveTypeId: string | null = typeof item.typeRowId === 'string' ? item.typeRowId : null;

    // ---- title ----------------------------------------------------------------------------------------------------------------------------------------
    guard('title', () => {
      const entry = field('title');
      if (entry === undefined) return;
      if (!open('title')) return;
      const confidence = confident('title', entry, 'title');
      if (confidence === null) return;
      const value = ownValue(entry, 'value');
      if (typeof value !== 'string') return skip('title', 'invalid');
      const title = cleanTitle(value.slice(0, TITLE_MAX_LENGTH * 4));
      if (title.length === 0) return skip('title', 'empty-title');
      if (title === item.title) return skip('title', 'unchanged');
      patch.title = title;
      applied.push({ field: 'title', detail: 'title', confidence, reason: reasonOf(entry) });
    });

    // ---- type -----------------------------------------------------------------------------------------------------------------------------------------
    guard('type_id', () => {
      const entry = field('typeId');
      if (entry === undefined) return;
      if (!open('type_id')) return;
      const confidence = confident('type_id', entry, 'type');
      if (confidence === null) return;
      const value = ownValue(entry, 'value');
      if (typeof value !== 'string') return skip('type_id', 'invalid');
      const target = typeById.get(value);
      if (target === undefined) return skip('type_id', 'unknown-type');
      // PD-243: the base kind is immutable, so an item moves only between the type rows of its own base kind.
      if (target.baseKind !== item.baseKind) return skip('type_id', 'type-crosses-base-kind');
      if (value === effectiveTypeId) return skip('type_id', 'unchanged');
      patch.typeId = value;
      effectiveTypeId = value;
      applied.push({ field: 'type_id', detail: value.slice(0, 64), confidence, reason: reasonOf(entry) });
    });

    // ---- tags -----------------------------------------------------------------------------------------------------------------------------------------
    guard('tags', () => {
      const entry = field('tags');
      if (entry === undefined) return;
      if (!open('tags')) return;
      const list = readList(ownValue(entry, 'values'), PROPOSAL_LIMITS.tags);
      if (list === null) return skip('tags', 'invalid');
      if (list.over) skip('tags', 'limit');
      const have = new Set<string>();
      for (const tag of toSet(item.tags)) have.add(normalizeTagName(tag) ?? tag);
      const adds: string[] = [];
      const creates: string[] = [];
      for (const raw of list.entries) {
        const name = ownValue(raw, 'name');
        if (typeof name !== 'string') {
          skip('tags', 'invalid');
          continue;
        }
        const normal = normalizeTagName(name.slice(0, 256));
        if (normal === null) {
          skip('tags', 'invalid', name);
          continue;
        }
        if (blockedTags.has(normal)) {
          skip('tags', 'blocked', normal);
          continue;
        }
        if (have.has(normal) || adds.includes(normal)) {
          skip('tags', adds.includes(normal) ? 'duplicate' : 'unchanged', normal);
          continue;
        }
        const exists = knownTags.has(normal);
        if (!exists) {
          if (ownValue(raw, 'isNew') !== true) {
            skip('tags', 'unknown-tag', normal);
            continue;
          }
          if (policy.allowNewTags !== true) {
            skip('tags', 'new-not-allowed', normal);
            continue;
          }
        }
        const confidence = confident('tags', raw, normal);
        if (confidence === null) continue;
        if (have.size + adds.length >= TAGS_PER_ITEM_MAX) {
          skip('tags', 'limit', normal);
          continue;
        }
        adds.push(normal);
        if (!exists) creates.push(normal);
        applied.push({ field: 'tags', detail: normal, confidence, reason: reasonOf(raw) });
      }
      if (adds.length > 0) patch.addTags = adds;
      if (creates.length > 0) patch.createTags = creates;
    });

    // ---- notebook (the destination) -------------------------------------------------------------------------------------------------------------------
    guard('notebook', () => {
      const entry = field('notebook');
      if (entry === undefined) return;
      if (!open('notebook')) return;
      const confidence = confident('notebook', entry, 'notebook');
      if (confidence === null) return;
      const collectionId = ownValue(entry, 'collectionId');
      const newName = ownValue(entry, 'newName');
      if ((collectionId === undefined) === (newName === undefined)) return skip('notebook', 'invalid');
      const live = (Array.isArray(policy.knownCollections) ? policy.knownCollections : []).filter(
        (c) => c !== null && typeof c === 'object' && typeof c.id === 'string' && typeof c.name === 'string' && c.trashed !== true && c.deck !== true,
      );
      const inCollections = toSet(item.collectionIds);
      let targetId: string;
      if (typeof collectionId === 'string') {
        if (!live.some((c) => c.id === collectionId)) return skip('notebook', 'unknown-collection');
        targetId = collectionId;
      } else if (typeof newName === 'string') {
        const name = newName.trim();
        if (!isValidCollectionName(name)) return skip('notebook', 'invalid');
        // A name that already exists means that notebook, never a second one with the same name.
        const existing = live.find((c) => structureNameKey(c.name) === structureNameKey(name));
        if (existing === undefined) {
          if (policy.allowNewCollections !== true) return skip('notebook', 'new-not-allowed');
          if (inCollections.size >= COLLECTIONS_PER_ITEM_MAX) return skip('notebook', 'limit');
          patch.createCollection = { name };
          applied.push({ field: 'notebook', detail: 'new notebook', confidence, reason: reasonOf(entry) });
          return;
        }
        targetId = existing.id;
      } else return skip('notebook', 'invalid');
      if (inCollections.has(targetId)) return skip('notebook', 'unchanged');
      if (inCollections.size >= COLLECTIONS_PER_ITEM_MAX) return skip('notebook', 'limit');
      patch.addToCollectionId = targetId;
      applied.push({ field: 'notebook', detail: targetId, confidence, reason: reasonOf(entry) });
    });

    // ---- links ----------------------------------------------------------------------------------------------------------------------------------------
    guard('links', () => {
      const entries = field('links');
      if (entries === undefined) return;
      if (!open('links')) return;
      const list = readList(entries, PROPOSAL_LIMITS.links);
      if (list === null) return skip('links', 'invalid');
      if (list.over) skip('links', 'limit');
      const known = refMap(policy.knownItems);
      const linked = toSet(item.linkedItemIds);
      const adds: { targetItemId: string; kind: OrganizeLinkKind }[] = [];
      for (const raw of list.entries) {
        const target = ownValue(raw, 'targetItemId');
        if (typeof target !== 'string') {
          skip('links', 'invalid');
          continue;
        }
        if (target === item.id) {
          skip('links', 'self-link');
          continue;
        }
        const ref = known.get(target);
        if (ref === undefined || ref.vault === true || ref.trashed === true) {
          skip('links', 'unknown-item', target);
          continue;
        }
        if (linked.has(target) || adds.some((link) => link.targetItemId === target)) {
          skip('links', linked.has(target) ? 'unchanged' : 'duplicate', target);
          continue;
        }
        const kindValue = ownValue(raw, 'kind');
        const kind = kindValue === undefined ? 'related' : kindValue;
        if (typeof kind !== 'string' || !(ORGANIZE_LINK_KINDS as readonly string[]).includes(kind)) {
          skip('links', 'invalid', target);
          continue;
        }
        const confidence = confident('links', raw, target);
        if (confidence === null) continue;
        if (linked.size + adds.length >= LINKS_PER_ITEM_MAX) {
          skip('links', 'limit', target);
          continue;
        }
        adds.push({ targetItemId: target, kind: kind as OrganizeLinkKind });
        applied.push({ field: 'links', detail: target, confidence, reason: reasonOf(raw) });
      }
      if (adds.length > 0) patch.addLinks = adds;
    });

    // ---- properties (of the type the item will have) --------------------------------------------------------------------------------------------------
    guard('properties', () => {
      const entries = field('properties');
      if (entries === undefined) return;
      if (!open('properties')) return;
      const list = readList(entries, PROPOSAL_LIMITS.properties);
      if (list === null) return skip('properties', 'invalid');
      if (list.over) skip('properties', 'limit');
      const type = effectiveTypeId === null ? undefined : typeById.get(effectiveTypeId);
      if (type === undefined) return skip('properties', 'unknown-type');
      // A relation target is checked against the type row the policy knows for the target item.
      const known = refMap(policy.knownItems);
      const current = new Map<string, ItemPropertyValue>();
      if (Array.isArray(item.properties)) for (const row of item.properties) if (row !== null && typeof row === 'object' && typeof row.propertyId === 'string') current.set(row.propertyId, row.value);
      const sets: { propertyId: string; value: ItemPropertyValue }[] = [];
      for (const raw of list.entries) {
        const propertyId = ownValue(raw, 'propertyId');
        if (typeof propertyId !== 'string') {
          skip('properties', 'invalid');
          continue;
        }
        if (sets.some((set) => set.propertyId === propertyId)) {
          skip('properties', 'duplicate', propertyId);
          continue;
        }
        const def = Array.isArray(type.properties) ? type.properties.find((candidate) => candidate !== null && typeof candidate === 'object' && candidate.id === propertyId) : undefined;
        if (def === undefined) {
          skip('properties', 'unknown-property', propertyId);
          continue;
        }
        if (isComputedPropertyKind(def.kind)) {
          skip('properties', 'computed-property', propertyId);
          continue;
        }
        const confidence = confident('properties', raw, propertyId);
        if (confidence === null) continue;
        const checked = validatePropertyValue({ kind: def.kind, config: def.config ?? {} }, ownValue(raw, 'value'), {
          typeRowOfItem: (id) => {
            const ref = known.get(id);
            return ref === undefined || ref.vault === true || ref.trashed === true ? undefined : (ref.typeRowId ?? null);
          },
        });
        if (!checked.ok) {
          skip('properties', 'invalid', propertyId);
          continue;
        }
        if (def.kind === 'relation' && Array.isArray(checked.value) && checked.value.includes(item.id)) {
          skip('properties', 'self-link', propertyId);
          continue;
        }
        const existing = current.get(propertyId);
        if (existing !== undefined) {
          if (propertyValuesEqual(existing, checked.value)) {
            skip('properties', 'unchanged', propertyId);
            continue;
          }
          // The AI fills empty properties on its own; it overwrites a value only when the owner accepted the suggestion.
          if (mode === 'auto') {
            skip('properties', 'already-set', propertyId);
            continue;
          }
        }
        sets.push({ propertyId, value: checked.value });
        applied.push({ field: 'properties', detail: propertyId, confidence, reason: reasonOf(raw) });
      }
      if (sets.length > 0) patch.setProperties = sets;
    });
  } catch {
    // Defence in depth: nothing above throws, but a value that does (a revoked proxy) must never escape as an exception or leave a half patch behind.
    return { patch: {}, applied: [], skipped: [{ field: 'proposal', reason: 'error' }] };
  }
  return { patch, applied, skipped };
}
