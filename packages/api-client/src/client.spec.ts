import { describe, it, expect } from 'vitest';
import { createHubClient } from './client.js';
import { HubApiError, HubProtocolError, isHubTransferredError } from './errors.js';
import type { HubRequest, HubResponse, HubTransport } from './transport.js';

const hello = {
  service: 'dude-devtools-hub', protocolVersion: 1, minClientProtocol: 1, hubVersion: '0.1.0',
  hubInstanceId: '123e4567-e89b-42d3-a456-426614174000', environmentId: null, bootstrapped: false,
  tls: { spkiSha256: 'A'.repeat(43), nextSpkiSha256: null },
};
function fake(res: Partial<HubResponse>): HubTransport & { seen: HubRequest[] } {
  const seen: HubRequest[] = [];
  return { seen, request: async (r) => { seen.push(r); return { status: 200, headers: {}, body: null, ...res }; } };
}
const opts = { clientProtocol: 1, minHubProtocol: 1 };

describe('createHubClient', () => {
  it('encodes device category filters once and preserves snapshot keyset values', async () => {
    const changes = fake({ body: { changes: [], cursor: 9, headRevision: 9, hasMore: false, floor: 0 } });
    await createHubClient(changes, opts).syncChanges('ddt_x', 3, 2, ['settings', 'favorites']);
    expect(changes.seen[0]).toMatchObject({ path: '/api/v1/sync/changes?after=3&limit=2&categories=settings%2Cfavorites', headers: { authorization: 'Bearer ddt_x' } });
    const snapshot = fake({ body: { records: [], asOfRevision: 9, next: null, floor: 0 } });
    await createHubClient(snapshot, opts).syncSnapshot('ddt_x', { afterType: 'setting', afterId: 'settings:a b&c', limit: 1, categories: ['favorites', 'settings'] });
    expect(snapshot.seen[0]!.path).toBe('/api/v1/sync/snapshot?afterType=setting&afterId=settings%3Aa+b%26c&limit=1&categories=favorites%2Csettings');
  });

  it('rejects invalid runtime filters before transport for both reads', async () => {
    const t = fake({});
    const c = createHubClient(t, opts);
    for (const categories of [[], ['unknown'], ['favorites', 'favorites'], ['favorites', null], 'favorites', new Array(1), null]) {
      await expect(c.syncChanges('t', 0, undefined, categories as never)).rejects.toBeInstanceOf(TypeError);
      await expect(c.syncSnapshot('t', { categories: categories as never })).rejects.toBeInstanceOf(TypeError);
    }
    expect(t.seen).toEqual([]);
  });

  it('GETs hello and returns the validated body', async () => {
    const t = fake({ body: hello });
    await expect(createHubClient(t, opts).hello()).resolves.toEqual(hello);
    expect(t.seen[0]).toMatchObject({ method: 'GET', path: '/api/v1/hello' });
  });
  it('maps error envelopes to HubApiError', async () => {
    const t = fake({ status: 423, body: { error: { code: 'locked', message: 'busy' } } });
    await expect(createHubClient(t, opts).hello()).rejects.toMatchObject({ name: 'HubApiError', status: 423, code: 'locked', message: 'busy' });
    await expect(createHubClient(t, opts).hello()).rejects.toBeInstanceOf(HubApiError);
  });
  it('surfaces a transferred Hub as a distinct error', async () => {
    const t = fake({ status: 503, body: { error: { code: 'hub-transferred', message: 'This Hub was transferred to another machine and is read-only.' } } });
    const error = await createHubClient(t, opts).hello().catch((e: unknown) => e);
    expect(isHubTransferredError(error)).toBe(true);
    expect(isHubTransferredError(new HubApiError(503, 'internal', 'x'))).toBe(false);
    expect(isHubTransferredError(new Error('x'))).toBe(false);
  });
  it('throws HubProtocolError for invalid success bodies and malformed errors', async () => {
    await expect(createHubClient(fake({ body: { ...hello, service: 'x' } }), opts).hello()).rejects.toBeInstanceOf(HubProtocolError);
    await expect(createHubClient(fake({ status: 500, body: 'oops' }), opts).hello()).rejects.toBeInstanceOf(HubProtocolError);
  });
  it('reports compatibility with its own protocol bounds', () => {
    const c = createHubClient(fake({}), { clientProtocol: 1, minHubProtocol: 2 });
    expect(c.compatibility({ protocolVersion: 1, minClientProtocol: 1 })).toBe('hub-too-old');
    expect(c.compatibility({ protocolVersion: 2, minClientProtocol: 2 })).toBe('client-too-old');
    expect(c.compatibility({ protocolVersion: 2, minClientProtocol: 1 })).toBe('compatible');
  });

  it('sends the bearer as an Authorization header and never when omitted', async () => {
    const t = fake({ body: { ok: true } });
    await createHubClient(t, opts).signOut('dob_x');
    await createHubClient(t, opts).signOut(undefined);
    expect(t.seen[0]!.headers).toEqual({ authorization: 'Bearer dob_x' });
    expect(t.seen[1]!.headers).toBeUndefined();
  });
  it('validates owner response bodies', async () => {
    await expect(createHubClient(fake({ body: [{ nope: 1 }] }), opts).listDevices('dob_x')).rejects.toBeInstanceOf(HubProtocolError);
    await expect(createHubClient(fake({ status: 401, body: { error: { code: 'unauthorized', message: 'x' } } }), opts).listSessions('dob_x'))
      .rejects.toMatchObject({ status: 401, code: 'unauthorized' });
  });

  const id = '123e4567-e89b-42d3-a456-426614174000';
  const table: Array<[string, (c: ReturnType<typeof createHubClient>) => Promise<unknown>, string, string]> = [
    ['bootstrap', (c) => c.bootstrap({} as never), 'POST', '/api/v1/bootstrap'],
    ['tlsCertificates', (c) => c.tlsCertificates(), 'GET', '/api/v1/tls/certificates'],
    ['enroll', (c) => c.enroll({} as never), 'POST', '/api/v1/devices/enroll'],
    ['deviceChallenge', (c) => c.deviceChallenge(id), 'POST', '/api/v1/auth/device/challenge'],
    ['deviceToken', (c) => c.deviceToken({ deviceId: id, nonce: 'n', signature: 's' }), 'POST', '/api/v1/auth/device/token'],
    ['deviceSelf', (c) => c.deviceSelf('t'), 'GET', '/api/v1/devices/self'],
    ['updateDeviceSelf', (c) => c.updateDeviceSelf('t', {}), 'PATCH', '/api/v1/devices/self'],
    ['unenrollSelf', (c) => c.unenrollSelf('t'), 'POST', '/api/v1/devices/self/unenroll'],
    ['deviceRecoveryChallenge', (c) => c.deviceRecoveryChallenge('t'), 'POST', '/api/v1/auth/device-recovery/challenge'],
    ['deviceRecover', (c) => c.deviceRecover('t', { nonce: 'n', signature: 's', newPassword: 'p' }), 'POST', '/api/v1/auth/device-recovery'],
    ['ownerBearer', (c) => c.ownerBearer('t', 'pw'), 'POST', '/api/v1/auth/owner/bearer'],
    ['signOut', (c) => c.signOut('t'), 'POST', '/api/v1/auth/sign-out'],
    ['listDevices', (c) => c.listDevices('t'), 'GET', '/api/v1/devices'],
    ['createPairingCode', (c) => c.createPairingCode('t'), 'POST', '/api/v1/pairing-codes'],
    ['createPairingCode (re-attach)', (c) => c.createPairingCode('t', { reattachDeviceId: id }), 'POST', '/api/v1/pairing-codes'],
    ['backupStatus', (c) => c.backupStatus('t'), 'GET', '/api/v1/backup/status'],
    ['renameDevice', (c) => c.renameDevice('t', id, 'n'), 'PATCH', `/api/v1/devices/${id}`],
    ['revokeDevicePreview', (c) => c.revokeDevicePreview('t', id), 'POST', `/api/v1/devices/${id}/revoke/preview`],
    ['revokeDevice', (c) => c.revokeDevice('t', id, 'c'), 'POST', `/api/v1/devices/${id}/revoke`],
    ['setRecoveryTrust', (c) => c.setRecoveryTrust('t', id, 'p', true), 'PUT', `/api/v1/devices/${id}/recovery-trust`],
    ['listSessions', (c) => c.listSessions('t'), 'GET', '/api/v1/sessions'],
    ['revokeSession', (c) => c.revokeSession('t', 'abcdef0123456789'), 'DELETE', '/api/v1/sessions/abcdef0123456789'],
    ['revokeAllPreview', (c) => c.revokeAllPreview('t'), 'POST', '/api/v1/sessions/revoke-all/preview'],
    ['revokeAll', (c) => c.revokeAll('t', 'c'), 'POST', '/api/v1/sessions/revoke-all'],
    ['listAudit', (c) => c.listAudit('t', { beforeSeq: 9, limit: 5 }), 'GET', '/api/v1/audit?beforeSeq=9&limit=5'],
    ['recoveryCodesPreview', (c) => c.recoveryCodesPreview('t'), 'POST', '/api/v1/owner/recovery-codes/preview'],
    ['regenerateRecoveryCodes', (c) => c.regenerateRecoveryCodes('t', 'c'), 'POST', '/api/v1/owner/recovery-codes'],
    ['changePassword', (c) => c.changePassword('t', 'a', 'b'), 'POST', '/api/v1/owner/password'],
    ['signIn', (c) => c.signIn('pw'), 'POST', '/api/v1/auth/sign-in'],
    ['currentSession', (c) => c.currentSession(), 'GET', '/api/v1/auth/session'],
    ['recover', (c) => c.recover('ABCDE-FGHJK', 'pw'), 'POST', '/api/v1/auth/recover'],
    ['ownerReset', (c) => c.ownerReset('t', 'pw'), 'POST', '/api/v1/owner/reset'],
    ['signOut (cookie)', (c) => c.signOut(), 'POST', '/api/v1/auth/sign-out'],
    ['listNotifications', (c) => c.listNotifications('t'), 'GET', '/api/v1/notifications'],
    ['listNotifications (dismissed)', (c) => c.listNotifications('t', { includeDismissed: true }), 'GET', '/api/v1/notifications?includeDismissed=true'],
    ['markNotificationsRead', (c) => c.markNotificationsRead('t', { all: true }), 'POST', '/api/v1/notifications/read'],
    ['dismissNotification', (c) => c.dismissNotification('t', 'n 1'), 'POST', '/api/v1/notifications/n%201/dismiss'],
    ['setNotificationsAccess', (c) => c.setNotificationsAccess('t', 'd1', true), 'PUT', '/api/v1/devices/d1/notifications-access'],
    ['listCollabRooms', (c) => c.listCollabRooms('t'), 'GET', '/api/v1/collab/rooms'],
    ['createCollabRoom', (c) => c.createCollabRoom('t', 'Notes'), 'POST', '/api/v1/collab/rooms'],
    ['keepCollabRoom', (c) => c.keepCollabRoom('t', 'r 1', 'Title'), 'POST', '/api/v1/collab/rooms/r%201/keep'],
    ['listCollabDocuments', (c) => c.listCollabDocuments('t'), 'GET', '/api/v1/collab/documents'],
    ['deleteCollabDocument', (c) => c.deleteCollabDocument('t', 'd 1'), 'DELETE', '/api/v1/collab/documents/d%201'],
    ['listCollabHistory', (c) => c.listCollabHistory('t', 'markdown-doc:m1'), 'GET', '/api/v1/collab/history?doc=markdown-doc%3Am1'],
    ['getCollabSnapshot', (c) => c.getCollabSnapshot('t', 's 1'), 'GET', '/api/v1/collab/history/s%201'],
    ['restoreCollabSnapshot', (c) => c.restoreCollabSnapshot('t', 's 1'), 'POST', '/api/v1/collab/history/s%201/restore'],
  ];
  it.each(table)('%s hits %s %s', async (_name, fn, method, path) => {
    const t = fake({ body: null });
    await fn(createHubClient(t, opts)).catch(() => undefined);
    expect(t.seen[0]).toMatchObject({ method, path });
  });
});

