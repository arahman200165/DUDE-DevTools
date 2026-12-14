import type { EntityCodec } from './entity-codec.js';
import { isNonEmptyString, isRecord } from './codec-helpers.js';

/**
 * Codecs of the SaveSphere structure entities (32-SS5, Milestone 1006, PD-243 to PD-246, PD-263): owner-defined types, property definitions, one stored property value, views and saved searches. They are the
 * row decoders for hydration and import (`decode` returns null for unrecoverable garbage and never throws) and the encoders for the wire and export copies.
 *
 * These entities are NOT workbench entities: the SaveSphere content store (`savesphere.db` on the Hub, the replica databases on a device) is canonical and moves on its own channels (the change feed, operations
 * and replica pulls, PD-158), not through the Device State Store outbox. So, like `settingCodec`, none of them is in `ENTITY_CODECS` (the device commit path and the desktop store validation do not address them) and
 * none is `journaled`. They are `environment` scoped and sensitive (the owner's own structure; the vault never carries any of it, PD-264), and sync is the savesphere category consent of the replica, never this scope.
 *
 * This package depends on neither `@dude-devtools/savesphere` nor the contracts, so the closed sets and bounds below are a structural copy; `apps/hub/src/savesphere/structure-contract-parity.spec.ts` pins every
 * one of them to the portable package and to the contract schemas, so a drift fails a test. Per-kind validation of a definition's `config` (select options, rollup references, formula length) is the portable
 * `sanitizePropertyConfig`; the codec checks only that `config` is a plain JSON object of bounded size.
 */

const BASE_KINDS = ['note', 'file', 'bookmark', 'canvas', 'task', 'journal', 'flashcard', 'person', 'event'] as const;
const PROPERTY_DEF_KINDS = ['text', 'number', 'checkbox', 'date', 'select', 'multi-select', 'url', 'relation', 'formula', 'rollup'] as const;
const VIEW_KINDS = ['list', 'table', 'board', 'calendar', 'gallery'] as const;
const VIEW_SOURCE_KINDS = ['all', 'type', 'notebook', 'collection', 'saved-search'] as const;
const NAME_MAX = { itemType: 80, property: 80, view: 120, savedSearch: 120 } as const;
const ICON_MAX = 64;
const TEMPLATE_MAX = 20_000;
const TEXT_VALUE_MAX = 10_000;
const LIST_VALUE_MAX = 100;
const ID_MAX = 128;
const JSON_OBJECT_MAX_BYTES = 64 * 1024;
const PAGE_SIZE_MAX = 200;
const FILTER_GROUPS_MAX = 10;
const SORTS_MAX = 5;
const VISIBLE_PROPERTIES_MAX = 64;


/** The version fields every structure definition carries (`collections` pattern): monotonic `revision`, ISO-8601 UTC timestamps, a soft-delete mark and the PD-159 conflict markers. */
export interface StructureVersionFields {
  readonly revision: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly deletedAt: string | null;
  readonly needsReview: boolean;
  readonly conflictOf: string | null;
}

export interface ItemTypeEntity extends StructureVersionFields {
  readonly id: string;
  readonly name: string;
  readonly icon: string;
  readonly baseKind: (typeof BASE_KINDS)[number];
  readonly bodyTemplate: string | null;
  readonly defaultNotebookId: string | null;
  readonly builtin: boolean;
  readonly position: number;
}

export interface PropertyDefEntity extends StructureVersionFields {
  readonly id: string;
  readonly typeId: string;
  readonly name: string;
  readonly kind: (typeof PROPERTY_DEF_KINDS)[number];
  readonly config: Readonly<Record<string, unknown>>;
  readonly builtin: boolean;
  readonly position: number;
}

export type ItemPropertyValueEntity = string | number | boolean | readonly string[];

export interface ItemPropertyEntity {
  readonly itemId: string;
  readonly propertyId: string;
  readonly value: ItemPropertyValueEntity;
  readonly base: ItemPropertyValueEntity | null;
  readonly revision: number;
  readonly updatedAt: string;
}

