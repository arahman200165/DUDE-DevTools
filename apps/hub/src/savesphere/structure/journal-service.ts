import { isJournalPeriod, isLocalDate, journalItemId, journalKeyDate, journalTitle, onThisDay as portableOnThisDay } from '@dude-devtools/savesphere';
import type { JournalPeriod } from '@dude-devtools/savesphere';
import { SAVESPHERE_JOURNAL_ENTRIES_RANGE_MAX_DAYS, SAVESPHERE_JOURNAL_ON_THIS_DAY_MAX_YEARS } from '@dude-devtools/contracts/hub';
import { SaveSphereError, auditEvent, commit } from '../context.js';
import type { SaveSphereActor, SaveSphereContext } from '../context.js';
import type { ItemView, ItemsService } from '../items-service.js';
import type { ItemPropertiesService } from './item-properties-service.js';
import { clearedRevision, readStoredValue } from './store.js';
import type { TypesService } from './types-service.js';

/**
 * The journal (32-SS5, Milestone 1017, PD-249): the entry of a day or an ISO week, opened or created idempotently, the entry dates a calendar picker dots, and the "On this day" list. An entry is an ordinary
 * `journal` item whose ID is `journalItemId` (deterministic from the owner key, the period and the key date: the date itself for a day, the Monday for a week), so a second create of the same entry, from this Hub
 * or a replica (`metadata-ops.ts` treats a replica's `item.create` of an existing journal id as an open), is the same item and never a duplicate or a `conflict-of` copy. Its `date` and `period` are the built-in
 * journal properties, written through the ordinary item-property write path (the one validator, the `item-property` and `item` feed rows) when the entry has none. The body is the empty document every new note gets
 * from the items service (this service seeds no Yjs state of its own): `open` hands back the effective `builtin:journal` template and the CLIENT fills its placeholders and applies it through the document session
 * when the body is still empty (Milestone 1009). Nothing is ever added to a body here: no task list, no summary (PD-249).
 *
 * A trashed entry of that day is RESTORED by `open` (`items.restore`: the same item, its body and history, one `savesphere.item-restored` row) rather than refused or duplicated, because the id is fixed: a second
 * entry for the day cannot exist, and "open today" must never fail on yesterday's deletion. An id held by an item that is not a journal is `exists` (cannot happen with a UUIDv7 hash; refused rather than overwritten).
 * The vault has no journal type: vault items live in their own tables, so no entry id can name one, `list` and `onThisDay` read only `items`, and a replica's `item.create` of a vault type is still refused.
 *
 * Audit: `savesphere.journal-opened` on every `open` (item id, period, `created`, `restored`; never a title); a creation also writes the items service's `savesphere.item-created`.
 */
export const JOURNAL_DATE_PROPERTY = 'builtin:journal:date';
export const JOURNAL_PERIOD_PROPERTY = 'builtin:journal:period';
export const JOURNAL_TYPE_ROW_ID = 'builtin:journal';
/** Entries one `list` answers at most (400 days of days plus the weeks in them stay far below it). */
const LIST_MAX = 1000;
const DAY_MS = 86_400_000;

export interface JournalOpenInput {
  period: JournalPeriod;
  /** The caller's local date; for a week any date of it. */
  localDate: string;
  /** A stable per-Hub owner string (the owner id): every replica of this Hub derives the same id from it. */
  ownerKey: string;
}

export interface JournalOpenResult {
  item: ItemView;
  period: JournalPeriod;
  /** The key date: the day, or the Monday of the week. */
  localDate: string;
  created: boolean;
  restored: boolean;
  /** The effective body template of the `builtin:journal` type (the owner's own, else the built-in one), or null. */
  template: string | null;
}

export interface JournalEntry { id: string; date: string; period: JournalPeriod }
export interface JournalOnThisDayEntry { id: string; date: string; yearsAgo: number }

export interface JournalService {
  /** The entry of a day or week: the existing one (restored from the trash if it was there) or a new one with its `date` and `period` properties. Idempotent. */
  open(input: JournalOpenInput, actor: SaveSphereActor): JournalOpenResult;
  /** The live entries (day and week) whose key date is in `from`..`to` (at most 400 days), dates and ids only. */
  list(range: { from: string; to: string }): JournalEntry[];
  /** The live DAY entries of prior years on today's month and day, most recent year first. */
  onThisDay(input: { today: string; maxYears?: number }): JournalOnThisDayEntry[];
}

interface EntryRow { id: string; date: string; period: string | null }

const dayNumber = (date: string): number => Math.floor(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))) / DAY_MS);

