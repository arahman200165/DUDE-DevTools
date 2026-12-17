import type { ApplyResult, ItemSnapshot, OrganizePolicy, PropertyDefRef, TypeProps } from './apply.js';
import type { Proposal, ProposalFields } from './proposal.js';

/** Fixtures shared by the organize specs (not exported from the package index). */
export const uid = (n: number): string => `018f3a5e-7b1c-7a2d-8e4f-${n.toString(16).padStart(12, '0')}`;
export const HASH = 'a'.repeat(64);

export const ITEM_ID = uid(1);
export const OTHER_ITEM = uid(2);
export const VAULT_ITEM = uid(3);
export const TRASHED_ITEM = uid(4);
export const NOTEBOOK_A = uid(10);
export const NOTEBOOK_B = uid(11);
export const DECK = uid(12);
export const TYPE_BOOK = uid(50);
export const TYPE_RECIPE = uid(51);
export const P_TEXT = uid(100);
export const P_NUMBER = uid(101);
export const P_SELECT = uid(102);
export const P_FORMULA = uid(103);
export const P_URL = uid(104);
export const P_RELATION = uid(105);
export const P_TASK_ONLY = uid(106);

const def = (id: string, kind: PropertyDefRef['kind'], config: Record<string, unknown> = {}): PropertyDefRef => ({ id, kind, config });

export const TYPE_PROPS: readonly TypeProps[] = [
  {
    typeId: 'builtin:note',
    baseKind: 'note',
    properties: [],
  },
  {
    typeId: TYPE_BOOK,
    baseKind: 'note',
    properties: [
      def(P_TEXT, 'text'),
      def(P_NUMBER, 'number'),
      def(P_SELECT, 'select', { options: [{ id: 'todo', name: 'To do', color: null }, { id: 'done', name: 'Done', color: null }] }),
      def(P_FORMULA, 'formula', { source: '1 + 1' }),
      def(P_URL, 'url'),
      def(P_RELATION, 'relation', { targetTypeId: null }),
    ],
  },
  { typeId: TYPE_RECIPE, baseKind: 'note', properties: [def(P_TEXT, 'text')] },
  { typeId: 'builtin:task', baseKind: 'task', properties: [def(P_TASK_ONLY, 'text')] },
  { typeId: 'builtin:file', baseKind: 'file', properties: [] },
];

export function snapshot(overrides: Partial<ItemSnapshot> = {}): ItemSnapshot {
  return {
    id: ITEM_ID,
    baseKind: 'note',
    typeRowId: 'builtin:note',
    title: 'Untitled capture',
    tags: ['inbox'],
    collectionIds: [],
    linkedItemIds: [],
    properties: [],
    inInbox: true,
    ownerEdited: false,
    ...overrides,
  };
}

export function policy(overrides: Partial<OrganizePolicy> = {}): OrganizePolicy {
  return {
    mode: 'suggest',
    acceptFields: 'all',
    knownTags: ['inbox', 'cooking', 'reading', 'work'],
    knownCollections: [
      { id: NOTEBOOK_A, name: 'Recipes', kind: 'notebook' },
      { id: NOTEBOOK_B, name: 'Reading list', kind: 'notebook' },
      { id: DECK, name: 'Spanish deck', kind: 'collection', deck: true },
    ],
    knownItems: [{ id: OTHER_ITEM, typeRowId: 'builtin:note' }, { id: uid(5), typeRowId: TYPE_BOOK }],
    typeProps: TYPE_PROPS,
    ...overrides,
  };
}

const scored = (confidence = 0.9, reason = 'because'): { confidence: number; reason: string } => ({ confidence, reason });

export function proposal(fields: ProposalFields, overrides: Partial<Proposal> = {}): Proposal {
  return { itemId: ITEM_ID, contentHash: HASH, processor: 'organization@organize-v1', createdAt: '2026-12-17T10:00:00.000Z', fields, ...overrides };
}

export const fullFields = (confidence = 0.9): ProposalFields => ({
  title: { value: 'Pad thai, the quick way', ...scored(confidence) },
  typeId: { value: TYPE_BOOK, ...scored(confidence) },
  tags: { values: [{ name: 'Cooking', isNew: false, ...scored(confidence) }, { name: 'Thai Food', isNew: true, ...scored(confidence) }] },
  notebook: { collectionId: NOTEBOOK_A, ...scored(confidence) },
  links: [{ targetItemId: OTHER_ITEM, kind: 'related', ...scored(confidence) }],
  properties: [{ propertyId: P_TEXT, value: 'Serves 2', ...scored(confidence) }, { propertyId: P_NUMBER, value: 4, ...scored(confidence) }],
});

export const reasons = (result: ApplyResult): string[] => result.skipped.map((entry) => `${entry.field}:${entry.reason}`);
export { scored };

/** A small deterministic PRNG (mulberry32), so a failing fuzz case replays from its seed. */
export function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
