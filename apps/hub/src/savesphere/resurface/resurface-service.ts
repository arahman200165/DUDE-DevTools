import { RESURFACE_RULES, applyResurfaceAction, collectDueCounts, computeResurfacing, isPermutationOf, localDateOf, parseResurface, rerankCandidates } from '@dude-devtools/savesphere';
import type { CollectTask, DueCounts, NotifyChannel, NotifyPreferences, Reminder, ResurfaceAction, ResurfaceCandidate, ResurfaceCardState, ResurfaceItem, ResurfaceJournalEntry, ResurfaceLink, ResurfaceResult, ResurfaceTask } from '@dude-devtools/savesphere';
import type { SaveSphereResurfaceActionResponse, SaveSphereResurfaceResponse, SaveSphereResurfaceSettings } from '@dude-devtools/contracts/hub';
import type { Db } from '@dude-devtools/sqlite-store';
import { SaveSphereError, auditEvent, commit, iso } from '../context.js';
import type { SaveSphereActor, SaveSphereContext } from '../context.js';
import type { ItemsService } from '../items-service.js';
import type { HubAi } from '../ai/index.js';
import type { NearDuplicateStore } from '../ai/organize/near-duplicates.js';
import { JOURNAL_DATE_PROPERTY, JOURNAL_PERIOD_PROPERTY } from '../structure/journal-service.js';
import { TASK_DUE_PROPERTY, TASK_STATUS_PROPERTY } from '../structure/tasks-service.js';
import { readReminderSettings } from '../structure/reminder-settings.js';
import { createSimilarityReader } from './resurface-rank.js';
import { parseResurfaceText } from './resurface-attr.js';
import { readResurfaceSettings, resurfaceSettingsView, writeResurfaceSettings } from './resurface-settings.js';

/**
 * Resurfacing on the Hub (32-SS5, Milestone 1038, PD-259, PD-264): reads the Hub's own data into the portable engine (`computeResurfacing`), applies the optional re-rank and answers the list with titles. The reads are
 * bounded (50,000 items, 5,000 reminders, 5,000 cards, 5,000 journal days) and never touch the vault: an item must have an `items` row that is not in `vault_items` (a vault item has none), is live, not archived and not a
 * conflict copy. The engine re-checks kind and flags on top of this. The re-rank (`ai.resurface-rank`) runs only when the owner enabled the task and the AI is not paused; it reads vectors already stored (see
 * `resurface-rank.ts`), reorders inside each rule group, and its result is discarded unless it is a permutation of the rule list, so a model can never add or remove an item (and none is called).
 */
export interface ResurfaceService {
  list(mode: 'home' | 'review'): SaveSphereResurfaceResponse;
  settings(): SaveSphereResurfaceSettings;
  updateSettings(patch: unknown, actor: SaveSphereActor): SaveSphereResurfaceSettings;
  act(itemId: string, input: { action: ResurfaceAction; until?: string | undefined }, actor: SaveSphereActor): SaveSphereResurfaceActionResponse;
  undo(itemId: string, actor: SaveSphereActor): SaveSphereResurfaceActionResponse;
  /**
   * What is due, as COUNTS only (32-SS5, Milestone 1041, the email digest): reminders, tasks due or overdue, cards due and items to review, read from the Hub's own data through the same vault, trash and archive
   * exclusions as the list (a vault item has no `items` row here) and filtered by the preferences of `channel` (`collectDueCounts`). No title, id or text leaves it.
   */
  dueCounts(input: { prefs: NotifyPreferences; channel: NotifyChannel; tz: string }): DueCounts;
}

export interface ResurfaceServiceDeps {
  ctx: SaveSphereContext;
  items: Pick<ItemsService, 'setResurface'>;
  /** The AI settings the re-rank checks (task on, not paused). Absent means no re-rank. */
  ai?: Pick<HubAi, 'settings'> | undefined;
  vectors?: NearDuplicateStore | undefined;
}

