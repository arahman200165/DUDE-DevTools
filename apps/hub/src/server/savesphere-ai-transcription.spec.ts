import { afterAll, describe, expect, it } from 'vitest';
import { Value } from 'typebox/value';
import { HUB_AUDIT_EVENTS, SaveSphereItemTranscripts, SaveSphereTranscribeResponse, SaveSphereTranscriptionStatus } from '@dude-devtools/contracts/hub';
import { STEP_UP_WINDOW_MS } from '../auth/sessions.js';
import { TranscriptionSettingsError } from '../savesphere/ai/transcription/transcription-service.js';
import type { RecordingTranscriptView } from '../savesphere/ai/transcription/transcript-view.js';
import type { TranscribeRequestOutcome, TranscriptionService, TranscriptionStatusView } from '../savesphere/ai/transcription/transcription-service.js';
import { B, reasonOf, startStructureHub } from './savesphere-structure-test-helpers.js';
import type { StructureHub } from './savesphere-structure-test-helpers.js';

/**
 * The transcription routes (32-SS5, Milestone 1030) against the real Hub with a fake `TranscriptionService`: credentials, step-up on the install, the 409 `unavailable` of a Hub with no service, the refusals, the
 * skipped outcomes and the contract shape. The service itself (processor, install, queue) is covered by `savesphere/ai/transcription/*.spec.ts`.
 */
const T = `${B}/ai/transcription`;
const hubs: StructureHub[] = [];
afterAll(async () => { for (const h of hubs) await h.close(); });

const STATUS: TranscriptionStatusView = {
  sidecar: 'present', engine: 'missing', hostClass: 'container',
  models: [
    { name: 'base.en-q5_1', label: 'Base (quantized)', bytes: 59721011, state: 'not-installed', lastError: null, refusal: null },
    { name: 'base.en', label: 'Base', bytes: 147964211, state: 'corrupt', lastError: 'hash-mismatch', refusal: null },
    { name: 'small.en', label: 'Small (accurate)', bytes: 487614201, state: 'not-installed', lastError: null, refusal: 'container' },
  ],
  selectedModel: 'base.en-q5_1', defaultModel: 'base.en-q5_1', taskEnabled: true, queue: { queued: 1, running: 1, failed: 0 },
  current: { itemId: 'item-1', attachmentId: 'att-1', chunk: 2, chunks: 5, audioSeconds: 600, elapsedSeconds: 40 },
  rtf: { last: 0.4, average: 0.42, samples: 3 },
  limits: { maxSeconds: 14400, maxBytes: 209715200, chunkSeconds: 300, formats: ['wav', 'aiff', 'flac', 'mp3', 'ogg-vorbis'] }, notice: 'Transcription runs on this Hub.',
};

const RECORDINGS: RecordingTranscriptView[] = [
  { attachmentId: 'att-1', name: 'talk.wav', mediaType: 'audio/wav', size: 10, state: 'done', code: null, progress: null, transcript: { model: 'base.en', durationMs: 5000, flags: [], segments: [{ startMs: 0, endMs: 2000, text: 'hello there' }, { startMs: 2000, endMs: 5000, text: 'general', flag: 'repetition-flagged' }] } },
  { attachmentId: 'att-2', name: 'b.mp4', mediaType: 'video/mp4', size: 20, state: 'failed', code: 'needs-audio-extraction', progress: null, transcript: null },
  { attachmentId: 'att-3', name: 'c.mp3', mediaType: 'audio/mpeg', size: 30, state: 'running', code: null, progress: { chunk: 1, chunks: 3, audioSeconds: 300, elapsedSeconds: 30 }, transcript: null },
];

interface Calls { installs: unknown[]; models: unknown[]; requests: Array<[string, string | undefined]> }
function fakeService(outcome: TranscribeRequestOutcome = { state: 'queued', queued: 1, alreadyQueued: 0 }): { service: TranscriptionService; calls: Calls } {
  const calls: Calls = { installs: [], models: [], requests: [] };
  const service = {
    status: async () => STATUS,
    setModel: async (model: unknown) => {
      calls.models.push(model);
      if (model === 'small.en') throw new TranscriptionSettingsError('model-refused', 'container');
      return { ...STATUS, selectedModel: model as TranscriptionStatusView['selectedModel'] };
    },
    startInstall: async (model: unknown) => {
      calls.installs.push(model);
      if (model === 'small.en') throw new TranscriptionSettingsError('model-refused', 'low-memory');
      return STATUS;
    },
    requestTranscription: (itemId: string, attachmentId: string | undefined) => { calls.requests.push([itemId, attachmentId]); return outcome; },
    stageAudio: async (_itemId: string, _attachmentId: string, uploadId: string) => (uploadId === 'good' ? 'staged' : 'not-wav'),
    itemTranscripts: async (itemId: string) => { calls.requests.push([itemId, 'transcript']); return RECORDINGS; },
    cancelRunning: () => false,
    refresh: async () => false,
    selectedModel: () => 'base.en-q5_1' as const,
    whenIdle: async () => undefined,
  } as unknown as TranscriptionService;
  return { service, calls };
}
async function start(service?: TranscriptionService): Promise<StructureHub> {
  const t = await startStructureHub({ ...(service === undefined ? {} : { transcription: service }) });
  hubs.push(t);
  return t;
}
const noteId = (t: StructureHub): string => t.ss.notes.items.create({ type: 'note', title: 'n' }, { kind: 'owner', id: 'owner-1' }).id;

