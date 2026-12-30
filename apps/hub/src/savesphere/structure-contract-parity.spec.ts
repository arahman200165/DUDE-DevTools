import { describe, expect, it } from 'vitest';
import {
  SAVESPHERE_COMPUTED_PROPERTY_KINDS, SAVESPHERE_DATE_TIME_ZONE_RULES, SAVESPHERE_FEED_ENTITY_KINDS, SAVESPHERE_ITEM_BASE_KINDS, SAVESPHERE_ITEM_TYPES, SAVESPHERE_LINK_KINDS, SAVESPHERE_MANUAL_LINK_KINDS,
  SAVESPHERE_PROPERTY_DEF_KINDS, SAVESPHERE_PROPERTY_KINDS, SAVESPHERE_ROLLUP_AGGREGATES, SAVESPHERE_STRUCTURE_LIMITS, SAVESPHERE_VIEW_KINDS, SAVESPHERE_VIEW_SOURCE_KINDS,
} from '@dude-devtools/contracts/hub';
import { SAVESPHERE_STRUCTURE_CODECS, itemPropertyCodec, itemTypeCodec, propertyDefCodec, savedSearchCodec, viewCodec } from '@dude-devtools/persistence';
import {
  BUILTIN_ITEM_TYPES, COMPUTED_PROPERTY_KINDS, DATE_TIME_ZONE_RULES, FORMULA_SOURCE_MAX_LENGTH, ITEM_BASE_KINDS, ITEM_TYPES, ITEM_TYPE_NAME_MAX_LENGTH, ITEM_TYPE_TEMPLATE_MAX_LENGTH, LINK_KINDS,
  OWNER_ITEM_TYPES_MAX, PROPERTIES_PER_TYPE_MAX, PROPERTY_DEF_KINDS, PROPERTY_KINDS, PROPERTY_NAME_MAX_LENGTH, PROPERTY_TEXT_MAX_LENGTH, RELATIONS_PER_PROPERTY_MAX, ROLLUP_AGGREGATES, SAVED_SEARCHES_MAX,
  SAVED_SEARCH_NAME_MAX_LENGTH, SELECT_OPTIONS_MAX, STRUCTURE_FEED_KINDS, SYSTEM_LINK_KINDS, VIEWS_MAX, VIEW_FILTER_GROUPS_MAX, VIEW_KINDS, VIEW_NAME_MAX_LENGTH, VIEW_PAGE_SIZE_MAX, VIEW_SORTS_MAX,
  VIEW_SOURCE_KINDS, VIEW_VISIBLE_PROPERTIES_MAX,
} from '@dude-devtools/savesphere';
import { FEED_ENTITY_KINDS } from './change-feed.js';

const T = '2026-12-13T00:00:00.000Z';
const version = { revision: 1, createdAt: T, updatedAt: T, deletedAt: null, needsReview: false, conflictOf: null };
const ID = '01890000-0000-7000-8000-000000000001';

