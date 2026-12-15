import { computeTaskReminders } from '@dude-devtools/savesphere';
import type { Reminder } from '@dude-devtools/savesphere';
import { allRows } from '@dude-devtools/sqlite-store';
import type { ReplicaContext } from './replica-context.js';
import { isoNow, itemRow } from './replica-context.js';
import { REMINDER_COLUMNS, readLocalTask, toReminder, writeReminder } from './replica-structure-store.js';
import type { ReminderRow } from './replica-structure-store.js';

/**
 * The Agent's reminder derivation (32-SS5, Milestone 1021, PD-248): the due and before reminders of a task, computed here with the portable `computeTaskReminders` from the task's stored (optimistic) `due` and `status`, so
 * this device can list and fire them offline. The ids are deterministic (`rem:<item>:<kind>:<offset>`), so a row the Hub derived for the same task is the SAME row and the feed merges it last-writer-wins; the Agent never pushes a
 * derived row (the Hub derives its own when it applies the task's change), and a custom reminder is never touched. The settings are the context's (`reminderSettings`): the Hub does not sync them, so the default is one `due`
 * reminder in UTC until the host injects the owner's.
 */
export function refreshTaskReminders(ctx: ReplicaContext, taskId: string): boolean {
  const { db } = ctx;
  const item = itemRow(db, taskId);
  const task = readLocalTask(db, taskId);
  const live = item !== undefined && item.type === 'task' && item.trashed_at === null;
  const rows = allRows<ReminderRow>(db.prepare(`SELECT ${REMINDER_COLUMNS} FROM reminders WHERE item_id = ? AND withdrawn = 0`), taskId);
  const existing: Reminder[] = rows.map(toReminder);
  const plan = computeTaskReminders({ id: taskId, status: task.status, due: task.due }, ctx.reminderSettings(), existing, isoNow(ctx));
  // A task that is gone, trashed or not a task has no derived reminders.
  const keep = live ? plan.reminders : [];
  const removeIds = live ? plan.removeIds : existing.filter((r) => r.kind !== 'custom').map((r) => r.id);
  let changed = false;
  for (const r of keep) {
    const have = existing.find((e) => e.id === r.id);
    if (have !== undefined && have.at === r.at && have.state === r.state && have.updatedAt === r.updatedAt && (have.snoozedUntil ?? null) === (r.snoozedUntil ?? null)) continue;
    writeReminder(db, r, { local: 0, withdrawn: 0, prior: null });
    changed = true;
  }
  for (const id of removeIds) { db.prepare('DELETE FROM reminders WHERE id = ?').run(id); changed = true; }
  return changed;
}