describe('SaveSphere notes methods', () => {
  const T = '2026-10-31T00:00:00.000Z';
  const item = {
    id: 'i1', type: 'note', title: 'T', pinned: false, archived: false, needsReview: false, trashedAt: null, purgeEligible: false, revision: 1, createdAt: T, updatedAt: T,
    collectionIds: [], tags: [], deletedEdit: false, conflictOf: null, createdByDevice: null,
  };

  it('builds encoded paths and query strings, and omits an unset option', async () => {
    const t = fake({ body: { items: [], nextCursor: null } });
    const c = createHubClient(t, opts);
    await c.saveSphereListItems(undefined, { tag: 'a b', type: 'note', archived: 'any', limit: 5 });
    await c.saveSphereListItems(undefined);
    await c.saveSphereListNeedsReview('t', { cursor: 'x y' });
    expect(t.seen.map((r) => [r.method, r.path])).toEqual([
      ['GET', '/api/v1/savesphere/items?tag=a+b&type=note&archived=any&limit=5'],
      ['GET', '/api/v1/savesphere/items'],
      ['GET', '/api/v1/savesphere/needs-review?cursor=x+y'],
    ]);
    expect(t.seen[0]!.headers).toBeUndefined();
    expect(t.seen[2]!.headers).toEqual({ authorization: 'Bearer t' });
  });

  it('searches with the raw text and every option encoded, and validates the page it gets back (Milestone 869)', async () => {
    const hit = { item, score: -1.5, titleRanges: [{ start: 0, end: 1 }], snippet: { blockId: 'b1', kind: 'paragraph', text: 'a needle', ranges: [{ start: 2, end: 8 }] } };
    const t = fake({ body: { results: [hit, { ...hit, snippet: null }], nextOffset: 20 } });
    const c = createHubClient(t, opts);
    const page = await c.saveSphereSearch('t', 'title:"a b" AND*', { type: 'file', tag: 'a b', collectionId: 'c1', includeDescendants: true, from: '2026-01-01', to: '2026-02-01T00:00:00Z', dateField: 'created', archived: 'any', trashed: false, limit: 10, offset: 20 });
    await c.saveSphereSearch(undefined, 'plain');
    expect(page.results).toHaveLength(2);
    expect(page.nextOffset).toBe(20);
    expect(t.seen.map((r) => [r.method, r.path])).toEqual([
      ['GET', '/api/v1/savesphere/search?q=title%3A%22a+b%22+AND*&type=file&tag=a+b&collectionId=c1&includeDescendants=true&from=2026-01-01&to=2026-02-01T00%3A00%3A00Z&dateField=created&archived=any&trashed=false&limit=10&offset=20'],
      ['GET', '/api/v1/savesphere/search?q=plain'],
    ]);
    expect(t.seen[0]!.headers).toEqual({ authorization: 'Bearer t' });
    expect(t.seen[1]!.headers).toBeUndefined();
    const bad = fake({ body: { results: [{ ...hit, snippet: { ...hit.snippet, ranges: [{ start: -1, end: 3 }] } }], nextOffset: null } });
    await expect(createHubClient(bad, opts).saveSphereSearch('t', 'x')).rejects.toBeInstanceOf(HubProtocolError);
  });

  it('sends the search mode and returns the hybrid result header (Milestone 1029)', async () => {
    const header = { mode: 'fts', degraded: 'no-model', ftsHits: 1, vectorHits: 0, vectorCoverage: null, timingMs: { fts: 3, embed: 0, vector: 0, total: 4 } };
    const t = fake({ body: { results: [], nextOffset: null, header } });
    const page = await createHubClient(t, opts).saveSphereSearch('t', 'needle', { mode: 'hybrid', limit: 5 });
    expect(page.header).toEqual(header);
    expect(t.seen[0]!.path).toBe('/api/v1/savesphere/search?q=needle&mode=hybrid&limit=5');
    const bad = fake({ body: { results: [], nextOffset: null, header: { ...header, degraded: 'offline' } } });
    await expect(createHubClient(bad, opts).saveSphereSearch('t', 'x')).rejects.toBeInstanceOf(HubProtocolError);
  });

  it('returns the committed outcome of a conflict-copied edit instead of throwing, and throws every other 409 with its reason', async () => {
    const outcome = { status: 'conflict-copied', item, conflictCopyId: 'c1' };
    const conflict = fake({ status: 409, body: { error: { code: 'conflict', message: 'm', reason: 'revision-conflict' }, outcome } });
    await expect(createHubClient(conflict, opts).saveSphereUpdateItem(undefined, 'i1', { basedOnRevision: 1, patch: {} })).resolves.toEqual(outcome);
    expect(conflict.seen[0]).toMatchObject({ method: 'PATCH', path: '/api/v1/savesphere/items/i1' });
    const other = fake({ status: 409, body: { error: { code: 'conflict', message: 'm', reason: 'type-immutable' } } });
    await expect(createHubClient(other, opts).saveSphereUpdateItem(undefined, 'i1', { basedOnRevision: 1, patch: {} })).rejects.toMatchObject({ status: 409, code: 'conflict', reason: 'type-immutable' });
    const merged = fake({ body: { status: 'merged', item } });
    await expect(createHubClient(merged, opts).saveSphereUpdateItem(undefined, 'i1', { basedOnRevision: 1, patch: {} })).resolves.toMatchObject({ status: 'merged' });
  });

  it('carries the SaveSphere reason on the error and none for an error without one', async () => {
    const tooLarge = fake({ status: 413, body: { error: { code: 'payload-too-large', message: 'm', reason: 'update-too-large' } } });
    const error = await createHubClient(tooLarge, opts).saveSpherePushDocUpdates(undefined, 'i1', ['AAAA']).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HubApiError);
    expect(error).toMatchObject({ status: 413, reason: 'update-too-large' });
    expect(tooLarge.seen[0]).toMatchObject({ method: 'POST', path: '/api/v1/savesphere/items/i1/doc/updates', body: { updates: [{ update: 'AAAA' }] } });
    const plain = fake({ status: 404, body: { error: { code: 'not-found', message: 'm' } } });
    expect(await createHubClient(plain, opts).saveSphereGetItem(undefined, 'x').catch((e: unknown) => e)).toMatchObject({ status: 404, reason: undefined });
  });

  it('addresses a document of an item by docId on the owner and replica routes and leaves the plain form as the note body (PD-218)', async () => {
    const docId = 'pdf-annotations:at1:' + 'a'.repeat(64);
    const enc = encodeURIComponent(docId);
    const t = fake({ body: { itemId: 'i1', state: '', seq: 0, bytes: 0 } });
    const c = createHubClient(t, opts);
    await c.saveSphereGetDoc(undefined, 'i1');
    await c.saveSphereGetDoc(undefined, 'i1', docId);
    await c.saveSphereReplicaGetDoc(undefined, 'i1', docId);
    expect(t.seen.map((r) => [r.method, r.path])).toEqual([
      ['GET', '/api/v1/savesphere/items/i1/doc'],
      ['GET', `/api/v1/savesphere/items/i1/doc?docId=${enc}`],
      ['GET', `/api/v1/savesphere/replica/items/i1/doc?docId=${enc}`],
    ]);
    const push = fake({ body: { results: [], lastSeq: 0 } });
    await createHubClient(push, opts).saveSpherePushDocUpdates(undefined, 'i1', ['AAAA'], docId);
    await createHubClient(push, opts).saveSphereReplicaPushDocUpdates(undefined, 'i1', ['AAAA'], docId);
    expect(push.seen.map((r) => r.path)).toEqual([`/api/v1/savesphere/items/i1/doc/updates?docId=${enc}`, `/api/v1/savesphere/replica/items/i1/doc/updates?docId=${enc}`]);
    const pull = fake({ body: { updates: [], lastSeq: 0, hasMore: false } });
    await createHubClient(pull, opts).saveSpherePullDocUpdates(undefined, 'i1', { docId, afterSeq: 3, limit: 10 });
    await createHubClient(pull, opts).saveSphereReplicaPullDocUpdates(undefined, 'i1', { afterSeq: 3 });
    expect(pull.seen.map((r) => r.path)).toEqual([`/api/v1/savesphere/items/i1/doc/updates?docId=${enc}&afterSeq=3&limit=10`, '/api/v1/savesphere/replica/items/i1/doc/updates?afterSeq=3']);
  });

  it('adopts an upload as an attachment on the owner route and on the device-credential replica route (Milestone 972)', async () => {
    const attachment = { id: 'a1', itemId: 'i1', sha256: 'c'.repeat(64), name: 'p.png', mediaType: 'image/png', size: 3, role: 'attachment', trashedAt: null, revision: 1, createdAt: '2026-12-10T00:00:00.000Z' };
    const t = fake({ status: 201, body: attachment });
    const c = createHubClient(t, opts);
    const body = { uploadId: 'u1', name: 'p.png', mediaType: 'image/png', role: 'attachment' as const };
    expect(await c.saveSphereAddAttachment('tok', 'i/1', body)).toEqual(attachment);
    expect(await c.saveSphereReplicaAddAttachment('tok', 'i/1', body)).toEqual(attachment);
    expect(t.seen.map((r) => [r.method, r.path, r.body])).toEqual([
      ['POST', '/api/v1/savesphere/items/i%2F1/attachments', body],
      ['POST', '/api/v1/savesphere/replica/items/i%2F1/attachments', body],
    ]);
  });

  it('validates the bodies it returns', async () => {
    const bad = fake({ body: { ...item, revision: 0 } });
    await expect(createHubClient(bad, opts).saveSphereGetItem(undefined, 'i1')).rejects.toBeInstanceOf(HubProtocolError);
  });

  it('lists, compares and restores versions and reads and writes the history setting (Milestone 873)', async () => {
    const tiers = { keepAllDays: 90, dailyUntilDays: 365 };
    const settings = { tiers, defaults: tiers, limits: { keepAllDays: { min: 14, max: 3650 }, dailyUntilDays: { min: 90, max: 3650 }, minDailySpanDays: 30 }, updatedAt: null };
    const side = { id: 'current', source: 'document', kind: 'current', createdAt: null, label: null, text: 'a', truncated: false };
    const bodies = [
      { itemId: 'i 1', versions: [], nextCursor: null },
      { itemId: 'i 1', from: side, to: side, lines: [{ op: 'same', text: 'a' }], added: 0, removed: 0, approximate: false },
      { itemId: 'i 1', restoredVersionId: 'doc.v1', preRestoreVersionId: null, changed: false, seq: null },
      settings,
      settings,
    ];
    const t = fake({ body: undefined });
    let call = 0;
    const transport = { request: async (req: HubRequest) => { t.seen.push(req); return { status: 200, headers: {}, body: bodies[call++] } as HubResponse; } };
    const c = createHubClient(transport as never, opts);
    await c.saveSphereListHistory('t', 'i 1', { limit: 5, cursor: 'x y' });
    await c.saveSphereCompareVersions('t', 'i 1', 'doc.v1', 'current');
    await c.saveSphereRestoreVersion('t', 'i 1', 'doc.v1');
    expect((await c.saveSphereGetHistorySettings('t')).tiers).toEqual(tiers);
    await c.saveSphereUpdateHistorySettings('t', tiers);
    expect(t.seen.map((r) => [r.method, r.path])).toEqual([
      ['GET', '/api/v1/savesphere/items/i%201/history?limit=5&cursor=x+y'],
      ['GET', '/api/v1/savesphere/items/i%201/history/compare?from=doc.v1&to=current'],
      ['POST', '/api/v1/savesphere/items/i%201/history/doc.v1/restore'],
      ['GET', '/api/v1/savesphere/settings/history'],
      ['PUT', '/api/v1/savesphere/settings/history'],
    ]);
    expect(t.seen[4]).toMatchObject({ body: tiers, headers: { authorization: 'Bearer t' } });
  });

  it('reads the trash and runs the two-step purge with the owner credential (Milestone 874)', async () => {
    const summary = { action: 'savesphere.purge', mode: 'eligible', items: 0, attachments: 0, docBytes: 0, blobCount: 0, blobBytes: 0, blobs: [], linksDemoted: 0, linksRemoved: 0, eligibleTotal: 0, truncated: false };
    const bodies = [
      { trashed: 2, purgeEligible: 1, oldestTrashedAt: null, retentionDays: 30 },
      { confirmToken: 't'.repeat(43), expiresAt: '2026-12-06T00:00:00.000Z', consequenceClass: ['database-write', 'filesystem-write'], summary },
      { purged: 0, attachments: 0, linksDemoted: 0, linksRemoved: 0, blobsDeleted: 0, bytesFreed: 0, blobsDeferred: 0 },
    ];
    const t = fake({ body: undefined });
    let call = 0;
    const transport = { request: async (req: HubRequest) => { t.seen.push(req); return { status: 200, headers: {}, body: bodies[call++] } as HubResponse; } };
    const c = createHubClient(transport as never, opts);
    expect((await c.saveSphereTrashSummary('t')).trashed).toBe(2);
    await c.saveSpherePurgePreview('t', { itemIds: ['a'] });
    await c.saveSpherePurge('t', { itemIds: ['a'], confirmToken: 'x'.repeat(43) });
    expect(t.seen.map((r) => [r.method, r.path])).toEqual([['GET', '/api/v1/savesphere/trash'], ['POST', '/api/v1/savesphere/purge/preview'], ['POST', '/api/v1/savesphere/purge']]);
    expect(t.seen[1]).toMatchObject({ body: { itemIds: ['a'] }, headers: { authorization: 'Bearer t' } });
    expect(t.seen[2]).toMatchObject({ body: { itemIds: ['a'], confirmToken: 'x'.repeat(43) } });
  });

  describe('structure: types, properties and item property values (Milestone 1007)', () => {
    const T = '2026-12-13T00:00:00.000Z';
    const version = { revision: 1, createdAt: T, updatedAt: T, deletedAt: null, needsReview: false, conflictOf: null };
    const typeEntry = { id: 'ty1', name: 'Project', icon: '', baseKind: 'note', bodyTemplate: null, defaultNotebookId: null, builtin: false, position: 9, itemCount: 0, propertyCount: 0, ...version };
    const propertyDef = { id: 'pr1', typeId: 'ty1', name: 'Status', kind: 'select', config: { options: [{ id: 'todo', name: 'To do', color: null }] }, builtin: false, position: 0, ...version };
    const write = { itemId: 'i1', results: [{ propertyId: 'pr1', status: 'applied', value: 'todo', revision: 1, updatedAt: T, conflict: null }], linksChanged: 0 };
    const sequence = (bodies: unknown[]) => {
      const seen: HubRequest[] = [];
      let call = 0;
      const transport = { request: async (req: HubRequest) => { seen.push(req); return { status: 200, headers: {}, body: bodies[call++] } as HubResponse; } };
      return { seen, client: createHubClient(transport as never, opts) };
    };

    it('builds the type routes: method, encoded path, query and body', async () => {
      const move = { confirmToken: 't', expiresAt: T, consequenceClass: ['database-write'], summary: { action: 'savesphere.type-move-items', fromTypeId: 'ty1', toTypeId: 'builtin:note', items: 1, eligibleTotal: 1, truncated: false, valuesKept: 0, valuesDropped: 0, droppedProperties: [] } };
      const { seen, client } = sequence([
        { types: [typeEntry] }, { types: [typeEntry] }, { type: typeEntry, properties: [propertyDef] }, typeEntry, typeEntry, typeEntry, { types: [typeEntry] },
        move, { moved: 1, valuesKept: 0, valuesDropped: 0, remaining: 0 },
      ]);
      await client.saveSphereListTypes('t');
      await client.saveSphereListTypes('t', { includeDeleted: true });
      await client.saveSphereGetType('t', 'builtin:task');
      await client.saveSphereCreateType('t', { name: 'Project' });
      await client.saveSphereUpdateType('t', 'ty 1', { name: 'Projects', basedOnRevision: 1 });
      await client.saveSphereDeleteType('t', 'ty1');
      await client.saveSphereReorderTypes('t', { orderedIds: ['ty1'] });
      await client.saveSphereTypeMovePreview('t', 'ty1', { toTypeId: 'builtin:note' });
      await client.saveSphereTypeMove('t', 'ty1', { toTypeId: 'builtin:note', confirmToken: 'x'.repeat(43) });
      expect(seen.map((r) => [r.method, r.path])).toEqual([
        ['GET', '/api/v1/savesphere/types'],
        ['GET', '/api/v1/savesphere/types?includeDeleted=true'],
        ['GET', '/api/v1/savesphere/types/builtin%3Atask'],
        ['POST', '/api/v1/savesphere/types'],
        ['PATCH', '/api/v1/savesphere/types/ty%201'],
        ['DELETE', '/api/v1/savesphere/types/ty1'],
        ['POST', '/api/v1/savesphere/types/reorder'],
        ['POST', '/api/v1/savesphere/types/ty1/move-items/preview'],
        ['POST', '/api/v1/savesphere/types/ty1/move-items'],
      ]);
      expect(seen[3]).toMatchObject({ body: { name: 'Project' }, headers: { authorization: 'Bearer t' } });
      expect(seen[8]).toMatchObject({ body: { toTypeId: 'builtin:note', confirmToken: 'x'.repeat(43) } });
    });

    it('builds the property routes and the two-step kind change', async () => {
      const summary = { action: 'savesphere.property-kind-change', propertyId: 'pr1', fromKind: 'select', toKind: 'text', config: {}, total: 1, convertible: 1, lossy: 0, dropped: 0, noop: false, samples: [{ itemId: 'i1', from: 'todo', to: 'To do', outcome: 'converted' }] };
      const { seen, client } = sequence([
        { properties: [propertyDef] }, { properties: [propertyDef] }, propertyDef, propertyDef, { property: { ...propertyDef, deletedAt: T }, brokenDependents: [] }, { properties: [propertyDef] },
        { confirmToken: 't', expiresAt: T, consequenceClass: ['database-write'], summary }, { property: { ...propertyDef, kind: 'text', config: {} }, total: 1, converted: 1, lossy: 0, dropped: 0 },
      ]);
      await client.saveSphereListProperties('t', 'builtin:task');
      await client.saveSphereListProperties('t', 'ty1', { includeDeleted: true });
      await client.saveSphereCreateProperty('t', { typeId: 'ty1', name: 'Status', kind: 'select' });
      await client.saveSphereUpdateProperty('t', 'builtin:task:status', { name: 'Stage' });
      await client.saveSphereDeleteProperty('t', 'pr1');
      await client.saveSphereReorderProperties('t', { typeId: 'ty1', orderedIds: ['pr1'] });
      const preview = await client.saveSpherePropertyKindChangePreview('t', 'pr1', { kind: 'text' });
      await client.saveSpherePropertyKindChange('t', 'pr1', { kind: 'text', confirmToken: preview.confirmToken });
      expect(seen.map((r) => [r.method, r.path])).toEqual([
        ['GET', '/api/v1/savesphere/properties?typeId=builtin%3Atask'],
        ['GET', '/api/v1/savesphere/properties?typeId=ty1&includeDeleted=true'],
        ['POST', '/api/v1/savesphere/properties'],
        ['PATCH', '/api/v1/savesphere/properties/builtin%3Atask%3Astatus'],
        ['DELETE', '/api/v1/savesphere/properties/pr1'],
        ['POST', '/api/v1/savesphere/properties/reorder'],
        ['POST', '/api/v1/savesphere/properties/pr1/kind-change/preview'],
        ['POST', '/api/v1/savesphere/properties/pr1/kind-change'],
      ]);
      expect(seen[7]).toMatchObject({ body: { kind: 'text', confirmToken: 't' } });
    });

    it('reads and writes an item\'s property values', async () => {
      const read = { itemId: 'i1', typeId: 'builtin:task', values: [{ propertyId: 'pr1', value: 'todo', revision: 1, updatedAt: T }], sourceMeta: { entries: { author: 'Ada' }, promotedKeys: [] } };
      const { seen, client } = sequence([read, write, write]);
      expect((await client.saveSphereGetItemProperties('t', 'i 1')).sourceMeta?.entries).toEqual({ author: 'Ada' });
      await client.saveSphereUpdateItemProperties('t', 'i1', { changes: [{ propertyId: 'pr1', value: 'todo', basedOnRevision: 0 }] });
      const single = await client.saveSphereSetItemProperty('t', 'i1', 'builtin:task:due', { value: null, basedOnRevision: 2 });
      expect(single.results[0]!.conflict).toBeNull();
      expect(seen.map((r) => [r.method, r.path])).toEqual([
        ['GET', '/api/v1/savesphere/items/i%201/properties'],
        ['PATCH', '/api/v1/savesphere/items/i1/properties'],
        ['PUT', '/api/v1/savesphere/items/i1/properties/builtin%3Atask%3Adue'],
      ]);
      expect(seen[2]).toMatchObject({ body: { value: null, basedOnRevision: 2 } });
    });

    it('validates what the Hub sends back and maps the structure refusals', async () => {
      await expect(createHubClient(fake({ body: { types: [{ ...typeEntry, itemCount: -1 }] } }), opts).saveSphereListTypes('t')).rejects.toBeInstanceOf(HubProtocolError);
      await expect(createHubClient(fake({ body: { ...write, results: [{ ...write.results[0], status: 'bogus' }] } }), opts).saveSphereUpdateItemProperties('t', 'i1', { changes: [{ propertyId: 'pr1', value: 1, basedOnRevision: 0 }] })).rejects.toBeInstanceOf(HubProtocolError);
      const refused = fake({ status: 409, body: { error: { code: 'conflict', message: 'The type still has items.', reason: 'type-has-items' } } });
      await expect(createHubClient(refused, opts).saveSphereDeleteType('t', 'ty1')).rejects.toMatchObject({ status: 409, code: 'conflict', reason: 'type-has-items' });
    });
  });

  describe('views and query evaluation (Milestone 1011)', () => {
    const T = '2026-12-13T00:00:00.000Z';
    const version = { revision: 1, createdAt: T, updatedAt: T, deletedAt: null, needsReview: false, conflictOf: null };
    const view = { id: 'v1', name: 'Open', kind: 'table', source: { kind: 'all' }, query: { text: 'x' }, visibleProperties: [], pageSize: 50, position: 0, ...version };
    const item = {
      id: 'i1', type: 'note', title: 'N', pinned: false, archived: false, needsReview: false, trashedAt: null, purgeEligible: false, revision: 1, createdAt: T, updatedAt: T, collectionIds: [], tags: [],
      deletedEdit: false, conflictOf: null, createdByDevice: null,
    };
    const result = { rows: [{ item, values: {}, computed: {} }], groups: [], nextCursor: null, plan: 'sql', volatile: false, truncated: false, queryHash: '0123456789abcdef', evaluatedAt: T };

    it('builds the view routes and the two evaluation routes: method, encoded path, query and body', async () => {
      const seen: HubRequest[] = [];
      const bodies: unknown[] = [{ views: [view] }, { views: [view] }, view, view, view, view, { views: [view] }, result, result, result];
      let call = 0;
      const client = createHubClient({ request: async (req: HubRequest) => { seen.push(req); return { status: 200, headers: {}, body: bodies[call++] } as HubResponse; } } as never, opts);
      await client.saveSphereListViews('t');
      await client.saveSphereListViews('t', { includeDeleted: true });
      await client.saveSphereGetView('t', 'v 1');
      await client.saveSphereCreateView('t', { name: 'Open', kind: 'table' });
      await client.saveSphereUpdateView('t', 'v1', { name: 'Renamed', basedOnRevision: 1 });
      await client.saveSphereDeleteView('t', 'v1');
      await client.saveSphereReorderViews('t', { orderedIds: ['v1'] });
      await client.saveSphereEvaluateView('t', 'v1');
      await client.saveSphereEvaluateView('t', 'v1', { cursor: 'abc', pageSize: 10 });
      await client.saveSphereEvaluateQuery('t', { text: 'alpha', sorts: [{ by: 'relevance' }] });
      expect(seen.map((r) => [r.method, r.path])).toEqual([
        ['GET', '/api/v1/savesphere/views'],
        ['GET', '/api/v1/savesphere/views?includeDeleted=true'],
        ['GET', '/api/v1/savesphere/views/v%201'],
        ['POST', '/api/v1/savesphere/views'],
        ['PATCH', '/api/v1/savesphere/views/v1'],
        ['DELETE', '/api/v1/savesphere/views/v1'],
        ['POST', '/api/v1/savesphere/views/reorder'],
        ['POST', '/api/v1/savesphere/views/v1/evaluate'],
        ['POST', '/api/v1/savesphere/views/v1/evaluate'],
        ['POST', '/api/v1/savesphere/query/evaluate'],
      ]);
      expect(seen[3]).toMatchObject({ body: { name: 'Open', kind: 'table' }, headers: { authorization: 'Bearer t' } });
      expect(seen[7]).toMatchObject({ body: {} });
      expect(seen[8]).toMatchObject({ body: { cursor: 'abc', pageSize: 10 } });
      expect(seen[9]).toMatchObject({ body: { text: 'alpha', sorts: [{ by: 'relevance' }] } });
    });

    it('validates what the Hub sends back and carries the closed issues of a refused query', async () => {
      await expect(createHubClient(fake({ body: { ...result, plan: 'memory' } }), opts).saveSphereEvaluateQuery('t', {})).rejects.toBeInstanceOf(HubProtocolError);
      await expect(createHubClient(fake({ body: { views: [{ ...view, pageSize: 0 }] } }), opts).saveSphereListViews('t')).rejects.toBeInstanceOf(HubProtocolError);
      const issues = [{ code: 'unknown-key', path: 'filters[0].x', message: 'Unknown key "x".' }];
      const refused = fake({ status: 400, body: { error: { code: 'invalid-request', message: 'unknown-key at filters[0].x', reason: 'invalid-query' }, issues } });
      await expect(createHubClient(refused, opts).saveSphereEvaluateQuery('t', {})).rejects.toMatchObject({ status: 400, reason: 'invalid-query', issues });
      const limit = fake({ status: 409, body: { error: { code: 'conflict', message: 'Too many views.', reason: 'limit-exceeded' } } });
      const error = await createHubClient(limit, opts).saveSphereCreateView('t', { name: 'x', kind: 'list' }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(HubApiError);
      expect((error as HubApiError).issues).toBeUndefined();
    });
  });

  describe('saved searches, smart collections and the freeze (Milestone 1013)', () => {
    const T = '2026-12-13T00:00:00.000Z';
    const version = { revision: 1, createdAt: T, updatedAt: T, deletedAt: null, needsReview: false, conflictOf: null };
    const search = { id: 's1', name: 'Open', query: { text: 'x' }, smartCollectionOf: null, position: 0, ...version };
    const collection = { id: 'c1', kind: 'notebook', name: 'Open', parentId: null, sort: 0, revision: 1, createdAt: T, updatedAt: T, trashedAt: null };
    const result = { rows: [], groups: [], nextCursor: null, plan: 'sql', volatile: false, truncated: false, queryHash: '0123456789abcdef', evaluatedAt: T };
    const preview = { confirmToken: 'tok', expiresAt: T, consequenceClass: ['database-write'], summary: { action: 'savesphere.smart-collection-freeze', collectionId: 'c1', savedSearchId: 's1', members: 2, skippedTrashed: 0, truncated: false, limit: 5000 } };
    const frozen = { collection, frozen: 2, skippedTrashed: 0, truncated: false, revisionId: 'r1' };

    it('builds the saved-search, members and freeze routes: method, encoded path, query and body', async () => {
      const seen: HubRequest[] = [];
      const bodies: unknown[] = [
        { savedSearches: [search] }, { savedSearches: [search] }, search, search, search, search, { savedSearches: [search] }, result, { collection, savedSearch: { ...search, smartCollectionOf: 'c1' } },
        result, result, preview, frozen, { collection, savedSearch: search, removed: 2 },
      ];
      let call = 0;
      const client = createHubClient({ request: async (req: HubRequest) => { seen.push(req); return { status: 200, headers: {}, body: bodies[call++] } as HubResponse; } } as never, opts);
      await client.saveSphereListSavedSearches('t');
      await client.saveSphereListSavedSearches('t', { includeDeleted: true });
      await client.saveSphereGetSavedSearch('t', 's 1');
      await client.saveSphereCreateSavedSearch('t', { name: 'Open', query: { text: 'x' } });
      await client.saveSphereUpdateSavedSearch('t', 's1', { name: 'Renamed', basedOnRevision: 1 });
      await client.saveSphereDeleteSavedSearch('t', 's1');
      await client.saveSphereReorderSavedSearches('t', { orderedIds: ['s1'] });
      await client.saveSphereEvaluateSavedSearch('t', 's1');
      await client.saveSphereMakeSmartCollection('t', 's1', { name: 'Open' });
      await client.saveSphereSmartCollectionMembers('t', 'c1');
      await client.saveSphereSmartCollectionMembers('t', 'c1', { cursor: '50.abc', pageSize: 25 });
      await client.saveSphereFreezeCollectionPreview('t', 'c1');
      await client.saveSphereFreezeCollection('t', 'c1', { confirmToken: 'tok' });
      await client.saveSphereUndoFreezeCollection('t', 'c1', { revisionId: 'r1' });
      expect(seen.map((r) => [r.method, r.path])).toEqual([
        ['GET', '/api/v1/savesphere/saved-searches'],
        ['GET', '/api/v1/savesphere/saved-searches?includeDeleted=true'],
        ['GET', '/api/v1/savesphere/saved-searches/s%201'],
        ['POST', '/api/v1/savesphere/saved-searches'],
        ['PATCH', '/api/v1/savesphere/saved-searches/s1'],
        ['DELETE', '/api/v1/savesphere/saved-searches/s1'],
        ['POST', '/api/v1/savesphere/saved-searches/reorder'],
        ['POST', '/api/v1/savesphere/saved-searches/s1/evaluate'],
        ['POST', '/api/v1/savesphere/saved-searches/s1/smart-collection'],
        ['GET', '/api/v1/savesphere/collections/c1/members'],
        ['GET', '/api/v1/savesphere/collections/c1/members?cursor=50.abc&pageSize=25'],
        ['POST', '/api/v1/savesphere/collections/c1/freeze/preview'],
        ['POST', '/api/v1/savesphere/collections/c1/freeze/confirm'],
        ['POST', '/api/v1/savesphere/collections/c1/freeze/undo'],
      ]);
      expect(seen[3]).toMatchObject({ body: { name: 'Open', query: { text: 'x' } }, headers: { authorization: 'Bearer t' } });
      expect(seen[7]).toMatchObject({ body: {} });
      expect(seen[11]).toMatchObject({ body: {} });
      expect(seen[12]).toMatchObject({ body: { confirmToken: 'tok' } });
      expect(seen[13]).toMatchObject({ body: { revisionId: 'r1' } });
    });

    it('validates what the Hub sends back and maps the typed refusals', async () => {
      await expect(createHubClient(fake({ body: { savedSearches: [{ ...search, smartCollectionOf: 5 }] } }), opts).saveSphereListSavedSearches('t')).rejects.toBeInstanceOf(HubProtocolError);
      await expect(createHubClient(fake({ body: { ...preview, summary: { ...preview.summary, members: -1 } } }), opts).saveSphereFreezeCollectionPreview('t', 'c1')).rejects.toBeInstanceOf(HubProtocolError);
      const readonly = fake({ status: 409, body: { error: { code: 'conflict', message: 'A smart collection is read-only.', reason: 'smart-collection-readonly' } } });
      await expect(createHubClient(readonly, opts).saveSphereSmartCollectionMembers('t', 'c1')).rejects.toMatchObject({ status: 409, reason: 'smart-collection-readonly' });
      const confirm = fake({ status: 403, body: { error: { code: 'forbidden', message: 'No.', reason: 'confirmation-required' } } });
      await expect(createHubClient(confirm, opts).saveSphereFreezeCollection('t', 'c1', { confirmToken: 'x' })).rejects.toMatchObject({ status: 403, reason: 'confirmation-required' });
    });
  });

  describe('recurrence and reminders (Milestone 1016)', () => {
    const T = '2026-12-14T00:00:00.000Z';
    const task = { itemId: 'task1', status: 'todo', due: '2026-12-21', completedAt: null, itemRevision: 3 };
    const reminder = { id: 'rem:task1:due:0', itemId: 'task1', kind: 'due', at: T, state: 'pending', snoozedUntil: null, updatedAt: T };

    it('builds the skip and reminder routes: method, encoded path, query and body', async () => {
      const seen: HubRequest[] = [];
      const settings = { defaultOffsetsMinutes: [0], quietHours: null, ownerTimeZone: 'UTC' };
      const bodies: unknown[] = [
        { task, revisionId: 'r1', skippedDue: '2026-12-14' }, { task },
        { reminders: [reminder], nextCursor: null }, reminder, { ...reminder, state: 'dismissed' }, { id: 'rem:task1:due:0', deleted: true }, { tasks: 1, upserted: 1, removed: 0 }, settings, settings,
      ];
      let call = 0;
      const client = createHubClient({ request: async (req: HubRequest) => { seen.push(req); return { status: 200, headers: {}, body: bodies[call++] } as HubResponse; } } as never, opts);
      await client.saveSphereSkipTask('t', 'task 1', { tz: 'UTC' });
      await client.saveSphereUndoTaskSkip('t', 'task1', { revisionId: 'r1' });
      await client.saveSphereListReminders('t', { itemId: 'task1', state: 'pending', limit: 5 });
      await client.saveSphereCreateReminder('t', { itemId: 'task1', at: T });
      await client.saveSphereUpdateReminder('t', 'rem:task1:due:0', { state: 'dismissed' });
      await client.saveSphereDeleteReminder('t', 'rem:task1:due:0');
      await client.saveSphereRescheduleReminders('t', { kind: 'zone-changed', newTz: 'Europe/Paris' });
      await client.saveSphereReminderSettings('t');
      await client.saveSphereUpdateReminderSettings('t', { quietHours: null });
      expect(seen.map((r) => [r.method, r.path])).toEqual([
        ['POST', '/api/v1/savesphere/tasks/task%201/skip'],
        ['POST', '/api/v1/savesphere/tasks/task1/skip/undo'],
        ['GET', '/api/v1/savesphere/reminders?itemId=task1&state=pending&limit=5'],
        ['POST', '/api/v1/savesphere/reminders'],
        ['PATCH', '/api/v1/savesphere/reminders/rem%3Atask1%3Adue%3A0'],
        ['DELETE', '/api/v1/savesphere/reminders/rem%3Atask1%3Adue%3A0'],
        ['POST', '/api/v1/savesphere/reminders/reschedule'],
        ['GET', '/api/v1/savesphere/reminders/settings'],
        ['PUT', '/api/v1/savesphere/reminders/settings'],
      ]);
      expect(seen[0]).toMatchObject({ body: { tz: 'UTC' }, headers: { authorization: 'Bearer t' } });
      expect(seen[6]).toMatchObject({ body: { kind: 'zone-changed', newTz: 'Europe/Paris' } });
    });

    it('validates what the Hub sends back', async () => {
      await expect(createHubClient(fake({ body: { ...reminder, kind: 'weekly' } }), opts).saveSphereCreateReminder('t', { itemId: 'task1', at: T })).rejects.toBeInstanceOf(HubProtocolError);
    });
  });

  describe('flashcards (Milestone 1018)', () => {
    const T = '2026-12-14T00:00:00.000Z';
    const scheduling = { due: T, stability: 0, difficulty: 0, elapsedDays: 0, scheduledDays: 0, learningStep: 0, reps: 0, lapses: 0, state: 'new', lastReview: null };
    const card = { itemId: 'c1', ordinal: 0, cardKey: 'k', kind: 'basic', ...scheduling, updatedAt: T, revision: 1 };
    const review = { id: 'r1', itemId: 'c1', ordinal: 0, kind: 'review', rating: 3, reviewedAt: T, durationMs: 0, stateBefore: scheduling, targetId: null };

    it('builds the flashcard routes: method, encoded path, query and body', async () => {
      const seen: HubRequest[] = [];
      const bodies: unknown[] = [
        { confirmToken: 'x', expiresAt: T, consequenceClass: ['database-write'], summary: { action: 'savesphere.cards-make', noteId: 'n1', deckId: 'd1', deckIsNew: true, items: 0, cards: 0, skipped: [], limit: 200 }, cards: [] },
        { deckId: 'd1', noteId: 'n1', items: 0, cards: 0, skipped: 0, itemIds: [] },
        { decks: [] },
        { deckId: 'd1', now: T, queue: [], counts: { learning: 0, review: 0, new: 0, reviewDeferred: 0, newDeferred: 0 }, limits: { newPerDay: 20, reviewsPerDay: 200, doneNew: 0, doneReview: 0 } },
        { review, card, duplicate: false }, { review: { ...review, id: 'u1', kind: 'undo', rating: null, stateBefore: null, targetId: 'r1' }, card, duplicate: false },
        { confirmToken: 'x', expiresAt: T, consequenceClass: ['database-write'], summary: { action: 'savesphere.cards-reset', deckId: 'd1', itemId: null, cards: 0, reviews: 0, limit: 50000 } },
        { cards: 0, reviews: 0, revisionId: 'r' }, { cards: 0, reviews: 0 }, { newPerDay: 20, reviewsPerDay: 200 }, { newPerDay: 10, reviewsPerDay: 200 },
      ];
      let call = 0;
      const client = createHubClient({ request: async (req: HubRequest) => { seen.push(req); return { status: 200, headers: {}, body: bodies[call++] } as HubResponse; } } as never, opts);
      await client.saveSphereCardsMakePreview('t', { noteId: 'n1', deckId: 'd1' });
      await client.saveSphereCardsMakeConfirm('t', { noteId: 'n1', deckId: 'd1', confirmToken: 'x' });
      await client.saveSphereListDecks('t');
      await client.saveSphereDeckQueue('t', 'd 1', { limit: 5 });
      await client.saveSphereRateCard('t', 'c1', 0, { id: 'r1', rating: 3 });
      await client.saveSphereUndoCardReview('t', 'c1', 0, { id: 'u1' });
      await client.saveSphereCardsResetPreview('t', { deckId: 'd1' });
      await client.saveSphereCardsResetConfirm('t', { deckId: 'd1', confirmToken: 'x' });
      await client.saveSphereUndoCardsReset('t', { revisionId: 'r' });
      await client.saveSphereCardsSettings('t');
      await client.saveSphereUpdateCardsSettings('t', { newPerDay: 10 });
      expect(seen.map((r) => [r.method, r.path])).toEqual([
        ['POST', '/api/v1/savesphere/cards/make/preview'],
        ['POST', '/api/v1/savesphere/cards/make/confirm'],
        ['GET', '/api/v1/savesphere/decks'],
        ['GET', '/api/v1/savesphere/decks/d%201/queue?limit=5'],
        ['POST', '/api/v1/savesphere/cards/c1/0/review'],
        ['POST', '/api/v1/savesphere/cards/c1/0/review/undo'],
        ['POST', '/api/v1/savesphere/cards/reset/preview'],
        ['POST', '/api/v1/savesphere/cards/reset/confirm'],
        ['POST', '/api/v1/savesphere/cards/reset/undo'],
        ['GET', '/api/v1/savesphere/cards/settings'],
        ['PUT', '/api/v1/savesphere/cards/settings'],
      ]);
      expect(seen[4]).toMatchObject({ body: { id: 'r1', rating: 3 }, headers: { authorization: 'Bearer t' } });
    });
  });

  describe('the AI foundation (Milestone 1025)', () => {
    const tasks = Object.fromEntries(['organization', 'summaries', 'copilot', 'cloud-recognition', 'transcription', 'embeddings', 'resurface-rank'].map((t) => [t, { enabled: false }]));
    const settings = { tasks, providers: [], monthlyCapMicroUsd: 0, autoApplyThreshold: 0.85, paused: false, warnings: [] };
    const provider = { id: 'anthropic', kind: 'anthropic', label: 'Anthropic', models: ['m'], egress: 'cloud', keyPresent: false, adapterReady: false };

    it('builds the provider models route (Milestone 1033): PUT with models and prices', async () => {
      const seen: HubRequest[] = [];
      const client = createHubClient({ request: async (req: HubRequest) => { seen.push(req); return { status: 200, headers: {}, body: provider } as HubResponse; } } as never, opts);
      await client.saveSphereAiSetProviderModels('t', 'p1', { models: ['m'], prices: { m: { inputMicroUsdPerMTok: 1, outputMicroUsdPerMTok: 2 } } });
      expect(seen.map((r) => [r.method, r.path])).toEqual([['PUT', '/api/v1/savesphere/ai/providers/p1/models']]);
      expect(seen[0]).toMatchObject({ body: { models: ['m'], prices: { m: { inputMicroUsdPerMTok: 1, outputMicroUsdPerMTok: 2 } } } });
    });

    it('builds the AI routes: method, encoded path, query and body, and sends a key only in the request body', async () => {
      const seen: HubRequest[] = [];
      const bodies: unknown[] = [
        settings, settings, provider, { removed: true, tasksDisabled: [] }, { providerId: 'p1', keyPresent: true }, { providerId: 'p1', keyPresent: false }, { monthlyCapMicroUsd: 5, warnings: [] },
        { month: '2026-12', rows: [] }, { month: '2026-12', monthlyCapMicroUsd: 0, spentMicroUsd: 0, remainingMicroUsd: 0, groups: [] }, { tasks: [] },
      ];
      let call = 0;
      const client = createHubClient({ request: async (req: HubRequest) => { seen.push(req); return { status: 200, headers: {}, body: bodies[call++] } as HubResponse; } } as never, opts);
      await client.saveSphereAiSettings('t');
      await client.saveSphereAiUpdateSettings('t', { paused: true });
      await client.saveSphereAiAddProvider('t', { id: 'anthropic', kind: 'anthropic', label: 'Anthropic', models: ['m'] });
      await client.saveSphereAiRemoveProvider('t', 'p1');
      await client.saveSphereAiSetKey('t', 'p1', { key: 'sk-test-12345678' });
      await client.saveSphereAiClearKey('t', 'p1');
      await client.saveSphereAiSetCap('t', { monthlyCapMicroUsd: 5 });
      await client.saveSphereAiLedger('t', { month: '2026-12', limit: 5 });
      await client.saveSphereAiUsage('t');
      await client.saveSphereAiDisclosure('t');
      expect(seen.map((r) => [r.method, r.path])).toEqual([
        ['GET', '/api/v1/savesphere/ai/settings'],
        ['PUT', '/api/v1/savesphere/ai/settings'],
        ['POST', '/api/v1/savesphere/ai/providers'],
        ['DELETE', '/api/v1/savesphere/ai/providers/p1'],
        ['PUT', '/api/v1/savesphere/ai/providers/p1/key'],
        ['DELETE', '/api/v1/savesphere/ai/providers/p1/key'],
        ['PUT', '/api/v1/savesphere/ai/cap'],
        ['GET', '/api/v1/savesphere/ai/ledger?month=2026-12&limit=5'],
        ['GET', '/api/v1/savesphere/ai/usage'],
        ['GET', '/api/v1/savesphere/ai/disclosure'],
      ]);
      expect(seen[4]).toMatchObject({ body: { key: 'sk-test-12345678' }, headers: { authorization: 'Bearer t' } });
      expect(JSON.stringify(seen.filter((_, i) => i !== 4))).not.toContain('sk-test-12345678');
    });
  });

  describe('the embeddings routes (Milestone 1028)', () => {
    it('builds the status, drift-check, rebuild preview and rebuild routes', async () => {
      const seen: HubRequest[] = [];
      const status = { available: false, unavailableCode: 'library-missing', initialized: false, model: null, quantization: 'int8', quantizationSetting: 'int8', vectors: 0, vectorItems: 0, passages: 0, drift: null, engine: 'missing', backfill: null, queuedJobs: 0, rebuiltAt: null };
      const drift = { checkedAt: 't', comparable: false, items: 0, passages: 0, vectors: 0, missing: 0, stale: 0, orphaned: 0, itemsToEmbed: 0, modelMismatch: false };
      const preview = { confirmToken: 'q'.repeat(43), expiresAt: 't', consequenceClass: ['database-write'], summary: { action: 'savesphere.embeddings-rebuild', vectors: 0, vectorItems: 0, passages: 0, modelId: null, engine: 'missing' } };
      const bodies: unknown[] = [status, drift, drift, preview, { discardedVectors: 0, passages: 0, engine: 'missing', queued: 0 }];
      let call = 0;
      const client = createHubClient({ request: async (req: HubRequest) => { seen.push(req); return { status: 200, headers: {}, body: bodies[call++] } as HubResponse; } } as never, opts);
      await client.saveSphereAiEmbeddings('t');
      await client.saveSphereAiEmbeddingsDriftCheck('t');
      await client.saveSphereAiEmbeddingsDriftCheck('t', { repair: true });
      await client.saveSphereAiEmbeddingsRebuildPreview('t');
      await client.saveSphereAiEmbeddingsRebuild('t', { confirmToken: 'q'.repeat(43) });
      expect(seen.map((r) => [r.method, r.path])).toEqual([
        ['GET', '/api/v1/savesphere/ai/embeddings'],
        ['POST', '/api/v1/savesphere/ai/embeddings/drift-check'],
        ['POST', '/api/v1/savesphere/ai/embeddings/drift-check'],
        ['POST', '/api/v1/savesphere/ai/embeddings/rebuild/preview'],
        ['POST', '/api/v1/savesphere/ai/embeddings/rebuild'],
      ]);
      expect(seen[2]).toMatchObject({ body: { repair: true } });
      expect(seen[4]).toMatchObject({ body: { confirmToken: 'q'.repeat(43) } });
    });
  });

  describe('the embedding model routes (Milestone 1028)', () => {
    it('builds the model status and the install (a POST with no body)', async () => {
      const seen: HubRequest[] = [];
      const model = { state: 'not-installed', modelId: 'bge-small-en-v1.5-onnx-int8-6c9c6101', totalBytes: 34725822, files: [{ name: 'model_quantized.onnx', present: false, verified: false, bytes: 0 }], lastError: null, runtime: 'present', vectors: 'available', engine: 'missing', notice: 'n' };
      const client = createHubClient({ request: async (req: HubRequest) => { seen.push(req); return { status: 200, headers: {}, body: model } as HubResponse; } } as never, opts);
      await client.saveSphereAiEmbeddingModel('t');
      await client.saveSphereAiEmbeddingModelInstall('t');
      expect(seen.map((r) => [r.method, r.path])).toEqual([['GET', '/api/v1/savesphere/ai/embeddings/model'], ['POST', '/api/v1/savesphere/ai/embeddings/model/install']]);
    });
  });

  describe('the cloud recognition routes (Milestone 1031)', () => {
    it('builds the per-item request (a POST, an empty body by default) and the never-cloud flag (a PUT with the value)', async () => {
      const seen: HubRequest[] = [];
      const plan = { dryRun: true, mode: 'vision-ocr', providerLabel: null, pages: 0, queued: 0, alreadyDone: 0, refused: [], pagesThisMonth: 0, pageCap: 0, neverCloud: false, disclosure: 'd' };
      const client = createHubClient({ request: async (req: HubRequest) => { seen.push(req); return { status: 200, headers: {}, body: req.method === 'PUT' ? { itemId: 'n1', neverCloud: true } : plan } as HubResponse; } } as never, opts);
      await client.saveSphereRecognizeCloud('t', 'n1');
      await client.saveSphereRecognizeCloud('t', 'n 1', { mode: 'handwriting', dryRun: true });
      expect((await client.saveSphereSetItemNeverCloud('t', 'n 1', true)).neverCloud).toBe(true);
      expect(seen.map((r) => [r.method, r.path])).toEqual([['POST', '/api/v1/savesphere/items/n1/recognize-cloud'], ['POST', '/api/v1/savesphere/items/n%201/recognize-cloud'], ['PUT', '/api/v1/savesphere/items/n%201/never-cloud']]);
      expect(seen[0]).toMatchObject({ body: {} });
      expect(seen[1]).toMatchObject({ body: { mode: 'handwriting', dryRun: true } });
      expect(seen[2]).toMatchObject({ body: { value: true } });
    });
  });

  describe('the organization routes (Milestone 1032)', () => {
    it('builds the proposal list query, the item read, the accept and reject bodies, the pins PUT, the organize POST and the near-duplicates GET', async () => {
      const seen: HubRequest[] = [];
      const client = createHubClient({ request: async (req: HubRequest) => { seen.push(req); return { status: 200, headers: {}, body: {} } as HubResponse; } } as never, opts);
      await client.saveSphereAiProposals('t', { itemId: 'n1', status: 'all', limit: 5 }).catch(() => undefined);
      await client.saveSphereItemProposal('t', 'n 1').catch(() => undefined);
      await client.saveSphereAcceptProposal('t', 'p 1').catch(() => undefined);
      await client.saveSphereAcceptProposal('t', 'p1', { fields: ['title'], edits: { title: 'T' } }).catch(() => undefined);
      await client.saveSphereRejectProposal('t', 'p1', { neverSuggestTags: ['x'] }).catch(() => undefined);
      await client.saveSphereUndoProposal('t', 'p 1').catch(() => undefined);
      await client.saveSphereSetItemPins('t', 'n1', { pins: { tags: true } }).catch(() => undefined);
      await client.saveSphereOrganizeItem('t', 'n1').catch(() => undefined);
      await client.saveSphereItemNearDuplicates('t', 'n 1').catch(() => undefined);
      expect(seen.map((r) => [r.method, r.path])).toEqual([
        ['GET', '/api/v1/savesphere/ai/proposals?itemId=n1&status=all&limit=5'],
        ['GET', '/api/v1/savesphere/items/n%201/proposal'],
        ['POST', '/api/v1/savesphere/ai/proposals/p%201/accept'],
        ['POST', '/api/v1/savesphere/ai/proposals/p1/accept'],
        ['POST', '/api/v1/savesphere/ai/proposals/p1/reject'],
        ['POST', '/api/v1/savesphere/ai/proposals/p%201/undo'],
        ['PUT', '/api/v1/savesphere/items/n1/pins'],
        ['POST', '/api/v1/savesphere/items/n1/organize'],
        ['GET', '/api/v1/savesphere/items/n%201/near-duplicates'],
      ]);
      expect(seen[2]).toMatchObject({ body: {} });
      expect(seen[3]).toMatchObject({ body: { fields: ['title'], edits: { title: 'T' } } });
      expect(seen[4]).toMatchObject({ body: { neverSuggestTags: ['x'] } });
      expect(seen[6]).toMatchObject({ body: { pins: { tags: true } } });
    });
  });

  describe('the transcription routes (Milestone 1030)', () => {
    it('builds the status, the model install, the model choice and the per-item request', async () => {
      const seen: HubRequest[] = [];
      const client = createHubClient({ request: async (req: HubRequest) => { seen.push(req); return { status: 200, headers: {}, body: { state: 'skipped', reason: 'no-recording' } } as HubResponse; } } as never, opts);
      await client.saveSphereTranscribeItem('t', 'n1');
      await client.saveSphereTranscribeItem('t', 'n 1', { attachmentId: 'a1' });
      expect(seen.map((r) => [r.method, r.path])).toEqual([['POST', '/api/v1/savesphere/items/n1/transcribe'], ['POST', '/api/v1/savesphere/items/n%201/transcribe']]);
      expect(seen[0]).toMatchObject({ body: {} });
      expect(seen[1]).toMatchObject({ body: { attachmentId: 'a1' } });
    });
    it('reads an item\'s transcripts with a GET on the encoded id', async () => {
      const seen: HubRequest[] = [];
      const client = createHubClient({ request: async (req: HubRequest) => { seen.push(req); return { status: 200, headers: {}, body: { recordings: [] } } as HubResponse; } } as never, opts);
      await client.saveSphereItemTranscripts('t', 'n 1');
      expect(seen.map((r) => [r.method, r.path])).toEqual([['GET', '/api/v1/savesphere/items/n%201/transcript']]);
    });
    it('uses GET for the status, POST for the install and PUT for the settings, with the model in the body', async () => {
      const seen: HubRequest[] = [];
      const status = {
        sidecar: 'present', engine: 'missing', hostClass: 'native', models: [{ name: 'base.en', label: 'Base', bytes: 1, state: 'not-installed', lastError: null, refusal: null }], selectedModel: 'base.en', defaultModel: 'base.en',
        taskEnabled: true, queue: { queued: 0, running: 0, failed: 0 }, current: null, rtf: { last: null, average: null, samples: 0 }, limits: { maxSeconds: 1, maxBytes: 1, chunkSeconds: 1, formats: ['wav'] }, notice: 'n',
      };
      const client = createHubClient({ request: async (req: HubRequest) => { seen.push(req); return { status: 200, headers: {}, body: status } as HubResponse; } } as never, opts);
      await client.saveSphereAiTranscription('t');
      await client.saveSphereAiTranscriptionModelInstall('t', { model: 'small.en' });
      await client.saveSphereAiTranscriptionSettings('t', { model: 'base.en-q5_1' });
      expect(seen.map((r) => [r.method, r.path])).toEqual([['GET', '/api/v1/savesphere/ai/transcription'], ['POST', '/api/v1/savesphere/ai/transcription/model/install'], ['PUT', '/api/v1/savesphere/ai/transcription/settings']]);
      expect(seen[1]).toMatchObject({ body: { model: 'small.en' } });
      expect(seen[2]).toMatchObject({ body: { model: 'base.en-q5_1' } });
    });
  });

  describe('the AI processing routes (Milestone 1027)', () => {
    it('builds the status, pause, resume, cancel and derived-data routes', async () => {
      const seen: HubRequest[] = [];
      const status = { paused: false, hubBusy: false, queued: 0, alarm: { threshold: 1000, active: false }, kinds: [], provenance: [] };
      const bodies: unknown[] = [status, { paused: true }, { paused: false }, { cancelled: 2 }, { artifacts: [] }];
      let call = 0;
      const client = createHubClient({ request: async (req: HubRequest) => { seen.push(req); return { status: 200, headers: {}, body: bodies[call++] } as HubResponse; } } as never, opts);
      await client.saveSphereAiProcessing('t');
      await client.saveSphereAiPause('t');
      await client.saveSphereAiResume('t');
      await client.saveSphereAiCancelQueued('t', { kind: 'ai.embed' });
      await client.saveSphereItemDerived('t', 'n1');
      expect(seen.map((r) => [r.method, r.path])).toEqual([
        ['GET', '/api/v1/savesphere/ai/processing'],
        ['POST', '/api/v1/savesphere/ai/processing/pause'],
        ['POST', '/api/v1/savesphere/ai/processing/resume'],
        ['POST', '/api/v1/savesphere/ai/processing/cancel'],
        ['GET', '/api/v1/savesphere/items/n1/derived'],
      ]);
      expect(seen[3]).toMatchObject({ body: { kind: 'ai.embed' } });
    });
  });

  describe('the journal (Milestone 1017)', () => {
    it('builds the open, entries and on-this-day routes: method, path, query and body', async () => {
      const seen: HubRequest[] = [];
      const item = { id: 'j1', type: 'journal', title: 'Monday, 14 December 2026', pinned: false, archived: false, needsReview: false, trashedAt: null, purgeEligible: false, revision: 1, createdAt: '2026-12-14T00:00:00.000Z', updatedAt: '2026-12-14T00:00:00.000Z', collectionIds: [], tags: [], deletedEdit: false, conflictOf: null, createdByDevice: null, inboxAt: null, inboxReason: null, snoozedUntil: null };
      const bodies: unknown[] = [{ item, period: 'day', localDate: '2026-12-14', created: true, restored: false, template: null }, { entries: [{ id: 'j1', date: '2026-12-14', period: 'day' }] }, { entries: [] }];
      let call = 0;
      const client = createHubClient({ request: async (req: HubRequest) => { seen.push(req); return { status: 200, headers: {}, body: bodies[call++] } as HubResponse; } } as never, opts);
      await client.saveSphereOpenJournalEntry('t', { period: 'day', localDate: '2026-12-14' });
      await client.saveSphereListJournalEntries('t', { from: '2026-12-01', to: '2026-12-31' });
      await client.saveSphereJournalOnThisDay('t', '2026-12-14', { maxYears: 5 });
      expect(seen.map((r) => [r.method, r.path])).toEqual([
        ['POST', '/api/v1/savesphere/journal/open'],
        ['GET', '/api/v1/savesphere/journal/entries?from=2026-12-01&to=2026-12-31'],
        ['GET', '/api/v1/savesphere/journal/on-this-day?today=2026-12-14&maxYears=5'],
      ]);
      expect(seen[0]).toMatchObject({ body: { period: 'day', localDate: '2026-12-14' }, headers: { authorization: 'Bearer t' } });
    });

    it('validates what the Hub sends back', async () => {
      await expect(createHubClient(fake({ body: { entries: [{ id: 'j1', date: 'nope', period: 'day' }] } }), opts).saveSphereListJournalEntries('t', { from: '2026-12-01', to: '2026-12-31' })).rejects.toBeInstanceOf(HubProtocolError);
    });
  });

  describe('graph (Milestone 1020)', () => {
    const answer = { nodes: [], edges: [], aggregated: false, truncated: false, clusters: [], refusedExpansions: [], counts: { nodes: 0, edges: 0, orphans: 0 }, layoutCacheKey: '0123456789abcdef' };

    it('builds the graph routes: encoded path, depth, comma-separated lists and the orphans flag', async () => {
      const seen: HubRequest[] = [];
      const client = createHubClient({ request: async (req: HubRequest) => { seen.push(req); return { status: 200, headers: {}, body: answer } as HubResponse; } } as never, opts);
      await client.saveSphereGraphLocal('t', 'item 1');
      await client.saveSphereGraphLocal('t', 'item1', { depth: 3 });
      await client.saveSphereGraphGlobal('t');
      await client.saveSphereGraphGlobal('t', { types: ['note', 'task'], tags: ['a b'], collectionIds: ['c1', 'c2'], from: '2026-01-01', to: '2026-12-31', q: 'seed', showOrphans: false, expand: ['unfiled'] });
      expect(seen.map((r) => [r.method, r.path])).toEqual([
        ['GET', '/api/v1/savesphere/graph/local/item%201'],
        ['GET', '/api/v1/savesphere/graph/local/item1?depth=3'],
        ['GET', '/api/v1/savesphere/graph/global'],
        ['GET', '/api/v1/savesphere/graph/global?types=note%2Ctask&tags=a+b&collections=c1%2Cc2&from=2026-01-01&to=2026-12-31&q=seed&orphans=false&expand=unfiled'],
      ]);
      expect(seen[0]).toMatchObject({ headers: { authorization: 'Bearer t' } });
    });

    it('validates what the Hub sends back', async () => {
      await expect(createHubClient(fake({ body: { ...answer, layoutCacheKey: 'nope' } }), opts).saveSphereGraphGlobal('t')).rejects.toBeInstanceOf(HubProtocolError);
    });
  });

  describe('tasks (Milestone 1015)', () => {
    const T = '2026-12-14T00:00:00.000Z';
    const task = { itemId: 'task1', status: 'done', due: null, completedAt: T, itemRevision: 2 };
    const completion = { id: 'c1', taskId: 'task1', completedAt: T, satisfiedDue: null };

    it('builds the task routes: method, encoded path, query and body', async () => {
      const seen: HubRequest[] = [];
      const bodies: unknown[] = [
        { task, completion, advanced: false, revisionId: 'r1', replayed: false }, { task, completion, advanced: false, revisionId: 'r1', replayed: true },
        { task: { ...task, status: 'todo', completedAt: null }, removedCompletionId: 'c1' }, { completions: [completion], nextCursor: null }, { completions: [], nextCursor: 'abc' }, { total: 3, softLimit: 20000, overSoftLimit: false },
      ];
      let call = 0;
      const client = createHubClient({ request: async (req: HubRequest) => { seen.push(req); return { status: 200, headers: {}, body: bodies[call++] } as HubResponse; } } as never, opts);
      await client.saveSphereCompleteTask('t', 'task 1');
      await client.saveSphereCompleteTask('t', 'task1', { id: 'c1' });
      await client.saveSphereUndoTaskCompletion('t', 'task1', { revisionId: 'r1' });
      await client.saveSphereListTaskCompletions('t', 'task1');
      await client.saveSphereListTaskCompletions('t', 'task1', { limit: 10, cursor: 'abc' });
      await client.saveSphereTasksSummary('t');
      expect(seen.map((r) => [r.method, r.path])).toEqual([
        ['POST', '/api/v1/savesphere/tasks/task%201/complete'],
        ['POST', '/api/v1/savesphere/tasks/task1/complete'],
        ['POST', '/api/v1/savesphere/tasks/task1/complete/undo'],
        ['GET', '/api/v1/savesphere/tasks/task1/completions'],
        ['GET', '/api/v1/savesphere/tasks/task1/completions?limit=10&cursor=abc'],
        ['GET', '/api/v1/savesphere/tasks/summary'],
      ]);
      expect(seen[0]).toMatchObject({ body: {}, headers: { authorization: 'Bearer t' } });
      expect(seen[1]).toMatchObject({ body: { id: 'c1' } });
      expect(seen[2]).toMatchObject({ body: { revisionId: 'r1' } });
    });

    it('validates what the Hub sends back and maps the typed refusals', async () => {
      await expect(createHubClient(fake({ body: { total: -1, softLimit: 20000, overSoftLimit: false } }), opts).saveSphereTasksSummary('t')).rejects.toBeInstanceOf(HubProtocolError);
      const stale = fake({ status: 409, body: { error: { code: 'conflict', message: 'The task changed.', reason: 'stale-plan' } } });
      await expect(createHubClient(stale, opts).saveSphereUndoTaskCompletion('t', 'task1', { revisionId: 'r1' })).rejects.toMatchObject({ status: 409, reason: 'stale-plan' });
    });
  });

  describe('attachments and blobs (Milestone 868)', () => {
    const sha = 'ab'.repeat(32);
    const bytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const blob = (res: Partial<HubResponse>) => fake({ body: bytes, ...res });

    it('builds the attachment paths, queries and bodies', async () => {
      const attachment = { id: 'a1', itemId: 'i1', sha256: sha, name: 'n', mediaType: 'text/plain', size: 1, role: 'attachment', trashedAt: null, revision: 1, createdAt: T };
      const t = fake({ body: attachment });
      const c = createHubClient(t, opts);
      await c.saveSphereAddAttachment('t', 'i 1', { uploadId: 'u' });
      await c.saveSphereTrashAttachment(undefined, 'i 1', 'a/1');
      await c.saveSphereRestoreAttachment(undefined, 'i 1', 'a/1');
      const list = createHubClient(fake({ body: { attachments: [attachment] } }), opts);
      expect((await list.saveSphereListAttachments(undefined, 'i')).attachments).toHaveLength(1);
      expect(t.seen.map((r) => [r.method, r.path])).toEqual([
        ['POST', '/api/v1/savesphere/items/i%201/attachments'],
        ['POST', '/api/v1/savesphere/items/i%201/attachments/a%2F1/trash'],
        ['POST', '/api/v1/savesphere/items/i%201/attachments/a%2F1/restore'],
      ]);
      expect(t.seen[0]).toMatchObject({ body: { uploadId: 'u' }, headers: { authorization: 'Bearer t' } });
      const queried = fake({ body: { attachments: [] } });
      const q = createHubClient(queried, opts);
      await q.saveSphereListAttachments(undefined, 'i', { trashed: true });
      await q.saveSphereListAttachments(undefined, 'i', { trashed: 'any' });
      await q.saveSphereListAttachments(undefined, 'i', { trashed: false });
      expect(queried.seen.map((r) => r.path)).toEqual([
        '/api/v1/savesphere/items/i/attachments?trashed=true',
        '/api/v1/savesphere/items/i/attachments?trashed=any',
        '/api/v1/savesphere/items/i/attachments?trashed=false',
      ]);
    });

    it('exports a deck as bytes with the server\'s file name and media type, and maps a refusal', async () => {
      const t = blob({ status: 200, headers: { 'Content-Disposition': 'attachment; filename="dude-bio-20261214.csv"', 'Content-Type': 'text/csv; charset=utf-8' } });
      const c = createHubClient(t, opts);
      expect(await c.saveSphereExportDeck('tok', { format: 'csv', deckId: 'd 1' })).toEqual({ bytes, fileName: 'dude-bio-20261214.csv', mediaType: 'text/csv; charset=utf-8' });
      expect(t.seen[0]).toMatchObject({ method: 'GET', path: '/api/v1/savesphere/decks/export?format=csv&deckId=d+1', responseType: 'bytes', headers: { authorization: 'Bearer tok' } });
      expect(await createHubClient(blob({ status: 200 }), opts).saveSphereExportDeck('tok', { format: 'markdown' })).toMatchObject({ fileName: 'dude-deck.md', mediaType: 'application/octet-stream' });
      const refused = blob({ status: 404, body: { error: { code: 'not-found', message: 'That deck does not exist.', reason: 'not-found' } } });
      await expect(createHubClient(refused, opts).saveSphereExportDeck('tok', { format: 'apkg' })).rejects.toMatchObject({ status: 404, reason: 'not-found' });
    });

    it('asks for bytes with an inclusive Range header and the disposition, and returns the whole blob as a 200', async () => {
      const t = blob({ status: 200 });
      const c = createHubClient(t, opts);
      const whole = await c.saveSphereGetBlob(undefined, sha);
      expect(whole).toEqual({ status: 200, bytes, start: 0, end: 9, size: 10 });
      expect(t.seen[0]).toMatchObject({ method: 'GET', path: `/api/v1/savesphere/blobs/${sha}`, responseType: 'bytes', headers: {} });
      await c.saveSphereGetBlob('tok', sha, { range: { start: 2, end: 5 }, disposition: 'inline' });
      expect(t.seen[1]).toMatchObject({ path: `/api/v1/savesphere/blobs/${sha}?disposition=inline`, headers: { range: 'bytes=2-5', authorization: 'Bearer tok' } });
      await c.saveSphereGetBlob(undefined, sha, { range: { start: 7 } });
      expect(t.seen[2]!.headers).toEqual({ range: 'bytes=7-' });
    });

    it('reads Content-Range of a 206, case-insensitively, and refuses a missing or malformed one', async () => {
      const piece = await createHubClient(blob({ status: 206, body: bytes.subarray(2, 6), headers: { 'Content-Range': 'bytes 2-5/10' } }), opts).saveSphereGetBlob(undefined, sha, { range: { start: 2, end: 5 } });
      expect(piece).toMatchObject({ status: 206, start: 2, end: 5, size: 10 });
      for (const headers of [{}, { 'content-range': 'bytes */10' }, { 'content-range': 'items 2-5/10' }]) {
        await expect(createHubClient(blob({ status: 206, headers }), opts).saveSphereGetBlob(undefined, sha)).rejects.toBeInstanceOf(HubProtocolError);
      }
    });

    it('rejects a bad range before the transport, throws the reason of a refusal, and refuses a body that is not bytes', async () => {
      const t = blob({ status: 200 });
      const c = createHubClient(t, opts);
      for (const range of [{ start: -1 }, { start: 1.5 }, { start: 5, end: 2 }, { start: 0, end: Number.NaN }]) await expect(c.saveSphereGetBlob(undefined, sha, { range })).rejects.toBeInstanceOf(RangeError);
      expect(t.seen).toEqual([]);
      const gone = fake({ status: 409, body: { error: { code: 'conflict', message: 'm', reason: 'blob-unavailable' } } });
      await expect(createHubClient(gone, opts).saveSphereGetBlob(undefined, sha)).rejects.toMatchObject({ status: 409, code: 'conflict', reason: 'blob-unavailable' });
      await expect(createHubClient(fake({ status: 502, body: 'bad gateway' }), opts).saveSphereGetBlob(undefined, sha)).rejects.toBeInstanceOf(HubProtocolError);
      await expect(createHubClient(fake({ status: 200, body: { not: 'bytes' } }), opts).saveSphereGetBlob(undefined, sha)).rejects.toBeInstanceOf(HubProtocolError);
    });
  });
});

