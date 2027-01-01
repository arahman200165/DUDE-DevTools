import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { cutText, groupRows, snoozeUntil } from './resurface-model';
import { createResurfacePort, type ReplicaForResurface } from './resurface-port';
import { pinRows } from '../sync-ui/pins-model';
import { pendingCount, pendingLines } from '../sync-ui/pending-model';
import { chipsOf } from '../sharing-ui/marks-model';
import { createStructurePort, type ReplicaForStructure } from '../structure-ui/structure-port';
import type { ReplicaItem } from '../types';

const NOW = '2026-12-31T12:00:00.000Z';
const item = (id: string, over: Partial<ReplicaItem> = {}): ReplicaItem => ({
  id, type: 'note', typeId: null, title: id, archived: false, trashedAt: null, conflictOf: null, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', ...over,
} as ReplicaItem);

function replica(items: ReplicaItem[], extra: ReplicaItem[] = []) {
  const setResurface = vi.fn(async () => ({}));
  const fake = {
    listItems: vi.fn(async () => items),
    getItem: vi.fn(async (id: string) => extra.find(entry => entry.id === id) ?? null),
    structureReads: {
      dueReminders: async () => ({ now: NOW, reminders: extra.map(entry => ({ id: `r-${entry.id}`, itemId: entry.id, kind: 'custom', at: '2026-12-30T12:00:00.000Z', state: 'pending', snoozedUntil: null, updatedAt: NOW })) }),
      cardQueue: async () => ({ queue: [] }),
    },
    ownerEdits: { setResurface },
  };
  return { port: createResurfacePort(fake as unknown as ReplicaForResurface), setResurface };
}

describe('resurfacing on the phone', () => {
  it('lists from the replica: a reminder item past the read limit, then stale notes; never a conflict copy, a dismissed or a never item', async () => {
    const { port } = replica([item('old'), item('copy', { conflictOf: 'old' }), item('gone', { resurface: { never: true } }), item('dismissed', { resurface: { dismissedAt: NOW } })], [item('due')]);
    const list = await port.list({ mode: 'home', now: NOW, tz: 'UTC' });
    expect(list.rows.map(row => [row.itemId, row.rule])).toEqual([['due', 'reminders'], ['old', 'stale']]);
    expect(groupRows(list.rows).map(group => group.rule)).toEqual(['reminders', 'stale']);
  });

  it('writes a choice and its undo through the queued owner edit', async () => {
    const { port, setResurface } = replica([]);
    await port.act('a', 'snooze', snoozeUntil(1, new Date(NOW)));
    await port.undo('a');
    expect(setResurface.mock.calls).toEqual([['a', 'snooze', '2027-01-01T12:00:00.000Z'], ['a', 'undo']]);
    expect(cutText(0)).toBe('');
  });

  it('has no network or Hub call and no hex colour', () => {
    const mobile = path.resolve(__dirname, '../../..');
    const files = ['src/savesphere/resurface-ui/resurface-model.ts', 'src/savesphere/resurface-ui/resurface-port.ts', 'src/savesphere/resurface-ui/routes.ts', 'src/savesphere/sync-ui/pending-model.ts', 'src/savesphere/sync-ui/pins-model.ts',
      'src/screens/savesphere-resurfaced-screen.tsx', 'src/screens/savesphere-pending-screen.tsx', 'src/ui/savesphere-item-pins.tsx'];
    for (const file of files) expect(readFileSync(path.join(mobile, file), 'utf8'), file).not.toMatch(/\bfetch\(|WebSocket|api-client|withOwnerToken|from '[^']*\/hub\/|vault\/|#[0-9a-fA-F]{3,8}\b|rgba?\(/);
  });
});

describe('pins, suggestion counts and pending state', () => {
  it('lists only set pins', () => {
    expect(pinRows({ tags: true, destination: true }).map(row => row.field)).toEqual(['tags', 'destination']);
    expect(pinRows(undefined)).toEqual([]);
  });

  it('shows an item mark count as a chip', () => {
    const mark = { kind: 'item' as const, id: 'a', people: false, link: false, via: [], tasksOnly: false, guestCreated: false, guestWritten: false, guestName: null, lastGuestEditAt: null, suggestionCount: 2 };
    expect(chipsOf(mark).map(chip => chip.label)).toEqual(['2 suggestions']);
    expect(chipsOf({ ...mark, suggestionCount: 0 })).toEqual([]);
  });

  it('says what waits, what was refused and what is not an item', () => {
    const save = { state: 'failed' as const, outstanding: 4, failed: 1, conflicts: 1 };
    expect(pendingCount(save)).toBe(5);
    expect(pendingLines(save, [{ outstanding: 3 }])).toEqual(['3 changes are waiting to upload.', '1 change was refused by the Hub.', '1 conflict to review.', '1 change is to notebooks or other things that are not items.']);
    expect(pendingLines({ state: 'saved-to-hub', outstanding: 0, failed: 0, conflicts: 0 }, [])).toEqual(['Everything on this phone is saved to your Hub.']);
  });
});

describe('relation candidates', () => {
  it('offers only live items of the target type, without those already chosen', async () => {
    const items = [item('plan', { typeId: 'project' }), item('chosen', { typeId: 'project' }), item('binned', { typeId: 'project', trashedAt: NOW }), item('note')];
    const port = createStructurePort({ listItems: async () => items, structureEdits: {}, structureReads: {} } as unknown as ReplicaForStructure);
    expect((await port.relationCandidates('project', '', ['chosen'])).map(entry => entry.id)).toEqual(['plan']);
    expect((await port.relationCandidates('builtin:note', '', [])).map(entry => entry.id)).toEqual(['note']);
  });
});