describe('structure: the portable package, the contracts, the codecs and the Hub agree (Milestone 1006)', () => {
  it('shares the item kinds, link kinds, property kinds, view kinds and feed kinds', () => {
    expect([...SAVESPHERE_ITEM_TYPES]).toEqual([...ITEM_TYPES]);
    expect([...SAVESPHERE_ITEM_BASE_KINDS]).toEqual([...ITEM_BASE_KINDS]);
    expect([...SAVESPHERE_LINK_KINDS]).toEqual([...LINK_KINDS]);
    expect(SAVESPHERE_MANUAL_LINK_KINDS.every((kind) => !SYSTEM_LINK_KINDS.includes(kind))).toBe(true);
    expect([...SAVESPHERE_PROPERTY_KINDS]).toEqual([...PROPERTY_KINDS]);
    expect([...SAVESPHERE_COMPUTED_PROPERTY_KINDS]).toEqual([...COMPUTED_PROPERTY_KINDS]);
    expect([...SAVESPHERE_PROPERTY_DEF_KINDS]).toEqual([...PROPERTY_DEF_KINDS]);
    expect([...SAVESPHERE_VIEW_KINDS]).toEqual([...VIEW_KINDS]);
    expect([...SAVESPHERE_VIEW_SOURCE_KINDS]).toEqual([...VIEW_SOURCE_KINDS]);
    expect([...SAVESPHERE_ROLLUP_AGGREGATES]).toEqual([...ROLLUP_AGGREGATES]);
    expect([...SAVESPHERE_DATE_TIME_ZONE_RULES]).toEqual([...DATE_TIME_ZONE_RULES]);
    expect([...FEED_ENTITY_KINDS]).toEqual([...SAVESPHERE_FEED_ENTITY_KINDS]);
    expect(FEED_ENTITY_KINDS.slice(-STRUCTURE_FEED_KINDS.length - 5, -5)).toEqual([...STRUCTURE_FEED_KINDS]);
    expect(FEED_ENTITY_KINDS.slice(-5)).toEqual(['task-completion', 'reminder', 'card-review', 'card-state', 'mark']); // 32-SS5, Milestone 1015 (the append-only completion log), 1016 (reminders) and 1018 (the append-only review log and the card states); 32-SS6, Milestone 1080 (marks)
    // The change_feed.entity_kind column holds at most 32 characters.
    for (const kind of STRUCTURE_FEED_KINDS) expect(kind.length).toBeLessThanOrEqual(32);
  });

  it('shares the limits', () => {
    expect(SAVESPHERE_STRUCTURE_LIMITS).toEqual({
      itemTypeNameMaxLength: ITEM_TYPE_NAME_MAX_LENGTH, propertyNameMaxLength: PROPERTY_NAME_MAX_LENGTH, viewNameMaxLength: VIEW_NAME_MAX_LENGTH, savedSearchNameMaxLength: SAVED_SEARCH_NAME_MAX_LENGTH,
      itemTypeTemplateMaxLength: ITEM_TYPE_TEMPLATE_MAX_LENGTH, propertyTextMaxLength: PROPERTY_TEXT_MAX_LENGTH, relationsPerPropertyMax: RELATIONS_PER_PROPERTY_MAX, selectOptionsMax: SELECT_OPTIONS_MAX,
      formulaSourceMaxLength: FORMULA_SOURCE_MAX_LENGTH, viewPageSizeMax: VIEW_PAGE_SIZE_MAX, viewFilterGroupsMax: VIEW_FILTER_GROUPS_MAX, viewSortsMax: VIEW_SORTS_MAX, viewVisiblePropertiesMax: VIEW_VISIBLE_PROPERTIES_MAX,
    });
    expect([OWNER_ITEM_TYPES_MAX, PROPERTIES_PER_TYPE_MAX, VIEWS_MAX, SAVED_SEARCHES_MAX]).toEqual([100, 64, 200, 100]);
  });

  it('has codecs that agree with the portable closed sets, kind by kind and bound by bound', () => {
    const type = { id: ID, name: 'T', icon: '', baseKind: 'note', bodyTemplate: null, defaultNotebookId: null, builtin: false, position: 0, ...version };
    for (const seed of BUILTIN_ITEM_TYPES) expect(itemTypeCodec.decode({ ...type, id: seed.id, name: seed.name, icon: seed.icon, baseKind: seed.baseKind, builtin: true, position: seed.position }, undefined), seed.id).not.toBeNull();
    for (const kind of ITEM_BASE_KINDS) expect(itemTypeCodec.decode({ ...type, id: `builtin:${kind}`, baseKind: kind, builtin: true }, undefined), kind).not.toBeNull();
    expect(itemTypeCodec.decode({ ...type, name: 'x'.repeat(ITEM_TYPE_NAME_MAX_LENGTH) }, undefined)).not.toBeNull();
    expect(itemTypeCodec.decode({ ...type, name: 'x'.repeat(ITEM_TYPE_NAME_MAX_LENGTH + 1) }, undefined)).toBeNull();
    expect(itemTypeCodec.decode({ ...type, bodyTemplate: 'x'.repeat(ITEM_TYPE_TEMPLATE_MAX_LENGTH + 1) }, undefined)).toBeNull();
    const def = { id: ID, typeId: 'builtin:task', name: 'P', kind: 'text', config: {}, builtin: false, position: 0, ...version };
    for (const kind of PROPERTY_DEF_KINDS) expect(propertyDefCodec.decode({ ...def, kind }, undefined), kind).not.toBeNull();
    expect(propertyDefCodec.decode({ ...def, name: 'x'.repeat(PROPERTY_NAME_MAX_LENGTH + 1) }, undefined)).toBeNull();
    const view = { id: ID, name: 'V', kind: 'list', source: { kind: 'all' }, query: {}, visibleProperties: [], pageSize: 50, position: 0, ...version };
    for (const kind of VIEW_KINDS) expect(viewCodec.decode({ ...view, kind }, undefined), kind).not.toBeNull();
    for (const kind of VIEW_SOURCE_KINDS.filter((k) => k !== 'all')) expect(viewCodec.decode({ ...view, source: { kind, id: ID } }, undefined), kind).not.toBeNull();
    expect(viewCodec.decode({ ...view, pageSize: VIEW_PAGE_SIZE_MAX }, undefined)).not.toBeNull();
    expect(viewCodec.decode({ ...view, pageSize: VIEW_PAGE_SIZE_MAX + 1 }, undefined)).toBeNull();
    expect(viewCodec.decode({ ...view, name: 'x'.repeat(VIEW_NAME_MAX_LENGTH + 1) }, undefined)).toBeNull();
    expect(viewCodec.decode({ ...view, query: { filters: Array.from({ length: VIEW_FILTER_GROUPS_MAX }, () => ({})) } }, undefined)).not.toBeNull();
    expect(viewCodec.decode({ ...view, query: { filters: Array.from({ length: VIEW_FILTER_GROUPS_MAX + 1 }, () => ({})) } }, undefined)).toBeNull();
    expect(viewCodec.decode({ ...view, query: { sorts: Array.from({ length: VIEW_SORTS_MAX + 1 }, () => ({})) } }, undefined)).toBeNull();
    expect(viewCodec.decode({ ...view, visibleProperties: Array.from({ length: VIEW_VISIBLE_PROPERTIES_MAX + 1 }, (_, i) => `p${i}`) }, undefined)).toBeNull();
    expect(savedSearchCodec.decode({ id: ID, name: 'x'.repeat(SAVED_SEARCH_NAME_MAX_LENGTH + 1), query: {}, smartCollectionOf: null, position: 0, ...version }, undefined)).toBeNull();
    const value = { itemId: ID, propertyId: ID, value: 'x'.repeat(PROPERTY_TEXT_MAX_LENGTH), base: null, revision: 1, updatedAt: T };
    expect(itemPropertyCodec.decode(value, undefined)).not.toBeNull();
    expect(itemPropertyCodec.decode({ ...value, value: 'x'.repeat(PROPERTY_TEXT_MAX_LENGTH + 1) }, undefined)).toBeNull();
    expect(itemPropertyCodec.decode({ ...value, value: Array.from({ length: RELATIONS_PER_PROPERTY_MAX }, (_, i) => `i${i}`) }, undefined)).not.toBeNull();
    expect(itemPropertyCodec.decode({ ...value, value: Array.from({ length: RELATIONS_PER_PROPERTY_MAX + 1 }, (_, i) => `i${i}`) }, undefined)).toBeNull();
    expect(Object.keys(SAVESPHERE_STRUCTURE_CODECS)).toHaveLength(11); // the five structure entities and, from Milestones 1015, 1016 and 1018, the task completion log row, the reminder, the card review and the card state, (Milestone 1032) the item pins and (Milestone 1038) the resurfacing state
  });
});
