import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildCaptureBody } from '../savesphere/capture/capture-body.js';
import { V, asOwner } from './savesphere-vault-test-helpers.js';
import { startVaultHub } from './savesphere-vault-test-helpers.js';
import type { UploadHub } from './uploads-test-helpers.js';

/**
 * The vault never appears in the Track B surfaces (32-SS5, Milestone 1024, the Structure gate; PD-138, PD-156, PD-247 to PD-251, PD-261): after a vault holds items whose titles and fields carry a marker, the marker and the
 * vault item ids are absent from the Agenda (the task summary and the query that feeds it), the reminders, the cards (decks and queue), the journal, the graph (global and local) and the inbox; every Track B
 * route that is handed a vault id answers `not-found` and writes nothing; and the feed, the reminder, card and completion tables and the audit rows never hold the marker. A positive control (the ordinary
 * task, note and card ARE found everywhere a vault item must not be) proves each probe can see what it looks for. The replica half (both replicas) is in `tests/savesphere-track-b-convergence.spec.ts`.
 */
const MARK = `tbvault${randomBytes(6).toString('hex')}`;
const CONTROL = `tbcontrol${randomBytes(6).toString('hex')}`;
const S = '/savesphere';

let hub: UploadHub;
let vaultIds: string[] = [];
let taskId = '';
let noteId = '';
let sourceId = '';
let cardItemId = '';
let deckId = '';

const owner = (method: string, path: string, body?: unknown) => asOwner(hub, method, path, body);
const sdb = (sql: string): any[] => hub.sdb.db.prepare(sql).all() as any[];

beforeAll(async () => {
  hub = await startVaultHub();
  // Ordinary Track B data (the positive controls).
  const task = await owner('POST', `${S}/items`, { type: 'task', title: `${CONTROL} task` });
  expect(task.status, task.raw.body).toBe(201);
  taskId = task.json.id as string;
  expect((await owner('PUT', `${S}/items/${taskId}/properties/builtin:task:due`, { value: '2026-12-20', basedOnRevision: 0 })).status).toBe(200);
  const note = await owner('POST', `${S}/items`, { type: 'note', title: `${CONTROL} note` });
  noteId = note.json.id as string;
  expect((await owner('POST', `${S}/reminders`, { itemId: noteId, at: '2027-01-10T09:00:00.000Z', id: 'tb-control-rem' })).status).toBe(201);
  await owner('POST', `${S}/journal/open`, { period: 'day', localDate: '2026-12-14' });
  const source = await owner('POST', `${S}/items`, { type: 'note', title: `${CONTROL} source` });
  sourceId = source.json.id as string;
  const built = buildCaptureBody({ text: 'Q: Control question?\nA: control answer' });
  hub.ss!.docs.importUpdates(source.json.id as string, built!.updates, Date.now());
  hub.ss!.docs.materializer.run(source.json.id as string);
  const deck = await owner('POST', `${S}/collections`, { name: `${CONTROL} deck` });
  deckId = deck.json.id as string;
  const preview = await owner('POST', `${S}/cards/make/preview`, { noteId: source.json.id, deckId });
  const made = await owner('POST', `${S}/cards/make/confirm`, { noteId: source.json.id, deckId, confirmToken: preview.json.confirmToken });
  expect(made.status, made.raw.body).toBe(200);
  cardItemId = made.json.itemIds[0] as string;

  // The vault, with items that look like Track B data: a task-ish note with a due field, a reminder-ish secure note.
  expect((await owner('POST', `${V}/create`, {})).status).toBe(200);
  const items = [
    await owner('POST', `${V}/items`, { type: 'credential', title: `${MARK} bank`, fields: { username: `${MARK}-user`, password: `${MARK}-password`, url: `https://${MARK}.example`, notes: `${MARK} due 2026-12-20 remind me` } }),
    await owner('POST', `${V}/items`, { type: 'secure-note', title: `${MARK} Q: card question? A: card answer`, fields: { body: `${MARK} Q: What?\nA: ${MARK}\n\nThe {{c1::${MARK}}} cloze` } }),
    await owner('POST', `${V}/items`, { type: 'id-record', title: `${MARK} passport`, fields: { number: `${MARK}-number`, holder: MARK } }),
  ];
  expect(items.map((i) => i.status)).toEqual([201, 201, 201]);
  vaultIds = items.map((i) => i.json.id as string);
}, 90_000);
afterAll(async () => { await hub.close(); });