export interface ViewQueryEntity {
  readonly text?: string;
  readonly filters?: ReadonlyArray<Readonly<Record<string, unknown>>>;
  readonly sorts?: ReadonlyArray<Readonly<Record<string, unknown>>>;
  readonly groupBy?: string | null;
}

export interface ViewEntity extends StructureVersionFields {
  readonly id: string;
  readonly name: string;
  readonly kind: (typeof VIEW_KINDS)[number];
  readonly source: { readonly kind: (typeof VIEW_SOURCE_KINDS)[number]; readonly id?: string };
  readonly query: ViewQueryEntity;
  readonly visibleProperties: readonly string[];
  readonly pageSize: number;
  readonly position: number;
}

export interface SavedSearchEntity extends StructureVersionFields {
  readonly id: string;
  readonly name: string;
  readonly query: ViewQueryEntity;
  readonly smartCollectionOf: string | null;
  readonly position: number;
}

// ---- Shared decoders ------------------------------------------------------------------------------------------------------------------------------

const oneOf = <T extends string>(set: readonly T[], value: unknown): value is T => typeof value === 'string' && (set as readonly string[]).includes(value);
const isId = (value: unknown): value is string => isNonEmptyString(value) && value.length <= ID_MAX;
const nullableId = (value: unknown): string | null | undefined => (value === null || value === undefined ? null : isId(value) ? value : undefined);
const isInstant = (value: unknown): value is string => typeof value === 'string' && value.length >= 10 && value.length <= 40 && !Number.isNaN(Date.parse(value));
const isRevision = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 1;
const isPosition = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value);
const boundedName = (value: unknown, max: number): value is string => typeof value === 'string' && value.trim().length > 0 && value.length <= max;

function jsonBytesOk(value: unknown): boolean {
  try {
    return JSON.stringify(value).length <= JSON_OBJECT_MAX_BYTES;
  } catch {
    return false;
  }
}

/** A copy of a plain JSON object (own enumerable keys only, `__proto__` refused) or null. */
function plainObject(value: unknown): Record<string, unknown> | null {
  if (!isRecord(value) || !jsonBytesOk(value)) return null;
  const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const key of Object.keys(value)) {
    if (key === '__proto__') return null;
    out[key] = value[key];
  }
  return out;
}

function versionFields(raw: Record<string, unknown>): StructureVersionFields | null {
  const conflictOf = nullableId(raw['conflictOf']);
  const deletedAt = raw['deletedAt'] === null || raw['deletedAt'] === undefined ? null : isInstant(raw['deletedAt']) ? raw['deletedAt'] : undefined;
  if (!isRevision(raw['revision']) || !isInstant(raw['createdAt']) || !isInstant(raw['updatedAt']) || deletedAt === undefined || conflictOf === undefined) return null;
  if (raw['needsReview'] !== undefined && typeof raw['needsReview'] !== 'boolean') return null;
  if (conflictOf !== null && conflictOf === raw['id']) return null;
  return { revision: raw['revision'], createdAt: raw['createdAt'], updatedAt: raw['updatedAt'], deletedAt, needsReview: raw['needsReview'] === true, conflictOf };
}

function decodeQuery(raw: unknown): ViewQueryEntity | null {
  const source = raw === undefined || raw === null ? {} : raw;
  const query = plainObject(source);
  if (query === null) return null;
  const out: { text?: string; filters?: Array<Record<string, unknown>>; sorts?: Array<Record<string, unknown>>; groupBy?: string | null } = {};
  if (query['text'] !== undefined) {
    if (typeof query['text'] !== 'string' || query['text'].length > 1000) return null;
    out.text = query['text'];
  }
  for (const [key, max] of [['filters', FILTER_GROUPS_MAX], ['sorts', SORTS_MAX]] as const) {
    const list = query[key];
    if (list === undefined) continue;
    if (!Array.isArray(list) || list.length > max) return null;
    const items: Array<Record<string, unknown>> = [];
    for (const entry of list) {
      const copy = plainObject(entry);
      if (copy === null) return null;
      items.push(copy);
    }
    out[key] = items;
  }
  if (query['groupBy'] !== undefined) {
    if (query['groupBy'] !== null && !isId(query['groupBy'])) return null;
    out.groupBy = query['groupBy'] as string | null;
  }
  return out;
}

