import { describe, expect, it, vi } from 'vitest';
import { MIRROR_TEST_ROOT, NB1, ITEM1, createServiceKit, payload } from './mirror-test-kit';
import { parseConfirmParams, parseInitialSyncParams, parsePreviewParams, parsePushPayload, parseRevokeParams, parseScope } from './mirror-validation';

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() }, app: { getPath: () => 'C:\\userdata' }, BrowserWindow: class {}, shell: { trashItem: vi.fn() } }));

const hostile: unknown[] = [undefined, null, 5, 'x', true, [], [1], () => 1, Symbol('s'), { __proto__: { all: true } }];

describe('mirror argument validation', () => {
  it('parses a valid scope and refuses everything else', () => {
    expect(parseScope({ all: true })).toEqual({ all: true });
    expect(parseScope({ notebookIds: [NB1, NB1] })).toEqual({ notebookIds: [NB1] });
    for (const bad of [...hostile, {}, { all: false }, { all: true, notebookIds: [NB1] }, { notebookIds: [] }, { notebookIds: ['../x'] }, { notebookIds: [NB1], extra: 1 }, { notebookIds: Array.from({ length: 501 }, (_, i) => `nb-${String(i).padStart(8, '0')}`) }]) expect(parseScope(bad)).toBeNull();
  });

  it('parses preview, confirm, revoke and initial sync strictly', () => {
    expect(parsePreviewParams({ rootPath: MIRROR_TEST_ROOT, scope: { all: true } })).toEqual({ rootPath: MIRROR_TEST_ROOT, scope: { all: true } });
    for (const bad of [...hostile, { rootPath: '', scope: { all: true } }, { rootPath: MIRROR_TEST_ROOT }, { rootPath: 5, scope: { all: true } }, { rootPath: MIRROR_TEST_ROOT, scope: { all: true }, extra: 1 }, { rootPath: 'x'.repeat(2000), scope: { all: true } }]) expect(parsePreviewParams(bad)).toBeNull();
    expect(parseConfirmParams({ token: 'abcdefgh' })).toEqual({ token: 'abcdefgh' });
    for (const bad of [...hostile, { token: '' }, { token: 'short' }, { token: 5 }, { token: 'abcdefgh', x: 1 }]) expect(parseConfirmParams(bad)).toBeNull();
    expect(parseRevokeParams({ grantId: 'grant-1' })).toEqual({ grantId: 'grant-1' });
    for (const bad of [...hostile, { grantId: '../x' }, { grantId: '' }, { grantId: 'a/b' }, { grantId: 'grant-1', x: 1 }]) expect(parseRevokeParams(bad)).toBeNull();
    expect(parseInitialSyncParams({ grantId: 'grant-1' })).toEqual({ grantId: 'grant-1', limit: 50, restart: false });
    expect(parseInitialSyncParams({ grantId: 'grant-1', limit: 100, restart: true, completedThrough: ITEM1 })).toEqual({ grantId: 'grant-1', limit: 100, restart: true, completedThrough: ITEM1 });
    for (const bad of [...hostile, { grantId: 'grant-1', limit: 0 }, { grantId: 'grant-1', limit: 101 }, { grantId: 'grant-1', limit: 1.5 }, { grantId: 'grant-1', restart: 'yes' }, { grantId: 'grant-1', completedThrough: '../x' }]) expect(parseInitialSyncParams(bad)).toBeNull();
  });

  it('parses a valid push payload and refuses unknown keys, wrong types and oversize values', () => {
    expect(parsePushPayload(payload())?.itemId).toBe(ITEM1);
    // File items are mirrored since Milestone 1096; the other item types still are not.
    expect(parsePushPayload({ ...payload(), type: 'file' })?.type).toBe('file');
    const base = payload();
    const bads: unknown[] = [
      ...hostile, { ...base, extra: 1 }, { ...base, type: 'password' }, { ...base, type: 'task' }, { ...base, itemId: '../etc' }, { ...base, itemId: 'a'.repeat(200) }, { ...base, trashed: 'no' }, { ...base, body: 5 },
      { ...base, body: 'x'.repeat(8_000_001) }, { ...base, title: 't'.repeat(1001) }, { ...base, tags: [5] }, { ...base, tags: Array.from({ length: 201 }, () => 't') }, { ...base, collectionIds: ['../x'] },
      { ...base, notebooks: [{ id: NB1, name: 'n', parentId: null, extra: 1 }] }, { ...base, notebooks: [{ id: NB1, name: 5, parentId: null }] }, { ...base, notebooks: [{ id: NB1, name: 'n', parentId: '../x' }] },
      { ...base, attachments: [{ id: ITEM1, sha256: 'ZZ', name: 'a', size: 1 }] }, { ...base, attachments: [{ id: ITEM1, sha256: 'a'.repeat(64), name: 'a', size: -1 }] }, { ...base, attachments: [{ id: ITEM1, sha256: 'a'.repeat(64), name: 'a', size: 1, extra: 1 }] },
      { ...base, url: 5 }, { ...base, created: 5 },
    ];
    for (const bad of bads) expect(parsePushPayload(bad)).toBeNull();
  });
});