describe('SaveSphere export methods (Milestone 885)', () => {
  const ID = '0192f0f4-7b7a-7a3e-8e1a-4c1f9a6f2b11';
  const job = {
    id: ID, status: 'running', createdAt: '2026-12-06T00:00:00.000Z', finishedAt: null, expiresAt: '2026-12-13T00:00:00.000Z', includesVault: false, items: 0, collections: 0, tags: 0, links: 0, attachments: 0, parts: 0,
    vaultItems: 0, bytes: 0, sha256: null, fileName: null, error: null,
  };
  const summary = {
    action: 'savesphere.export', includeVault: false, items: 1, notes: 1, files: 0, trashedItems: 0, collections: 0, tags: 0, links: 0, attachments: 0, originals: 0, originalBytes: 0, estimatedBytes: 10,
    vault: { state: 'none', items: 0, trashed: 0, unlocked: false, included: 0 }, running: false, retained: 0, retainLimit: 5,
  };

  it('builds the preview, start, list, job and delete requests with the bearer, and defaults the preview body to an empty object', async () => {
    const t = fake({ body: { confirmToken: 't', expiresAt: '2026-12-06T00:01:00.000Z', consequenceClass: ['database-write'], summary } });
    const c = createHubClient(t, opts);
    await c.saveSphereExportPreview('tok');
    await c.saveSphereExportPreview(undefined, { includeVault: true });
    expect(t.seen.map((r) => [r.method, r.path, r.body])).toEqual([
      ['POST', '/api/v1/savesphere/export/preview', {}],
      ['POST', '/api/v1/savesphere/export/preview', { includeVault: true }],
    ]);
    expect(t.seen[0]!.headers).toMatchObject({ authorization: 'Bearer tok' });

    const started = fake({ status: 202, body: job });
    const s = createHubClient(started, opts);
    expect((await s.saveSphereExportStart('tok', { confirmToken: 'c', includeVault: true, exportPassphrase: 'correct horse battery staple' })).status).toBe('running');
    expect(started.seen[0]).toMatchObject({ method: 'POST', path: '/api/v1/savesphere/export', body: { confirmToken: 'c', includeVault: true, exportPassphrase: 'correct horse battery staple' } });

    const listed = fake({ body: { jobs: [job], retainLimit: 5 } });
    const l = createHubClient(listed, opts);
    expect((await l.saveSphereExportJobs(undefined)).jobs).toHaveLength(1);
    const one = createHubClient(fake({ body: job }), opts);
    expect((await one.saveSphereExportJob(undefined, 'a/b')).id).toBe(ID);
    const del = fake({ body: { deleted: true, bytesFreed: 9 } });
    expect(await createHubClient(del, opts).saveSphereExportDelete(undefined, 'a/b')).toEqual({ deleted: true, bytesFreed: 9 });
    expect(listed.seen[0]).toMatchObject({ method: 'GET', path: '/api/v1/savesphere/export/jobs' });
    expect(del.seen[0]).toMatchObject({ method: 'DELETE', path: '/api/v1/savesphere/export/jobs/a%2Fb' });
  });

  it('downloads the package as bytes with an optional inclusive Range, and reads a 206', async () => {
    const bytes = new Uint8Array([9, 8, 7, 6, 5, 4]);
    const whole = fake({ status: 200, body: bytes });
    expect(await createHubClient(whole, opts).saveSphereExportDownload(undefined, ID)).toEqual({ status: 200, bytes, start: 0, end: 5, size: 6 });
    expect(whole.seen[0]).toMatchObject({ method: 'GET', path: `/api/v1/savesphere/export/jobs/${ID}/download`, responseType: 'bytes' });
    const part = fake({ status: 206, body: bytes.subarray(1, 3), headers: { 'content-range': 'bytes 1-2/6' } });
    expect(await createHubClient(part, opts).saveSphereExportDownload('tok', ID, { range: { start: 1, end: 2 } })).toMatchObject({ status: 206, start: 1, end: 2, size: 6 });
    expect(part.seen[0]!.headers).toMatchObject({ range: 'bytes=1-2', authorization: 'Bearer tok' });
    await expect(createHubClient(whole, opts).saveSphereExportDownload(undefined, ID, { range: { start: 5, end: 1 } })).rejects.toBeInstanceOf(RangeError);
  });

  it('throws the Hub\'s reason for a refusal and refuses a malformed answer', async () => {
    const busy = fake({ status: 409, body: { error: { code: 'conflict', message: 'm', reason: 'export-in-progress' } } });
    await expect(createHubClient(busy, opts).saveSphereExportStart(undefined, { confirmToken: 'c' })).rejects.toMatchObject({ status: 409, code: 'conflict', reason: 'export-in-progress' });
    const weak = fake({ status: 400, body: { error: { code: 'bad-request', message: 'm', reason: 'weak-passphrase' } } });
    await expect(createHubClient(weak, opts).saveSphereExportStart(undefined, { confirmToken: 'c', includeVault: true, exportPassphrase: 'short' })).rejects.toBeInstanceOf(HubApiError);
    await expect(createHubClient(fake({ status: 200, body: { jobs: 'no' } }), opts).saveSphereExportJobs(undefined)).rejects.toBeInstanceOf(HubProtocolError);
  });
});