function decodeValue(raw: unknown): ItemPropertyValueEntity | null {
  if (typeof raw === 'string') return raw.length >= 1 && raw.length <= TEXT_VALUE_MAX ? raw : null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw === 'boolean') return raw;
  if (Array.isArray(raw)) return raw.length >= 1 && raw.length <= LIST_VALUE_MAX && raw.every((item) => isNonEmptyString(item) && item.length <= ID_MAX) ? [...(raw as string[])] : null;
  return null;
}

// ---- Codecs ---------------------------------------------------------------------------------------------------------------------------------------

export const itemTypeCodec: EntityCodec<ItemTypeEntity> = {
  entityType: 'savesphere-item-type',
  schemaVersion: 1,
  scope: 'environment',
  sensitivity: 'sensitive',
  journaled: false,
  idOf: (type) => type.id,
  decode(raw) {
    if (!isRecord(raw)) return null;
    const version = versionFields(raw);
    const notebook = nullableId(raw['defaultNotebookId']);
    const template = raw['bodyTemplate'] === null || raw['bodyTemplate'] === undefined ? null : raw['bodyTemplate'];
    if (version === null || notebook === undefined || !isId(raw['id']) || !boundedName(raw['name'], NAME_MAX.itemType) || typeof raw['icon'] !== 'string' || raw['icon'].length > ICON_MAX) return null;
    if (!oneOf(BASE_KINDS, raw['baseKind']) || typeof raw['builtin'] !== 'boolean' || !isPosition(raw['position'])) return null;
    if (template !== null && (typeof template !== 'string' || template.length > TEMPLATE_MAX)) return null;
    // PD-243: an owner type is base kind `note`; a built-in has a stable `builtin:` ID and is never deleted.
    if (raw['builtin'] ? !raw['id'].startsWith('builtin:') || version.deletedAt !== null : raw['baseKind'] !== 'note' || raw['id'].startsWith('builtin:')) return null;
    return { id: raw['id'], name: raw['name'], icon: raw['icon'], baseKind: raw['baseKind'], bodyTemplate: template, defaultNotebookId: notebook, builtin: raw['builtin'], position: raw['position'], ...version };
  },
  encode: (type) => ({ ...type }),
};

export const propertyDefCodec: EntityCodec<PropertyDefEntity> = {
  entityType: 'savesphere-property-def',
  schemaVersion: 1,
  scope: 'environment',
  sensitivity: 'sensitive',
  journaled: false,
  idOf: (def) => def.id,
  decode(raw) {
    if (!isRecord(raw)) return null;
    const version = versionFields(raw);
    const config = plainObject(raw['config'] === undefined ? {} : raw['config']);
    if (version === null || config === null || !isId(raw['id']) || !isId(raw['typeId']) || !boundedName(raw['name'], NAME_MAX.property) || !oneOf(PROPERTY_DEF_KINDS, raw['kind'])) return null;
    if (typeof raw['builtin'] !== 'boolean' || !isPosition(raw['position'])) return null;
    return { id: raw['id'], typeId: raw['typeId'], name: raw['name'], kind: raw['kind'], config, builtin: raw['builtin'], position: raw['position'], ...version };
  },
  encode: (def) => ({ ...def }),
};

