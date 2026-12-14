import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ensureLayout } from '../config/data-dir.js';
import { createLocalBlobStore } from '../blobs/local-blob-store.js';
import { buildCaptureBody } from '../savesphere/capture/capture-body.js';
import { listAudit } from '../security/audit.js';
import { B, reasonOf, startStructureHub } from './savesphere-structure-test-helpers.js';
import type { StructureHub } from './savesphere-structure-test-helpers.js';

/**
 * The flashcard deck export route (32-SS5, Milestone 1019, PD-250) against the real Hub over a real savesphere.db and a real blob store: credentials (owner only; device 403; anonymous 401), the three formats as attachments
 * with `no-store`, the closed refusals (404 unknown deck, 400 bad format, 409 unavailable without a scratch directory), the temp file removed after the download, and the ids-only audit row. The exporter itself is
 * specced in `savesphere/srs/anki/deck-export.spec.ts`.
 */
let t: StructureHub;
let bare: StructureHub;
let root = '';
let dir = '';
beforeAll(async () => {
  root = mkdtempSync(path.join(os.tmpdir(), 'deck-export-route-'));
  dir = path.join(root, 'exports', 'decks');
  t = await startStructureHub({ blobs: createLocalBlobStore(ensureLayout(path.join(root, 'blobs'))), decksExportDir: dir });
  bare = await startStructureHub();
});
afterAll(async () => { await t.close(); await bare.close(); rmSync(root, { recursive: true, force: true }); });

const GONE = '0198f8a0-0000-7000-8000-000000000000';
const TEXT = 'Q: =1+1 secret question?\nA: 4\n\nThe {{c1::heart}} pumps {{c2::blood}}.';

async function deckWithCards(): Promise<{ deckId: string; deckName: string }> {
  const note = await t.ok('POST', `${B}/items`, { type: 'note', title: 'Biology secret title' }, 201);
  const built = buildCaptureBody({ text: TEXT });
  t.ss.docs.importUpdates(note.id, built!.updates, Date.now());
  t.ss.docs.materializer.run(note.id);
  const deckName = `Secret deck ${Math.random().toString(36).slice(2, 7)}`;
  const deck = await t.ok('POST', `${B}/collections`, { name: deckName }, 201);
  const preview = await t.ok('POST', `${B}/cards/make/preview`, { noteId: note.id, deckId: deck.id });
  await t.ok('POST', `${B}/cards/make/confirm`, { noteId: note.id, deckId: deck.id, confirmToken: preview.confirmToken });
  return { deckId: deck.id, deckName };
}
const header = (res: { raw: { headers: Record<string, string | string[] | undefined> } }, name: string): string => String(res.raw.headers[name] ?? '');
const gone = async (): Promise<boolean> => {
  for (let i = 0; i < 40; i++) { if (!existsSync(dir) || readdirSync(dir).length === 0) return true; await new Promise((r) => { setTimeout(r, 25); }); }
  return false;
};

describe('GET /savesphere/decks/export', () => {
  it('refuses anonymous (401) and a device token (403) and accepts the owner cookie and bearer', async () => {
    const { deckId } = await deckWithCards();
    const before = listAudit(t.h.hub.hub.db, { limit: 500 }).filter((row) => row.event === 'savesphere.deck-exported').length;
    expect((await t.h.call('GET', `/savesphere/decks/export?format=csv&deckId=${deckId}`, { noOrigin: true })).status).toBe(401);
    expect((await t.h.call('GET', `/savesphere/decks/export?format=csv&deckId=${deckId}`, { bearer: t.device, noOrigin: true })).status).toBe(403);
    expect(listAudit(t.h.hub.hub.db, { limit: 500 }).filter((row) => row.event === 'savesphere.deck-exported')).toHaveLength(before);
    expect((await t.call('GET', `${B}/decks/export?format=csv&deckId=${deckId}`)).status).toBe(200);
    expect((await t.h.call('GET', `/savesphere/decks/export?format=csv&deckId=${deckId}`, { bearer: t.bearer, noOrigin: true })).status).toBe(200);
    expect(await gone()).toBe(true);
  });

  it('streams each format as an attachment with no-store, then removes the temp file', async () => {
    const { deckId } = await deckWithCards();
    const csv = await t.call('GET', `${B}/decks/export?format=csv&deckId=${deckId}`);
    expect(csv.status).toBe(200);
    expect(header(csv, 'content-type')).toMatch(/^text\/csv/);
    expect(header(csv, 'cache-control')).toBe('no-store');
    expect(header(csv, 'content-disposition')).toMatch(/^attachment; filename="dude-secret-deck-[a-z0-9]+-\d{8}\.csv"$/);
    expect(csv.raw.body.startsWith('front,back,deck,tags\r\n')).toBe(true);
    // The card whose text begins with a formula character is neutralised.
    expect(csv.raw.body).toContain("'=1+1");
    const md = await t.call('GET', `${B}/decks/export?format=markdown&deckId=${deckId}`);
    expect(md.status).toBe(200);
    expect(header(md, 'content-type')).toMatch(/^text\/markdown/);
    expect(md.raw.body).toMatch(/^# Secret deck /);
    expect(md.raw.body).toContain('{{c1::heart}}');
    const apkg = await t.call('GET', `${B}/decks/export?format=apkg`);
    expect(apkg.status).toBe(200);
    expect(header(apkg, 'content-type')).toBe('application/octet-stream');
    expect(header(apkg, 'content-disposition')).toMatch(/filename="dude-all-decks-\d{8}\.apkg"/);
    expect(apkg.raw.body.startsWith('PK')).toBe(true);
    expect(Number(header(apkg, 'content-length'))).toBeGreaterThan(100);
    expect(await gone()).toBe(true);
  });

  it('answers the closed refusals: unknown deck 404, bad or missing format 400, no scratch directory 409', async () => {
    const unknown = await t.call('GET', `${B}/decks/export?format=csv&deckId=${GONE}`);
    expect([unknown.status, reasonOf(unknown)]).toEqual([404, 'not-found']);
    expect(header(unknown, 'cache-control')).toBe('no-store');
    expect((await t.call('GET', `${B}/decks/export?format=zip`)).status).toBe(400);
    expect((await t.call('GET', `${B}/decks/export`)).status).toBe(400);
    expect((await t.call('GET', `${B}/decks/export?format=csv&deckId=not%20an%20id`)).status).toBe(400);
    expect((await t.call('GET', `${B}/decks/export?format=csv&extra=1`)).status).toBe(400);
    const off = await bare.call('GET', `${B}/decks/export?format=csv`);
    expect([off.status, reasonOf(off)]).toEqual([409, 'unavailable']);
  });

  it('audits ids, the format and counts only: never a deck name or a card text', async () => {
    const { deckId, deckName } = await deckWithCards();
    expect((await t.call('GET', `${B}/decks/export?format=markdown&deckId=${deckId}`)).status).toBe(200);
    const rows = listAudit(t.h.hub.hub.db, { limit: 500 }).filter((row) => row.event === 'savesphere.deck-exported' && JSON.stringify(row).includes(deckId));
    expect(rows).toHaveLength(1);
    const text = JSON.stringify(rows[0]);
    expect(text).toContain('markdown');
    expect(text).not.toContain(deckName);
    expect(text).not.toContain('heart');
    expect(text).not.toContain('Biology');
    expect(await gone()).toBe(true);
  });
});