const READ_ITEMS = 50_000;
const READ_SMALL = 5_000;
const RECENT_ACTIVITY = 20;
const CHUNK = 400;

interface ItemRow { id: string; type: string; title: string; archived: number; trashed_at: string | null; created_at: string; updated_at: string; resurface: string; last_opened_at: string | null }

export function createResurfaceService(deps: ResurfaceServiceDeps): ResurfaceService {
  const { ctx } = deps;
  const db: Db = ctx.db;

  function gather(now: string, tz: string): Omit<Parameters<typeof computeResurfacing>[0], 'settings' | 'ignoreCaps' | 'quietHours'> & { rows: ItemRow[] } {
    const rows = db.prepare(
      `SELECT i.id, i.type, i.title, i.archived, i.trashed_at, i.created_at, i.updated_at, i.resurface, i.last_opened_at FROM items i
        WHERE i.trashed_at IS NULL AND i.archived = 0 AND i.conflict_of IS NULL AND NOT EXISTS (SELECT 1 FROM vault_items v WHERE v.id = i.id) ORDER BY i.id LIMIT ?`,
    ).all(READ_ITEMS) as unknown as ItemRow[];
    const items: ResurfaceItem[] = rows.map((row) => ({
      id: row.id, type: row.type, title: row.title, archived: row.archived === 1, trashedAt: row.trashed_at, createdAt: row.created_at, updatedAt: row.updated_at,
      ...(row.resurface === '{}' ? {} : { resurface: parseResurfaceText(row.resurface) }),
    }));
    const reminders = (db.prepare("SELECT id, item_id, kind, at, state, snoozed_until, updated_at FROM reminders WHERE state IN ('pending', 'snoozed') ORDER BY at, id LIMIT ?").all(READ_SMALL) as unknown as Array<{ id: string; item_id: string; kind: string; at: string; state: string; snoozed_until: string | null; updated_at: string }>)
      .map((row): Reminder => ({ id: row.id, itemId: row.item_id, kind: row.kind as Reminder['kind'], at: row.at, state: row.state as Reminder['state'], ...(row.snoozed_until === null ? {} : { snoozedUntil: row.snoozed_until }), updatedAt: row.updated_at }));
    const cardState = (db.prepare("SELECT item_id, state, due FROM card_state WHERE state <> 'new' AND due <= ? ORDER BY due, item_id LIMIT ?").all(now, READ_SMALL) as unknown as Array<{ item_id: string; state: string; due: string }>)
      .map((row): ResurfaceCardState => ({ itemId: row.item_id, state: row.state as ResurfaceCardState['state'], due: row.due }));
    const today = localDateOf(now, tz);
    const monthDays = [today.slice(5)];
    if (monthDays[0] === '02-28') monthDays.push('02-29');
    const journalEntries = (db.prepare(
      `SELECT i.id AS id, d.value_date AS date, json_extract(p.value_json, '$') AS period FROM items i
         JOIN item_properties d ON d.item_id = i.id AND d.property_id = ?
         LEFT JOIN item_properties p ON p.item_id = i.id AND p.property_id = ?
        WHERE i.type = 'journal' AND i.trashed_at IS NULL AND i.conflict_of IS NULL AND (d.value_date = ? OR substr(d.value_date, 6) IN (${monthDays.map(() => '?').join(', ')}))
        ORDER BY d.value_date DESC, i.id LIMIT ?`,
    ).all(JOURNAL_DATE_PROPERTY, JOURNAL_PERIOD_PROPERTY, today, ...monthDays, READ_SMALL) as unknown as Array<{ id: string; date: string; period: string | null }>)
      .map((row): ResurfaceJournalEntry => ({ itemId: row.id, period: row.period === 'week' ? 'week' : 'day', localDate: row.date }));
    const tasks = (db.prepare(
      `SELECT i.id AS id, json_extract(p.value_json, '$') AS status FROM items i LEFT JOIN item_properties p ON p.item_id = i.id AND p.property_id = ?
        WHERE i.type = 'task' AND i.trashed_at IS NULL AND i.archived = 0 ORDER BY i.id LIMIT ?`,
    ).all(TASK_STATUS_PROPERTY, READ_ITEMS) as unknown as Array<{ id: string; status: string | null }>).map((row): ResurfaceTask => ({ itemId: row.id, status: row.status ?? 'todo' }));
    // Only the links the linked rule can use: out of today's journal entry or an open task.
    const sources = [...new Set([...journalEntries.filter((e) => e.period === 'day' && e.localDate === today).map((e) => e.itemId), ...tasks.filter((t) => t.status === 'todo' || t.status === 'doing').map((t) => t.itemId)])];
    const links: ResurfaceLink[] = [];
    for (let at = 0; at < sources.length; at += CHUNK) {
      const chunk = sources.slice(at, at + CHUNK);
      const found = db.prepare(`SELECT from_item_id, to_item_id FROM links WHERE to_item_id IS NOT NULL AND from_item_id IN (${chunk.map(() => '?').join(', ')}) ORDER BY from_item_id, to_item_id LIMIT ?`).all(...chunk, READ_SMALL) as unknown as Array<{ from_item_id: string; to_item_id: string }>;
      for (const row of found) links.push({ fromId: row.from_item_id, toId: row.to_item_id });
    }
    const activity = rows.flatMap((row) => (row.last_opened_at === null ? [] : [{ itemId: row.id, at: row.last_opened_at }]));
    return { now, tz, items, links, reminders, cardState, tasks, journalEntries, activity, rows };
  }

  function rerank(result: ResurfaceResult, rows: readonly ItemRow[]): { candidates: ResurfaceCandidate[]; status: SaveSphereResurfaceResponse['rerank'] } {
    const ai = deps.ai?.settings.get();
    if (ai === undefined || ai.paused || ai.tasks['resurface-rank'].enabled !== true) return { candidates: result.candidates, status: 'off' };
    if (result.candidates.length < 2) return { candidates: result.candidates, status: 'unavailable' };
    const recent = [...rows].sort((a, b) => (a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : a.id < b.id ? -1 : 1)).slice(0, RECENT_ACTIVITY).map((row) => row.id);
    const reader = createSimilarityReader(deps.vectors, recent);
    if (reader.similarity === null) return { candidates: result.candidates, status: 'unavailable' };
    const ranked = rerankCandidates(result.candidates, reader.similarity);
    // A re-rank can only reorder: anything else is discarded and the rules' order stands.
    if (!isPermutationOf(result.candidates, ranked)) return { candidates: result.candidates, status: 'unavailable' };
    return { candidates: ranked, status: 'applied' };
  }

  const view = (itemId: string, changed: boolean): SaveSphereResurfaceActionResponse => {
    const row = db.prepare('SELECT resurface FROM items WHERE id = ?').get(itemId) as { resurface: string } | undefined;
    return { itemId, changed, resurface: parseResurfaceText(row?.resurface ?? '{}') };
  };

  const requireItem = (itemId: string): { resurface: string } => {
    const row = db.prepare('SELECT i.resurface AS resurface FROM items i WHERE i.id = ? AND NOT EXISTS (SELECT 1 FROM vault_items v WHERE v.id = i.id)').get(itemId) as { resurface: string } | undefined;
    if (row === undefined) throw new SaveSphereError('not-found', 'That item does not exist.');
    return row;
  };

  return {
    list(mode) {
      const nowMs = ctx.now();
      const now = iso(nowMs);
      const reminderSettings = readReminderSettings(db);
      const tz = reminderSettings.ownerTimeZone;
      const gathered = gather(now, tz);
      const { rows, ...rest } = gathered;
      const result = computeResurfacing({ ...rest, settings: readResurfaceSettings(db), ignoreCaps: mode === 'review', ...(reminderSettings.quietHours === null ? {} : { quietHours: reminderSettings.quietHours }) });
      const ranked = rerank(result, rows);
      const byId = new Map(rows.map((row) => [row.id, row]));
      return {
        mode,
        candidates: ranked.candidates.map((c) => ({ itemId: c.itemId, title: (byId.get(c.itemId)?.title ?? '').slice(0, 300), type: byId.get(c.itemId)?.type ?? 'note', rule: c.rule, reason: c.reason, rank: c.rank })),
        emptyReasons: result.emptyReasons,
        counts: Object.fromEntries(RESURFACE_RULES.map((rule) => [rule, result.counts[rule]])) as SaveSphereResurfaceResponse['counts'],
        rerank: ranked.status,
        timeZone: tz,
        generatedAt: now,
      };
    },

    dueCounts({ prefs, channel, tz }) {
      const now = iso(ctx.now());
      const reminderSettings = readReminderSettings(db);
      const { rows: _rows, ...rest } = gather(now, tz);
      void _rows;
      const result = computeResurfacing({ ...rest, settings: readResurfaceSettings(db), ignoreCaps: false, ...(reminderSettings.quietHours === null ? {} : { quietHours: reminderSettings.quietHours }) });
      const due = (db.prepare(
        `SELECT i.id AS id, json_extract(s.value_json, '$') AS status, d.value_date AS due FROM items i
           LEFT JOIN item_properties s ON s.item_id = i.id AND s.property_id = ?
           LEFT JOIN item_properties d ON d.item_id = i.id AND d.property_id = ?
          WHERE i.type = 'task' AND i.trashed_at IS NULL AND i.archived = 0 AND i.conflict_of IS NULL AND d.value_date IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM vault_items v WHERE v.id = i.id) ORDER BY i.id LIMIT ?`,
      ).all(TASK_STATUS_PROPERTY, TASK_DUE_PROPERTY, READ_ITEMS) as unknown as Array<{ id: string; status: string | null; due: string | null }>)
        .map((row): CollectTask => ({ itemId: row.id, status: row.status ?? 'todo', due: row.due }));
      return collectDueCounts({
        now, tz, prefs, channel,
        items: rest.items.map((item) => ({ id: item.id, type: item.type, archived: item.archived, trashedAt: item.trashedAt, resurface: item.resurface ?? null })),
        reminders: rest.reminders, tasks: due, cardState: rest.cardState, resurfaceCandidates: result.candidates,
        ...(reminderSettings.quietHours === null ? {} : { reminderQuietHours: reminderSettings.quietHours }),
      });
    },

    settings: () => resurfaceSettingsView(readResurfaceSettings(db)),
    updateSettings: (patch, actor) => resurfaceSettingsView(writeResurfaceSettings(ctx, patch, actor)),

    act(itemId, input, actor) {
      const row = requireItem(itemId);
      const nowMs = ctx.now();
      const next = applyResurfaceAction(parseResurfaceText(row.resurface), input, iso(nowMs));
      if (!next.ok) throw new SaveSphereError('invalid', 'A snooze needs a date in the future, at most a year away.');
      return commit(ctx, () => {
        const result = deps.items.setResurface(itemId, parseResurface(next.attr), actor);
        if (result.changed) auditEvent(ctx, { event: 'savesphere.resurface-updated', actor, at: nowMs, dedupeKey: `resurface.updated:${itemId}:${result.item.revision}`, detail: { itemId, action: input.action } });
        return view(itemId, result.changed);
      });
    },

    undo(itemId, actor) {
      requireItem(itemId);
      return commit(ctx, () => {
        const result = deps.items.setResurface(itemId, null, actor);
        if (result.changed) auditEvent(ctx, { event: 'savesphere.resurface-updated', actor, at: ctx.now(), dedupeKey: `resurface.updated:${itemId}:${result.item.revision}`, detail: { itemId, action: 'undo' } });
        return view(itemId, result.changed);
      });
    },
  };
}
