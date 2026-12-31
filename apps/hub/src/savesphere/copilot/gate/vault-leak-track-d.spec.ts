import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultNotifyPreferences } from '@dude-devtools/savesphere';
import type { NotifyChannel } from '@dude-devtools/savesphere';
import { SAVESPHERE_SNAPSHOT_SPEC, createScrubbedSnapshotFile } from '../../../backup/snapshot.js';
import { FAKE_SEND_ACCESS_TOKEN, FakeGoogle } from '../../mail/gmail/fake-google.js';
import type { MailSendAccess, OpenedMailSend } from '../../mail/mail-send-access.js';
import { near, queryEmbedder } from '../../ai/hybrid/hybrid-fixture.js';
import { realLibraryLoads, seededVectors } from '../../ai/vectors/vectors-fixture.js';
import { readFeed } from '../../change-feed.js';
import { createNotifyService } from '../../notify/notify-service.js';
import { createDigestService } from '../../notify/digest/digest-service.js';
import { createResurfaceService } from '../../resurface/index.js';
import { loadReplicaPassages } from '../../replica-passages.js';
import { openSummariesFixture } from '../../summaries/summaries-fixture.js';
import type { SummariesFixture } from '../../summaries/summaries-fixture.js';
import { handleOf } from '../copilot-fixture.js';

/**
 * The vault-leak suite for every Track D path (32-SS5, Milestone 1045, PD-264, PD-265), in the house style of `vault-leak-track-c.spec.ts`. `V1` and `V2` are real vault items created through the vault service (their
 * title and body carry a unique sentinel), and `M` is an ordinary note that was asked about, summarized, linked, reminded and given a card, and then MOVED INTO the vault (a `vault_items` row under its id whose ciphertext
 * is its sentinel; its pre-move rows stay, as in the SS4 and Track C suites). Over a world with every Track D task on and a live control note, no sentinel and no vault id may appear in any prompt, answer, citation,
 * thread, summary, related list, resurfaced list, notification count or payload, digest message, ledger, disclosure, audit, queue row, log line, feed row, replica passage or scrubbed backup copy.
 */