describe('mirror IPC handlers', () => {
  async function handlers() {
    const { createMirrorHandlers } = await import('./mirror-bridge');
    const kit = createServiceKit();
    return { h: createMirrorHandlers(kit.service), kit };
  }

  it('refuses wrong arity and invalid arguments with the fixed bad-request sentence and runs nothing', async () => {
    const { h, kit } = await handlers();
    const bad = { ok: false, error: { code: 'bad-request', message: 'That request was not valid.' } };
    expect(await h.status([1])).toEqual(bad);
    expect(await h.preview(1, [])).toEqual(bad);
    expect(await h.preview(1, [{ rootPath: MIRROR_TEST_ROOT, scope: { all: true } }, 'extra'])).toEqual(bad);
    expect(await h.confirm(1, [{ token: 5 }])).toEqual(bad);
    expect(await h.revoke([{ grantId: '../x' }])).toEqual(bad);
    expect(await h.pushItem([{ ...payload(), body: 5 }])).toEqual(bad);
    expect(await h.initialSync([null])).toEqual(bad);
    expect(kit.mem.calls).toEqual([]);
    expect(kit.stored.saves).toBe(0);
  });

  it('wraps a service refusal as a closed code with a fixed sentence and no path', async () => {
    const { h } = await handlers();
    const result = await h.confirm(1, [{ token: 'no-such-token' }]);
    expect(result).toEqual({ ok: false, error: { code: 'confirmation-required', message: 'Preview the folder first. The preview expired or was already used.' } });
    const unknown = await h.revoke([{ grantId: 'nope' }]);
    expect(JSON.stringify(unknown)).not.toContain(MIRROR_TEST_ROOT);
  });

  it('runs preview then confirm through the envelope', async () => {
    const { h, kit } = await handlers();
    const preview = await h.preview(3, [{ rootPath: MIRROR_TEST_ROOT, scope: { all: true } }]);
    expect(preview.ok).toBe(true);
    if (!preview.ok) return;
    const confirmed = await h.confirm(3, [{ token: preview.result.token }]);
    expect(confirmed.ok).toBe(true);
    expect(kit.stored.grants).toHaveLength(1);
  });

  it('an unexpected failure becomes the fixed unavailable sentence, never the error text', async () => {
    const { mirrorEnvelope } = await import('./mirror-bridge');
    const result = await mirrorEnvelope(async () => { throw new Error(`secret C:\\Users\\me\\x`); });
    expect(result).toEqual({ ok: false, error: { code: 'unavailable', message: 'The Markdown mirror is not available.' } });
  });
});

describe('the stored grant doc', () => {
  it('decodes well-formed grants and drops anything else, never inventing authority', async () => {
    const { decodeMirrorGrants, MIRROR_GRANTS_MAX } = await import('./agent-mirror-port');
    const good = { id: 'g1', root: MIRROR_TEST_ROOT, folderName: 'mirror', scope: { all: true }, grantedAt: '2026-12-09T10:00:00Z' };
    expect(decodeMirrorGrants({ version: 1, grants: [good] })).toEqual([good]);
    expect(decodeMirrorGrants({ version: 2, grants: [good] })).toBeNull();
    expect(decodeMirrorGrants(null)).toBeNull();
    const dropped = decodeMirrorGrants({ version: 1, grants: [{ ...good, id: '../x' }, { ...good, root: '' }, { ...good, scope: {} }, { ...good, scope: { notebookIds: [] } }, { ...good, scope: null }, 5, null, good] });
    expect(dropped).toEqual([good]);
    expect(decodeMirrorGrants({ version: 1, grants: Array.from({ length: 20 }, () => good) })).toHaveLength(MIRROR_GRANTS_MAX);
  });
});