describe('SaveSphere import methods (Milestone 886)', () => {
  const ID = '0192f0f4-7b7a-7a3e-8e1a-4c1f9a6f2b11';
  const job = {
    id: ID, status: 'running', mode: 'into-empty', createdAt: '2026-12-06T00:00:00.000Z', finishedAt: null, exportId: null, items: 0, collections: 0, tags: 0, links: 0, attachments: 0, originals: 0,
    includesVault: false, vaultItems: 0, bytes: 10, error: null,
  };
  const summary = {
    action: 'savesphere.import', exportId: ID, createdAt: '2026-12-06T00:00:00.000Z', formatVersion: 1, packageBytes: 10, packageSha256: 'a'.repeat(64), items: 1, notes: 1, files: 0, trashedItems: 0,
    collections: 0, tags: 0, links: 0, attachments: 0, originals: 0, originalBytes: 0, vault: { present: false, items: 0, passphraseRequired: false },
    library: { empty: true, items: 0, collections: 0, tags: 0 }, conflicts: { items: 0, collections: 0, attachments: 0, links: 0 }, modes: { intoEmpty: true, mergeAsCopies: true }, running: false,
  };

  it('builds the preview, start, list and job requests with the bearer', async () => {
    const t = fake({ body: { confirmToken: 't', expiresAt: '2026-12-06T00:01:00.000Z', consequenceClass: ['database-write'], summary } });
    const c = createHubClient(t, opts);
    await c.saveSphereImportPreview('tok', { uploadId: 'up_1' });
    expect(t.seen[0]).toMatchObject({ method: 'POST', path: '/api/v1/savesphere/import/preview', body: { uploadId: 'up_1' } });
    expect(t.seen[0]!.headers).toMatchObject({ authorization: 'Bearer tok' });

    const started = fake({ status: 202, body: job });
    const s = createHubClient(started, opts);
    expect((await s.saveSphereImportStart('tok', { uploadId: 'up_1', confirmToken: 'c', mode: 'merge-as-copies', exportPassphrase: 'correct horse battery staple' })).status).toBe('running');
    expect(started.seen[0]).toMatchObject({ method: 'POST', path: '/api/v1/savesphere/import', body: { uploadId: 'up_1', confirmToken: 'c', mode: 'merge-as-copies', exportPassphrase: 'correct horse battery staple' } });

    const listed = fake({ body: { jobs: [job], retainLimit: 25 } });
    expect((await createHubClient(listed, opts).saveSphereImportJobs(undefined)).jobs).toHaveLength(1);
    expect(listed.seen[0]).toMatchObject({ method: 'GET', path: '/api/v1/savesphere/import/jobs' });
    const one = fake({ body: job });
    expect((await createHubClient(one, opts).saveSphereImportJob(undefined, 'a/b')).id).toBe(ID);
    expect(one.seen[0]).toMatchObject({ method: 'GET', path: '/api/v1/savesphere/import/jobs/a%2Fb' });
  });

  it('throws the Hub\'s reason for a refusal and refuses a malformed answer', async () => {
    const refused = fake({ status: 400, body: { error: { code: 'bad-request', message: 'm', reason: 'import-refused' } } });
    await expect(createHubClient(refused, opts).saveSphereImportPreview(undefined, { uploadId: 'up_1' })).rejects.toMatchObject({ status: 400, code: 'bad-request', reason: 'import-refused' });
    const full = fake({ status: 409, body: { error: { code: 'conflict', message: 'm', reason: 'library-not-empty' } } });
    await expect(createHubClient(full, opts).saveSphereImportStart(undefined, { uploadId: 'up_1', confirmToken: 'c' })).rejects.toBeInstanceOf(HubApiError);
    await expect(createHubClient(fake({ status: 200, body: { jobs: 'no' } }), opts).saveSphereImportJobs(undefined)).rejects.toBeInstanceOf(HubProtocolError);
  });
});

