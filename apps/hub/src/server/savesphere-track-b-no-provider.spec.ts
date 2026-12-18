import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ensureLayout } from '../config/data-dir.js';
import { createLocalBlobStore } from '../blobs/local-blob-store.js';
import { buildCaptureBody } from '../savesphere/capture/capture-body.js';
import { B, startStructureHub } from './savesphere-structure-test-helpers.js';
import type { StructureHub } from './savesphere-structure-test-helpers.js';

/**
 * The structure half works with NO AI provider configured (32-SS5, Milestone 1024, the Structure gate; PD-243, PD-246 to PD-251). A Hub that was never given a provider, a model or a key is driven through the whole of
 * Track A and Track B by its routes: types and properties, typed items, tasks (a recurring one completed, skipped and undone), reminders, the journal, flashcards (make, queue, review, undo), the graph, views and saved
 * searches, and the deck export in all three formats. Every answer is a 2xx, no outbound network call is made (fetch, `http` and `https` are watched; the only connections are the test client's own to the Hub on
 * loopback), and no AI route or setting is consulted: nothing in the database that could hold a provider, a model or a key exists to be read.
 */
let t: StructureHub;
let root = '';
const outbound: string[] = [];
const spies: Array<{ mockRestore(): void }> = [];
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

const hostOf = (arg: unknown): string => {
  if (typeof arg === 'string') { try { return new URL(arg).hostname; } catch { return arg; } }
  if (arg instanceof URL) return arg.hostname;
  if (typeof arg === 'object' && arg !== null) { const o = arg as { hostname?: string; host?: string }; return o.hostname ?? o.host?.replace(/:\d+$/, '') ?? ''; }
  return '';
};
const watch = (): void => {
  spies.push(vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: unknown) => { outbound.push(`fetch ${String(typeof input === 'string' ? input : (input as { url?: string }).url ?? input)}`); throw new Error('no network in this spec'); }));
  for (const [name, mod] of [['http', http], ['https', https]] as const) {
    for (const fn of ['request', 'get'] as const) {
      const original = mod[fn] as (...a: unknown[]) => unknown;
      spies.push(vi.spyOn(mod, fn as 'request').mockImplementation(((...args: unknown[]) => {
        const host = hostOf(args[0]);
        if (!LOOPBACK.has(host)) outbound.push(`${name}.${fn} ${host}`);
        return original.apply(mod, args);
      }) as never));
    }
  }
};

beforeAll(async () => {
  root = mkdtempSync(path.join(os.tmpdir(), 'track-b-no-provider-'));
  t = await startStructureHub({ blobs: createLocalBlobStore(ensureLayout(path.join(root, 'blobs'))), decksExportDir: path.join(root, 'exports', 'decks') });
  watch();
}, 60_000);
afterAll(async () => {
  for (const spy of spies) spy.mockRestore();
  await t.close();
  rmSync(root, { recursive: true, force: true });
});

