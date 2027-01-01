import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { HUB_SQL_DIALECT, compileQuerySql, evaluateQuery, validateQuery } from './index.js';
import type { QueryDataset, QueryPropertyDef } from './index.js';
import { startOfZonedDay } from './query-zone.js';

const DUE = '018f0000-0000-7000-8000-000000000001';
const defs: QueryPropertyDef[] = [{ id: DUE, kind: 'date', config: { includeTime: true } }];
const NOW = '2026-03-08T02:00:00.000Z'; // still 7 March in New York
const ZONE = 'America/New_York';
// The DST change is on 8 March: that local day is 23 hours long.
const dues: Record<string, string> = {
  allDay: '2026-03-07', lateOnThe7th: '2026-03-08T04:59:00Z', midnight8th: '2026-03-08T05:00:00.000Z', lateOnThe8th: '2026-03-09T03:59:59Z', ninth: '2026-03-09T04:00:00Z',
};

function matching(op: Record<string, unknown>, timeZone?: string): { sql: string[]; evaluated: string[] } {
  const checked = validateQuery({ filters: [{ conditions: [{ field: 'property', propertyId: DUE, ...op }] }], ...(timeZone === undefined ? {} : { timeZone }) }, defs);
  if (!checked.ok) throw new Error(JSON.stringify(checked.issues));
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE items (id TEXT, type TEXT, type_id TEXT, title TEXT, pinned INT, archived INT, needs_review INT, trashed_at TEXT, created_at TEXT, updated_at TEXT, inbox_at TEXT, snoozed_until TEXT); CREATE TABLE item_properties (item_id TEXT, property_id TEXT, value_text TEXT, value_number REAL, value_bool INT, value_date TEXT, value_json TEXT)');
  for (const [name, due] of Object.entries(dues)) {
    db.prepare("INSERT INTO items (id, type, title, pinned, archived, needs_review, created_at, updated_at) VALUES (?, 'task', '', 0, 0, 0, ?, ?)").run(name, NOW, NOW);
    db.prepare('INSERT INTO item_properties (item_id, property_id, value_date) VALUES (?, ?, ?)').run(name, DUE, due);
  }
  const compiled = compileQuerySql(checked.query, { dialect: HUB_SQL_DIALECT, now: NOW, defs });
  if (!compiled.ok) throw new Error(JSON.stringify(compiled.issues));
  const sql = (db.prepare(compiled.sql).all(...compiled.params) as Array<{ id: string }>).map((row) => row.id).sort();
  db.close();
  const dataset: QueryDataset = {
    items: Object.keys(dues).map((id) => ({ id, type: 'task', typeId: null, title: '', pinned: false, archived: false, needsReview: false, trashedAt: null, createdAt: NOW, updatedAt: NOW, inboxAt: null, snoozedUntil: null, tags: [], collectionIds: [] })),
    collections: [], links: [], defs, valueOf: (itemId) => dues[itemId], textScores: () => null,
  };
  const result = evaluateQuery(checked.query, dataset, { now: NOW, computedValue: () => ({ ok: true, value: null }) });
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return { sql, evaluated: result.rows.map((row) => row.id).sort() };
}

describe('a query that names a time zone', () => {
  it.each([
    [{ op: 'on', value: '2026-03-07' }, ['allDay', 'lateOnThe7th']],
    [{ op: 'on', value: '2026-03-08' }, ['lateOnThe8th', 'midnight8th']],
    [{ op: 'before', value: '2026-03-08' }, ['allDay', 'lateOnThe7th']],
    [{ op: 'after', value: '2026-03-08' }, ['ninth']],
    [{ op: 'relative', relative: 'today' }, ['allDay', 'lateOnThe7th']],
  ])('compares instants on the local day, the same in SQL and in memory: %o', (op, expected) => {
    expect(matching(op, ZONE)).toEqual({ sql: expected, evaluated: expected });
  });

  it('keeps the UTC day without a zone, and refuses an unknown zone', () => {
    expect(matching({ op: 'on', value: '2026-03-08' }).sql).toEqual(['lateOnThe7th', 'midnight8th']);
    expect(validateQuery({ timeZone: 'Nowhere/Town' }, defs).ok).toBe(false);
    expect(startOfZonedDay('2026-03-09', ZONE)).toBe('2026-03-09T04:00:00.000Z');
  });
});