describe('SaveSphere bookmark refetch and link-fetch setting (Milestone 896)', () => {
  const bookmark = {
    itemId: 'i_1', url: 'https://example.com', normalizedUrl: 'https://example.com/', finalUrl: null, siteName: null, description: null, iconSha256: null, imageSha256: null,
    fetchState: 'pending', fetchError: null, fetchedAt: null, archiveState: 'none', archiveError: null,
  };
  it('posts the refetch and reads and writes the switch', async () => {
    const bodies = [bookmark, { metadata: true, updatedAt: null }, { metadata: false, updatedAt: 't' }];
    const t = fake({ body: undefined });
    let call = 0;
    const transport = { request: async (req: HubRequest) => { t.seen.push(req); return { status: 200, headers: {}, body: bodies[call++] } as HubResponse; } };
    const c = createHubClient(transport as never, opts);
    expect((await c.saveSphereRefetchBookmark('t', 'i_1')).fetchState).toBe('pending');
    expect((await c.saveSphereGetLinkFetchSettings('t')).metadata).toBe(true);
    expect((await c.saveSphereUpdateLinkFetchSettings('t', { metadata: false })).metadata).toBe(false);
    expect(t.seen.map((r) => [r.method, r.path])).toEqual([
      ['POST', '/api/v1/savesphere/bookmarks/i_1/refetch'],
      ['GET', '/api/v1/savesphere/settings/link-fetch'],
      ['PUT', '/api/v1/savesphere/settings/link-fetch'],
    ]);
    expect(t.seen[2]!.body).toEqual({ metadata: false });
  });
  it('reads one bookmark with its snapshot (Milestone 899)', async () => {
    const t = fake({ body: { bookmark, snapshot: { markdown: '# A', truncated: false, snapshotAt: null, title: null, byline: null, siteName: null }, snapshotError: null } });
    const view = await createHubClient(t, opts).saveSphereGetBookmark('t', 'i_1');
    expect(view.snapshot?.markdown).toBe('# A');
    expect(t.seen.map((r) => [r.method, r.path])).toEqual([['GET', '/api/v1/savesphere/bookmarks/i_1']]);
  });
  it('refuses a malformed answer', async () => {
    await expect(createHubClient(fake({ status: 200, body: { metadata: 'x' } }), opts).saveSphereGetLinkFetchSettings('t')).rejects.toBeInstanceOf(HubProtocolError);
  });
});

