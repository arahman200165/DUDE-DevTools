import { SRS_NEW_PER_DAY_DEFAULT, SRS_REVIEWS_PER_DAY_DEFAULT } from '@dude-devtools/persistence';
import { bucketOf, dueInstantOf, dueReminders, localDateOf, onThisDay } from '@dude-devtools/savesphere';
import type { AgendaBucket } from '@dude-devtools/savesphere';
import { cardSidesFromPassages, selectDueCards } from '@dude-devtools/savesphere-srs';
import type { QueueCard } from '@dude-devtools/savesphere-srs';
import { allRows, getRow } from '@dude-devtools/sqlite-store';
import type { SaveSphereReminder, SaveSphereTaskCompletion } from '@dude-devtools/contracts/hub';
import type { ReplicaContext } from './replica-context.js';
import { isoNow } from './replica-context.js';
import { CARD_COLUMNS, REMINDER_COLUMNS, cardScheduler, readLocalTask, readStoredProperty, toCompletionRecord, toReminder, toReminderRecord } from './replica-structure-store.js';
import type { CardRow, CompletionRow, LocalTask, ReminderRow } from './replica-structure-store.js';
import { ReplicaError } from './replica-types.js';

/**
 * The local reads of the structure (32-SS5, Milestone 1021): what the Hub's agenda, completion, reminder, journal and deck routes answer, computed over this device's rows with the same portable functions (`bucketOf`,
 * `dueReminders`, `onThisDay`, `selectDueCards`). A row an unacknowledged local edit has not confirmed is read as it is (the optimistic value). Where the Hub holds more than a replica is sent, the answer says what is missing:
 *
 * - **Decks.** A deck is a live collection with the Hub's deck flag (`collections.is_deck`, fed with the collection since replica version 6) that holds at least one card, counting its descendants' cards, as the Hub's deck list does.
 * - **Card sides.** The Agent holds no document, only the passages the renderer derived from it (`passages`, `origin = 'doc'`). A queue card's front and back are rendered from those passages in document order with the Hub's own
 *   `parseCards` and `renderCloze` (`cardSidesFromPassages`), so a heading is `## text` and inline formatting is plain text; an item whose passages this device has not derived yet shows its title as the front and an empty back.
 * - **Settings.** The reminder and daily-limit settings are not synced to replicas: the context's `reminderSettings` and the defaults apply.
 */

const AGENDA_BUCKETS: readonly AgendaBucket[] = ['overdue', 'today', 'upcoming', 'no-date', 'done'];
const DEFAULT_TZ = 'UTC';
const AGENDA_LIMIT_DEFAULT = 100;
const DAY_MS = 86_400_000;

const validTz = (tz: string): boolean => { try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; } };
const tzOf = (tz: string | undefined): string => (tz !== undefined && validTz(tz) ? tz : DEFAULT_TZ);

export interface AgendaTask { itemId: string; title: string; status: LocalTask['status']; due: string | null; completedAt: string | null; priority: string | null; recurrence: string | null }
export interface Agenda { buckets: Record<AgendaBucket, AgendaTask[]>; counts: Record<AgendaBucket, number>; now: string; tz: string }

export interface DeckRow { id: string; name: string; parentId: string | null; total: number; new: number; learning: number; due: number; queue: number }
export interface QueueEntry { itemId: string; ordinal: number; title: string; kind: CardRow['kind']; state: CardRow['state']; due: string; front: string; back: string; intervals: Array<{ rating: 1 | 2 | 3 | 4; due: string; label: string }> }
export interface QueueResult {
  deckId: string | null; now: string; queue: QueueEntry[]; counts: { learning: number; review: number; new: number; reviewDeferred: number; newDeferred: number };
  limits: { newPerDay: number; reviewsPerDay: number; doneNew: number; doneReview: number };
}

const SCOPE = `(WITH RECURSIVE sub(id) AS (
  SELECT collection_id FROM collections WHERE collection_id = ? AND trashed_at IS NULL
  UNION ALL SELECT c.collection_id FROM collections c JOIN sub ON c.parent_id = sub.id WHERE c.trashed_at IS NULL)
  SELECT m.item_id FROM item_collections m WHERE m.collection_id IN (SELECT id FROM sub))`;

export interface StructureReads {
  taskAgenda(options?: { tz?: string; limit?: number }): Agenda;
  taskCompletions(taskId: string, limit?: number): SaveSphereTaskCompletion[];
  listReminders(filter?: { itemId?: string; state?: string }): SaveSphereReminder[];
  dueReminders(): { reminders: SaveSphereReminder[]; now: string };
  journalEntries(range: { from: string; to: string }): Array<{ id: string; date: string; period: 'day' | 'week' }>;
  journalOnThisDay(input: { today: string; maxYears?: number }): Array<{ id: string; date: string; yearsAgo: number }>;
  listDecks(options?: { tz?: string }): DeckRow[];
  cardQueue(options?: { deckId?: string; limit?: number; tz?: string }): QueueResult;
}

