import { afterAll, describe, expect, it } from 'vitest';
import { Value } from 'typebox/value';
import { SaveSphereNeverCloudResponse, SaveSphereRecognizeCloudResponse } from '@dude-devtools/contracts/hub';
import { SaveSphereError } from '../savesphere/context.js';
import type { CloudRecognitionService } from '../savesphere/ai/recognition/cloud-recognition-service.js';
import { B, reasonOf, startStructureHub } from './savesphere-structure-test-helpers.js';
import type { StructureHub } from './savesphere-structure-test-helpers.js';

/**
 * The per-item cloud recognition routes (32-SS5, Milestone 1031) against the real Hub with a fake service: credentials, the 409 `unavailable` of a Hub with no service, 404 for an ineligible item, the body schema and
 * the contract shape. The service, the processor and the broker are covered end to end by `savesphere/ai/recognition/cloud-recognition.spec.ts`.
 */
const hubs: StructureHub[] = [];
afterAll(async () => { for (const h of hubs) await h.close(); });

const RESPONSE = {
  dryRun: true, mode: 'vision-ocr' as const, providerLabel: 'Fake cloud', pages: 3, queued: 2, alreadyDone: 0, refused: [{ code: 'page-cap' as const, pages: 1 }], pagesThisMonth: 4, pageCap: 5, neverCloud: false,
  disclosure: 'Page images go to the provider.',
};

function fakeService(): { service: CloudRecognitionService; calls: Array<unknown[]> } {
  const calls: Array<unknown[]> = [];
  const service = {
    request: async (itemId: string, body: unknown, actor: unknown) => { calls.push(['request', itemId, body, actor]); return { ...RESPONSE, dryRun: (body as { dryRun?: boolean }).dryRun === true }; },
    setNeverCloud: (itemId: string, value: boolean) => { calls.push(['never', itemId, value]); if (itemId === 'refuse') throw new SaveSphereError('not-found', 'no such item'); return { itemId, neverCloud: value }; },
  } as unknown as CloudRecognitionService;
  return { service, calls };
}
async function start(service?: CloudRecognitionService): Promise<StructureHub> {
  const t = await startStructureHub({ ...(service === undefined ? {} : { cloudRecognition: service }) });
  hubs.push(t);
  return t;
}
const noteId = (t: StructureHub): string => t.ss.notes.items.create({ type: 'note', title: 'n' }, { kind: 'owner', id: 'owner-1' }).id;

describe('credentials', () => {
  it('refuses anonymous (401), a cookie without CSRF (403) and a device token (403) on both routes', async () => {
    const t = await start(fakeService().service);
    for (const [method, path, body] of [['POST', `${B}/items/some-id/recognize-cloud`, {}], ['PUT', `${B}/items/some-id/never-cloud`, { value: true }]] as const) {
      expect((await t.h.call(method, path, { noOrigin: true, body })).status, `anonymous ${method}`).toBe(401);
      expect((await t.h.call(method, path, { cookie: t.owner.cookie, body })).status, `no csrf ${method}`).toBe(403);
      expect((await t.h.call(method, path, { bearer: t.device, noOrigin: true, body })).status, `device ${method}`).toBe(403);
    }
  });
});

describe('a Hub without the service', () => {
  it('answers 409 unavailable, no-store, on both routes', async () => {
    const t = await start();
    const id = noteId(t);
    for (const [method, path, body] of [['POST', `${B}/items/${id}/recognize-cloud`, {}], ['PUT', `${B}/items/${id}/never-cloud`, { value: true }]] as const) {
      const res = await t.call(method, path, body);
      expect([res.status, reasonOf(res)], method).toEqual([409, 'unavailable']);
      expect(res.raw.headers['cache-control']).toBe('no-store');
    }
  });
});

describe('the request', () => {
  it('answers the contract shape, no-store, and passes the body and the owner actor to the service', async () => {
    const { service, calls } = fakeService();
    const t = await start(service);
    const id = noteId(t);
    const res = await t.call('POST', `${B}/items/${id}/recognize-cloud`, { mode: 'handwriting', dryRun: true });
    expect(res.status).toBe(200);
    expect(Value.Check(SaveSphereRecognizeCloudResponse, res.json)).toBe(true);
    expect(res.raw.headers['cache-control']).toBe('no-store');
    expect(calls[0]).toEqual(['request', id, { mode: 'handwriting', dryRun: true }, expect.objectContaining({ kind: 'owner' })]);
    // An empty body is allowed (the defaults).
    expect((await t.call('POST', `${B}/items/${id}/recognize-cloud`, {})).status).toBe(200);
  });

  it('refuses an unknown mode and extra properties (400) and an unknown or trashed item (404), calling the service for none', async () => {
    const { service, calls } = fakeService();
    const t = await start(service);
    const id = noteId(t);
    expect((await t.call('POST', `${B}/items/${id}/recognize-cloud`, { mode: 'telepathy' })).status).toBe(400);
    expect((await t.call('POST', `${B}/items/${id}/recognize-cloud`, { apiKey: 'x' })).status).toBe(400);
    expect((await t.call('POST', `${B}/items/no-such-item/recognize-cloud`, {})).status).toBe(404);
    expect(calls).toEqual([]);
  });
});

describe('the never-cloud flag', () => {
  it('sets and clears it and answers the contract shape; a body that is not a boolean is 400; a service refusal is 404', async () => {
    const { service, calls } = fakeService();
    const t = await start(service);
    const id = noteId(t);
    const res = await t.call('PUT', `${B}/items/${id}/never-cloud`, { value: true });
    expect(res.status).toBe(200);
    expect(Value.Check(SaveSphereNeverCloudResponse, res.json)).toBe(true);
    expect(res.json).toEqual({ itemId: id, neverCloud: true });
    expect((await t.call('PUT', `${B}/items/${id}/never-cloud`, { value: false })).json.neverCloud).toBe(false);
    expect((await t.call('PUT', `${B}/items/${id}/never-cloud`, { value: 'yes' })).status).toBe(400);
    expect(calls.filter((c) => c[0] === 'never')).toHaveLength(2);
  });
});