describe('the structure half with no provider configured', () => {
  it('positive control: the watch sees an outbound fetch (and the Hub client\'s own loopback calls are not counted)', async () => {
    await expect(fetch('https://provider.example.invalid/v1/chat')).rejects.toThrow();
    expect(outbound).toEqual(['fetch https://provider.example.invalid/v1/chat']);
    outbound.length = 0;
    expect(hostOf({ hostname: 'localhost', port: 8443 })).toBe('localhost');
    expect(hostOf('https://api.anthropic.com/v1/messages')).toBe('api.anthropic.com');
  });

  it('has no AI configuration anywhere to read: no table, setting or secret that could hold a provider, a model or a key (the Track C tables exist and are empty)', () => {
    const tables = (t.rows("SELECT name FROM sqlite_master WHERE type = 'table'") as Array<{ name: string }>).map((r) => r.name);
    // Track C (Milestones 1025 and 1032) added the Hub-only usage records and the organization tables; a fresh Hub holds no row in any of them and no table could hold a provider, a model or a key.
    // Track D (Milestone 1035) added `copilot_threads` (conversation history, never provider settings); it too is empty on a fresh Hub.
    const trackC = ['ai_disclosures', 'ai_ledger', 'ai_proposals', 'ai_organize_prior', 'copilot_threads'];
    expect(tables.filter((name) => /^(ai_|provider|model|llm|embedding|copilot)/i.test(name) && !trackC.includes(name))).toEqual([]);
    for (const name of trackC) expect([name, (t.rows(`SELECT COUNT(*) AS n FROM ${name}`) as Array<{ n: number }>)[0]!.n]).toEqual([name, 0]);
  });

  it('drives types, properties, tasks, reminders, the journal, flashcards, the graph, views, saved searches and the deck export, all 2xx, with no outbound call', async () => {
    const statuses: Array<[string, number]> = [];
    const go = async (method: string, route: string, body?: unknown, expected = 200): Promise<any> => {
      const res = await t.call(method, route, body);
      statuses.push([`${method} ${route.split('?')[0]}`, res.status]);
      expect(res.status, `${method} ${route} -> ${res.status} ${res.raw.body.slice(0, 200)}`).toBe(expected);
      return res.json;
    };

    // Types, properties and a typed item.
    const type = await go('POST', `${B}/types`, { name: 'Project' }, 201);
    const est = await go('POST', `${B}/properties`, { typeId: type.id, name: 'Estimate', kind: 'number' }, 201);
    const typed = await go('POST', `${B}/items`, { type: 'note', title: 'Roadmap', typeId: type.id }, 201);
    await go('PUT', `${B}/items/${typed.id}/properties/${est.id}`, { value: 5, basedOnRevision: 0 });

    // Tasks: a recurring one completed, skipped and undone; the log; the summary.
    const task = await go('POST', `${B}/items`, { type: 'task', title: 'Water the plants' }, 201);
    await go('PUT', `${B}/items/${task.id}/properties/builtin:task:due`, { value: '2026-12-10', basedOnRevision: 0 });
    await go('PUT', `${B}/items/${task.id}/properties/builtin:task:recurrence`, { value: 'FREQ=DAILY', basedOnRevision: 0 });
    const done = await go('POST', `${B}/tasks/${task.id}/complete`, {});
    expect(done.advanced).toBe(true);
    await go('POST', `${B}/tasks/${task.id}/complete/undo`, { revisionId: done.revisionId });
    await go('POST', `${B}/tasks/${task.id}/skip`, {});
    await go('POST', `${B}/tasks/${task.id}/complete`, {});
    expect((await go('GET', `${B}/tasks/${task.id}/completions`)).completions).toHaveLength(1);
    await go('GET', `${B}/tasks/summary`);

    // Reminders on a note: create, snooze, list, reschedule, delete.
    const note = await go('POST', `${B}/items`, { type: 'note', title: 'Reminder target' }, 201);
    const reminder = await go('POST', `${B}/reminders`, { itemId: note.id, at: '2027-01-10T09:00:00.000Z' }, 201);
    await go('PATCH', `${B}/reminders/${reminder.id}`, { state: 'snoozed', snoozedUntil: '2027-01-10T10:00:00.000Z' });
    expect((await go('GET', `${B}/reminders`)).reminders.length).toBeGreaterThan(0);
    await go('POST', `${B}/reminders/reschedule`, { kind: 'time-set' });
    await go('DELETE', `${B}/reminders/${reminder.id}`);

    // The journal: a day, a week, the list and "On this day".
    await go('POST', `${B}/journal/open`, { period: 'day', localDate: '2026-12-14' });
    await go('POST', `${B}/journal/open`, { period: 'week', localDate: '2026-12-16' });
    expect((await go('GET', `${B}/journal/entries?from=2026-12-01&to=2026-12-31`)).entries).toHaveLength(2);
    await go('GET', `${B}/journal/on-this-day?today=2027-12-14`);

    // Flashcards: make (two steps), decks, the queue, a review and its undo.
    const source = await go('POST', `${B}/items`, { type: 'note', title: 'Biology' }, 201);
    const built = buildCaptureBody({ text: 'Q: What is 2+2?\nA: 4\n\nThe {{c1::heart}} pumps {{c2::blood}}.' });
    t.ss.docs.importUpdates(source.id, built!.updates, Date.now());
    t.ss.docs.materializer.run(source.id);
    const deck = await go('POST', `${B}/collections`, { name: 'Biology deck' }, 201);
    const preview = await go('POST', `${B}/cards/make/preview`, { noteId: source.id, deckId: deck.id });
    const made = await go('POST', `${B}/cards/make/confirm`, { noteId: source.id, deckId: deck.id, confirmToken: preview.confirmToken });
    const cardItem = made.itemIds[0] as string;
    await go('GET', `${B}/decks`);
    expect((await go('GET', `${B}/decks/${deck.id}/queue`)).queue.length).toBeGreaterThan(0);
    await go('POST', `${B}/cards/${cardItem}/0/review`, { id: 'nop-r1', rating: 3 });
    await go('POST', `${B}/cards/${cardItem}/0/review/undo`, { id: 'nop-u1' });
    await go('GET', `${B}/cards/settings`);

    // The graph, views and saved searches.
    await go('GET', `${B}/graph/global`);
    await go('GET', `${B}/graph/local/${typed.id}`);
    const view = await go('POST', `${B}/views`, { name: 'All projects', kind: 'table' }, 201);
    await go('POST', `${B}/views/${view.id}/evaluate`, {});
    await go('POST', `${B}/query/evaluate`, { pageSize: 5 });
    const search = await go('POST', `${B}/saved-searches`, { name: 'Roadmaps', query: { text: 'roadmap' } }, 201);
    await go('POST', `${B}/saved-searches/${search.id}/evaluate`, {});

    // The deck export, in each of its three formats.
    for (const format of ['apkg', 'markdown', 'csv']) {
      const res = await t.call('GET', `${B}/decks/export?format=${format}&deckId=${deck.id}`);
      statuses.push([`GET export ${format}`, res.status]);
      expect(res.status, `export ${format}: ${res.raw.body.slice(0, 120)}`).toBe(200);
    }

    // Everything above answered 2xx, from a Hub that was never told about any provider, and nothing left the machine.
    expect(statuses.length).toBeGreaterThan(35);
    expect(statuses.every(([, status]) => status >= 200 && status < 300)).toBe(true);
    expect(outbound).toEqual([]);
  }, 120_000);
});