describe('SaveSphere inbox methods (Milestone 898)', () => {
  const T = '2026-12-07T00:00:00.000Z';
  const item = {
    id: 'i_1', type: 'note', title: 'T', pinned: false, archived: false, needsReview: false, trashedAt: null, purgeEligible: false, revision: 2, createdAt: T, updatedAt: T,
    collectionIds: [], tags: [], deletedEdit: false, conflictOf: null, createdByDevice: null, inboxAt: null, inboxReason: null, snoozedUntil: null,
  };
  const bulk = { action: 'snooze', applied: 1, unchanged: 0, failed: 0, results: [{ itemId: 'i_1', status: 'applied' }] };
  it('lists with the filters as a query, counts, triages one item and many, and snoozes', async () => {
    const bodies = [
      { entries: [{ item: { ...item, inboxAt: T, inboxReason: 'capture' }, channel: 'quick', seenAgainCount: 0, lastSeenAt: null, bookmark: null }], nextCursor: null },
      { total: 1, needsReview: 0, duplicates: 0, snoozed: 0, nextWakeAt: null },
      { status: 'applied', item },
      { ...bulk, action: 'done' },
      bulk,
    ];
    const t = fake({ body: undefined });
    let call = 0;
    const transport = { request: async (req: HubRequest) => { t.seen.push(req); return { status: 200, headers: {}, body: bodies[call++] } as HubResponse; } };
    const c = createHubClient(transport as never, opts);
    expect((await c.saveSphereInboxList('t', { tab: 'needs-review', type: 'bookmark', channel: 'drop', snoozed: 'show', limit: 20, cursor: 'c' })).entries).toHaveLength(1);
    expect((await c.saveSphereInboxCount('t')).total).toBe(1);
    expect((await c.saveSphereInboxTriageItem('t', 'i 1', { action: 'file', collectionId: 'n_1' })).item.id).toBe('i_1');
    expect((await c.saveSphereInboxTriage('t', { itemIds: ['i_1'], action: 'done' })).action).toBe('done');
    expect((await c.saveSphereInboxSnooze('t', { itemIds: ['i_1'], until: T })).applied).toBe(1);
    expect(t.seen.map((r) => [r.method, r.path])).toEqual([
      ['GET', '/api/v1/savesphere/inbox?tab=needs-review&type=bookmark&channel=drop&snoozed=show&limit=20&cursor=c'],
      ['GET', '/api/v1/savesphere/inbox/count'],
      ['POST', '/api/v1/savesphere/inbox/items/i%201/triage'],
      ['POST', '/api/v1/savesphere/inbox/triage'],
      ['POST', '/api/v1/savesphere/inbox/snooze'],
    ]);
    expect(t.seen[2]!.body).toEqual({ action: 'file', collectionId: 'n_1' });
    expect(t.seen[4]!.body).toEqual({ itemIds: ['i_1'], until: T });
  });
  it('refuses a malformed answer', async () => {
    await expect(createHubClient(fake({ status: 200, body: { total: 'x' } }), opts).saveSphereInboxCount('t')).rejects.toBeInstanceOf(HubProtocolError);
  });
});

