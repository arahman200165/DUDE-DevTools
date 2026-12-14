import { describe, expect, it } from 'vitest';
import type { TSchema } from 'typebox';
import { Value } from 'typebox/value';
import { HUB_AUDIT_EVENTS } from './audit.js';
import {
  HUB_SAVESPHERE_TASKS_PATH, HUB_SAVESPHERE_TASKS_SUMMARY_PATH, SAVESPHERE_TASKS_SOFT_LIMIT, SAVESPHERE_TASK_COMPLETIONS_PAGE_MAX, SAVESPHERE_TASK_COMPLETION_LOG_LIMIT, SaveSphereTaskCompleteRequest,
  SaveSphereTaskCompleteResponse, SaveSphereTaskCompleteUndoRequest, SaveSphereTaskCompleteUndoResponse, SaveSphereTaskCompletion, SaveSphereTaskCompletionsQuery, SaveSphereTaskCompletionsResponse,
  SaveSphereTasksSummary, saveSphereTaskCompletePath, saveSphereTaskCompleteUndoPath, saveSphereTaskCompletionsPath,
} from './savesphere-tasks-routes.schema.js';

const T = '2026-12-14T00:00:00.000Z';
const ID = '0192f0f4-7b7a-7a3e-8e1a-4c1f9a6f2b11';
const completion = { id: 'c1', taskId: ID, completedAt: T, satisfiedDue: null };
const task = { itemId: ID, status: 'done', due: null, completedAt: T, itemRevision: 2 };
const ok = (schema: TSchema, value: unknown): boolean => Value.Check(schema, value);

describe('SaveSphere task routes contract (Milestone 1015)', () => {
  it('builds the paths and holds the PD-247 limits and the closed audit events', () => {
    expect(HUB_SAVESPHERE_TASKS_PATH).toBe('/api/v1/savesphere/tasks');
    expect(HUB_SAVESPHERE_TASKS_SUMMARY_PATH).toBe('/api/v1/savesphere/tasks/summary');
    expect(saveSphereTaskCompletePath('a b')).toBe('/api/v1/savesphere/tasks/a%20b/complete');
    expect(saveSphereTaskCompleteUndoPath('t1')).toBe('/api/v1/savesphere/tasks/t1/complete/undo');
    expect(saveSphereTaskCompletionsPath('t1')).toBe('/api/v1/savesphere/tasks/t1/completions');
    expect([SAVESPHERE_TASKS_SOFT_LIMIT, SAVESPHERE_TASK_COMPLETION_LOG_LIMIT]).toEqual([20_000, 1000]);
    expect(HUB_AUDIT_EVENTS).toEqual(expect.arrayContaining(['savesphere.task-completed', 'savesphere.task-completion-undone']));
  });

  it('validates a completion row and refuses extra fields and an id outside the reference alphabet', () => {
    expect(ok(SaveSphereTaskCompletion, completion)).toBe(true);
    expect(ok(SaveSphereTaskCompletion, { ...completion, satisfiedDue: '2026-12-14' })).toBe(true);
    expect(ok(SaveSphereTaskCompletion, { ...completion, extra: 1 })).toBe(false);
    expect(ok(SaveSphereTaskCompletion, { ...completion, id: 'a@b' })).toBe(false);
    expect(ok(SaveSphereTaskCompletion, { ...completion, id: 'x'.repeat(129) })).toBe(false);
    expect(ok(SaveSphereTaskCompletion, { ...completion, completedAt: undefined })).toBe(false);
  });

  it('validates the requests', () => {
    expect(ok(SaveSphereTaskCompleteRequest, {})).toBe(true);
    expect(ok(SaveSphereTaskCompleteRequest, { id: 'c-1' })).toBe(true);
    expect(ok(SaveSphereTaskCompleteRequest, { id: 'bad id' })).toBe(false);
    expect(ok(SaveSphereTaskCompleteRequest, { now: T })).toBe(false); // a client never names the time
    expect(ok(SaveSphereTaskCompleteUndoRequest, { revisionId: 'r1' })).toBe(true);
    expect(ok(SaveSphereTaskCompleteUndoRequest, { completionId: 'c1' })).toBe(true);
    expect(ok(SaveSphereTaskCompleteUndoRequest, { revisionId: '' })).toBe(false);
    expect(ok(SaveSphereTaskCompletionsQuery, { limit: '50', cursor: 'abc' })).toBe(true);
    expect(ok(SaveSphereTaskCompletionsQuery, { limit: 'many' })).toBe(false);
    expect(ok(SaveSphereTaskCompletionsQuery, { limit: '5000' })).toBe(false);
  });

  it('validates the responses', () => {
    expect(ok(SaveSphereTaskCompleteResponse, { task, completion, advanced: false, revisionId: 'r1', replayed: false })).toBe(true);
    expect(ok(SaveSphereTaskCompleteResponse, { task, completion, advanced: false, revisionId: null, replayed: true })).toBe(true);
    expect(ok(SaveSphereTaskCompleteResponse, { task: { ...task, status: 'finished' }, completion, advanced: false, revisionId: null, replayed: true })).toBe(false);
    expect(ok(SaveSphereTaskCompleteUndoResponse, { task: { ...task, status: 'todo', completedAt: null }, removedCompletionId: 'c1' })).toBe(true);
    expect(ok(SaveSphereTaskCompletionsResponse, { completions: [completion], nextCursor: null })).toBe(true);
    expect(ok(SaveSphereTaskCompletionsResponse, { completions: Array.from({ length: SAVESPHERE_TASK_COMPLETIONS_PAGE_MAX + 1 }, () => completion), nextCursor: null })).toBe(false);
    expect(ok(SaveSphereTasksSummary, { total: 3, softLimit: 20000, overSoftLimit: false })).toBe(true);
    expect(ok(SaveSphereTasksSummary, { total: -1, softLimit: 20000, overSoftLimit: false })).toBe(false);
  });
});