/** One stored property value. `id` is `<itemId>:<propertyId>` (an item ID has no colon). Computed kinds never have one. */
export const itemPropertyCodec: EntityCodec<ItemPropertyEntity> = {
  entityType: 'savesphere-item-property',
  schemaVersion: 1,
  scope: 'environment',
  sensitivity: 'sensitive',
  journaled: false,
  idOf: (value) => `${value.itemId}:${value.propertyId}`,
  decode(raw) {
    if (!isRecord(raw)) return null;
    const value = decodeValue(raw['value']);
    const base = raw['base'] === null || raw['base'] === undefined ? null : decodeValue(raw['base']);
    if (value === null || (raw['base'] !== null && raw['base'] !== undefined && base === null)) return null;
    if (!isId(raw['itemId']) || raw['itemId'].includes(':') || !isId(raw['propertyId']) || !isRevision(raw['revision']) || !isInstant(raw['updatedAt'])) return null;
    return { itemId: raw['itemId'], propertyId: raw['propertyId'], value, base, revision: raw['revision'], updatedAt: raw['updatedAt'] };
  },
  encode: (value) => ({ ...value }),
};

export const viewCodec: EntityCodec<ViewEntity> = {
  entityType: 'savesphere-view',
  schemaVersion: 1,
  scope: 'environment',
  sensitivity: 'sensitive',
  journaled: false,
  idOf: (view) => view.id,
  decode(raw) {
    if (!isRecord(raw)) return null;
    const version = versionFields(raw);
    const query = decodeQuery(raw['query']);
    const source = plainObject(raw['source']);
    const visible = raw['visibleProperties'] === undefined ? [] : raw['visibleProperties'];
    if (version === null || query === null || source === null || !isId(raw['id']) || !boundedName(raw['name'], NAME_MAX.view) || !oneOf(VIEW_KINDS, raw['kind']) || !isPosition(raw['position'])) return null;
    if (!oneOf(VIEW_SOURCE_KINDS, source['kind']) || (source['kind'] === 'all' ? source['id'] !== undefined : !isId(source['id']))) return null;
    if (!Array.isArray(visible) || visible.length > VISIBLE_PROPERTIES_MAX || !visible.every(isId)) return null;
    const pageSize = raw['pageSize'] === undefined ? 50 : raw['pageSize'];
    if (typeof pageSize !== 'number' || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > PAGE_SIZE_MAX) return null;
    return {
      id: raw['id'], name: raw['name'], kind: raw['kind'], source: source['kind'] === 'all' ? { kind: 'all' } : { kind: source['kind'], id: source['id'] as string }, query,
      visibleProperties: [...(visible as string[])], pageSize, position: raw['position'], ...version,
    };
  },
  encode: (view) => ({ ...view }),
};

export const savedSearchCodec: EntityCodec<SavedSearchEntity> = {
  entityType: 'savesphere-saved-search',
  schemaVersion: 1,
  scope: 'environment',
  sensitivity: 'sensitive',
  journaled: false,
  idOf: (search) => search.id,
  decode(raw) {
    if (!isRecord(raw)) return null;
    const version = versionFields(raw);
    const query = decodeQuery(raw['query']);
    const smart = nullableId(raw['smartCollectionOf']);
    if (version === null || query === null || smart === undefined || !isId(raw['id']) || !boundedName(raw['name'], NAME_MAX.savedSearch) || !isPosition(raw['position'])) return null;
    return { id: raw['id'], name: raw['name'], query, smartCollectionOf: smart, position: raw['position'], ...version };
  },
  encode: (search) => ({ ...search }),
};

/**
 * One task completion log row (32-SS5, Milestone 1015, PD-247): the append-only record of a completion, `task_completions` on the Hub (migration 0031), the change feed kind `task-completion`. It has no revision and
 * no soft delete: a row never changes, an undo withdraws it (a feed `delete`) and the log merges as a union by `id`, pruned to the newest 1,000 per task. Its id is a writer-minted id of at most 128 characters.
 */
