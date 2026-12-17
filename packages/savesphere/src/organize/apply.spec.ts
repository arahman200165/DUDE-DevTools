import { describe, expect, it } from 'vitest';
import { AUTO_THRESHOLD_DEFAULT, ITEM_PATCH_KEYS, applyProposal, clampThreshold } from './apply.js';
import type { ItemPatch } from './apply.js';
import {
  DECK, ITEM_ID, NOTEBOOK_A, NOTEBOOK_B, OTHER_ITEM, P_FORMULA, P_NUMBER, P_RELATION, P_SELECT, P_TASK_ONLY, P_TEXT, P_URL, TRASHED_ITEM, TYPE_BOOK, TYPE_RECIPE, VAULT_ITEM, fullFields, policy, proposal, reasons,
  scored, snapshot, uid,
} from './organize-testing.js';

describe('applyProposal: the field allowlist', () => {
  it('applies a full proposal in suggest mode as an additive patch with provenance', () => {
    const result = applyProposal(snapshot(), proposal(fullFields(0.4)), policy({ allowNewTags: true }));
    expect(result.patch.title).toBe('Pad thai, the quick way');
    expect(result.patch.typeId).toBe(TYPE_BOOK);
    expect(result.patch.addTags).toEqual(['cooking', 'thai food']);
    expect(result.patch.createTags).toEqual(['thai food']);
    expect(result.patch.addToCollectionId).toBe(NOTEBOOK_A);
    expect(result.patch.addLinks).toEqual([{ targetItemId: OTHER_ITEM, kind: 'related' }]);
    expect(result.patch.setProperties).toEqual([{ propertyId: P_TEXT, value: 'Serves 2' }, { propertyId: P_NUMBER, value: 4 }]);
    expect(Object.keys(result.patch).every((key) => (ITEM_PATCH_KEYS as readonly string[]).includes(key))).toBe(true);
    expect(result.applied.map((entry) => entry.field)).toEqual(['title', 'type_id', 'tags', 'tags', 'notebook', 'links', 'properties', 'properties']);
    expect(result.applied[0]).toMatchObject({ confidence: 0.4, reason: 'because' });
    expect(result.skipped).toEqual([]);
  });

  it('builds the patch from explicit fields only: a hostile proposal cannot add keys', () => {
    const hostile = proposal({
      ...fullFields(),
      // @ts-expect-error hostile extra fields on purpose
      body: 'rewrite', doc: { x: 1 }, deleted: true, trashed_at: '2026-01-01', id: 'x', vault: true, merge: OTHER_ITEM, __proto__: { polluted: 1 },
    } as never);
    const result = applyProposal(snapshot(), hostile, policy({ allowNewTags: true }));
    expect(Object.keys(result.patch).sort()).toEqual(['addLinks', 'addTags', 'addToCollectionId', 'createTags', 'setProperties', 'title', 'typeId']);
    expect(JSON.stringify(result.patch)).not.toMatch(/rewrite|polluted|trashed/);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('never mutates the snapshot, the proposal or the policy', () => {
    const item = snapshot({ pins: { tags: true } });
    const prop = proposal(fullFields());
    const pol = policy({ allowNewTags: true });
    const before = JSON.stringify([item, prop, pol]);
    applyProposal(item, prop, pol);
    applyProposal(item, prop, { ...pol, mode: 'auto' });
    expect(JSON.stringify([item, prop, pol])).toBe(before);
  });

  it('refuses vault, trashed, unknown-kind, wrong-item and stale proposals whole', () => {
    expect(reasons(applyProposal(snapshot({ vault: true }), proposal(fullFields()), policy()))).toEqual(['proposal:not-organizable']);
    expect(reasons(applyProposal(snapshot({ trashed: true }), proposal(fullFields()), policy()))).toEqual(['proposal:not-organizable']);
    expect(reasons(applyProposal(snapshot({ baseKind: 'secure-note' as never }), proposal(fullFields()), policy()))).toEqual(['proposal:not-organizable']);
    expect(reasons(applyProposal(snapshot(), proposal(fullFields(), { itemId: OTHER_ITEM }), policy()))).toEqual(['proposal:wrong-item']);
    expect(reasons(applyProposal(snapshot({ contentHash: 'b'.repeat(64) }), proposal(fullFields()), policy()))).toEqual(['proposal:stale']);
    expect(applyProposal(snapshot({ vault: true }), proposal(fullFields()), policy()).patch).toEqual({});
  });
});

describe('applyProposal: pins', () => {
  it('skips a pinned title, type, tags and destination, from the item or the policy', () => {
    const result = applyProposal(snapshot({ pins: { title: true, type: true } }), proposal(fullFields()), policy({ pins: { tags: true, destination: true }, allowNewTags: true }));
    expect(result.patch.title).toBeUndefined();
    expect(result.patch.typeId).toBeUndefined();
    expect(result.patch.addTags).toBeUndefined();
    expect(result.patch.addToCollectionId).toBeUndefined();
    expect(reasons(result).filter((entry) => entry.endsWith('pinned')).sort()).toEqual(['notebook:pinned', 'tags:pinned', 'title:pinned', 'type_id:pinned']);
    // Links and properties have no pin, so they still apply (properties against the current type, which has none: skipped).
    expect(result.patch.addLinks).toHaveLength(1);
  });

  it('keeps pins even in suggest mode with every field accepted', () => {
    const result = applyProposal(snapshot({ pins: { title: true } }), proposal({ title: { value: 'New', ...scored(1) } }), policy({ mode: 'suggest', acceptFields: 'all' }));
    expect(result.patch).toEqual({});
  });
});

describe('applyProposal: auto mode', () => {
  const auto = (overrides = {}) => policy({ mode: 'auto', acceptFields: 'all', allowNewTags: true, ...overrides });

  it('applies only for an inbox item the owner never edited', () => {
    expect(applyProposal(snapshot(), proposal(fullFields(0.95)), auto()).patch.title).toBeDefined();
    for (const item of [snapshot({ inInbox: false }), snapshot({ ownerEdited: true }), snapshot({ ownerEdited: undefined as never }), snapshot({ inInbox: undefined as never })]) {
      const result = applyProposal(item, proposal(fullFields(0.99)), auto());
      expect(result.patch).toEqual({});
      expect(reasons(result)).toContain('title:not-auto-eligible');
    }
  });

  it('needs the field kind in the owner opt-in set', () => {
    const result = applyProposal(snapshot(), proposal(fullFields(0.95)), auto({ acceptFields: ['tags'] }));
    expect(Object.keys(result.patch).sort()).toEqual(['addTags', 'createTags']);
    expect(reasons(result)).toContain('title:not-accepted');
    expect(reasons(result)).toContain('notebook:not-accepted');
  });

  it('keeps a field below the threshold a suggestion; the threshold is inclusive, default 0.85', () => {
    const fields = { title: { value: 'T', ...scored(0.84) }, notebook: { collectionId: NOTEBOOK_A, ...scored(0.85) } };
    const result = applyProposal(snapshot(), proposal(fields), auto());
    expect(result.patch.title).toBeUndefined();
    expect(result.patch.addToCollectionId).toBe(NOTEBOOK_A);
    expect(reasons(result)).toEqual(['title:below-threshold']);
  });

  it('judges each list entry on its own confidence', () => {
    const fields = { tags: { values: [{ name: 'cooking', isNew: false, ...scored(0.9) }, { name: 'work', isNew: false, ...scored(0.5) }] } };
    const result = applyProposal(snapshot(), proposal(fields), auto());
    expect(result.patch.addTags).toEqual(['cooking']);
    expect(reasons(result)).toEqual(['tags:below-threshold']);
  });

  it('clamps the threshold to [0.5, 0.99] and defaults it', () => {
    expect(clampThreshold(undefined)).toBe(AUTO_THRESHOLD_DEFAULT);
    expect(clampThreshold(NaN)).toBe(0.85);
    expect(clampThreshold('0.2' as never)).toBe(0.85);
    expect(clampThreshold(0.1)).toBe(0.5);
    expect(clampThreshold(-5)).toBe(0.5);
    expect(clampThreshold(1)).toBe(0.99);
    expect(clampThreshold(Infinity)).toBe(0.85);
    expect(clampThreshold(0.7)).toBe(0.7);
    // A threshold of 1 cannot lock the owner out of auto-apply entirely, and a threshold of 0 cannot open it below 0.5.
    expect(applyProposal(snapshot(), proposal({ title: { value: 'T', ...scored(0.99) } }), auto({ threshold: 1 })).patch.title).toBe('T');
    expect(applyProposal(snapshot(), proposal({ title: { value: 'T', ...scored(0.49) } }), auto({ threshold: 0 })).patch.title).toBeUndefined();
    expect(applyProposal(snapshot(), proposal({ title: { value: 'T', ...scored(0.5) } }), auto({ threshold: 0 })).patch.title).toBe('T');
  });

  it('never applies links automatically, even with every kind opted in', () => {
    const result = applyProposal(snapshot(), proposal(fullFields(1)), auto());
    expect(result.patch.addLinks).toBeUndefined();
    expect(reasons(result)).toContain('links:link-never-auto');
  });

  it('does not overwrite an existing property value on its own, but fills an empty one', () => {
    const type = snapshot({ typeRowId: TYPE_BOOK, properties: [{ propertyId: P_TEXT, value: 'owner wrote this' }] });
    const fields = { properties: [{ propertyId: P_TEXT, value: 'ai text', ...scored(0.99) }, { propertyId: P_NUMBER, value: 2, ...scored(0.99) }] };
    const result = applyProposal(type, proposal(fields), auto());
    expect(result.patch.setProperties).toEqual([{ propertyId: P_NUMBER, value: 2 }]);
    expect(reasons(result)).toEqual(['properties:already-set']);
    const accepted = applyProposal(type, proposal(fields), policy({ mode: 'suggest' }));
    expect(accepted.patch.setProperties).toHaveLength(2);
  });

  it('treats a bad confidence as a skip, never as a pass', () => {
    for (const confidence of [NaN, Infinity, 2, -1, '1', null]) {
      const result = applyProposal(snapshot(), proposal({ title: { value: 'T', confidence: confidence as never, reason: 'r' } }), auto());
      expect(result.patch).toEqual({});
      expect(reasons(result)).toEqual(['title:invalid']);
    }
  });
});

describe('applyProposal: type changes', () => {
  it('moves between type rows of the same base kind', () => {
    const result = applyProposal(snapshot(), proposal({ typeId: { value: TYPE_RECIPE, ...scored() } }), policy());
    expect(result.patch.typeId).toBe(TYPE_RECIPE);
    expect(applyProposal(snapshot({ typeRowId: TYPE_BOOK }), proposal({ typeId: { value: 'builtin:note', ...scored() } }), policy()).patch.typeId).toBe('builtin:note');
  });

  it('refuses a type that crosses base kinds (the base kind is immutable)', () => {
    for (const value of ['builtin:task', 'builtin:file']) {
      const result = applyProposal(snapshot(), proposal({ typeId: { value, ...scored() } }), policy());
      expect(result.patch).toEqual({});
      expect(reasons(result)).toEqual(['type_id:type-crosses-base-kind']);
    }
    const task = applyProposal(snapshot({ baseKind: 'task', typeRowId: 'builtin:task' }), proposal({ typeId: { value: TYPE_BOOK, ...scored() } }), policy());
    expect(reasons(task)).toEqual(['type_id:type-crosses-base-kind']);
  });

  it('refuses an unknown type, the current type and a vault type', () => {
    expect(reasons(applyProposal(snapshot(), proposal({ typeId: { value: uid(999), ...scored() } }), policy()))).toEqual(['type_id:unknown-type']);
    expect(reasons(applyProposal(snapshot(), proposal({ typeId: { value: 'builtin:note', ...scored() } }), policy()))).toEqual(['type_id:unchanged']);
    expect(reasons(applyProposal(snapshot(), proposal({ typeId: { value: 'builtin:secure-note', ...scored() } }), policy()))).toEqual(['type_id:unknown-type']);
  });

  it('validates properties against the NEW type when the type moves in the same proposal', () => {
    const fields = { typeId: { value: TYPE_BOOK, ...scored() }, properties: [{ propertyId: P_NUMBER, value: 7, ...scored() }] };
    expect(applyProposal(snapshot(), proposal(fields), policy()).patch.setProperties).toEqual([{ propertyId: P_NUMBER, value: 7 }]);
    // Same proposal with the type move pinned: the current type (note, no properties) is the one the value is checked against.
    const pinned = applyProposal(snapshot({ pins: { type: true } }), proposal(fields), policy());
    expect(pinned.patch.setProperties).toBeUndefined();
    expect(reasons(pinned)).toContain('properties:unknown-property');
  });
});

describe('applyProposal: titles', () => {
  const titled = (value: unknown, item = snapshot()) => applyProposal(item, proposal({ title: { value, ...scored() } as never }), policy());
  it('trims, strips control characters, caps at 300 and refuses empty', () => {
    expect(titled('   Hello\n\tworld \u0000 ').patch.title).toBe('Hello world');
    expect(titled('x'.repeat(5000)).patch.title).toHaveLength(300);
    expect(reasons(titled('   '))).toEqual(['title:empty-title']);
    expect(reasons(titled('\u0000\u0001\n'))).toEqual(['title:empty-title']);
    expect(reasons(titled(42))).toEqual(['title:invalid']);
    expect(reasons(titled({ toString: () => 'x' }))).toEqual(['title:invalid']);
    expect(reasons(titled('Untitled capture'))).toEqual(['title:unchanged']);
  });

  it('does not split a surrogate pair at the cap', () => {
    const title = titled('a'.repeat(299) + '\u{1F600}' + 'tail').patch.title!;
    expect(title).toHaveLength(299);
  });
});

describe('applyProposal: tags', () => {
  const tagged = (values: unknown[], overrides = {}, item = snapshot()) => applyProposal(item, proposal({ tags: { values } as never }), policy(overrides));
  const tag = (name: string, isNew: boolean, confidence = 0.9) => ({ name, isNew, ...scored(confidence) });

  it('normalises names with the shared normaliser', () => {
    expect(tagged([tag('  #Reading ', false), tag('WORK', false)]).patch.addTags).toEqual(['reading', 'work']);
  });

  it('creates an unknown tag only when marked new AND the policy allows it', () => {
    expect(reasons(tagged([tag('travel', true)]))).toEqual(['tags:new-not-allowed']);
    expect(tagged([tag('travel', true)], { allowNewTags: true }).patch).toMatchObject({ addTags: ['travel'], createTags: ['travel'] });
    expect(reasons(tagged([tag('travel', false)], { allowNewTags: true }))).toEqual(['tags:unknown-tag']);
  });

  it('does not re-create a tag that exists even when marked new', () => {
    const result = tagged([tag('Cooking', true)], { allowNewTags: true });
    expect(result.patch.addTags).toEqual(['cooking']);
    expect(result.patch.createTags).toBeUndefined();
  });

  it('skips names the normaliser refuses, blocked tags, tags the item has and duplicates', () => {
    const result = tagged([tag('', false), tag('a,b', true), tag('x'.repeat(65), true), tag('Cooking', false), tag('cooking', false), tag('inbox', false), tag('reading', false)], { allowNewTags: true, blockedTags: ['Reading'] });
    expect(result.patch.addTags).toEqual(['cooking']);
    expect(reasons(result)).toEqual(['tags:invalid', 'tags:invalid', 'tags:invalid', 'tags:duplicate', 'tags:unchanged', 'tags:blocked']);
  });

  it('never exceeds 50 tags on an item', () => {
    const tags = Array.from({ length: 49 }, (_, i) => `t${i}`);
    const result = tagged([tag('cooking', false), tag('work', false)], {}, snapshot({ tags }));
    expect(result.patch.addTags).toEqual(['cooking']);
    expect(reasons(result)).toEqual(['tags:limit']);
  });

  it('reads at most 12 entries of an oversized list', () => {
    const many = Array.from({ length: 500 }, (_, i) => tag(`n${i}`, true));
    const result = tagged(many, { allowNewTags: true });
    expect(result.patch.addTags).toHaveLength(12);
    expect(reasons(result)).toEqual(['tags:limit']);
  });
});

describe('applyProposal: notebook', () => {
  const filed = (notebook: unknown, overrides = {}, item = snapshot()) => applyProposal(item, proposal({ notebook: { ...scored(), ...(notebook as object) } as never }), policy(overrides));
  it('files into a known notebook and refuses unknown, deck and trashed ones', () => {
    expect(filed({ collectionId: NOTEBOOK_B }).patch.addToCollectionId).toBe(NOTEBOOK_B);
    expect(reasons(filed({ collectionId: uid(777) }))).toEqual(['notebook:unknown-collection']);
    expect(reasons(filed({ collectionId: DECK }))).toEqual(['notebook:unknown-collection']);
    expect(reasons(filed({ collectionId: NOTEBOOK_A }, { knownCollections: [{ id: NOTEBOOK_A, name: 'Recipes', trashed: true }] }))).toEqual(['notebook:unknown-collection']);
    expect(reasons(filed({ collectionId: NOTEBOOK_A }, {}, snapshot({ collectionIds: [NOTEBOOK_A] })))).toEqual(['notebook:unchanged']);
  });

  it('creates a notebook by name only when allowed, and reuses one of the same name', () => {
    expect(reasons(filed({ newName: 'Trips' }))).toEqual(['notebook:new-not-allowed']);
    expect(filed({ newName: '  Trips ' }, { allowNewCollections: true }).patch.createCollection).toEqual({ name: 'Trips' });
    const reuse = filed({ newName: 'recipes' }, { allowNewCollections: true });
    expect(reuse.patch.addToCollectionId).toBe(NOTEBOOK_A);
    expect(reuse.patch.createCollection).toBeUndefined();
    expect(reasons(filed({ newName: '   ' }, { allowNewCollections: true }))).toEqual(['notebook:invalid']);
    expect(reasons(filed({ newName: 'x'.repeat(121) }, { allowNewCollections: true }))).toEqual(['notebook:invalid']);
    expect(reasons(filed({ newName: 'x', collectionId: NOTEBOOK_A }))).toEqual(['notebook:invalid']);
  });
});

describe('applyProposal: links', () => {
  const linked = (links: unknown[], overrides = {}, item = snapshot()) => applyProposal(item, proposal({ links: links as never }), policy(overrides));
  const link = (targetItemId: string, extra = {}) => ({ targetItemId, ...scored(), ...extra });
  it('links only to known items, never itself, never the vault or the trash', () => {
    const result = linked([link(OTHER_ITEM), link(ITEM_ID), link(VAULT_ITEM), link(TRASHED_ITEM), link(uid(4242))], { knownItems: [{ id: OTHER_ITEM }, { id: VAULT_ITEM, vault: true }, { id: TRASHED_ITEM, trashed: true }] });
    expect(result.patch.addLinks).toEqual([{ targetItemId: OTHER_ITEM, kind: 'related' }]);
    expect(reasons(result)).toEqual(['links:self-link', 'links:unknown-item', 'links:unknown-item', 'links:unknown-item']);
  });

  it('skips existing links and duplicates, allows only the owner link kinds', () => {
    const result = linked([link(OTHER_ITEM), link(OTHER_ITEM), link(uid(5), { kind: 'source' }), link(uid(5), { kind: 'wikilink' })], {}, snapshot({ linkedItemIds: [] }));
    expect(result.patch.addLinks).toEqual([{ targetItemId: OTHER_ITEM, kind: 'related' }, { targetItemId: uid(5), kind: 'source' }]);
    expect(reasons(result)).toEqual(['links:duplicate', 'links:duplicate']);
    expect(reasons(linked([link(OTHER_ITEM, { kind: 'conflict-of' })]))).toEqual(['links:invalid']);
    expect(reasons(linked([link(OTHER_ITEM)], {}, snapshot({ linkedItemIds: [OTHER_ITEM] })))).toEqual(['links:unchanged']);
  });
});

describe('applyProposal: properties', () => {
  const typed = (properties: unknown[], item = snapshot({ typeRowId: TYPE_BOOK }), overrides = {}) => applyProposal(item, proposal({ properties: properties as never }), policy(overrides));
  const prop = (propertyId: string, value: unknown, confidence = 0.9) => ({ propertyId, value, ...scored(confidence) });

  it('re-validates values with the shared property validators', () => {
    const result = typed([prop(P_TEXT, 'ok'), prop(P_NUMBER, NaN), prop(P_NUMBER, '4'), prop(P_SELECT, 'done'), prop(P_URL, 'javascript:alert(1)'), prop(P_URL, 'https://example.com/x')]);
    expect(result.patch.setProperties).toEqual([{ propertyId: P_TEXT, value: 'ok' }, { propertyId: P_SELECT, value: 'done' }, { propertyId: P_URL, value: 'https://example.com/x' }]);
    expect(reasons(result)).toEqual(['properties:invalid', 'properties:invalid', 'properties:invalid']);
  });

  it('refuses an unknown option, a computed property, a property of another type and a duplicate', () => {
    const result = typed([prop(P_SELECT, 'nope'), prop(P_FORMULA, 2), prop(P_TASK_ONLY, 'x'), prop(P_TEXT, 'a'), prop(P_TEXT, 'b')]);
    expect(reasons(result)).toEqual(['properties:invalid', 'properties:computed-property', 'properties:unknown-property', 'properties:duplicate']);
    expect(result.patch.setProperties).toEqual([{ propertyId: P_TEXT, value: 'a' }]);
  });

  it('refuses a relation to itself, to an unknown or vault item', () => {
    const result = typed([prop(P_RELATION, [ITEM_ID]), prop(P_RELATION, [VAULT_ITEM]), prop(P_RELATION, [OTHER_ITEM])], undefined, { knownItems: [{ id: OTHER_ITEM, typeRowId: 'builtin:note' }, { id: VAULT_ITEM, vault: true }] });
    expect(reasons(result)).toEqual(['properties:invalid', 'properties:invalid']);
    expect(result.patch.setProperties).toEqual([{ propertyId: P_RELATION, value: [OTHER_ITEM] }]);
    const only = typed([prop(P_RELATION, [OTHER_ITEM])], undefined, { knownItems: [{ id: OTHER_ITEM, typeRowId: 'builtin:note' }] });
    expect(only.patch.setProperties).toEqual([{ propertyId: P_RELATION, value: [OTHER_ITEM] }]);
    expect(reasons(typed([prop(P_RELATION, [ITEM_ID])], undefined, { knownItems: [{ id: ITEM_ID, typeRowId: 'builtin:note' }] }))).toEqual(['properties:self-link']);
  });

  it('skips a value equal to the stored one', () => {
    const item = snapshot({ typeRowId: TYPE_BOOK, properties: [{ propertyId: P_TEXT, value: 'same' }] });
    expect(reasons(typed([prop(P_TEXT, 'same')], item))).toEqual(['properties:unchanged']);
  });

  it('reports unknown-type when the item type is not one the policy knows', () => {
    expect(reasons(typed([prop(P_TEXT, 'x')], snapshot({ typeRowId: uid(9999) })))).toEqual(['properties:unknown-type']);
  });
});

describe('applyProposal: acceptance and totality', () => {
  it('applies only the accepted field kinds in suggest mode', () => {
    const result = applyProposal(snapshot(), proposal(fullFields()), policy({ acceptFields: ['title'], allowNewTags: true }));
    expect(Object.keys(result.patch)).toEqual(['title']);
    expect(reasons(result)).toContain('tags:not-accepted');
    expect(applyProposal(snapshot(), proposal(fullFields()), policy({ acceptFields: [] })).patch).toEqual({});
    expect(applyProposal(snapshot(), proposal(fullFields()), policy({ acceptFields: ['body', 'delete'] as never })).patch).toEqual({});
  });

  it('turns a throwing value into a skipped entry, never an exception', () => {
    const hostile = proposal({});
    Object.defineProperty(hostile.fields, 'title', { enumerable: true, get() { throw new Error('boom'); } });
    const result = applyProposal(snapshot(), hostile, policy());
    expect(result.patch).toEqual({});
    expect(reasons(result)).toEqual(['title:error']);
    const revoked = Proxy.revocable({}, {});
    revoked.revoke();
    expect(() => applyProposal(snapshot(), proposal(revoked.proxy as never), policy())).not.toThrow();
    expect(() => applyProposal(null as never, null as never, null as never)).not.toThrow();
  });

  it('ignores inherited fields: a prototype cannot supply a suggestion', () => {
    const inherited = { fields: Object.create({ title: { value: 'inherited', ...scored() } }) };
    const result = applyProposal(snapshot(), { ...proposal({}), ...inherited }, policy());
    expect(result.patch).toEqual({});
  });
});

describe('ItemPatch type', () => {
  it('has only the allowlisted keys', () => {
    const keys: Array<keyof ItemPatch> = [...ITEM_PATCH_KEYS];
    expect(keys).toHaveLength(8);
  });
});
