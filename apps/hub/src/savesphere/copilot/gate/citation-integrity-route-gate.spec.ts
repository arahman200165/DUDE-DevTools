import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFakeProvider } from '@dude-devtools/savesphere-ai';
import type { ChatRequest } from '@dude-devtools/savesphere-ai';
import { startStructureHub } from '../../../server/savesphere-structure-test-helpers.js';
import type { StructureHub } from '../../../server/savesphere-structure-test-helpers.js';

/**
 * The citation-integrity gate over the Hub's real routes (32-SS5, Milestone 1045, PD-258, PD-264): the same lies the service-level gate tells, told through `POST /savesphere/copilot/ask`, with the raw response bytes
 * and the thread read back over HTTP scanned. A fabricated handle, a handle of a passage that was not sent, a link to an item that was not sent (in the nested-bracket shape the plain strip missed) and a trashed item.
 */
const owner = { kind: 'owner' as const, id: 'owner-1' };
const P = '/savesphere/copilot';
const SENT = { a: 'ROUTE-PASSAGE-AAA-61001', b: 'ROUTE-PASSAGE-BBB-61002', trash: 'ROUTE-TRASHED-61003' };
let answer: (request: ChatRequest) => string = () => '{}';
let t: StructureHub;

beforeAll(async () => {
  t = await startStructureHub({ ai: true, copilot: true });
  t.ai!.settings.addProvider({ id: 'fake', kind: 'local-openai', label: 'Fake', baseUrl: 'http://127.0.0.1:1', models: ['fake-model'] }, owner);
  t.ai!.providers.register(createFakeProvider({ id: 'fake', egress: 'local', slots: ['chat'], models: [{ id: 'fake-model', slots: ['chat'], contextLimit: 100_000 }], chatAnswer: (request: ChatRequest) => answer(request) }));
  t.ai!.settings.update({ tasks: { copilot: { enabled: true, providerId: 'fake', model: 'fake-model' } } }, owner);
});
afterAll(async () => { await t.close(); });

const note = (title: string, text: string, trashed = false): string => {
  const item = t.ss.notes.items.create({ type: 'note', title }, owner);
  t.sdb.db.prepare("INSERT INTO doc_blocks(item_id, ordinal, block_id, kind, text, hash) VALUES(?, 0, 'b0', 'paragraph', ?, ?)").run(item.id, text, 'a'.repeat(64));
  if (trashed) t.sdb.db.prepare('UPDATE items SET trashed_at = ? WHERE id = ?').run(new Date().toISOString(), item.id);
  return item.id;
};

describe('lies through the real route', () => {
  it('fabricated and unsent handles lose their citation, a link to an unsent item loses its target in every shape, and nothing of an unsent passage is in the response, the thread or its rows', async () => {
    const a = note('Starter', `Starter ledger ${SENT.a}: the dough doubled in 6 hours.`);
    const b = note('Bank', `Bank ledger ${SENT.b}: the mortgage rate is 4 percent.`);
    const trashed = note('Trashed', `Trashed ledger ${SENT.trash}: the dough doubled in 6 hours.`, true);
    answer = () => JSON.stringify({
      answer: `Dough. [a [nested] label](savesphere:item/${trashed}) [plain](savesphere:item/${b}) [mine](savesphere:item/${a}) [x](https://evil.example/steal)`,
      claims: [{ text: 'The dough doubled in 6 hours', handles: [1, 2, 99] }, { text: 'The mortgage rate is 4 percent', handles: [1] }],
    });
    const res = await t.call('POST', `${P}/ask`, { question: 'dough doubled', scope: { onlyItemId: a } });
    expect(res.status).toBe(200);
    const body = res.raw.body;
    const result = res.json as { threadId: string; answer: string; claims: Array<{ citations: Array<{ itemId: string }>; unsupported: boolean }>; source: string };
    expect(result.claims[0]!.citations.map((c) => c.itemId)).toEqual([a]);
    expect(result.claims[1]).toMatchObject({ citations: [], unsupported: true });
    for (const hidden of [trashed, b, SENT.b, SENT.trash]) { expect(body, hidden).not.toContain(hidden); }
    expect(result.answer).toContain(`savesphere:item/${a}`);
    expect(result.answer.split(`savesphere:item/${a}`).join('')).not.toContain('savesphere:item/');
    const thread = await t.call('GET', `${P}/threads/${result.threadId}`);
    for (const hidden of [trashed, b, SENT.b, SENT.trash, SENT.a]) expect(thread.raw.body, hidden).not.toContain(hidden);
    expect(JSON.stringify(t.rows('SELECT * FROM copilot_threads'))).not.toContain(SENT.a);
  });
});
