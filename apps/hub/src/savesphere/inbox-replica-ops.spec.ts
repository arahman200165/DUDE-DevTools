import { afterEach, describe, expect, it } from 'vitest';
import { Value } from 'typebox/value';
import { SaveSphereMetadataOpEnvelope } from '@dude-devtools/contracts/hub';
import { planConvertToTask, planFile, planInboxTriage, planSnooze, planTag } from '@dude-devtools/savesphere';
import type { InboxPlanItem, InboxStep } from '@dude-devtools/savesphere';
import { nextKey, openCaptureFixture } from './capture/capture-fixture.js';
import type { CaptureFixture } from './capture/capture-fixture.js';
import { OWNER_PRINCIPAL } from './attachments-fixture.js';
import { createMetadataOpApplier } from './metadata-ops.js';
import type { MetadataOp } from './metadata-ops.js';
import { DEVICE_A } from './notes-fixture.js';

/**
 * The portable inbox planners of Milestone 1022 (`inbox-replica-ops.ts`) speak ONLY existing replica operations: every step is a valid `SaveSphereMetadataOp` and the Hub applier carries it out with the rules of its inbox
 * service (the replica path of PD-183). No new operation exists for the inbox, and an item's base kind never changes (PD-158), so "convert to task" is item.create + link.create + the leave.
 */

const open: CaptureFixture[] = [];
const start = (): CaptureFixture => { const fx = openCaptureFixture(); open.push(fx); return fx; };
afterEach(() => { while (open.length > 0) open.pop()!.close(); });

const caller = { actor: DEVICE_A, principal: OWNER_PRINCIPAL };
const view = (fx: CaptureFixture, id: string): InboxPlanItem => {
  const item = fx.items.get(id)!;
  return { id, type: item.type, title: item.title, archived: item.archived, tags: item.tags, collectionIds: item.collectionIds, trashedAt: item.trashedAt, deletedEdit: item.deletedEdit, inboxAt: item.inboxAt ?? null, inboxReason: item.inboxReason ?? null, snoozedUntil: item.snoozedUntil ?? null };
};
/** What a replica stamps on a step to make it a wire operation: the confirmed revision and the base. */
function wire(fx: CaptureFixture, step: InboxStep): MetadataOp {
  if (step.type !== 'item.update') return step as MetadataOp;
  return { type: 'item.update', id: step.id, basedOnRevision: fx.items.get(step.id)!.revision, patch: step.patch };
}

describe('inbox planners against the Hub applier', () => {
  it('every step of every planner is a valid replica operation and applies through the applier', () => {
    const fx = start();
    fx.advance();
    const id = fx.capture.capture({ idempotencyKey: nextKey(), channel: 'quick', text: 'triage me' }, caller).result.itemId;
    const collection = fx.collections.create({ name: 'Work' }, DEVICE_A);
    const applier = createMetadataOpApplier(fx.ctx, { items: fx.items, collections: fx.collections, tags: fx.tags, links: fx.links });
    const now = new Date(fx.now()).toISOString();
    const until = new Date(fx.now() + 3_600_000).toISOString();
    let n = 0;
    const run = (steps: readonly InboxStep[]): void => {
      for (const step of steps) {
        const op = wire(fx, step);
        fx.advance();
        const envelope = { opId: `op-${++n}`, at: new Date(fx.now()).toISOString(), op };
        expect(Value.Check(SaveSphereMetadataOpEnvelope, envelope), JSON.stringify(op)).toBe(true);
        applier.apply('device-a', envelope);
      }
    };
    const plan = (p: ReturnType<typeof planFile>): InboxStep[] => { expect(p.ok).toBe(true); return (p as Extract<typeof p, { ok: true }>).steps; };

    run(plan(planSnooze(view(fx, id), until, now)));
    expect(fx.items.get(id)).toMatchObject({ snoozedUntil: until });
    run(plan(planTag(view(fx, id), ['Inbox Zero'])));
    expect(fx.items.get(id)).toMatchObject({ inboxAt: null, tags: ['inbox zero'] });

    fx.advance();
    const second = fx.capture.capture({ idempotencyKey: nextKey(), channel: 'quick', text: 'file me' }, caller).result.itemId;
    run(plan(planFile(view(fx, second), { id: collection.id, trashed: false })));
    expect(fx.items.get(second)).toMatchObject({ inboxAt: null, collectionIds: [collection.id] });
  });

  it('converts to a task with the three existing operations: a new task, a source link, the leave, and the note keeps its type', () => {
    const fx = start();
    fx.advance();
    const id = fx.capture.capture({ idempotencyKey: nextKey(), channel: 'quick', text: 'Call the dentist' }, caller).result.itemId;
    const applier = createMetadataOpApplier(fx.ctx, { items: fx.items, collections: fx.collections, tags: fx.tags, links: fx.links });
    const now = new Date(fx.now()).toISOString();
    const taskId = '0199abcd-ef01-7123-8abc-0123456789ab';
    const plan = planConvertToTask(view(fx, id), taskId);
    expect(plan.ok).toBe(true);
    const steps = (plan as Extract<typeof plan, { ok: true }>).steps;
    expect(steps.map((s) => s.type)).toEqual(['item.create', 'link.create', 'item.update']);
    let n = 0;
    for (const step of steps) {
      fx.advance();
      const envelope = { opId: `cv-${++n}`, at: new Date(fx.now()).toISOString(), op: wire(fx, step) };
      expect(Value.Check(SaveSphereMetadataOpEnvelope, envelope)).toBe(true);
      applier.apply('device-a', envelope);
    }
    expect(fx.items.get(taskId)).toMatchObject({ type: 'task' });
    expect(fx.items.get(id)).toMatchObject({ type: 'note', inboxAt: null });
    expect(fx.rows<{ kind: string; from_item_id: string; to_item_id: string }>('SELECT kind, from_item_id, to_item_id FROM links WHERE from_item_id = ?', taskId)).toEqual([{ kind: 'source', from_item_id: taskId, to_item_id: id }]);
    // A replay of the same operations is applied once (opId is the idempotency key): no second task, no refusal.
    applier.apply('device-a', { opId: 'cv-1', at: now, op: wire(fx, steps[0]) });
    expect(fx.rows<{ n: number }>("SELECT COUNT(*) AS n FROM items WHERE type = 'task'")[0].n).toBe(1);
  });

  it('dispatches every action to steps the wire schema accepts', () => {
    const fx = start();
    fx.advance();
    const id = fx.capture.capture({ idempotencyKey: nextKey(), channel: 'quick', text: 'x' }, caller).result.itemId;
    const now = new Date(fx.now()).toISOString();
    for (const input of [
      { action: 'file', collection: { id: 'c1', trashed: false } }, { action: 'tag', tags: ['a'] }, { action: 'archive' }, { action: 'trash' }, { action: 'done' },
      { action: 'snooze', until: new Date(fx.now() + 3_600_000).toISOString() }, { action: 'unsnooze' }, { action: 'return' }, { action: 'convert-to-task', taskId: 't1' },
    ] as const) {
      const plan = planInboxTriage(view(fx, id), input, now);
      if (!plan.ok) continue;
      for (const step of plan.steps) expect(Value.Check(SaveSphereMetadataOpEnvelope, { opId: 'o', at: now, op: wire(fx, step) }), `${input.action}:${step.type}`).toBe(true);
    }
  });
});