describe('incoming argument validation (Milestone 920)', () => {
  const id = '00000000-0000-4000-8000-000000000000';
  it('parses a result strictly: a closed set of outcomes, bounded strings, no unknown key', async () => {
    const { parseIncomingResult, parseTakeParams, parseAttentionParams, parseShowConflictParams } = await import('./mirror-validation');
    expect(parseIncomingResult({ eventId: id, outcome: 'applied', itemId: ITEM1, base: 'b', frontMatterRaw: null })).toEqual({ eventId: id, outcome: 'applied', itemId: ITEM1, base: 'b', frontMatterRaw: null });
    expect(parseIncomingResult({ eventId: id, outcome: 'created', itemId: ITEM1, base: '', frontMatterRaw: 'x: 1', warning: 'front-matter-refused' })?.outcome).toBe('created');
    expect(parseIncomingResult({ eventId: id, outcome: 'trashed', itemId: ITEM1 })).toEqual({ eventId: id, outcome: 'trashed', itemId: ITEM1 });
    expect(parseIncomingResult({ eventId: id, outcome: 'conflict', itemId: ITEM1 })?.outcome).toBe('conflict');
    expect(parseIncomingResult({ eventId: id, outcome: 'ignored' })).toEqual({ eventId: id, outcome: 'ignored' });
    expect(parseIncomingResult({ eventId: id, outcome: 'refused', reason: 'too-large' })).toEqual({ eventId: id, outcome: 'refused', reason: 'too-large' });
    const bads: unknown[] = [
      ...hostile, { eventId: id }, { eventId: '../x', outcome: 'ignored' }, { eventId: id, outcome: 'delete' }, { eventId: id, outcome: 'ignored', extra: 1 }, { eventId: id, outcome: 'refused', reason: 'because' },
      { eventId: id, outcome: 'applied', itemId: '../x', base: 'b', frontMatterRaw: null }, { eventId: id, outcome: 'applied', itemId: ITEM1, base: 5, frontMatterRaw: null }, { eventId: id, outcome: 'applied', itemId: ITEM1, base: 'x'.repeat(2 * 1024 * 1024 + 1), frontMatterRaw: null },
      { eventId: id, outcome: 'applied', itemId: ITEM1, base: 'b', frontMatterRaw: 'x'.repeat(65_537) }, { eventId: id, outcome: 'applied', itemId: ITEM1, base: 'b', frontMatterRaw: null, warning: 'nope' }, { eventId: id, outcome: 'applied', itemId: ITEM1, base: 'b' },
      { eventId: id, outcome: 'trashed', itemId: ITEM1, path: 'C:\\x' },
    ];
    for (const bad of bads) expect(parseIncomingResult(bad)).toBeNull();
    expect(parseTakeParams(undefined)).toEqual({ limit: 20 });
    expect(parseTakeParams({ limit: 50 })).toEqual({ limit: 50 });
    for (const bad of [null, 5, [], { limit: 0 }, { limit: 51 }, { limit: 'x' }, { other: 1 }]) expect(parseTakeParams(bad)).toBeNull();
    expect(parseAttentionParams({ grantId: 'grant-1' })).toEqual({ grantId: 'grant-1', limit: 20 });
    for (const bad of [...hostile, { grantId: '../x' }, { grantId: 'grant-1', limit: 51 }]) expect(parseAttentionParams(bad)).toBeNull();
    expect(parseShowConflictParams({ grantId: 'grant-1', itemId: ITEM1 })).toEqual({ grantId: 'grant-1', itemId: ITEM1 });
    for (const bad of [...hostile, { grantId: 'grant-1' }, { grantId: 'grant-1', itemId: '../x' }, { grantId: 'grant-1', itemId: ITEM1, path: 'a' }]) expect(parseShowConflictParams(bad)).toBeNull();
  });

  it('the attention list and the conflict file come from the journal; the renderer supplies no path', async () => {
    const { createMirrorHandlers } = await import('./mirror-bridge');
    const kit = createServiceKit();
    const shown: string[] = [];
    const h = createMirrorHandlers(kit.service, undefined, (p) => { shown.push(p); });
    const preview = await h.preview(1, [{ rootPath: MIRROR_TEST_ROOT, scope: { all: true } }]);
    if (!preview.ok) throw new Error('preview');
    await h.confirm(1, [{ token: preview.result.token }]);
    const grantId = kit.stored.grants[0]!.id;
    kit.mem.put('Work/a.md', 'x');
    kit.mem.put('Work/a (conflict PC 2026-12-09 1000).md', 'theirs');
    kit.journal.rows.set(`${grantId}\u0000${ITEM1}`, { itemId: ITEM1, path: 'Work/a.md', textHash: 'a'.repeat(64), frontMatterRaw: null, writtenAt: 5, state: 'needs-attention', reason: 'conflict', conflictPath: 'Work/a (conflict PC 2026-12-09 1000).md', conflictHash: 'b'.repeat(64) });
    const list = await h.listAttention([{ grantId }]);
    expect(list).toEqual({ ok: true, result: { entries: [{ itemId: ITEM1, path: 'Work/a.md', reason: 'conflict', conflictPath: 'Work/a (conflict PC 2026-12-09 1000).md', at: new Date(5).toISOString() }], total: 1 } });
    expect(await h.showConflict([{ grantId, itemId: ITEM1 }])).toEqual({ ok: true, result: { shown: true } });
    expect(shown).toHaveLength(1);
    expect(shown[0]).toContain('conflict PC');
    // a missing conflict file shows nothing; an unknown grant is not found
    kit.mem.entries.delete(kit.mem.abs('Work/a (conflict PC 2026-12-09 1000).md'));
    expect(await h.showConflict([{ grantId, itemId: ITEM1 }])).toEqual({ ok: true, result: { shown: false } });
    expect((await h.listAttention([{ grantId: 'nope' }])).ok).toBe(false);
    const status = await h.status([]);
    expect(status.ok && status.result.grants[0]).toMatchObject({ conflicts: 1, needsAttention: 1, gone: 0, tooLarge: 0 });
  });
});
