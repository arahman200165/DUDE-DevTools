import { afterEach, describe, expect, it } from 'vitest';
import { RESURFACE_SETTING_NAMES, defaultResurfaceSettings, encodeResurfaceSettings, isPermutationOf, parseResurface } from '@dude-devtools/savesphere';
import { SETTING_DEFINITIONS } from '@dude-devtools/persistence';
import { SaveSphereError } from '../context.js';
import { openCopilotFixture, VAULT_SENTINEL } from '../copilot/copilot-fixture.js';
import type { CopilotFixture } from '../copilot/copilot-fixture.js';
import { near } from '../ai/hybrid/hybrid-fixture.js';
import { seededVectors } from '../ai/vectors/vectors-fixture.js';
import { createResurfaceService } from './index.js';
import type { ResurfaceService } from './index.js';

/**
 * Resurfacing on the Hub (32-SS5, Milestone 1038, PD-259, PD-264) over a real `savesphere.db` with the vault and a real vector store: the rules read the Hub's data, the owner's choices are a field on the item with a feed
 * row and an action-only audit, the vault, the trash, archived items and conflict copies are never candidates, the settings are strict, and the optional re-rank only reorders (and only when the owner turned it on).
 */
const OWNER = { kind: 'owner' as const, id: 'owner-1' };
const id = (n: number): string => `01890000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const DAY = 86_400_000;

let fx: CopilotFixture | undefined;
afterEach(() => { fx?.close(); fx = undefined; });

function open(): { f: CopilotFixture; service: ResurfaceService } {
  const f = (fx = openCopilotFixture());
  const service = createResurfaceService({ ctx: f.notes.ctx, items: f.notes.items, ai: f.ai, vectors: f.store });
  return { f, service };
}
const ago = (f: CopilotFixture, days: number): string => new Date(f.vault.now() - days * DAY).toISOString();
const setUpdated = (f: CopilotFixture, itemId: string, days: number): void => { f.db.prepare('UPDATE items SET updated_at = ?, created_at = ? WHERE id = ?').run(ago(f, days), ago(f, days), itemId); };
const stale = (f: CopilotFixture, n: number, days = 60, extra: Parameters<CopilotFixture['addItem']>[1] extends infer T ? Partial<T> : never = {}): string => {
  f.addItem(id(n), { title: `Old note ${n}`, blocks: [{ blockId: `b${n}`, text: `text ${n}` }], ...extra } as never);
  setUpdated(f, id(n), days);
  return id(n);
};
const ids = (service: ResurfaceService, mode: 'home' | 'review' = 'home'): string[] => service.list(mode).candidates.map((c) => c.itemId);

describe('what the rules read', () => {
  it('lists a note not changed for the stale days, with a plain reason and a title, and no fresh note', () => {
    const { f, service } = open();
    stale(f, 1, 45);
    f.addItem(id(2), { title: 'Fresh', blocks: [{ blockId: 'b2', text: 'new' }] });
    const list = service.list('home');
    expect(list.candidates).toEqual([{ itemId: id(1), title: 'Old note 1', type: 'note', rule: 'stale', reason: 'Not changed in 45 days', rank: 1 }]);
    expect(list).toMatchObject({ mode: 'home', emptyReasons: [], rerank: 'off', timeZone: 'UTC' });
  });

  it('due reminders and due flashcards rank above stale notes, and a future reminder or a new card is not due', () => {
    const { f, service } = open();
    const n = stale(f, 1, 60);
    f.addItem(id(2), { title: 'Reminded', blocks: [] });
    f.addItem(id(3), { title: 'Card', type: 'note', blocks: [] });
    f.addItem(id(4), { title: 'Future', blocks: [] });
    const at = (days: number): string => new Date(f.vault.now() + days * DAY).toISOString();
    const rem = (rid: string, item: string, when: string): void => { f.db.prepare("INSERT INTO reminders(id, item_id, kind, at, state, updated_at, created_at) VALUES(?, ?, 'custom', ?, 'pending', ?, ?)").run(rid, item, when, at(0), at(0)); };
    rem('r1', id(2), at(-1));
    rem('r2', id(4), at(2));
    const card = (item: string, state: string, due: string): void => { f.db.prepare("INSERT INTO card_state(item_id, ordinal, kind, due, state, updated_at) VALUES(?, 0, 'basic', ?, ?, ?)").run(item, due, state, at(0)); };
    card(id(3), 'review', at(-1));
    card(id(4), 'new', at(-3));
    expect(service.list('home').candidates.map((c) => [c.itemId, c.rule])).toEqual([[id(2), 'reminders'], [id(3), 'cards'], [n, 'stale']]);
  });

  it("items linked from today's journal entry and from an open task are offered, a done task links nothing", () => {
    const { f, service } = open();
    f.addItem(id(1), { title: 'Linked from journal', blocks: [] });
    f.addItem(id(2), { title: 'Linked from task', blocks: [] });
    f.addItem(id(3), { title: 'Linked from done', blocks: [] });
    f.addItem(id(10), { title: 'Journal today', type: 'note', blocks: [] });
    f.addItem(id(11), { title: 'Open task', type: 'note', blocks: [] });
    f.addItem(id(12), { title: 'Done task', type: 'note', blocks: [] });
    f.db.prepare("UPDATE items SET type = 'journal' WHERE id = ?").run(id(10));
    f.db.prepare("UPDATE items SET type = 'task' WHERE id IN (?, ?)").run(id(11), id(12));
    const stamp = ago(f, 0);
    const prop = (item: string, property: string, column: 'value_date' | 'value_json', value: string): void => {
      f.db.prepare(`INSERT INTO item_properties(item_id, property_id, ${column}, updated_at) VALUES(?, ?, ?, ?)`).run(item, property, value, stamp);
    };
    prop(id(10), 'builtin:journal:date', 'value_date', '2026-12-01');
    prop(id(10), 'builtin:journal:period', 'value_json', '"day"');
    prop(id(11), 'builtin:task:status', 'value_json', '"doing"');
    prop(id(12), 'builtin:task:status', 'value_json', '"done"');
    f.link(id(10), id(1));
    f.link(id(11), id(2));
    f.link(id(12), id(3));
    expect(service.list('home').candidates.map((c) => [c.itemId, c.rule, c.reason])).toEqual([
      [id(1), 'linked', "Linked from today's journal entry"],
      [id(2), 'linked', 'Linked from an open task'],
    ]);
  });

  it('an empty Hub says no-data and a Hub with only fresh notes says nothing is due', () => {
    const { f, service } = open();
    expect(service.list('home').emptyReasons).toEqual(['no-data']);
    f.addItem(id(1), { title: 'Fresh', blocks: [] });
    expect(service.list('home').emptyReasons).toEqual(['nothing-due']);
  });

  it('review mode lifts the daily cap and reports what the cap cut in home mode', () => {
    const { f, service } = open();
    for (let n = 1; n <= 8; n += 1) stale(f, n, 50 + n);
    const home = service.list('home');
    expect(home.candidates).toHaveLength(5);
    expect(home.counts.stale).toEqual({ matched: 8, shown: 5, cut: 3 });
    expect(service.list('review').candidates).toHaveLength(8);
    expect(ids(service)).toEqual(ids(service)); // the same day gives the same list
  });
});

describe('never a candidate (PD-264)', () => {
  it('the vault, the trash, archived items and conflict copies, for every rule', () => {
    const { f, service } = open();
    f.vault.vault.create(f.vault.caller());
    const secret = f.vault.vault.createItem(OWNER, { type: 'secure-note', title: 'Wifi codes', fields: { body: `router ${VAULT_SENTINEL}` } });
    stale(f, 1, 60, { trashed: true });
    stale(f, 2, 60);
    f.db.prepare('UPDATE items SET archived = 1 WHERE id = ?').run(id(2));
    stale(f, 3, 60);
    stale(f, 5, 2);
    f.db.prepare('UPDATE items SET conflict_of = ? WHERE id = ?').run(id(5), id(3));
    stale(f, 4, 60);
    const at = new Date(f.vault.now() - DAY).toISOString();
    for (const item of [id(1), id(2), id(3), id(4)]) f.db.prepare("INSERT INTO reminders(id, item_id, kind, at, state, updated_at, created_at) VALUES(?, ?, 'custom', ?, 'pending', ?, ?)").run(`r-${item}`, item, at, at, at);
    // A vault item can have no reminder or card (no items row), but a stale id that happens to be in vault_items must not slip through either.
    const list = service.list('review');
    expect(list.candidates.map((c) => c.itemId)).toEqual([id(4)]);
    expect(JSON.stringify([list, f.rows('SELECT * FROM audit_outbox')])).not.toContain(VAULT_SENTINEL);
    expect(() => service.act(secret.id, { action: 'dismiss' }, OWNER)).toThrow(SaveSphereError);
    expect(() => service.undo(secret.id, OWNER)).toThrow(SaveSphereError);
    expect(() => service.act(id(999), { action: 'never' }, OWNER)).toThrow(SaveSphereError);
  });
});

describe('dismiss, snooze, never and undo as a field on the item', () => {
  it('dismiss hides the item, writes a revision, a feed row and an action-only audit; undo brings it back', () => {
    const { f, service } = open();
    const n = stale(f, 1, 60);
    const revision = (): number => (f.db.prepare('SELECT revision FROM items WHERE id = ?').get(n) as { revision: number }).revision;
    const before = revision();
    const result = service.act(n, { action: 'dismiss' }, OWNER);
    expect(result).toMatchObject({ itemId: n, changed: true, resurface: { dismissedAt: ago(f, 0) } });
    expect(ids(service)).toEqual([]);
    expect(service.list('home').emptyReasons).toEqual(['all-dismissed']);
    expect(revision()).toBe(before + 1);
    expect(f.db.prepare("SELECT COUNT(*) AS c FROM change_feed WHERE entity_id = ? AND revision = ?").get(n, before + 1)).toEqual({ c: 1 });
    expect(f.notes.items.get(n)!.resurface).toEqual({ dismissedAt: ago(f, 0) });
    expect(service.act(n, { action: 'dismiss' }, OWNER).changed).toBe(false); // the same choice at the same instant is no change
    f.vault.advance(60_000);
    expect(service.undo(n, OWNER)).toMatchObject({ changed: true, resurface: {} });
    expect(f.notes.items.get(n)!.resurface).toBeUndefined();
    expect(ids(service)).toEqual([n]);
    expect(service.undo(n, OWNER).changed).toBe(false);
    const events = f.rows<{ event: string; payload_json: string }>("SELECT event, payload_json FROM audit_outbox WHERE event = 'savesphere.resurface-updated' ORDER BY id");
    expect(events.map((e) => JSON.parse(e.payload_json).action ?? JSON.parse(e.payload_json).detail?.action)).toEqual(expect.arrayContaining(['dismiss', 'undo']));
    expect(JSON.stringify(events)).not.toContain('Old note');
  });

  it('snooze hides until its instant, validates the date, and never hides for good', () => {
    const { f, service } = open();
    const n = stale(f, 1, 60);
    const until = new Date(f.vault.now() + 2 * DAY).toISOString();
    expect(service.act(n, { action: 'snooze', until }, OWNER).resurface).toEqual({ snoozedUntil: until });
    expect(ids(service)).toEqual([]);
    f.vault.advance(3 * DAY);
    expect(ids(service)).toEqual([n]);
    for (const bad of [undefined, 'soon', new Date(f.vault.now() - DAY).toISOString(), new Date(f.vault.now() + 400 * DAY).toISOString()]) {
      expect(() => service.act(n, { action: 'snooze', until: bad }, OWNER), String(bad)).toThrow(SaveSphereError);
    }
    expect(service.act(n, { action: 'never' }, OWNER).resurface).toEqual({ never: true, snoozedUntil: until });
    f.vault.advance(400 * DAY);
    expect(ids(service)).toEqual([]);
  });

  it('the stored attribute is read strictly: hostile text is no choice', () => {
    const { f, service } = open();
    const n = stale(f, 1, 60);
    f.db.prepare("UPDATE items SET resurface = '{\"never\":\"yes\",\"dismissedAt\":\"x\"}' WHERE id = ?").run(n);
    expect(ids(service)).toEqual([n]);
    expect(parseResurface(f.notes.items.get(n)!.resurface)).toEqual({});
  });
});

describe('settings', () => {
  it('start at the defaults, change strictly and all or nothing, and audit names only', () => {
    const { f, service } = open();
    expect(service.settings()).toEqual(encodeResurfaceSettings(defaultResurfaceSettings()));
    expect(service.updateSettings({ staleDays: 90, cardsEnabled: false }, OWNER)).toMatchObject({ staleDays: 90, cardsEnabled: false, remindersEnabled: true });
    expect(() => service.updateSettings({ staleDays: 90, linkedCap: 51 }, OWNER)).toThrow(SaveSphereError);
    expect(() => service.updateSettings({ nope: 1 }, OWNER)).toThrow(SaveSphereError);
    expect(() => service.updateSettings({}, OWNER)).toThrow(SaveSphereError);
    expect(service.settings().staleDays).toBe(90);
    const rows = f.rows<{ payload_json: string }>("SELECT payload_json FROM audit_outbox WHERE event = 'savesphere.settings-changed'");
    expect(JSON.stringify(rows)).toContain('staleDays,cardsEnabled');
  });

  it('a toggled-off rule contributes nothing and all-off says so', () => {
    const { f, service } = open();
    stale(f, 1, 60);
    service.updateSettings({ staleEnabled: false }, OWNER);
    expect(service.list('home')).toMatchObject({ candidates: [], emptyReasons: ['nothing-due'] });
    service.updateSettings({ staleEnabled: true, remindersEnabled: false, cardsEnabled: false, linkedEnabled: false, onThisDayEnabled: false }, OWNER);
    expect(ids(service)).toEqual([id(1)]);
    service.updateSettings({ onThisDayEnabled: false, staleCap: 0 }, OWNER);
    expect(service.list('home').emptyReasons).toEqual(['all-rules-off']);
  });

  it('the setting names are exactly the savesphere.resurface:* keys of the persistence package, with equal defaults', () => {
    const defined = SETTING_DEFINITIONS.filter((d) => d.namespace === 'savesphere.resurface');
    expect(defined.map((d) => d.name).sort()).toEqual([...RESURFACE_SETTING_NAMES].sort());
    const defaults = encodeResurfaceSettings(defaultResurfaceSettings());
    for (const d of defined) {
      expect(d.key).toBe(`savesphere.resurface:${d.name}`);
      expect(d.scope).toBe('environment');
      expect(d.defaultValue, d.name).toBe(defaults[d.name]);
    }
  });
});

describe('the optional re-rank (ai.resurface-rank)', () => {
  const dim = 384;
  function seedRanked(f: CopilotFixture): { close: string; far: string[]; recent: string[] } {
    const [base, other1, other2] = seededVectors(3, dim, 11) as [Float32Array, Float32Array, Float32Array];
    const recent = [id(100), id(101)];
    recent.forEach((r, i) => f.addItem(r, { title: `Recent ${i}`, blocks: [{ blockId: `r${i}`, text: `recent ${i}`, vector: near(base, 0.01, i + 1) }] }));
    const closeId = id(3);
    const far = [id(1), id(2), id(4)];
    // Stale candidates: id(3) is close to the recent notes, the others are not.
    f.addItem(closeId, { title: 'Close', blocks: [{ blockId: 'c', text: 'close', vector: near(base, 0.02, 9) }] });
    f.addItem(far[0]!, { title: 'Far A', blocks: [{ blockId: 'fa', text: 'far a', vector: other1 }] });
    f.addItem(far[1]!, { title: 'Far B', blocks: [{ blockId: 'fb', text: 'far b', vector: other2 }] });
    f.addItem(far[2]!, { title: 'No vector', blocks: [{ blockId: 'fc', text: 'no vector' }] });
    for (const item of [closeId, ...far]) setUpdated(f, item, 60);
    return { close: closeId, far, recent };
  }

  it('is off until the owner turns the task on, paused turns it off again, and the rules order stands', () => {
    const { f, service } = open();
    seedRanked(f);
    expect(service.list('home').rerank).toBe('off');
    f.ai.settings.update({ tasks: { 'resurface-rank': { enabled: true } } }, OWNER); // no provider needed: it calls none
    expect(service.list('home').rerank).toBe('applied');
    f.ai.settings.update({ paused: true }, OWNER);
    expect(service.list('home').rerank).toBe('off');
  });

  it('puts the note most like the recent activity first, a note with no vector last, and only reorders', () => {
    const { f, service } = open();
    const seeded = seedRanked(f);
    const plain = service.list('review').candidates;
    f.ai.settings.update({ tasks: { 'resurface-rank': { enabled: true } } }, OWNER);
    const ranked = service.list('review');
    expect(ranked.rerank).toBe('applied');
    expect(ranked.candidates[0]!.itemId).toBe(seeded.close);
    expect(ranked.candidates[ranked.candidates.length - 1]!.itemId).toBe(seeded.far[2]);
    const asCandidates = (list: typeof plain): Parameters<typeof isPermutationOf>[0] => list.map((c) => ({ itemId: c.itemId, rule: c.rule, reason: c.reason, rank: c.rank }));
    expect(isPermutationOf(asCandidates(plain), asCandidates(ranked.candidates))).toBe(true);
    expect(ranked.candidates.map((c) => c.rank)).toEqual(plain.map((_, i) => i + 1));
  });

  it('seeded fuzz: whatever the vectors, the re-ranked list holds exactly the rule list', () => {
    for (let round = 0; round < 4; round += 1) {
      const { f, service } = open();
      const vectors = seededVectors(8, dim, 100 + round);
      for (let n = 1; n <= 8; n += 1) {
        f.addItem(id(n), { title: `N${n}`, blocks: [{ blockId: `b${n}`, text: `t${n}`, ...(n % 4 === 0 ? {} : { vector: vectors[n - 1]! }) }] });
        setUpdated(f, id(n), n <= 5 ? 60 + n : n);
      }
      const plain = service.list('review').candidates;
      f.ai.settings.update({ tasks: { 'resurface-rank': { enabled: true } } }, OWNER);
      const ranked = service.list('review').candidates;
      expect([...ranked.map((c) => c.itemId)].sort()).toEqual([...plain.map((c) => c.itemId)].sort());
      expect(ranked).toHaveLength(plain.length);
      f.close(); fx = undefined;
    }
  }, 60_000);

  it('enabled with no vector index or no vectors answers unavailable and keeps the rules order', () => {
    const { f, service } = open();
    stale(f, 1, 60);
    stale(f, 2, 61);
    const plain = ids(service);
    f.ai.settings.update({ tasks: { 'resurface-rank': { enabled: true } } }, OWNER);
    const list = service.list('home');
    expect(list.rerank).toBe('unavailable');
    expect(list.candidates.map((c) => c.itemId)).toEqual(plain);
    const noStore = createResurfaceService({ ctx: f.notes.ctx, items: f.notes.items, ai: f.ai });
    expect(noStore.list('home').rerank).toBe('unavailable');
    const noAi = createResurfaceService({ ctx: f.notes.ctx, items: f.notes.items });
    expect(noAi.list('home').rerank).toBe('off');
  });

  it('calls no provider and never touches the AI ledger', () => {
    const { f, service } = open();
    seedRanked(f);
    f.ai.settings.update({ tasks: { 'resurface-rank': { enabled: true } } }, OWNER);
    service.list('home');
    expect(f.provider.calls).toHaveLength(0);
    expect(f.rows('SELECT * FROM ai_ledger')).toHaveLength(0);
  });
});