/** What must be absent from anything ordinary: the marker and every vault item id. */
function expectClean(text: string, label: string): void {
  expect(text, `${label} holds the marker`).not.toContain(MARK);
  for (const vid of vaultIds) expect(text, `${label} names a vault id`).not.toContain(vid);
}

describe('Track B surfaces never show a vault item', () => {
  it('the agenda (task summary and the query behind it), reminders, cards, journal, graph and inbox hold the ordinary data and none of the vault', async () => {
    const probes: Array<[string, () => ReturnType<typeof owner>, string]> = [
      ['task summary', () => owner('GET', `${S}/tasks/summary`), ''],
      ['agenda query', () => owner('POST', `${S}/query/evaluate`, { pageSize: 200 }), taskId],
      ['reminders', () => owner('GET', `${S}/reminders`), 'tb-control-rem'],
      ['decks', () => owner('GET', `${S}/decks`), deckId],
      ['deck queue', () => owner('GET', `${S}/decks/${deckId}/queue`), cardItemId],
      ['card settings', () => owner('GET', `${S}/cards/settings`), ''],
      ['journal entries', () => owner('GET', `${S}/journal/entries?from=2026-12-01&to=2026-12-31`), '2026-12-14'],
      ['on this day', () => owner('GET', `${S}/journal/on-this-day?today=2027-12-14`), ''],
      ['global graph', () => owner('GET', `${S}/graph/global`), sourceId],
      ['local graph', () => owner('GET', `${S}/graph/local/${sourceId}`), sourceId],
      ['inbox', () => owner('GET', `${S}/inbox`), ''],
      ['inbox count', () => owner('GET', `${S}/inbox/count`), ''],
    ];
    for (const [label, call, control] of probes) {
      const res = await call();
      expect(res.status, `${label}: ${res.raw.body.slice(0, 200)}`).toBe(200);
      expectClean(res.raw.body, label);
      if (control !== '') expect(res.raw.body, `positive control for ${label}`).toContain(control);
    }
  });

  it('every Track B route handed a vault id answers not-found and writes nothing', async () => {
    const tables = ['change_feed', 'reminders', 'task_completions', 'card_state', 'card_reviews', 'items', 'audit_outbox'];
    const count = (): number[] => tables.map((table) => sdb(`SELECT COUNT(*) AS n FROM ${table}`)[0].n as number);
    const before = count();
    for (const vid of vaultIds) {
      const attempts: Array<[string, string, unknown?]> = [
        ['POST', `${S}/tasks/${vid}/complete`, {}], ['POST', `${S}/tasks/${vid}/skip`, {}], ['GET', `${S}/tasks/${vid}/completions`],
        ['POST', `${S}/reminders`, { itemId: vid, at: '2027-01-10T09:00:00.000Z' }],
        ['GET', `${S}/reminders?itemId=${vid}`],
        ['GET', `${S}/graph/local/${vid}`],
        ['POST', `${S}/cards/make/preview`, { noteId: vid, deckId }],
        ['POST', `${S}/cards/${vid}/0/review`, { id: 'vault-r1', rating: 3 }],
        ['PUT', `${S}/items/${vid}/properties/builtin:task:due`, { value: '2026-12-20', basedOnRevision: 0 }],
      ];
      for (const [method, route, body] of attempts) {
        const res = await owner(method, route, body);
        // A list filtered by a vault id is simply empty; every other route is a typed 404 (or a 400 for a property of a type that does not exist for it).
        if (method === 'GET' && route.startsWith(`${S}/reminders?`)) { expect(res.status).toBe(200); expect(res.json.reminders).toEqual([]); continue; }
        expect([404, 400], `${method} ${route} -> ${res.status} ${res.raw.body.slice(0, 160)}`).toContain(res.status);
        expect(res.raw.body).not.toContain(MARK);
      }
    }
    expect(count()).toEqual(before);
  });

  it('the feed, the Track B tables and every audit row never hold the marker or a vault id', () => {
    const dump = [
      JSON.stringify(sdb('SELECT * FROM change_feed')), JSON.stringify(sdb('SELECT * FROM reminders')), JSON.stringify(sdb('SELECT * FROM task_completions')),
      JSON.stringify(sdb('SELECT * FROM card_state')), JSON.stringify(sdb('SELECT * FROM card_reviews')), JSON.stringify(sdb('SELECT * FROM audit_outbox')),
      JSON.stringify(sdb("SELECT * FROM items WHERE type <> 'credential'")),
    ].join('\n');
    expectClean(dump, 'the Track B tables');
    expect(dump, 'positive control: the ordinary task id is in the feed').toContain(taskId);
  });
});