export interface TaskCompletionEntity {
  readonly id: string;
  readonly taskId: string;
  readonly completedAt: string;
  readonly satisfiedDue: string | null;
}

export const taskCompletionCodec: EntityCodec<TaskCompletionEntity> = {
  entityType: 'savesphere-task-completion',
  schemaVersion: 1,
  scope: 'environment',
  sensitivity: 'sensitive',
  journaled: false,
  idOf: (completion) => completion.id,
  decode(raw) {
    if (!isRecord(raw)) return null;
    const due = raw['satisfiedDue'] === null || raw['satisfiedDue'] === undefined ? null : raw['satisfiedDue'];
    if (!isId(raw['id']) || !isId(raw['taskId']) || !isInstant(raw['completedAt']) || (due !== null && !isInstant(due))) return null;
    return { id: raw['id'], taskId: raw['taskId'], completedAt: raw['completedAt'], satisfiedDue: due };
  },
  encode: (completion) => ({ ...completion }),
};

/**
 * One reminder row (32-SS5, Milestone 1016, PD-248): `reminders` on the Hub (migration 0032), the change feed kind `reminder`. A reminder is DERIVED (kinds `due` and `before`, id `rem:<itemId>:<kind>:<offset>`, so two
 * offline replicas derive the same rows) or custom (kind `custom`, a writer-minted id). `at` is an absolute UTC instant; `state` and `snoozedUntil` change by last-writer-wins on `updatedAt`. The structural copy of the
 * closed sets below is pinned by `structure-contract-parity.spec.ts`.
 */
const REMINDER_KINDS = ['due', 'before', 'custom'] as const;
const REMINDER_STATES = ['pending', 'fired', 'snoozed', 'dismissed'] as const;

export interface ReminderEntity {
  readonly id: string;
  readonly itemId: string;
  readonly kind: (typeof REMINDER_KINDS)[number];
  readonly at: string;
  readonly state: (typeof REMINDER_STATES)[number];
  readonly snoozedUntil: string | null;
  readonly updatedAt: string;
}

export const reminderCodec: EntityCodec<ReminderEntity> = {
  entityType: 'savesphere-reminder',
  schemaVersion: 1,
  scope: 'environment',
  sensitivity: 'sensitive',
  journaled: false,
  idOf: (reminder) => reminder.id,
  decode(raw) {
    if (!isRecord(raw)) return null;
    const snoozed = raw['snoozedUntil'] === null || raw['snoozedUntil'] === undefined ? null : raw['snoozedUntil'];
    const kind = raw['kind'];
    const state = raw['state'];
    if (!isId(raw['id']) || !isId(raw['itemId']) || !isInstant(raw['at']) || !isInstant(raw['updatedAt']) || (snoozed !== null && !isInstant(snoozed))) return null;
    if (typeof kind !== 'string' || !(REMINDER_KINDS as readonly string[]).includes(kind) || typeof state !== 'string' || !(REMINDER_STATES as readonly string[]).includes(state)) return null;
    return { id: raw['id'], itemId: raw['itemId'], kind: kind as ReminderEntity['kind'], at: raw['at'], state: state as ReminderEntity['state'], snoozedUntil: snoozed, updatedAt: raw['updatedAt'] };
  },
  encode: (reminder) => ({ ...reminder }),
};

/** Every structure codec by entity type. Deliberately NOT merged into `ENTITY_CODECS` (see the file comment). */
export const SAVESPHERE_STRUCTURE_CODECS: Readonly<Record<string, EntityCodec<any>>> = {
  [itemTypeCodec.entityType]: itemTypeCodec,
  [propertyDefCodec.entityType]: propertyDefCodec,
  [itemPropertyCodec.entityType]: itemPropertyCodec,
  [viewCodec.entityType]: viewCodec,
  [savedSearchCodec.entityType]: savedSearchCodec,
  [taskCompletionCodec.entityType]: taskCompletionCodec,
  [reminderCodec.entityType]: reminderCodec,
};