const LOCAL_DATE = /^\d{4}-\d{2}-\d{2}$/;
const dayNumber = (date: string): number => Math.floor(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))) / DAY_MS);

export function createStructureReads(ctx: ReplicaContext): StructureReads {
  const { db } = ctx;

  function dayWindow(nowMs: number, tz: string): { start: string; end: string } {
    const date = localDateOf(nowMs, tz);
    const next = new Date(dayNumber(date) * DAY_MS + DAY_MS).toISOString().slice(0, 10);
    const startMs = dueInstantOf(date, tz, '00:00') ?? dayNumber(date) * DAY_MS;
    const endMs = dueInstantOf(next, tz, '00:00') ?? dayNumber(next) * DAY_MS;
    return { start: new Date(startMs).toISOString(), end: new Date(endMs).toISOString() };
  }

  function doneToday(deckId: string | null, nowMs: number, tz: string): { doneNew: number; doneReview: number } {
    const { start, end } = dayWindow(nowMs, tz);
    const scope = deckId === null ? '' : ` AND r.item_id IN ${SCOPE}`;
    const rows = allRows<{ st: string | null; n: number }>(
      db.prepare(
        `SELECT json_extract(r.state_before, '$.state') AS st, COUNT(*) AS n FROM card_reviews r
          WHERE r.kind = 'review' AND r.reviewed_at >= ? AND r.reviewed_at < ? AND NOT EXISTS (SELECT 1 FROM card_reviews u WHERE u.kind = 'undo' AND u.target_id = r.id)${scope} GROUP BY st`,
      ),
      start, end, ...(deckId === null ? [] : [deckId]),
    );
    let doneNew = 0;
    let doneReview = 0;
    for (const row of rows) { if (row.st === 'new') doneNew += row.n; else doneReview += row.n; }
    return { doneNew, doneReview };
  }

  const limits = (): { newPerDay: number; reviewsPerDay: number } => ({ newPerDay: SRS_NEW_PER_DAY_DEFAULT, reviewsPerDay: SRS_REVIEWS_PER_DAY_DEFAULT });

  function cardsOf(deckId: string | null): CardRow[] {
    const columns = CARD_COLUMNS.split(', ').map((c) => `s.${c}`).join(', ');
    const base = `FROM card_state s JOIN items i ON i.item_id = s.item_id WHERE i.trashed_at IS NULL AND i.conflict_of IS NULL`;
    return deckId === null
      ? allRows<CardRow>(db.prepare(`SELECT ${columns} ${base} ORDER BY s.due, s.item_id, s.ordinal`))
      : allRows<CardRow>(db.prepare(`SELECT ${columns} ${base} AND s.item_id IN ${SCOPE} ORDER BY s.due, s.item_id, s.ordinal`), deckId);
  }

  const toState = (row: CardRow) => ({
    due: row.due, stability: row.stability, difficulty: row.difficulty, elapsedDays: row.elapsed_days, scheduledDays: row.scheduled_days, learningStep: row.learning_step, reps: row.reps, lapses: row.lapses, state: row.state,
    ...(row.last_review === null ? {} : { lastReview: row.last_review }),
  });

  return {
    taskAgenda(options = {}) {
      const tz = tzOf(options.tz);
      const now = isoNow(ctx);
      const limit = Math.min(Math.max(Math.trunc(options.limit ?? AGENDA_LIMIT_DEFAULT) || AGENDA_LIMIT_DEFAULT, 1), 500);
      const ids = allRows<{ item_id: string; title: string }>(db.prepare("SELECT item_id, title FROM items WHERE type = 'task' AND trashed_at IS NULL AND conflict_of IS NULL"));
      const buckets: Record<AgendaBucket, AgendaTask[]> = { overdue: [], today: [], upcoming: [], 'no-date': [], done: [] };
      for (const { item_id, title } of ids) {
        const task = readLocalTask(db, item_id);
        buckets[bucketOf(task, now, tz)].push({ itemId: item_id, title, status: task.status, due: task.due, completedAt: task.completedAt, priority: task.priority, recurrence: task.recurrence });
      }
      const dueOrder = (a: AgendaTask, b: AgendaTask): number => (a.due ?? '￿') < (b.due ?? '￿') ? -1 : (a.due ?? '￿') > (b.due ?? '￿') ? 1 : a.itemId < b.itemId ? -1 : 1;
      for (const key of ['overdue', 'today', 'upcoming', 'no-date'] as const) buckets[key].sort(dueOrder);
      buckets.done.sort((a, b) => ((b.completedAt ?? '') < (a.completedAt ?? '') ? -1 : (b.completedAt ?? '') > (a.completedAt ?? '') ? 1 : a.itemId < b.itemId ? -1 : 1));
      const counts = {} as Record<AgendaBucket, number>;
      for (const key of AGENDA_BUCKETS) { counts[key] = buckets[key].length; buckets[key] = buckets[key].slice(0, limit); }
      return { buckets, counts, now, tz };
    },

    taskCompletions(taskId, limit = 100) {
      return allRows<CompletionRow>(
        db.prepare('SELECT id, task_id, completed_at, satisfied_due, local, withdrawn, prior_json FROM task_completions WHERE task_id = ? AND withdrawn = 0 ORDER BY completed_at DESC, id DESC LIMIT ?'),
        taskId, Math.min(Math.max(Math.trunc(limit) || 100, 1), 1000),
      ).map(toCompletionRecord);
    },

    listReminders(filter = {}) {
      const parts = ['withdrawn = 0'];
      const params: string[] = [];
      if (filter.itemId !== undefined) { parts.push('item_id = ?'); params.push(filter.itemId); }
      if (filter.state !== undefined) { parts.push('state = ?'); params.push(filter.state); }
      return allRows<ReminderRow>(db.prepare(`SELECT ${REMINDER_COLUMNS} FROM reminders WHERE ${parts.join(' AND ')} ORDER BY at, id LIMIT 1000`), ...params).map(toReminderRecord);
    },

    dueReminders() {
      const now = isoNow(ctx);
      const rows = allRows<ReminderRow>(
        db.prepare(`SELECT r.${REMINDER_COLUMNS.split(', ').join(', r.')} FROM reminders r JOIN items i ON i.item_id = r.item_id WHERE r.withdrawn = 0 AND r.state IN ('pending', 'snoozed') AND i.trashed_at IS NULL LIMIT 5000`),
      );
      const due = dueReminders(rows.map(toReminder), now, ctx.reminderSettings().quietHours);
      const byId = new Map(rows.map((r) => [r.id, r]));
      return { reminders: due.map((r) => toReminderRecord(byId.get(r.id) as ReminderRow)), now };
    },

    journalEntries(range) {
      if (!LOCAL_DATE.test(range.from) || !LOCAL_DATE.test(range.to)) throw new ReplicaError('invalid-date', 'The range must be calendar dates, YYYY-MM-DD.');
      const span = dayNumber(range.to) - dayNumber(range.from);
      if (span < 0) throw new ReplicaError('invalid', 'The range ends before it starts.');
      if (span + 1 > 400) throw new ReplicaError('invalid', 'The range is at most 400 days.');
      const rows = allRows<{ id: string; date: string }>(
        db.prepare(
          `SELECT i.item_id AS id, d.value_date AS date FROM items i JOIN item_properties d ON d.item_id = i.item_id AND d.property_id = 'builtin:journal:date'
            WHERE i.type = 'journal' AND i.trashed_at IS NULL AND i.conflict_of IS NULL AND d.value_date >= ? AND d.value_date <= ? ORDER BY d.value_date, i.item_id LIMIT 1000`,
        ),
        range.from, range.to,
      );
      return rows.map((row) => ({ id: row.id, date: row.date, period: readStoredProperty(db, row.id, 'builtin:journal:period')?.value === 'week' ? 'week' as const : 'day' as const }));
    },

    journalOnThisDay(input) {
      if (!LOCAL_DATE.test(input.today)) throw new ReplicaError('invalid-date', 'today must be a calendar date, YYYY-MM-DD.');
      const rows = allRows<{ id: string; date: string }>(
        db.prepare(
          `SELECT i.item_id AS id, d.value_date AS date FROM items i JOIN item_properties d ON d.item_id = i.item_id AND d.property_id = 'builtin:journal:date'
            WHERE i.type = 'journal' AND i.trashed_at IS NULL AND i.conflict_of IS NULL AND substr(d.value_date, 6) IN (?, ?) ORDER BY d.value_date DESC LIMIT 5000`,
        ),
        input.today.slice(5), input.today.slice(5) === '02-28' ? '02-29' : input.today.slice(5),
      ).filter((row) => readStoredProperty(db, row.id, 'builtin:journal:period')?.value !== 'week');
      const byDate = new Map<string, string>();
      for (const row of rows) if (!byDate.has(row.date)) byDate.set(row.date, row.id);
      return onThisDay(byDate.keys(), input.today, input.maxYears === undefined ? {} : { maxYears: input.maxYears }).map((entry) => ({ id: byDate.get(entry.date) as string, date: entry.date, yearsAgo: entry.yearsAgo }));
    },

    listDecks(options = {}) {
      const tz = tzOf(options.tz);
      const nowMs = ctx.now().getTime();
      const now = new Date(nowMs).toISOString();
      const settings = limits();
      const collections = allRows<{ id: string; name: string; parent_id: string | null }>(db.prepare('SELECT collection_id AS id, name, parent_id FROM collections WHERE trashed_at IS NULL AND is_deck = 1 ORDER BY name COLLATE NOCASE, collection_id'));
      const out: DeckRow[] = [];
      for (const c of collections) {
        const counts = getRow<{ total: number; fresh: number; learning: number; due: number }>(
          db.prepare(
            `SELECT COUNT(*) AS total, COALESCE(SUM(s.state = 'new'), 0) AS fresh, COALESCE(SUM(s.state IN ('learning', 'relearning') AND s.due <= ?), 0) AS learning, COALESCE(SUM(s.state = 'review' AND s.due <= ?), 0) AS due
               FROM card_state s JOIN items i ON i.item_id = s.item_id WHERE i.trashed_at IS NULL AND s.item_id IN ${SCOPE}`,
          ),
          now, now, c.id,
        ) as { total: number; fresh: number; learning: number; due: number };
        if (counts.total === 0) continue;
        const done = doneToday(c.id, nowMs, tz);
        const queue = counts.learning + Math.min(counts.due, Math.max(0, settings.reviewsPerDay - done.doneReview)) + Math.min(counts.fresh, Math.max(0, settings.newPerDay - done.doneNew));
        out.push({ id: c.id, name: c.name, parentId: c.parent_id, total: counts.total, new: counts.fresh, learning: counts.learning, due: counts.due, queue });
      }
      return out;
    },

    cardQueue(options = {}) {
      const tz = tzOf(options.tz);
      const nowMs = ctx.now().getTime();
      const now = new Date(nowMs).toISOString();
      const deckId = options.deckId ?? null;
      if (deckId !== null && getRow(db.prepare('SELECT 1 AS x FROM collections WHERE collection_id = ? AND trashed_at IS NULL'), deckId) === undefined) throw new ReplicaError('not-found', 'That deck does not exist.');
      const settings = limits();
      const limit = Math.min(Math.max(Math.trunc(options.limit ?? 50) || 50, 1), 500);
      const done = doneToday(deckId, nowMs, tz);
      const scheduler = cardScheduler();
      const rows = cardsOf(deckId);
      const picked = selectDueCards<QueueCard & { row: CardRow }>({
        cards: rows.map((row) => ({ cardId: `${row.item_id}:${row.ordinal}`, state: toState(row), row })),
        now, newLimit: settings.newPerDay, reviewLimit: settings.reviewsPerDay, reviewedToday: { new: done.doneNew, review: done.doneReview },
      });
      const titles = new Map<string, string>();
      const titleOf = (itemId: string): string => {
        let title = titles.get(itemId);
        if (title === undefined) { title = getRow<{ title: string }>(db.prepare('SELECT title FROM items WHERE item_id = ?'), itemId)?.title ?? ''; titles.set(itemId, title); }
        return title;
      };
      const passagesOf = (itemId: string) => allRows<{ kind: string; text: string }>(db.prepare("SELECT kind, text FROM passages WHERE item_id = ? AND origin = 'doc' ORDER BY id"), itemId);
      const queue = picked.queue.slice(0, limit).map((entry): QueueEntry => {
        const sides = cardSidesFromPassages(passagesOf(entry.row.item_id), entry.row.ordinal, entry.row.kind, titleOf(entry.row.item_id));
        return {
          itemId: entry.row.item_id, ordinal: entry.row.ordinal, title: titleOf(entry.row.item_id), kind: entry.row.kind, state: entry.row.state, due: entry.row.due, front: sides.front, back: sides.back,
          intervals: scheduler.previewIntervals(entry.state, now).map((p) => ({ rating: p.rating as 1 | 2 | 3 | 4, due: p.due, label: p.label })),
        };
      });
      const totalNew = rows.filter((r) => r.state === 'new').length;
      return {
        deckId, now, queue, counts: { learning: picked.counts.learning, review: picked.counts.review, new: picked.counts.new, reviewDeferred: picked.counts.reviewDeferred, newDeferred: Math.max(0, totalNew - picked.counts.new) },
        limits: { ...settings, doneNew: done.doneNew, doneReview: done.doneReview },
      };
    },
  };
}
