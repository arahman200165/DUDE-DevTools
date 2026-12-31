import { builtinItemTypeId } from './structure.js';
import type { PropertyConfig, PropertyDefKind } from './structure.js';

/**
 * The properties and body templates of the nine built-in types (32-SS5, Milestone 1009, PD-243, PD-247, PD-249, PD-250). Pure data: the Hub seeds the definitions into `property_defs` (idempotent, `builtin = 1`, never
 * emitted to the change feed until the owner edits one), and a replica or a client reads the same ids and templates from here, so a built-in property has one identity on every store (`builtin:<kind>:<key>`).
 *
 * - A built-in property cannot be deleted or change kind; it may be renamed and reordered, and the owner may add properties beside it. A select keeps the option ids listed here (a `status` without `doing` would
 *   break the Agenda views of PD-247), and may gain more.
 * - The item TITLE is the name of a task, a person, an event and a flashcard's front line, so there is no `name` property. A flashcard's front and back are Markdown body sections (PD-250) and its deck is a
 *   collection, so only the card kind is a property. Recurrence (Milestone 1016, a text property holding the rule) is seeded with the task properties; the completion log is its own table, not a property.
 * - A body template is the owner's to replace: the type row's own `bodyTemplate` wins; this text applies only while the row has none.
 */
export interface BuiltinPropertyDefSeed {
  id: string;
  /** The built-in type row the property belongs to. */
  typeId: string;
  name: string;
  kind: PropertyDefKind;
  config: PropertyConfig;
  position: number;
}

type Shorthand = readonly [key: string, name: string, kind: PropertyDefKind, config?: PropertyConfig];

const option = (id: string, name: string, color: string | null = null) => ({ id, name, color });
const DATE_TIME: PropertyConfig = { includeTime: true, timeZone: 'owner' };
const DATE_ONLY: PropertyConfig = { includeTime: false, timeZone: 'owner' };

const defs = (kind: string, rows: readonly Shorthand[]): BuiltinPropertyDefSeed[] =>
  rows.map(([key, name, propertyKind, config], position) => ({
    id: `builtin:${kind}:${key}`,
    typeId: builtinItemTypeId(kind as Parameters<typeof builtinItemTypeId>[0]),
    name,
    kind: propertyKind,
    config: config ?? (propertyKind === 'relation' ? { targetTypeId: null } : {}),
    position,
  }));

/** The `status` option ids of a task (PD-247): the owner may add options, never remove these four. */
export const TASK_STATUS_OPTIONS = [option('todo', 'To do'), option('doing', 'Doing', 'info'), option('done', 'Done', 'success'), option('cancelled', 'Cancelled')] as const;

export const BUILTIN_PROPERTY_DEFS: readonly BuiltinPropertyDefSeed[] = [
  ...defs('task', [
    ['status', 'Status', 'select', { options: [...TASK_STATUS_OPTIONS] }],
    ['due', 'Due', 'date', DATE_TIME],
    ['start', 'Start', 'date', DATE_TIME],
    ['priority', 'Priority', 'select', { options: [option('low', 'Low'), option('medium', 'Medium', 'warning'), option('high', 'High', 'error')] }],
    ['completed_at', 'Completed at', 'date', DATE_TIME],
    ['parent', 'Parent task', 'relation', { targetTypeId: 'builtin:task' }],
    ['project', 'Project', 'relation', { targetTypeId: null }],
    ['recurrence', 'Recurrence', 'text'], // Milestone 1016, PD-248: the RECURRENCE_PROPERTY_SEED of recurrence.ts; the Hub validates every write with `validateRecurrenceValue`
  ]),
  ...defs('journal', [
    ['date', 'Date', 'date', DATE_ONLY],
    ['period', 'Period', 'select', { options: [option('day', 'Day'), option('week', 'Week')] }],
  ]),
  ...defs('flashcard', [
    ['card_kind', 'Card kind', 'select', { options: [option('basic', 'Basic'), option('reversed', 'Reversed'), option('cloze', 'Cloze')] }],
  ]),
  ...defs('person', [
    ['email', 'Email', 'text'],
    ['phone', 'Phone', 'text'],
    ['organization', 'Organization', 'text'],
    ['birthday', 'Birthday', 'date', DATE_ONLY],
    ['related', 'Related', 'relation', { targetTypeId: null }],
  ]),
  ...defs('event', [
    ['start', 'Start', 'date', DATE_TIME],
    ['end', 'End', 'date', DATE_TIME],
    ['location', 'Location', 'text'],
    ['attendees', 'Attendees', 'relation', { targetTypeId: 'builtin:person' }],
  ]),
];

export function isBuiltinPropertyDefId(id: unknown): id is string {
  return typeof id === 'string' && BUILTIN_PROPERTY_DEFS.some((def) => def.id === id);
}

export function builtinPropertyDefSeed(id: string): BuiltinPropertyDefSeed | undefined {
  return BUILTIN_PROPERTY_DEFS.find((def) => def.id === id);
}

/** The seeded definitions of one built-in type row, in position order (empty for `note`, `file`, `bookmark` and `canvas`). */
export function builtinPropertyDefsOf(typeId: string): BuiltinPropertyDefSeed[] {
  return BUILTIN_PROPERTY_DEFS.filter((def) => def.typeId === typeId);
}

/** The option ids a seeded select must keep (PD-247: the four task statuses). Empty for a property that is not a built-in select. */
export function builtinRequiredOptionIds(id: string): string[] {
  const seed = builtinPropertyDefSeed(id);
  return seed !== undefined && (seed.kind === 'select' || seed.kind === 'multi-select') ? (seed.config as { options: Array<{ id: string }> }).options.map((o) => o.id) : [];
}

/** The body a new item of a built-in type starts with when its type row has no template of its own (PD-243). Short Markdown the owner edits freely. */
export const BUILTIN_BODY_TEMPLATES: Readonly<Record<string, string>> = {
  'builtin:task': '## Notes\n\n\n## Checklist\n\n- [ ] \n',
  'builtin:journal': '## Today\n\n\n## Highlights\n\n- \n\n## Gratitude\n\n- \n<!-- week -->\n## This week\n\n\n## Wins\n\n- \n\n## Next week\n\n- \n',
  'builtin:flashcard': '## Front\n\n\n## Back\n\n',
  'builtin:person': '## Notes\n\n\n## Contact history\n\n- \n',
  'builtin:event': '## Agenda\n\n- \n\n## Notes\n\n\n## Follow-ups\n\n- [ ] \n',
};

/** The built-in template of a type row id, or null (a type without one starts with an empty body). */
export function builtinBodyTemplate(typeId: string): string | null {
  return BUILTIN_BODY_TEMPLATES[typeId] ?? null;
}