const SENT = { v1: 'SENTINEL-VAULT-ONE-90101', v2: 'SENTINEL-VAULT-TWO-90102', m: 'SENTINEL-MOVED-NOTE-90103', mTitle: 'SENTINEL-MOVED-TITLE-90104', mTag: 'sentinel-moved-tag-90105', ctl: 'CONTROL-LIVE-NOTE-90106' };
const DERIVED = { question: 'THREAD-QUESTION-SENTINEL-90107', summary: 'SUMMARY-TEXT-SENTINEL-90108' };
const OWNER = { kind: 'owner' as const, id: 'owner-1' };
const uid = (n: number): string => `01890000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const M = uid(2);
const CTL = uid(1);
const COLL = uid(900);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ADDRESS = 'owner@example.test';

let fx: SummariesFixture | undefined;
const dirs: string[] = [];
afterEach(() => { fx?.close(); fx = undefined; while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true }); vi.restoreAllMocks(); });

async function world() {
  const [Q, FAR] = realLibraryLoads ? (seededVectors(2, 384, 4) as [Float32Array, Float32Array]) : [undefined, undefined];
  // Every question embeds as `Q`, next to M's vector (which outlives the move): the vector leg offers M to every ask, so the vault filter is what keeps it out, not the relevance floor.
  const f = (fx = openSummariesFixture(Q === undefined ? {} : { hybrid: { embedder: queryEmbedder({}, Q) } }));
  const log: string[] = [];
  for (const name of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, name).mockImplementation((...args: unknown[]) => { log.push(args.map(String).join(' ')); });
  f.ai.settings.update({ tasks: { 'resurface-rank': { enabled: true } } } as never, OWNER);
  const stamp = new Date(f.vault.now()).toISOString();
  const old = new Date(f.vault.now() - 90 * DAY).toISOString();
  f.addItem(CTL, { title: 'Control title', tags: ['control-tag'], blocks: [{ blockId: 'c1', text: `ledger ${SENT.ctl} fry the noodles`, ...(FAR === undefined ? {} : { vector: FAR }) }] });
  f.addItem(M, { title: SENT.mTitle, tags: [SENT.mTag], blocks: [{ blockId: 'm1', text: `ledger ${SENT.m} the moved note body`, ...(Q === undefined ? {} : { vector: near(Q, 0.01, 2) }) }] });
  f.addItem(uid(3), { title: 'Second live note', blocks: [{ blockId: 'l1', text: 'another live passage', ...(FAR === undefined ? {} : { vector: near(FAR, 0.2, 3) }) }] });
  f.db.prepare('UPDATE items SET updated_at = ?, created_at = ? WHERE id IN (?, ?, ?)').run(old, old, CTL, M, uid(3));
  f.addCollection(COLL, 'Notebook');
  f.member(CTL, COLL);
  f.member(M, COLL);
  f.link(CTL, M);
  f.link(M, CTL);
  // The owner's reminder and flashcard on M, and a reminder on the control: both are due now.
  for (const [rid, item] of [['r-m', M], ['r-ctl', CTL]] as const) f.db.prepare("INSERT INTO reminders(id, item_id, kind, at, state, updated_at, created_at) VALUES(?, ?, 'custom', ?, 'pending', ?, ?)").run(rid, item, new Date(f.vault.now() - HOUR).toISOString(), stamp, stamp);
  f.db.prepare("INSERT INTO card_state(item_id, ordinal, kind, due, state, updated_at) VALUES(?, 0, 'basic', ?, 'review', ?)").run(M, new Date(f.vault.now() - HOUR).toISOString(), stamp);

  // While M is an ordinary note the owner asks about it, summarizes it and its notebook: these rows are legitimate (and must not outlive the move in any reply).
  f.answer.current = (request) => f.reply({ answer: 'The ledger notes agree.', claims: [{ text: 'ledger the moved note body', handles: [handleOf(request, 'moved note body')] }] });
  const first = await f.service.ask({ question: `ledger ${DERIVED.question}` }, OWNER);
  f.answer.current = f.summaryReply({ summary: `${DERIVED.summary} about ledger notes.`, points: [] });
  await f.summaries.summarize({ kind: 'item', id: M }, OWNER);
  await f.summaries.summarize({ kind: 'collection', id: COLL }, OWNER);
  // THEN M moves into the vault, and V1 and V2 exist.
  f.db.prepare("INSERT INTO vault_items(id, type, revision, title_nonce, title_ciphertext, nonce, ciphertext, created_at, updated_at) VALUES(?, 'secure-note', 1, zeroblob(24), zeroblob(16), zeroblob(24), ?, 't', 't')").run(M, Buffer.from(`${SENT.m} ${SENT.mTitle}`));
  f.vault.vault.create(f.vault.caller());
  const v1 = f.vault.vault.createItem(OWNER, { type: 'secure-note', title: `${SENT.v1} title`, fields: { body: `${SENT.v1} ledger body` } });
  const v2 = f.vault.vault.createItem(OWNER, { type: 'secure-note', title: `${SENT.v2} title`, fields: { body: `${SENT.v2} ledger body` } });
  f.prompts.length = 0; // from here on, every call is post-move
  const callsBefore = f.provider.calls.length;
  return { f, log, first, v1: v1.id, v2: v2.id, callsBefore, Q, FAR };
}
type World = Awaited<ReturnType<typeof world>>;

const everything = (w: World): string => JSON.stringify([
  w.f.rows('SELECT * FROM ai_disclosures'), w.f.rows('SELECT * FROM ai_ledger'), w.f.rows('SELECT * FROM copilot_threads'), w.f.rows('SELECT * FROM audit_outbox'),
  w.f.rows('SELECT payload_json, idempotency_key, result_json, last_error FROM jobs'), w.f.rows("SELECT * FROM settings WHERE key NOT LIKE 'doc:%'"), readFeed(w.f.db, 0, 1000), w.log,
]);
const POST_MOVE_FORBIDDEN = (w: World): string[] => [SENT.v1, SENT.v2, SENT.m, SENT.mTitle, SENT.mTag, w.v1, w.v2, M];
const CLOSED = (error: unknown): string => (error instanceof Error && 'reason' in error ? String((error as { reason: unknown }).reason) : error instanceof Error && 'code' in error ? String((error as { code: unknown }).code) : `other:${String(error)}`);
const refused = async (work: () => Promise<unknown> | unknown): Promise<string> => { try { await work(); return 'ok'; } catch (e) { return CLOSED(e); } };

describe('Copilot: ask, preview and threads', () => {
  it('a question after the move retrieves the live note only; the prompt, the answer, the citations, the preview and every thread hold no vault text, title, tag or id', async () => {
    const w = await world();
    const { f } = w;
    if (w.Q !== undefined) expect(f.store.knn(w.Q, 1)[0]?.itemId).toBe(M);
    f.answer.current = (request) => f.reply({ answer: 'Noodles.', claims: [{ text: 'fry the noodles', handles: [handleOf(request, 'fry the noodles')] }, { text: 'the moved note body', handles: [1, 2, 3] }] });
    const result = await f.service.ask({ question: 'ledger' }, OWNER);
    const preview = await f.service.preview({ question: 'ledger' });
    const scoped = await f.service.ask({ question: 'ledger', scope: { onlyItemId: CTL } }, OWNER); // linked to M: M is a linked neighbour, never read
    expect(f.prompts.map((p) => p.messages.map((m) => m.content).join('\n')).join('\n')).toContain(SENT.ctl);
    const out = JSON.stringify([f.prompts, result, preview, scoped, f.service.listThreads(), f.service.getThread(w.first.threadId), f.service.getThread(result.threadId)]);
    for (const text of POST_MOVE_FORBIDDEN(w)) expect(out, text).not.toContain(text);
    // The scoped thread names the live item only, and an explicit ask about the moved item is refused as not found: it has no readable row.
    expect(w.f.service.getThread(w.first.threadId).messages[0]!.claims.flatMap((c) => c.citations).map((c) => c.itemId)).not.toContain(M);
    expect(await refused(() => f.service.ask({ question: 'ledger', allowGeneralKnowledge: true, scope: { onlyItemId: M } }, OWNER))).not.toBe('ok');
    expect(await refused(() => f.service.ask({ question: 'ledger', scope: { onlyItemId: w.v1 } }, OWNER))).not.toBe('ok');
    expect(f.prompts.length).toBe(2); // the two answered asks only
  });
});

describe('summaries and related items', () => {
  it('a moved or vault target is refused with no provider call; a notebook summary after the move reads the live note only; stored rows of the moved note are not returned; related never lists it', async () => {
    const w = await world();
    const { f } = w;
    const calls = f.provider.calls.length;
    for (const id of [M, w.v1, w.v2]) expect(await refused(() => f.summaries.summarize({ kind: 'item', id }, OWNER)), id).not.toBe('ok');
    for (const id of [M, w.v1]) expect(await refused(() => Promise.resolve(f.summaries.preview({ kind: 'item', id }))), id).not.toBe('ok');
    expect(f.provider.calls.length).toBe(calls);
    f.answer.current = (request) => f.summaryReply({ summary: 'Noodles in the notebook.', points: [{ text: 'fry the noodles', handles: [handleOf(request, 'fry the noodles')] }] });
    const notebook = await f.summaries.summarize({ kind: 'collection', id: COLL }, OWNER);
    const prompt = f.prompts.map((p) => p.messages.map((m) => m.content).join('\n')).join('\n');
    expect(prompt).toContain(SENT.ctl);
    for (const text of [SENT.m, SENT.mTitle, M]) expect(prompt, text).not.toContain(text);
    expect(notebook.summary.covered.items).toBe(1);
    // The stored summary of the moved item and the pre-move notebook summary's citation to it are not returned.
    expect(f.summaries.get('item', M).summary).toBeNull();
    const stored = f.summaries.get('collection', COLL).summary;
    expect(JSON.stringify(stored)).not.toContain(M);
    // Related: the control links to M both ways and M is its nearest vector: still not listed. Related of M itself is not available.
    const related = await f.related.related(CTL);
    expect(JSON.stringify(related)).not.toContain(M);
    expect(JSON.stringify(related)).not.toContain(SENT.mTitle);
    expect(await refused(() => f.related.related(M))).not.toBe('ok');
    expect(await refused(() => f.related.related(w.v1))).not.toBe('ok');
    const out = JSON.stringify([f.prompts, notebook, stored]);
    for (const text of POST_MOVE_FORBIDDEN(w)) expect(out, text).not.toContain(text);
  });
});

describe('resurfacing, counts, the notification preview and the digest', () => {
  it('the Home list, the Review list and the re-rank never name M or a vault item; the due counts hold only the control note; the preview payload and the digest message are content-free and count the control only', async () => {
    const w = await world();
    const { f } = w;
    const resurface = createResurfaceService({ ctx: f.notes.ctx, items: f.notes.items, ai: f.ai, vectors: f.store });
    const lists = [resurface.list('home'), resurface.list('review')];
    expect(lists[0]!.candidates.map((c) => c.itemId)).toContain(CTL); // a live, stale, reminded note surfaces: the silence for M is the guard
    for (const list of lists) for (const text of POST_MOVE_FORBIDDEN(w)) expect(JSON.stringify(list), text).not.toContain(text);
    if (realLibraryLoads) expect(lists[0]!.rerank).toBe('applied');
    expect(await refused(() => resurface.act(M, { action: 'dismiss' } as never, OWNER))).not.toBe('ok'); // an owner choice on a vault item is not recorded either

    const prefs = defaultNotifyPreferences();
    const counts: Record<string, unknown> = {};
    for (const channel of ['in-app', 'desktop-toast', 'android-notification', 'email-digest'] as NotifyChannel[]) counts[channel] = resurface.dueCounts({ prefs, channel, tz: 'UTC' });
    for (const channel of ['in-app', 'desktop-toast', 'android-notification'] as NotifyChannel[]) expect((counts[channel] as { counts: Record<string, number> }).counts['reminder'], channel).toBe(1); // r-ctl only, never r-m
    expect((counts['in-app'] as { counts: Record<string, number> }).counts['cards'] ?? 0).toBe(0); // the card of M is not counted
    for (const text of POST_MOVE_FORBIDDEN(w)) expect(JSON.stringify(counts), text).not.toContain(text);

    const notify = createNotifyService({ ctx: f.notes.ctx });
    const preview = notify.test({ channel: 'desktop-toast', kind: 'reminder', count: 3 }, OWNER);
    for (const text of [...POST_MOVE_FORBIDDEN(w), SENT.ctl, 'Control title']) expect(JSON.stringify(preview), text).not.toContain(text);

    // The digest, through the real service and a fake Gmail: one message, one reminder (the control's), no title, no id, nothing of M.
    const google = new FakeGoogle();
    google.email = ADDRESS;
    const grants = new Set(['g1']);
    const access: MailSendAccess = {
      hasSendGrant: (id) => grants.has(id),
      startConsent: () => { throw new Error('not used'); },
      revoke: () => Promise.resolve({ providerRevoked: false }),
      open: (): Promise<OpenedMailSend> => Promise.resolve({ provider: 'gmail', address: ADDRESS, getToken: () => Promise.resolve(FAKE_SEND_ACCESS_TOKEN), apiBase: 'https://gmail.googleapis.com/gmail/v1/users/me', fetch: google.fetch }),
    };
    const digest = createDigestService({
      ctx: f.notes.ctx, resurface, notify, gmail: { send: access, list: () => ({ connections: [{ id: 'g1', accountHint: 'o***@example.test' }] }) },
      hubUrl: () => 'https://hub.example.test', random: (size) => Buffer.alloc(size, 7),
    });
    digest.update({ enabled: true, cadence: 'daily', time: '08:00', weekday: 1, accountId: 'g1' }, OWNER);
    f.vault.advance(9 * HOUR);
    expect(await digest.runDue()).toEqual({ outcome: 'sent' });
    expect(google.sent).toHaveLength(1);
    const raw = Buffer.from(google.sent[0]!.raw, 'base64url').toString('utf8');
    const decoded = [...raw.matchAll(/base64\r\n\r\n([A-Za-z0-9+/=\r\n]+?)\r\n--/g)].map((m) => Buffer.from(m[1]!.replace(/\r\n/g, ''), 'base64').toString('utf8')).join('\n');
    expect(decoded).toContain('1 reminder is due');
    for (const text of [...POST_MOVE_FORBIDDEN(w), SENT.ctl, 'Control title', 'control-tag']) { expect(raw, text).not.toContain(text); expect(decoded, text).not.toContain(text); }
  });
});

describe('what the Track D paths keep, feed and copy', () => {
  it('the ledger, disclosure rows, threads, summaries, audit trail, queue, settings, logs, replica feed and replica passages hold no vault sentinel or id after every path ran', async () => {
    const w = await world();
    const { f } = w;
    f.answer.current = (request) => f.reply({ answer: 'Noodles.', claims: [{ text: 'fry the noodles', handles: [handleOf(request, 'fry the noodles')] }] });
    await f.service.ask({ question: 'ledger' }, OWNER);
    f.answer.current = f.summaryReply({ summary: 'Noodles.', points: [] });
    await f.summaries.summarize({ kind: 'item', id: CTL }, OWNER);
    await f.summaries.summarize({ kind: 'item', id: M }, OWNER).catch(() => undefined);
    await f.related.related(CTL);
    // A broker call that names the vault is refused and recorded as a refusal, with no content.
    await f.ai.broker.chat({ task: 'copilot', itemIds: [M] }, { messages: [{ role: 'user', content: 'x' }] }).then(() => 'ok', (e: { code: string }) => e.code);
    await f.ai.broker.chat({ task: 'summaries', itemIds: [w.v1] }, { messages: [{ role: 'user', content: 'x' }] }).then(() => 'ok', (e: { code: string }) => e.code);
    expect(f.rows<{ outcome: string }>('SELECT outcome FROM ai_disclosures').filter((r) => r.outcome === 'refused:vault').length).toBeGreaterThanOrEqual(2);
    expect(f.provider.calls.length - w.callsBefore).toBe(2); // only the two live calls reached the provider

    const kept = everything(w);
    // Post-move rows hold no vault text; ids of M may sit in pre-move rows (the legitimate ones), so the strings are checked, and the V ids always.
    for (const text of [SENT.v1, SENT.v2, SENT.m, SENT.mTitle, SENT.mTag, w.v1, w.v2]) expect(kept, text).not.toContain(text);
    for (const row of f.rows<{ id: string; points: string; summary: string }>('SELECT id, points, summary FROM summaries')) for (const text of [SENT.m, SENT.mTitle, w.v1]) expect(JSON.stringify(row)).not.toContain(text);
    // Audit rows of the real vault service: the V items were created with sentinel titles and bodies, and none of it is in the trail.
    expect(f.rows<{ event: string }>('SELECT event FROM audit_outbox').some((r) => r.event.startsWith('savesphere.vault-'))).toBe(true);
    // The replica feed: ids and revisions only, none of V; replica passages answer "missing" for V1 and V2.
    expect(JSON.stringify(readFeed(f.db, 0, 1000))).not.toContain(w.v1);
    expect(loadReplicaPassages(f.db, [w.v1, w.v2]).found).toEqual([]);
    expect(f.rows('SELECT * FROM change_feed WHERE entity_id IN (?, ?)', w.v1, w.v2)).toEqual([]);
    // The live note does show in the Track D records (so the scans above are not vacuous).
    expect(JSON.stringify(f.rows('SELECT * FROM copilot_threads'))).toContain(CTL);
  });

  it('a scrubbed backup copy carries no thread question, no summary text, no ledger row and no vault sentinel, while the live database does carry them', async () => {
    const w = await world();
    const { f } = w;
    f.answer.current = f.summaryReply({ summary: `${DERIVED.summary} about the control note.`, points: [] });
    await f.summaries.summarize({ kind: 'item', id: CTL }, OWNER);
    f.answer.current = f.reply({ answer: 'Noodles.', claims: [] });
    await f.service.ask({ question: `ledger ${DERIVED.question}` }, OWNER);
    const live = JSON.stringify([f.rows('SELECT * FROM copilot_threads'), f.rows('SELECT * FROM summaries')]);
    expect(live).toContain(DERIVED.question);
    expect(live).toContain(DERIVED.summary);
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ss-vault-d-'));
    dirs.push(dir);
    const copy = await createScrubbedSnapshotFile(f.db, path.join(dir, 'work'), SAVESPHERE_SNAPSHOT_SPEC);
    try {
      const bytes = readFileSync(copy.file).toString('latin1');
      // (The vault's own encrypted rows, with their ids, are part of a backup by design: only plaintext and derived content is checked.)
      for (const text of [DERIVED.question, DERIVED.summary, SENT.v1, SENT.v2]) expect(bytes, text).not.toContain(text);
    } finally { rmSync(copy.file, { force: true }); }
  });
});
