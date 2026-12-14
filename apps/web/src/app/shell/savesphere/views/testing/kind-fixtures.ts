import type { PropertyChoice } from '../view-defs';

const choice = (id: string, name: string, kind: PropertyChoice['kind'], family: PropertyChoice['family'], extra: Partial<PropertyChoice> = {}): PropertyChoice => ({
  id, label: name, name, typeId: 'builtin:task', typeName: 'Task', kind, kindLabel: kind, computed: false, family, sortable: true, groupable: true,
  def: { id, typeId: 'builtin:task', name, kind, config: {}, position: 0 } as never, ...extra,
});

/** A task type's properties as the builder offers them: a select, a checkbox, a date, a number, two URLs and a formula. */
export const KIND_CHOICES: PropertyChoice[] = [
  choice('status', 'Status', 'select', 'select'),
  choice('done', 'Done', 'checkbox', 'checkbox'),
  choice('due', 'Due', 'date', 'date'),
  choice('points', 'Points', 'number', 'number'),
  choice('cover', 'Cover', 'url', 'url'),
  choice('link', 'Link', 'url', 'url'),
  choice('double', 'Double', 'formula', 'number', { computed: true }),
];
