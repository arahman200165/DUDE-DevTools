import { afterEach, describe, expect, it } from 'vitest';
import { defaultNotifyPreferences } from '@dude-devtools/savesphere';
import type { NotifyPreferences } from '@dude-devtools/savesphere';
import { parseAgentEvent, parseToastRequest } from '@dude-devtools/contracts';
import type { SaveSphereToastRequest } from '@dude-devtools/contracts';
import type { Db } from '@dude-devtools/sqlite-store';
import { T0, makeReplica } from '../replica-fixtures.js';
import { TASK_PROPS, propertyDefOf, writeReminder, writeStoredProperty } from '../replica-structure-store.js';
import { createNotifySweeper } from './notify-sweeper.js';
import { readNotifySnapshot } from './notify-snapshot.js';

/**
 * The content-free gate for the desktop toast frame (32-SS5, Milestone 1045, PD-260, PD-264). The Hub gate (`apps/hub/src/savesphere/notify/gate/content-free-payload-gate.spec.ts`) cannot import the Agent, so the toast
 * path is proven here: a real replica whose titles, tags, notebook names and property values carry sentinels is swept for every kind; every frame the Agent would push is strictly parsed by the contracts parser and
 * scanned. The oracle is the PD text: a toast is the fixed title, a closed sentence with a count, and a path; the trash, archive, conflict copies and a vault type are never counted.
 */
