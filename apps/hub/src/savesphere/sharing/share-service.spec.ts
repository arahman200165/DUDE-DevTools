import { afterEach, describe, expect, it } from 'vitest';
import { SHARING_LIMITS } from '@dude-devtools/savesphere';
import { transaction } from '@dude-devtools/sqlite-store';
import { OWNER, openNotesFixture } from '../notes-fixture.js';
import { createGrantResolver } from './grant-resolver.js';
import { createShareService } from './share-service.js';
import { writeSharingSettings } from './sharing-settings.js';

/** The share writes (32-SS6, Milestone 1056, PD-271, PD-272, PD-281) and the resolver's deny-by-default answers that no route reaches. */
const open: Array<() => void> = [];
afterEach(() => { while (open.length > 0) open.pop()!(); });

function fixture() {
  const f = openNotesFixture();
  open.push(f.close);
  const guests = new Set(['g1', 'g2']);
  const shares = createShareService(f.ctx, { isLiveGuest: (id) => guests.has(id) });
  const resolver = createGrantResolver({ db: f.db, now: f.now });
  const note = (title = 'n', collectionIds: string[] = []): string => f.items.create({ type: 'note', title, collectionIds }, OWNER).id;
  const enable = (): void => writeSharingSettings(f.db, { enabled: true, paused: false, aiGuestDefault: 'excluded' }, f.now());
  return { ...f, shares, resolver, note, enable };
}

const code = (fn: () => unknown): string | undefined => {
  try { fn(); return undefined; } catch (error) { return (error as { code?: string }).code; }
};

describe('share service', () => {
  it('creates, updates and revokes with a revision and an audit row each, holding no title', () => {
    const f = fixture();
    f.enable();
    const item = f.note('private title');
    const other = f.note();
    const before = f.outbox().length;
    const made = f.shares.create({ target: { kind: 'item', id: item }, capabilities: ['edit', 'comment'], memberGuestIds: ['g1'] }, OWNER);
    expect(made).toMatchObject({ revision: 1, capabilities: ['comment', 'edit'], aiPolicy: 'excluded', memberGuestIds: ['g1'], includedItemIds: [], revokedAt: null });
    const updated = f.shares.update(made.id, { basedOnRevision: 1, includedItemIds: [other], memberGuestIds: ['g2'], aiPolicy: 'full' }, OWNER);
    expect(updated).toMatchObject({ revision: 2, includedItemIds: [other], memberGuestIds: ['g2'], aiPolicy: 'full' });
    expect(code(() => f.shares.update(made.id, { basedOnRevision: 1 }, OWNER))).toBe('stale-revision');
    expect(f.shares.addMembers(made.id, ['g2'], OWNER).revision).toBe(2); // nothing changed
    expect(f.shares.revoke(made.id, OWNER).revokedAt).not.toBeNull();
    expect(f.shares.revoke(made.id, OWNER).revision).toBe(3);
    expect(code(() => f.shares.addMembers(made.id, ['g1'], OWNER))).toBe('invalid');
    const rows = f.outbox().slice(before);
    expect(rows.map((r) => r.event)).toEqual(['share.created', 'share.updated', 'share.revoked']);
    expect(rows.map((r) => r.payload_json).join()).not.toContain('private title');
  });

  it('refuses what may not be shared and writes nothing', () => {
    const f = fixture();
    const journal = f.items.create({ type: 'journal', title: 'j' }, OWNER).id;
    const trashed = f.note();
    f.items.trash(trashed, OWNER);
    const item = f.note();
    const create = (input: Record<string, unknown>): string | undefined => code(() => f.shares.create({ target: { kind: 'item', id: item }, capabilities: [], ...input } as never, OWNER));
    expect(create({ target: { kind: 'item', id: journal } })).toBe('invalid');
    expect(create({ target: { kind: 'item', id: trashed } })).toBe('not-found');
    expect(create({ target: { kind: 'notebook', id: 'nope' } })).toBe('not-found');
    expect(create({ includedItemIds: [journal] })).toBe('invalid');
    expect(create({ memberGuestIds: ['stranger'] })).toBe('not-found');
    expect(create({ capabilities: ['everything'] })).toBe('invalid');
    expect(create({ expiresAt: new Date(f.now() - 1).toISOString() })).toBe('invalid');
    expect(f.shares.list()).toEqual([]);
    const smart = f.collections.create({ name: 'smart' }, OWNER).id;
    const search = f.structure.savedSearches.create({ name: 's' }, OWNER).id;
    transaction(f.db, () => f.structure.savedSearches.link(search, smart, OWNER));
    expect(create({ target: { kind: 'notebook', id: smart } })).toBe('invalid');
  });

  it('counts only live shares against the limit', () => {
    const f = fixture();
    const item = f.note();
    const target = { kind: 'item' as const, id: item };
    const first = f.shares.create({ target, capabilities: [], expiresAt: new Date(f.now() + 1000).toISOString() }, OWNER);
    for (let i = 1; i < SHARING_LIMITS.shares; i += 1) f.shares.create({ target, capabilities: [] }, OWNER);
    expect(code(() => f.shares.create({ target, capabilities: [] }, OWNER))).toBe('limit-exceeded');
    f.advance(2000);
    f.shares.create({ target, capabilities: [] }, OWNER);
    expect(code(() => f.shares.update(first.id, { basedOnRevision: 1, expiresAt: null }, OWNER))).toBe('limit-exceeded');
  });
});

describe('grant resolver', () => {
  it('gives nothing until sharing is on, and nothing to a guest that is not a member', () => {
    const f = fixture();
    const item = f.note();
    f.shares.create({ target: { kind: 'item', id: item }, capabilities: ['edit'], memberGuestIds: ['g1'] }, OWNER);
    expect(f.resolver.access('g1').shares).toEqual([]);
    expect(f.resolver.access('g1').item(item)).toBeNull();
    f.enable();
    expect(f.resolver.access('g1').can(item, 'edit')).toBe(true);
    expect(f.resolver.access('g1').can(item, 'trash')).toBe(false);
    expect(f.resolver.access('g2').can(item, 'read')).toBe(false);
  });

  it('keeps a trashed item out even for someone who may restore it, until guest editing exists', () => {
    const f = fixture();
    f.enable();
    const item = f.note();
    f.shares.create({ target: { kind: 'item', id: item }, capabilities: ['trash'], memberGuestIds: ['g1'] }, OWNER);
    f.items.trash(item, OWNER);
    expect(f.resolver.access('g1').can(item, 'read')).toBe(false);
    expect(f.resolver.access('g1').can(item, 'trash')).toBe(false);
  });

  it('forgets a purged item and its grants', () => {
    const f = fixture();
    f.enable();
    const item = f.note();
    const other = f.note();
    const share = f.shares.create({ target: { kind: 'item', id: item }, capabilities: [], includedItemIds: [other], memberGuestIds: ['g1'] }, OWNER);
    f.db.prepare('DELETE FROM items WHERE id = ?').run(item);
    expect(f.shares.get(share.id)).toBeUndefined();
    expect(f.resolver.access('g1').item(other)).toBeNull();
  });
});
