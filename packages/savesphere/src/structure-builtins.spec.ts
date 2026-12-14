import { describe, expect, it } from 'vitest';
import { PROPERTIES_PER_TYPE_MAX } from './limits.js';
import {
  BUILTIN_BODY_TEMPLATES, BUILTIN_PROPERTY_DEFS, TASK_STATUS_OPTIONS, builtinBodyTemplate, builtinPropertyDefSeed, builtinPropertyDefsOf, builtinRequiredOptionIds, isBuiltinPropertyDefId,
} from './structure-builtins.js';
import { RECURRENCE_PROPERTY_SEED } from './recurrence.js';
import { BUILTIN_ITEM_TYPES, isPropertyDefId, isValidPropertyName, isValidItemTypeTemplate, sanitizePropertyConfig, structureNameKey } from './structure.js';

describe('built-in properties and templates', () => {
  it('every seeded definition has a valid stable id, name and closed config, in order, with no duplicate id or name per type', () => {
    const ids = new Set<string>();
    for (const def of BUILTIN_PROPERTY_DEFS) {
      expect(isPropertyDefId(def.id)).toBe(true);
      expect(def.id.startsWith(`${def.typeId}:`)).toBe(true);
      expect(isValidPropertyName(def.name)).toBe(true);
      expect(sanitizePropertyConfig(def.kind, def.config)).toEqual(def.config);
      expect(ids.has(def.id)).toBe(false);
      ids.add(def.id);
      expect(BUILTIN_ITEM_TYPES.some((type) => type.id === def.typeId && type.baseKind !== 'note')).toBe(true);
    }
    for (const type of BUILTIN_ITEM_TYPES) {
      const list = builtinPropertyDefsOf(type.id);
      expect(list.length).toBeLessThan(PROPERTIES_PER_TYPE_MAX);
      expect(list.map((d) => d.position)).toEqual(list.map((_, i) => i));
      expect(new Set(list.map((d) => structureNameKey(d.name))).size).toBe(list.length);
    }
  });

  it('seeds the five types and none for note, file, bookmark or canvas', () => {
    expect(builtinPropertyDefsOf('builtin:note')).toEqual([]);
    expect(builtinPropertyDefsOf('builtin:canvas')).toEqual([]);
    expect(builtinPropertyDefsOf('builtin:task').map((d) => d.id)).toEqual([
      'builtin:task:status', 'builtin:task:due', 'builtin:task:start', 'builtin:task:priority', 'builtin:task:completed_at', 'builtin:task:parent', 'builtin:task:project', 'builtin:task:recurrence',
    ]);
    expect(builtinPropertyDefsOf('builtin:person').map((d) => d.kind)).toEqual(['text', 'text', 'text', 'date', 'relation']);
    expect(builtinPropertyDefSeed('builtin:event:attendees')!.config).toEqual({ targetTypeId: 'builtin:person' });
    expect(isBuiltinPropertyDefId('builtin:task:status')).toBe(true);
    expect(builtinPropertyDefSeed('builtin:task:recurrence')).toEqual(RECURRENCE_PROPERTY_SEED); // Milestone 1016: one definition, seeded by the Hub
  });

  it('the task status keeps its four PD-247 options and requires them', () => {
    expect(TASK_STATUS_OPTIONS.map((o) => o.id)).toEqual(['todo', 'doing', 'done', 'cancelled']);
    expect(builtinRequiredOptionIds('builtin:task:status')).toEqual(['todo', 'doing', 'done', 'cancelled']);
    expect(builtinRequiredOptionIds('builtin:task:due')).toEqual([]);
    expect(builtinRequiredOptionIds('00000000-0000-7000-8000-000000000000')).toEqual([]);
  });

  it('every template is valid, short Markdown for a built-in type of the five', () => {
    expect(Object.keys(BUILTIN_BODY_TEMPLATES).sort()).toEqual(['builtin:event', 'builtin:flashcard', 'builtin:journal', 'builtin:person', 'builtin:task']);
    for (const [id, text] of Object.entries(BUILTIN_BODY_TEMPLATES)) {
      expect(isValidItemTypeTemplate(text)).toBe(true);
      expect(text.startsWith('## ')).toBe(true);
      expect(text.length).toBeLessThan(400);
      expect(builtinBodyTemplate(id)).toBe(text);
    }
    expect(builtinBodyTemplate('builtin:note')).toBeNull();
  });
});