describe('SaveSphere archive original methods (Milestone 897)', () => {
  const bookmark = {
    itemId: 'i_1', url: 'https://vimeo.com/1', normalizedUrl: 'https://vimeo.com/1', finalUrl: null, siteName: null, description: null, iconSha256: null, imageSha256: null,
    fetchState: 'done', fetchError: null, fetchedAt: null, archiveState: 'refused', archiveError: 'needs-yt-dlp',
  };
  const settings = { enabled: false, ytDlpPath: null, ytDlpVersion: null, jsRuntimePath: null, ffmpegPath: null, maxBytes: 2 * 1024 ** 3, timeoutSeconds: 1800, updatedAt: null };
  it('posts the request and reads and writes the settings', async () => {
    const bodies = [bookmark, settings, { ...settings, enabled: true, ytDlpPath: '/opt/yt-dlp', ytDlpVersion: '2026.12.06', updatedAt: 't' }];
    const t = fake({ body: undefined });
    let call = 0;
    const transport = { request: async (req: HubRequest) => { t.seen.push(req); return { status: 200, headers: {}, body: bodies[call++] } as HubResponse; } };
    const c = createHubClient(transport as never, opts);
    expect((await c.saveSphereArchiveBookmark('t', 'i_1')).archiveError).toBe('needs-yt-dlp');
    expect((await c.saveSphereGetArchiveSettings('t')).enabled).toBe(false);
    const update = { enabled: true, ytDlpPath: '/opt/yt-dlp', jsRuntimePath: null, ffmpegPath: null, maxBytes: 2 * 1024 ** 3, timeoutSeconds: 1800 };
    expect((await c.saveSphereUpdateArchiveSettings('t', update)).ytDlpVersion).toBe('2026.12.06');
    expect(t.seen.map((r) => [r.method, r.path])).toEqual([
      ['POST', '/api/v1/savesphere/bookmarks/i_1/archive'],
      ['GET', '/api/v1/savesphere/settings/archive'],
      ['PUT', '/api/v1/savesphere/settings/archive'],
    ]);
    expect(t.seen[2]!.body).toEqual(update);
  });
  it('refuses a malformed answer', async () => {
    await expect(createHubClient(fake({ status: 200, body: { enabled: 'x' } }), opts).saveSphereGetArchiveSettings('t')).rejects.toBeInstanceOf(HubProtocolError);
    await expect(createHubClient(fake({ status: 200, body: { ...bookmark, archiveError: undefined } }), opts).saveSphereArchiveBookmark('t', 'i_1')).rejects.toBeInstanceOf(HubProtocolError);
  });
});