describe('credentials', () => {
  it('refuses anonymous (401), a cookie without CSRF on writes (403) and a device token (403) on every route', async () => {
    const t = await start(fakeService().service);
    const probes: Array<[string, string, unknown?]> = [
      ['GET', T], ['POST', `${T}/model/install`, { model: 'base.en' }], ['PUT', `${T}/settings`, { model: 'base.en' }], ['POST', `${B}/items/some-id/transcribe`, {}], ['GET', `${B}/items/some-id/transcript`],
    ];
    for (const [method, path, body] of probes) {
      const extra = body === undefined ? {} : { body };
      expect((await t.h.call(method, path, { noOrigin: true, ...extra })).status, `anonymous ${method} ${path}`).toBe(401);
      if (method !== 'GET') expect((await t.h.call(method, path, { cookie: t.owner.cookie, ...extra })).status, `no csrf ${method} ${path}`).toBe(403);
      expect((await t.h.call(method, path, { bearer: t.device, noOrigin: true, ...extra })).status, `device ${method} ${path}`).toBe(403);
    }
  });
});

describe('a Hub without the transcription service answers 409 unavailable on every route', () => {
  it('has no service wired', async () => {
    const t = await start();
    const id = noteId(t);
    for (const [method, path, body] of [['GET', T, undefined], ['POST', `${T}/model/install`, { model: 'base.en' }], ['PUT', `${T}/settings`, { model: 'base.en' }], ['POST', `${B}/items/${id}/transcribe`, {}], ['GET', `${B}/items/${id}/transcript`, undefined]] as Array<[string, string, unknown]>) {
      const res = await t.call(method, path, body);
      expect([res.status, reasonOf(res)], `${method} ${path}`).toEqual([409, 'unavailable']);
      expect(res.raw.headers['cache-control']).toBe('no-store');
    }
  });
});

describe('the status', () => {
  it('answers the contract shape, no-store, and nothing but counts and closed words', async () => {
    const t = await start(fakeService().service);
    const res = await t.call('GET', T);
    expect(res.status).toBe(200);
    expect(res.raw.headers['cache-control']).toBe('no-store');
    expect(Value.Check(SaveSphereTranscriptionStatus, res.json)).toBe(true);
    expect(res.json).toMatchObject({ hostClass: 'container', selectedModel: 'base.en-q5_1', models: [{ name: 'base.en-q5_1' }, { lastError: 'hash-mismatch' }, { refusal: 'container' }] });
  });
});

describe('the model install', () => {
  it('needs a recent step-up, and a refused step-up reaches no service', async () => {
    const { service, calls } = fakeService();
    const t = await start(service);
    t.h.clock.t += STEP_UP_WINDOW_MS + 1;
    const res = await t.call('POST', `${T}/model/install`, { model: 'base.en' });
    expect([res.status, res.json.error.code]).toEqual([403, 'step-up-required']);
    expect(calls.installs).toEqual([]);
  });

  it('starts the install and answers the status', async () => {
    const { service, calls } = fakeService();
    const t = await start(service);
    const status = await t.ok('POST', `${T}/model/install`, { model: 'base.en' });
    expect(Value.Check(SaveSphereTranscriptionStatus, status)).toBe(true);
    expect(calls.installs).toEqual(['base.en']);
  });

  it('refuses an unknown model (400), an extra field (400) and a refused model (409 model-refused naming the cause)', async () => {
    const { service, calls } = fakeService();
    const t = await start(service);
    expect((await t.call('POST', `${T}/model/install`, { model: 'large-v3' })).status).toBe(400);
    expect((await t.call('POST', `${T}/model/install`, { model: 'base.en', extra: 1 })).status).toBe(400);
    expect((await t.call('POST', `${T}/model/install`, {})).status).toBe(400);
    const refused = await t.call('POST', `${T}/model/install`, { model: 'small.en' });
    expect([refused.status, reasonOf(refused)]).toEqual([409, 'model-refused']);
    expect(refused.json.error.message).toMatch(/memory/);
    expect(calls.installs).toEqual(['small.en']);
  });
});