const S = { title: 'SENT-TITLE-Quarterly-Salary-31a7', tag: 'SENT-TAG-Medical-53c9', notebook: 'SENT-NOTEBOOK-Divorce-64d0', prop: 'SENT-PROPERTY-Passport-75e1', task: 'SENT-TASK-Fire-Alice-97a3', card: 'SENT-CARD-Password-19c5', hidden: 'SENT-HIDDEN-2ad6' };
const SENTINELS = Object.values(S);
const id = (n: number): string => `0198f8a0-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
const NOW = '2026-12-18T10:00:00.000Z';
const closers: Array<() => void> = [];
afterEach(() => { while (closers.length > 0) closers.pop()?.(); });

function world(): Db {
  const made = makeReplica();
  closers.push(made.close);
  const db = made.replica.db;
  const item = (itemId: string, type: string, title: string, over: { archived?: boolean; trashedAt?: string; conflictOf?: string } = {}): void => {
    db.prepare('INSERT INTO items(item_id, type, title, archived, trashed_at, conflict_of, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)').run(itemId, type, title, over.archived === true ? 1 : 0, over.trashedAt ?? null, over.conflictOf ?? null, T0, T0);
  };
  const reminder = (itemId: string, at = '2026-12-18T09:00:00.000Z'): void => { writeReminder(db, { id: `rem:${itemId}`, itemId, kind: 'custom', at, state: 'pending', updatedAt: T0 }, { local: 0, withdrawn: 0, prior: null }); };
  item(id(1), 'note', S.title);
  db.prepare('INSERT INTO tags(tag_id, name, created_at) VALUES(?, ?, ?)').run('t1', S.tag, T0);
  db.prepare('INSERT INTO item_tags(item_id, name) VALUES(?, ?)').run(id(1), S.tag);
  db.prepare("INSERT INTO collections(collection_id, kind, name, created_at, updated_at) VALUES('c1', 'notebook', ?, ?, ?)").run(S.notebook, T0, T0);
  db.prepare("INSERT INTO item_collections(item_id, collection_id) VALUES(?, 'c1')").run(id(1));
  writeStoredProperty(db, id(1), 'custom:secret', 'text', S.prop, 1, T0);
  reminder(id(1));
  item(id(2), 'task', S.task);
  writeStoredProperty(db, id(2), TASK_PROPS.due, propertyDefOf(db, TASK_PROPS.due)!.kind, '2026-12-18', 1, T0);
  writeStoredProperty(db, id(2), 'custom:secret', 'text', S.prop, 1, T0);
  item(id(3), 'note', S.card);
  db.prepare("INSERT INTO card_state(item_id, ordinal, kind, due, state, updated_at) VALUES(?, 0, 'basic', '2026-12-18T09:00:00.000Z', 'review', ?)").run(id(3), T0);
  // Excluded: trash, archive, a conflict copy, and a reminder on an item the replica does not hold (the vault never syncs, and the replica's `type` CHECK cannot even store a vault type).
  item(id(4), 'note', S.hidden, { trashedAt: T0 }); reminder(id(4));
  item(id(5), 'note', S.hidden, { archived: true }); reminder(id(5));
  item(id(6), 'note', S.hidden, { conflictOf: id(1) }); reminder(id(6));
  reminder(id(8));
  return db;
}

const allKindsOn = (): NotifyPreferences => {
  const prefs = defaultNotifyPreferences();
  for (const kind of ['reminder', 'task', 'cards', 'review'] as const) prefs.channels['desktop-toast'].kinds[kind] = true;
  return prefs;
};

function sweepOnce(db: Db, prefs: NotifyPreferences): { toast: SaveSphereToastRequest | undefined; frames: string[]; status: string } {
  const frames: string[] = [];
  const sweeper = createNotifySweeper({
    read: (nowIso) => readNotifySnapshot(db, nowIso), preferences: () => prefs, now: () => new Date(NOW), timeZone: () => 'UTC',
    emit: (toast) => { frames.push(JSON.stringify({ type: 'event', event: 'savesphere.notify.toast', toast })); return true; },
    timers: { set: () => 0, clear: () => undefined },
  });
  const result = sweeper.sweep();
  return { toast: result.toast, frames, status: JSON.stringify(sweeper.status()) };
}

function expectClean(text: string, what: string): void {
  for (const sentinel of SENTINELS) expect(text, `${what} leaks ${sentinel}`).not.toContain(sentinel);
  expect(text, what).not.toMatch(/SENT-[A-Z]+-/);
}

describe('the desktop toast frame over a world full of sentinels', () => {
  it('every kind on: one mixed toast of the three live counts, strictly valid, a path to the Home panels, and no text of the world in the frame or the status', () => {
    const db = world();
    const { toast, frames, status } = sweepOnce(db, allKindsOn());
    expect(toast).toEqual({ kind: 'mixed', count: 3, title: 'DUDE-DevTools', text: '3 things need your attention', deepLink: '/app' });
    expect(frames).toHaveLength(1);
    const event = parseAgentEvent(JSON.parse(frames[0]!) as unknown);
    expect(event).not.toBeNull();
    expect(parseToastRequest(toast)).toEqual(toast);
    expectClean(frames[0]!, 'the toast frame');
    expectClean(status, 'the status');
    expect(Object.keys(JSON.parse(frames[0]!) as object).sort()).toEqual(['event', 'toast', 'type']);
    expect(Object.keys(toast!).sort()).toEqual(['count', 'deepLink', 'kind', 'text', 'title']);
  });

  it('each kind alone: its own sentence, a list path, or (reminder and task only) the one item by id when exactly one thing is due; never a title', () => {
    const only = (kind: 'reminder' | 'task' | 'cards'): SaveSphereToastRequest | undefined => {
      const db = world();
      const prefs = allKindsOn();
      for (const other of (['reminder', 'task', 'cards', 'review'] as const).filter((k) => k !== kind)) prefs.channels['desktop-toast'].kinds[other] = false;
      const { toast, frames } = sweepOnce(db, prefs);
      expectClean(frames.join('\n'), `${kind} frame`);
      return toast;
    };
    expect(only('reminder')).toEqual({ kind: 'reminder', count: 1, title: 'DUDE-DevTools', text: '1 reminder is due', deepLink: `/savesphere/${id(1)}` });
    expect(only('task')).toEqual({ kind: 'task', count: 1, title: 'DUDE-DevTools', text: '1 task is due today', deepLink: `/savesphere/${id(2)}` });
    expect(only('cards')).toEqual({ kind: 'cards', count: 1, title: 'DUDE-DevTools', text: '1 card is due', deepLink: '/savesphere/review' });
  });

  it('the trash, the archive, a conflict copy and an item the replica does not hold never raise a toast: with the three live items trashed there is none', () => {
    const db = world();
    for (const n of [1, 2, 3]) db.prepare('UPDATE items SET trashed_at = ? WHERE item_id = ?').run(T0, id(n));
    const { toast, frames } = sweepOnce(db, allKindsOn());
    expect(toast).toBeUndefined();
    expect(frames).toEqual([]);
  });

  it('the replica cannot hold a vault item at all: its type CHECK refuses it, so a vault item can never be counted by the Agent', () => {
    const made = makeReplica();
    closers.push(made.close);
    expect(() => made.replica.db.prepare("INSERT INTO items(item_id, type, title, created_at, updated_at) VALUES(?, 'secure-note', ?, ?, ?)").run(id(1), S.hidden, T0, T0)).toThrow(/CHECK/);
  });

  it('5,100 due reminders: the toast count is clamped and still a valid request', () => {
    const made = makeReplica();
    closers.push(made.close);
    const db = made.replica.db;
    db.prepare('INSERT INTO items(item_id, type, title, created_at, updated_at) VALUES(?, ?, ?, ?, ?)').run(id(1), 'note', S.title, T0, T0);
    for (let n = 0; n < 5100; n += 1) writeReminder(db, { id: `rem:${n}`, itemId: id(1), kind: 'custom', at: '2026-12-18T09:00:00.000Z', state: 'pending', updatedAt: T0 }, { local: 0, withdrawn: 0, prior: null });
    const { toast, frames } = sweepOnce(db, allKindsOn());
    expect(toast).toBeDefined();
    expect(toast!.count).toBeLessThanOrEqual(9999);
    expect(parseToastRequest(toast)).toEqual(toast);
    expect(toast!.text).toMatch(/^\d{1,4} reminders are due$/);
    expectClean(frames.join('\n'), 'the clamped frame');
  });
});