describe('SaveSphere mail ingest (Milestone 905)', () => {
  it('posts the raw message with the Worker headers and the token as the bearer, and reads the three owner routes', async () => {
    const t = fake({ status: 201, body: { result: 'accepted', reason: null, duplicate: false, itemId: 'i1' } });
    const c = createHubClient(t, opts);
    const raw = new TextEncoder().encode('Subject: x hi');
    expect((await c.ingestMail('dit_x', raw, { cfAuth: 'dmarc=pass', envelopeFrom: 'a@example.com', envelopeTo: 'save@example.com' })).result).toBe('accepted');
    expect(t.seen[0]).toMatchObject({
      method: 'POST', path: '/api/v1/ingest/mail',
      headers: { authorization: 'Bearer dit_x', 'content-type': 'message/rfc822', 'x-dude-raw-size': String(raw.byteLength), 'x-dude-cf-auth': 'dmarc=pass', 'x-dude-envelope-from': 'a@example.com', 'x-dude-envelope-to': 'save@example.com' },
    });
    expect(t.seen[0]!.rawBody).toEqual(raw);
    const bare = fake({ status: 200, body: { result: 'dropped', reason: 'unauthenticated', duplicate: false, itemId: null } });
    await createHubClient(bare, opts).ingestMail('dit_x', raw, { cfAuth: 'unavailable' });
    expect(Object.keys(bare.seen[0]!.headers ?? {}).sort()).toEqual(['authorization', 'content-type', 'x-dude-cf-auth', 'x-dude-raw-size']);

    const owner = fake({ status: 200, body: { entries: ['a@example.com'], updatedAt: null } });
    const oc = createHubClient(owner, opts);
    expect((await oc.saveSphereGetMailAllowlist('t')).entries).toEqual(['a@example.com']);
    await oc.saveSphereSetMailAllowlist('t', ['a@example.com']);
    const dropped = { unauthenticated: 0, 'sender-not-allowed': 0, unparseable: 0, 'too-large': 0, 'no-sender': 0 };
    const settings = createHubClient(fake({ status: 200, body: { allowlistSize: 1, accepted: 2, duplicates: 0, dropped, unparseable: 0, lastReceivedAt: null, lastAcceptedAt: null } }), opts);
    expect((await settings.saveSphereGetMailSettings('t')).accepted).toBe(2);
    expect(owner.seen.map((r) => [r.method, r.path])).toEqual([['GET', '/api/v1/savesphere/settings/mail-allowlist'], ['PUT', '/api/v1/savesphere/settings/mail-allowlist']]);
    expect(owner.seen[1]!.body).toEqual({ entries: ['a@example.com'] });
  });
  it('posts the Worker deploy request and reads the closed answer', async () => {
    const steps = ['zone', 'email-routing', 'worker', 'secret', 'rule'].map((step) => ({ step, outcome: 'ok' }));
    const t = fake({ status: 200, body: { result: 'deployed', steps, rotated: false } });
    const body = { apiToken: 'a'.repeat(40), domain: 'example.net', hubUrl: 'https://hub.example.net' };
    expect((await createHubClient(t, opts).saveSphereDeployMailWorker('t', body)).result).toBe('deployed');
    expect(t.seen[0]).toMatchObject({ method: 'POST', path: '/api/v1/savesphere/mail/worker/deploy', body });
    await expect(createHubClient(fake({ status: 200, body: { result: 'deployed', steps: [], rotated: false } }), opts).saveSphereDeployMailWorker('t', body)).rejects.toBeInstanceOf(HubProtocolError);
  });
  it('refuses a malformed answer', async () => {
    await expect(createHubClient(fake({ status: 200, body: { result: 'maybe' } }), opts).ingestMail('dit_x', new Uint8Array(1), { cfAuth: 'unavailable' })).rejects.toBeInstanceOf(HubProtocolError);
  });
});

describe('SaveSphere capture, ingest and extension-origin methods (Milestone 895)', () => {
  const ID = 'item_1';
  const KEY = 'k'.repeat(16);
  const response = { itemId: ID, key: KEY, channel: 'quick', outcome: 'created', duplicate: false };
  const session = {
    uploadId: 'u1', state: 'open', size: 3, sha256: null, chunkSize: 1048576, chunkCount: 1, received: [], receivedChunks: 0, receivedBytes: 0, createdAt: 't', expiresAt: 't', mime: null, name: null, blob: null, failure: null,
  };

  it('posts a capture as the owner (no credential header) or a device, and treats a 200 replay like a 201', async () => {
    const t = fake({ status: 201, body: response });
    const c = createHubClient(t, opts);
    expect(await c.saveSphereCapture(undefined, { idempotencyKey: KEY, channel: 'quick', text: 'x' })).toEqual(response);
    await c.saveSphereCapture('ddt_x', { idempotencyKey: KEY, channel: 'share-android', url: 'https://example.com' });
    expect(t.seen[0]).toMatchObject({ method: 'POST', path: '/api/v1/savesphere/captures', body: { idempotencyKey: KEY, channel: 'quick', text: 'x' } });
    expect(t.seen[0]!.headers?.authorization).toBeUndefined();
    expect(t.seen[1]!.headers).toMatchObject({ authorization: 'Bearer ddt_x' });
    const replay = fake({ status: 200, body: { ...response, duplicate: true } });
    expect((await createHubClient(replay, opts).saveSphereCapture('ddt_x', { idempotencyKey: KEY, channel: 'quick', text: 'x' })).duplicate).toBe(true);
  });

  it('throws the SaveSphere reason of a refused capture and refuses a malformed answer', async () => {
    const refused = fake({ status: 403, body: { error: { code: 'forbidden', message: 'm', reason: 'category-disabled' } } });
    await expect(createHubClient(refused, opts).saveSphereCapture('ddt_x', { idempotencyKey: KEY, channel: 'quick', text: 'x' })).rejects.toMatchObject({ status: 403, reason: 'category-disabled' });
    await expect(createHubClient(fake({ status: 201, body: { ...response, outcome: 'duplicate' } }), opts).saveSphereCapture(undefined, { idempotencyKey: KEY, channel: 'quick', text: 'x' })).rejects.toBeInstanceOf(HubProtocolError);
  });

  it('sends the ingest token as the bearer to the token-only routes, with the chunk as a raw body and its checksum header', async () => {
    const t = fake({ status: 201, body: response });
    const c = createHubClient(t, opts);
    await c.ingestCapture('dit_x', { idempotencyKey: KEY, channel: 'ingest', text: 'x' });
    expect(t.seen[0]).toMatchObject({ method: 'POST', path: '/api/v1/ingest/captures', headers: { authorization: 'Bearer dit_x' } });
    const up = fake({ status: 201, body: session });
    const uc = createHubClient(up, opts);
    await uc.ingestCreateUpload('dit_x', { size: 3, name: 'a.txt', mime: 'text/plain' });
    await uc.ingestUploadStatus('dit_x', 'a b');
    await uc.ingestAbortUpload('dit_x', 'u1').catch(() => undefined);
    expect(up.seen.map((r) => [r.method, r.path])).toEqual([['POST', '/api/v1/ingest/uploads'], ['GET', '/api/v1/ingest/uploads/a%20b'], ['DELETE', '/api/v1/ingest/uploads/u1']]);
    const chunk = fake({ status: 200, body: { uploadId: 'u1', index: 2, size: 1, sha256: 'a'.repeat(64), duplicate: false, receivedChunks: 1, receivedBytes: 1, expiresAt: 't' } });
    await createHubClient(chunk, opts).ingestPutUploadChunk('dit_x', 'u1', 2, new Uint8Array(1), { sha256: 'a'.repeat(64) });
    expect(chunk.seen[0]).toMatchObject({ method: 'PUT', path: '/api/v1/ingest/uploads/u1/chunks/2', headers: { authorization: 'Bearer dit_x', 'content-type': 'application/octet-stream', 'x-chunk-sha256': 'a'.repeat(64) } });
    expect(chunk.seen[0]!.rawBody).toEqual(new Uint8Array(1));
    const complete = fake({ status: 200, body: { uploadId: 'u1', state: 'complete', sha256: 'b'.repeat(64), size: 3, blobRef: 'upload:u1', expiresAt: 't' } });
    expect((await createHubClient(complete, opts).ingestCompleteUpload('dit_x', 'u1')).state).toBe('complete');
    expect(complete.seen[0]).toMatchObject({ method: 'POST', path: '/api/v1/ingest/uploads/u1/complete' });
  });

  it('reads and replaces the extension-origin allowlist as the owner', async () => {
    const origin = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';
    const t = fake({ body: { origins: [origin] } });
    const c = createHubClient(t, opts);
    expect(await c.getIngestOrigins(undefined)).toEqual({ origins: [origin] });
    expect(await c.setIngestOrigins('dob_x', [origin])).toEqual({ origins: [origin] });
    expect(t.seen.map((r) => [r.method, r.path])).toEqual([['GET', '/api/v1/admin/ingest-origins'], ['PUT', '/api/v1/admin/ingest-origins']]);
    expect(t.seen[1]).toMatchObject({ body: { origins: [origin] }, headers: { authorization: 'Bearer dob_x' } });
    await expect(createHubClient(fake({ body: { origins: ['https://example.com'] } }), opts).getIngestOrigins(undefined)).rejects.toBeInstanceOf(HubProtocolError);
  });
});