describe('the model choice', () => {
  it('chooses a model, and refuses an unknown name (400) and a refused model (409 model-refused)', async () => {
    const { service, calls } = fakeService();
    const t = await start(service);
    const chosen = await t.ok('PUT', `${T}/settings`, { model: 'base.en' });
    expect(Value.Check(SaveSphereTranscriptionStatus, chosen)).toBe(true);
    expect(chosen.selectedModel).toBe('base.en');
    expect((await t.call('PUT', `${T}/settings`, { model: 'tiny' })).status).toBe(400);
    const refused = await t.call('PUT', `${T}/settings`, { model: 'small.en' });
    expect([refused.status, reasonOf(refused)]).toEqual([409, 'model-refused']);
    expect(refused.json.error.message).toMatch(/container/);
    expect(calls.models).toEqual(['base.en', 'small.en']);
  });
});

describe('the per-item transcribe request', () => {
  it('queues, passes the attachment through, and answers the contract shape', async () => {
    const { service, calls } = fakeService();
    const t = await start(service);
    const id = noteId(t);
    const all = await t.ok('POST', `${B}/items/${id}/transcribe`, {});
    expect(Value.Check(SaveSphereTranscribeResponse, all)).toBe(true);
    expect(all).toEqual({ state: 'queued', queued: 1, alreadyQueued: 0 });
    await t.ok('POST', `${B}/items/${id}/transcribe`, { attachmentId: 'att-9' });
    expect(calls.requests).toEqual([[id, undefined], [id, 'att-9']]);
  });

  it('answers a skipped request as 200 with the closed reason', async () => {
    const t = await start(fakeService({ state: 'skipped', reason: 'engine-missing' }).service);
    const res = await t.call('POST', `${B}/items/${noteId(t)}/transcribe`, {});
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ state: 'skipped', reason: 'engine-missing' });
    expect(Value.Check(SaveSphereTranscribeResponse, res.json)).toBe(true);
  });

  it('is 404 for an unknown item and for a trashed one, and never reaches the service', async () => {
    const { service, calls } = fakeService();
    const t = await start(service);
    const unknown = await t.call('POST', `${B}/items/nope/transcribe`, {});
    expect([unknown.status, reasonOf(unknown)]).toEqual([404, 'not-found']);
    const id = noteId(t);
    t.sdb.db.prepare('UPDATE items SET trashed_at = ? WHERE id = ?').run('2026-12-17T00:00:00.000Z', id);
    expect((await t.call('POST', `${B}/items/${id}/transcribe`, {})).status).toBe(404);
    expect(calls.requests).toEqual([]);
  });

  it('stages converted audio before queueing, and refuses it without its recording or when it is not a WAV', async () => {
    const { service, calls } = fakeService();
    const t = await start(service);
    const path = `${B}/items/${noteId(t)}/transcribe`;
    await t.ok('POST', path, { attachmentId: 'att-9', audioUploadId: 'good' });
    expect(reasonOf(await t.call('POST', path, { audioUploadId: 'good' }))).toBe('invalid');
    expect(reasonOf(await t.call('POST', path, { attachmentId: 'att-9', audioUploadId: 'bad' }))).toBe('invalid');
    expect(calls.requests).toHaveLength(1);
  });

  it('refuses a malformed body (400)', async () => {
    const t = await start(fakeService().service);
    const id = noteId(t);
    expect((await t.call('POST', `${B}/items/${id}/transcribe`, { attachmentId: 'bad id!' })).status).toBe(400);
    expect((await t.call('POST', `${B}/items/${id}/transcribe`, { other: 1 })).status).toBe(400);
  });
});

describe('the item transcript', () => {
  it('answers the contract shape no-store, and is 404 for an unknown or trashed item without reaching the service', async () => {
    const { service, calls } = fakeService();
    const t = await start(service);
    const id = noteId(t);
    const res = await t.call('GET', `${B}/items/${id}/transcript`);
    expect(res.status).toBe(200);
    expect(res.raw.headers['cache-control']).toBe('no-store');
    expect(Value.Check(SaveSphereItemTranscripts, res.json)).toBe(true);
    expect(res.json.recordings.map((r: { state: string }) => r.state)).toEqual(['done', 'failed', 'running']);
    expect(res.json.recordings[0].transcript.segments[1]).toMatchObject({ startMs: 2000, flag: 'repetition-flagged' });
    expect([(await t.call('GET', `${B}/items/nope/transcript`)).status]).toEqual([404]);
    t.sdb.db.prepare('UPDATE items SET trashed_at = ? WHERE id = ?').run('2026-12-17T00:00:00.000Z', id);
    expect((await t.call('GET', `${B}/items/${id}/transcript`)).status).toBe(404);
    expect(calls.requests).toEqual([[id, 'transcript']]);
  });
});

describe('the closed audit list', () => {
  it('names the two transcription events', () => {
    expect(HUB_AUDIT_EVENTS).toEqual(expect.arrayContaining(['savesphere.transcription-completed', 'savesphere.transcription-model-set']));
  });
});
