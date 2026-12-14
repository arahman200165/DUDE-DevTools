import { describe, expect, it } from 'vitest';
import type { TSchema } from 'typebox';
import { Value } from 'typebox/value';
import { HUB_AUDIT_EVENTS } from './audit.js';
import {
  HUB_SAVESPHERE_REMINDERS_PATH, HUB_SAVESPHERE_REMINDERS_RESCHEDULE_PATH, HUB_SAVESPHERE_REMINDERS_SETTINGS_PATH, SAVESPHERE_REMINDERS_PER_ITEM_LIMIT, SaveSphereReminder, SaveSphereReminderCreateRequest,
  SaveSphereReminderSettings, SaveSphereReminderSettingsUpdate, SaveSphereReminderUpdateRequest, SaveSphereRemindersQuery, SaveSphereRemindersRescheduleRequest, SaveSphereRemindersRescheduleResponse,
  SaveSphereRemindersResponse, saveSphereReminderPath,
} from './savesphere-reminders-routes.schema.js';
import { SaveSphereTaskCompleteRequest, SaveSphereTaskSkipRequest, SaveSphereTaskSkipResponse, saveSphereTaskSkipPath, saveSphereTaskSkipUndoPath } from './savesphere-tasks-routes.schema.js';

const T = '2026-12-14T00:00:00.000Z';
const ID = '0192f0f4-7b7a-7a3e-8e1a-4c1f9a6f2b11';
const reminder = { id: `rem:${ID}:due:0`, itemId: ID, kind: 'due', at: T, state: 'pending', snoozedUntil: null, updatedAt: T };
const ok = (schema: TSchema, value: unknown): boolean => Value.Check(schema, value);

describe('SaveSphere reminder routes contract (Milestone 1016)', () => {
  it('builds the paths, holds the limit and the closed audit events', () => {
    expect(HUB_SAVESPHERE_REMINDERS_PATH).toBe('/api/v1/savesphere/reminders');
    expect(HUB_SAVESPHERE_REMINDERS_RESCHEDULE_PATH).toBe('/api/v1/savesphere/reminders/reschedule');
    expect(HUB_SAVESPHERE_REMINDERS_SETTINGS_PATH).toBe('/api/v1/savesphere/reminders/settings');
    expect(saveSphereReminderPath('rem:a b')).toBe('/api/v1/savesphere/reminders/rem%3Aa%20b');
    expect(saveSphereTaskSkipPath('t1')).toBe('/api/v1/savesphere/tasks/t1/skip');
    expect(saveSphereTaskSkipUndoPath('t1')).toBe('/api/v1/savesphere/tasks/t1/skip/undo');
    expect(SAVESPHERE_REMINDERS_PER_ITEM_LIMIT).toBe(10);
    expect(HUB_AUDIT_EVENTS).toEqual(expect.arrayContaining(['savesphere.task-skipped', 'savesphere.task-skip-undone', 'savesphere.reminder-created', 'savesphere.reminder-updated', 'savesphere.reminder-deleted']));
  });

  it('validates a reminder row and the requests', () => {
    expect(ok(SaveSphereReminder, reminder)).toBe(true);
    expect(ok(SaveSphereReminder, { ...reminder, kind: 'weekly' })).toBe(false);
    expect(ok(SaveSphereReminder, { ...reminder, extra: 1 })).toBe(false);
    expect(ok(SaveSphereReminderCreateRequest, { itemId: ID, at: T })).toBe(true);
    expect(ok(SaveSphereReminderCreateRequest, { itemId: ID, at: T, kind: 'due' })).toBe(false);
    expect(ok(SaveSphereReminderUpdateRequest, { state: 'snoozed', snoozedUntil: T })).toBe(true);
    expect(ok(SaveSphereReminderUpdateRequest, {})).toBe(false);
    expect(ok(SaveSphereReminderUpdateRequest, { state: 'ringing' })).toBe(false);
    expect(ok(SaveSphereRemindersQuery, { itemId: ID, state: 'pending', limit: '20' })).toBe(true);
    expect(ok(SaveSphereRemindersQuery, { limit: '5000' })).toBe(false);
    expect(ok(SaveSphereRemindersRescheduleRequest, { kind: 'zone-changed', newTz: 'Europe/Paris' })).toBe(true);
    expect(ok(SaveSphereRemindersRescheduleRequest, { kind: 'due-changed' })).toBe(false);
    expect(ok(SaveSphereRemindersRescheduleResponse, { tasks: 2, upserted: 1, removed: 0 })).toBe(true);
    expect(ok(SaveSphereRemindersResponse, { reminders: [reminder], nextCursor: null })).toBe(true);
  });

  it('validates the settings and the task tz and skip shapes', () => {
    const settings = { defaultOffsetsMinutes: [0, 60], quietHours: { start: '22:00', end: '07:00', tz: 'Europe/Paris' }, ownerTimeZone: 'Europe/Paris' };
    expect(ok(SaveSphereReminderSettings, settings)).toBe(true);
    expect(ok(SaveSphereReminderSettings, { ...settings, quietHours: null })).toBe(true);
    expect(ok(SaveSphereReminderSettings, { ...settings, defaultOffsetsMinutes: Array.from({ length: 11 }, (_, i) => i) })).toBe(false);
    expect(ok(SaveSphereReminderSettingsUpdate, { quietHours: null })).toBe(true);
    expect(ok(SaveSphereReminderSettingsUpdate, {})).toBe(false);
    expect(ok(SaveSphereTaskCompleteRequest, { tz: 'America/New_York' })).toBe(true);
    expect(ok(SaveSphereTaskCompleteRequest, { tz: 'not a zone' })).toBe(false);
    expect(ok(SaveSphereTaskSkipRequest, {})).toBe(true);
    expect(ok(SaveSphereTaskSkipResponse, { task: { itemId: ID, status: 'todo', due: '2026-12-21', completedAt: null, itemRevision: 3 }, revisionId: 'r1', skippedDue: '2026-12-14' })).toBe(true);
  });
});