export function createJournalService(ctx: SaveSphereContext, deps: { items: ItemsService; itemProperties: ItemPropertiesService; types: TypesService }): JournalService {
  const { db } = ctx;

  /** Writes a property of the entry only when it has no value yet (an owner's edit of the date is never overwritten by an open). */
  function ensureProperty(id: string, propertyId: string, kind: 'date' | 'select', value: string, actor: SaveSphereActor): void {
    if (readStoredValue(db, id, propertyId, kind) !== undefined) return;
    deps.itemProperties.write(id, [{ propertyId, value, basedOnRevision: clearedRevision(db, id, propertyId) }], actor);
  }

  const periodOf = (raw: string | null): JournalPeriod => (raw === 'week' ? 'week' : 'day');

  return {
    open(input, actor) {
      if (!isJournalPeriod(input.period)) throw new SaveSphereError('invalid', 'The period must be day or week.');
      if (!isLocalDate(input.localDate)) throw new SaveSphereError('invalid', 'The date must be a calendar date, YYYY-MM-DD, from 1970 to 9999.');
      if (typeof input.ownerKey !== 'string' || input.ownerKey.length === 0 || input.ownerKey.length > 256) throw new SaveSphereError('invalid', 'The owner key is not valid.');
      const key = journalKeyDate(input.period, input.localDate);
      if (!isLocalDate(key)) throw new SaveSphereError('invalid', 'That week starts before 1970, the first supported date.');
      const id = journalItemId({ ownerKey: input.ownerKey, period: input.period, localDate: key });
      return commit(ctx, () => {
        const existing = deps.items.get(id);
        let created = false;
        let restored = false;
        if (existing === undefined) {
          deps.items.create({ id, type: 'journal', title: journalTitle(input.period, key) }, actor);
          created = true;
        } else {
          if (existing.type !== 'journal') throw new SaveSphereError('exists', 'An item with that id already exists.');
          if (existing.trashedAt !== null) {
            deps.items.restore(id, actor);
            restored = true;
          }
        }
        ensureProperty(id, JOURNAL_DATE_PROPERTY, 'date', key, actor);
        ensureProperty(id, JOURNAL_PERIOD_PROPERTY, 'select', input.period, actor);
        const at = ctx.now();
        auditEvent(ctx, { event: 'savesphere.journal-opened', actor, at, dedupeKey: `journal.opened:${ctx.newId()}`, detail: { itemId: id, period: input.period, created, restored } });
        return { item: deps.items.get(id)!, period: input.period, localDate: key, created, restored, template: deps.types.get(JOURNAL_TYPE_ROW_ID)?.type.bodyTemplate ?? null };
      });
    },

    list(range) {
      if (!isLocalDate(range.from) || !isLocalDate(range.to)) throw new SaveSphereError('invalid', 'The range must be calendar dates, YYYY-MM-DD.');
      const span = dayNumber(range.to) - dayNumber(range.from);
      if (span < 0) throw new SaveSphereError('invalid', 'The range ends before it starts.');
      if (span + 1 > SAVESPHERE_JOURNAL_ENTRIES_RANGE_MAX_DAYS) throw new SaveSphereError('invalid', `The range is at most ${SAVESPHERE_JOURNAL_ENTRIES_RANGE_MAX_DAYS} days.`);
      const rows = db.prepare(
        `SELECT i.id AS id, d.value_date AS date, json_extract(p.value_json, '$') AS period
           FROM items i
           JOIN item_properties d ON d.item_id = i.id AND d.property_id = ?
           LEFT JOIN item_properties p ON p.item_id = i.id AND p.property_id = ?
          WHERE i.type = 'journal' AND i.trashed_at IS NULL AND i.conflict_of IS NULL AND d.value_date >= ? AND d.value_date <= ?
          ORDER BY d.value_date, i.id LIMIT ?`,
      ).all(JOURNAL_DATE_PROPERTY, JOURNAL_PERIOD_PROPERTY, range.from, range.to, LIST_MAX) as unknown as EntryRow[];
      return rows.map((row) => ({ id: row.id, date: row.date, period: periodOf(row.period) }));
    },

    onThisDay(input) {
      if (!isLocalDate(input.today)) throw new SaveSphereError('invalid', 'today must be a calendar date, YYYY-MM-DD.');
      const maxYears = input.maxYears ?? SAVESPHERE_JOURNAL_ON_THIS_DAY_MAX_YEARS;
      if (!Number.isInteger(maxYears) || maxYears < 0 || maxYears > SAVESPHERE_JOURNAL_ON_THIS_DAY_MAX_YEARS) throw new SaveSphereError('invalid', `maxYears is 0 to ${SAVESPHERE_JOURNAL_ON_THIS_DAY_MAX_YEARS}.`);
      const monthDays = [input.today.slice(5)];
      if (monthDays[0] === '02-28') monthDays.push('02-29'); // the portable rule keeps or drops it by leap year
      const rows = db.prepare(
        `SELECT i.id AS id, d.value_date AS date
           FROM items i
           JOIN item_properties d ON d.item_id = i.id AND d.property_id = ?
           LEFT JOIN item_properties p ON p.item_id = i.id AND p.property_id = ?
          WHERE i.type = 'journal' AND i.trashed_at IS NULL AND i.conflict_of IS NULL AND d.value_date < ?
            AND substr(d.value_date, 6) IN (${monthDays.map(() => '?').join(', ')})
            AND (p.value_json IS NULL OR json_extract(p.value_json, '$') <> 'week')
          ORDER BY d.value_date DESC, i.id`,
      ).all(JOURNAL_DATE_PROPERTY, JOURNAL_PERIOD_PROPERTY, input.today, ...monthDays) as unknown as Array<{ id: string; date: string }>;
      const idOf = new Map<string, string>();
      for (const row of rows) if (!idOf.has(row.date)) idOf.set(row.date, row.id);
      return portableOnThisDay(idOf.keys(), input.today, { maxYears }).map((entry) => ({ id: idOf.get(entry.date)!, date: entry.date, yearsAgo: entry.yearsAgo }));
    },
  };
}
