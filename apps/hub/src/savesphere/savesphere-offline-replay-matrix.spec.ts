import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SYNC_WIRE_CATEGORY_IDS, wireCategoryFlags } from '@dude-devtools/contracts/hub';
import { CAPTURE_CHANNELS, deriveCaptureKey } from '@dude-devtools/savesphere';
import type { CaptureChannel } from '@dude-devtools/savesphere';
import type { ApiResult } from '../server/auth-test-helpers.js';
import { enrolled, newDevice } from '../server/device-test-helpers.js';
import { startUploadHub } from '../server/uploads-test-helpers.js';
import type { UploadHub } from '../server/uploads-test-helpers.js';
import { MAIL_CHANNELS, mailState, msg, openMailChannels, rawOf } from './mail/mail-suite-kit.js';
import type { MailChannels } from './mail/mail-suite-kit.js';
import { IMPORTER_FIXTURES, openSuiteRig } from './import/import-suite-kit.js';
import { CHANNEL_REPLAY_MATRIX, EXTRA_REPLAY_PATHS, SS4_REPLAY_PATHS } from './offline-replay-matrix.js';
import type { ReplayEvidence, ReplayRow, SpecConfig } from './offline-replay-matrix.js';

/**
 * The full offline-replay matrix (32-SS3, Milestone 923, PD-201 first bullet): "every channel captures offline and replays without duplicates". The matrix itself is `offline-replay-matrix.ts`: one row per
 * member of the closed `CAPTURE_CHANNELS` enum (so adding a channel fails here until it has a row) and one row per non-channel path (the client queues, the importers, the mirror).
 *
 * (a) The rows are checked: the channel set equals the enum, every cited spec exists, the config that runs it really includes it (the include globs are READ from the vitest configs, `tsconfig.spec.json`
 * and the Gradle source set, not copied), and the file still mentions what ties it to the row. (b) Every Hub-reachable half is REPLAYED here once more through ONE kit over the real Hub: an offline burst of
 * three captures per channel, each sent again after a lost receipt, again in reverse and in parallel, with the owner session, a device token, an ingest token, the one capture service (the server-side
 * channels) and the four mail channels' own drivers; then every importer's second run. The Kotlin WorkManager worker with the app closed, the Android Maestro flows and the web IndexedDB queue in a real
 * browser are NOT run here (queue-level specs are cited; the device and browser passes are owed).
 */
const ROOT = path.resolve(__dirname, '../../../..');
const read = (file: string): string => readFileSync(path.join(ROOT, file), 'utf8');

// ---- (a) the rows -----------------------------------------------------------------------------------------------------------------------------------------

/** A glob of a vitest `include` array as a RegExp: `**` crosses folders, `*` does not, `{a,b}` is an alternative. */
function globToRegExp(glob: string): RegExp {
  let out = '';
  for (let i = 0; i < glob.length; i += 1) {
    const c = glob[i]!;
    if (c === '*' && glob[i + 1] === '*') { if (glob[i + 2] === '/') { out += '(?:.*/)?'; i += 2; } else { out += '.*'; i += 1; } }
    else if (c === '*') out += '[^/]*';
    else if (c === '{') { const end = glob.indexOf('}', i); out += `(?:${glob.slice(i + 1, end).split(',').join('|')})`; i = end; }
    else if (c === '?') out += '[^/]';
    else out += /[.+^$()|[\]\\]/.test(c) ? `\\${c}` : c;
  }
  return new RegExp(`^${out}$`);
}
const quoted = (text: string): string[] => [...text.matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]!);
function includesOf(file: string, key: string): string[] {
  const match = new RegExp(`${key}\\s*:\\s*\\[([^\\]]*)\\]`).exec(read(file));
  expect(match, `${file} has an ${key} list`).not.toBeNull();
  return quoted(match![1]!);
}

const INCLUDES: Record<Exclude<SpecConfig, 'jvm'>, string[]> = {
  hub: includesOf('vitest.hub.config.mts', 'include'),
  electron: includesOf('vitest.electron.config.mts', 'include'),
  mobile: includesOf('vitest.mobile.config.mts', 'include'),
  packages: includesOf('vitest.packages.config.mts', 'include'),
  web: includesOf('tsconfig.spec.json', '"include"').map((p) => p.replace(/^apps\/web\/src\//, 'apps/web/src/')),
};
const GRADLE_TEST_ROOT = /^apps\/mobile\/modules\/[^/]+\/android\/src\/test\/java\/.+Test\.kt$/;

function isPickedUp(evidence: ReplayEvidence): boolean {
  if (evidence.config === 'jvm') return GRADLE_TEST_ROOT.test(evidence.spec);
  if (evidence.config === 'web' && !/\.spec\.ts$/.test(evidence.spec)) return false;
  return INCLUDES[evidence.config].some((glob) => globToRegExp(glob).test(evidence.spec));
}

const ALL_ROWS: Array<[string, { evidence: readonly ReplayEvidence[] }]> = [...Object.entries(CHANNEL_REPLAY_MATRIX), ...Object.entries(EXTRA_REPLAY_PATHS), ...Object.entries(SS4_REPLAY_PATHS).map(([name, row]) => [`32-SS4 ${name}`, row] as [string, { evidence: readonly ReplayEvidence[] }])];

describe('the matrix covers every capture channel and every path of the exit gate', () => {
  it('has a row for EVERY member of the capture-channel enum and no row for a channel that does not exist', () => {
    expect(Object.keys(CHANNEL_REPLAY_MATRIX).sort()).toEqual([...CAPTURE_CHANNELS].sort());
    for (const channel of CAPTURE_CHANNELS) expect(CHANNEL_REPLAY_MATRIX[channel].evidence.length, channel).toBeGreaterThan(0);
  });

  it('names the non-channel paths of PD-201: the web queue, the desktop Agent queue, the Android file queue, the WorkManager job, the importers and the mirror', () => {
    expect(Object.keys(EXTRA_REPLAY_PATHS).sort()).toEqual(['android-file-queue', 'android-workmanager-job', 'desktop-agent-queue', 'importer-rerun', 'mirror-catchup', 'web-queue']);
  });

  it('names the 32-SS4 paths (Milestone 996): ink in notes and on images, PDF annotations, the annotated-copy export, scanner captures, canvas edits and the recognition jobs, each with a Hub half the 32-SS4 replay spec runs', () => {
    expect(Object.keys(SS4_REPLAY_PATHS).sort()).toEqual(['annotated-copy-export', 'canvas-edits', 'ink-image-overlay', 'ink-note', 'pdf-annotations', 'recognition-jobs', 'scanner-captures']);
    expect(new Set(Object.values(SS4_REPLAY_PATHS).map((row) => row.hubReplay))).toEqual(new Set(['doc', 'job', 'capture']));
    expect(existsSync(path.join(ROOT, 'apps/hub/src/savesphere/savesphere-ss4-replay-matrix.spec.ts'))).toBe(true);
  });

  it('reads real include globs from every config it relies on (a parser that found nothing would pass everything)', () => {
    for (const [name, globs] of Object.entries(INCLUDES)) expect(globs.length, name).toBeGreaterThan(0);
    expect(INCLUDES.hub).toContain('apps/hub/**/*.spec.ts');
    expect(INCLUDES.electron).toContain('tests/savesphere-*.spec.ts');
    expect(globToRegExp('tests/savesphere-*.spec.ts').test('tests/savesphere-x.spec.ts')).toBe(true);
    expect(globToRegExp('tests/savesphere-*.spec.ts').test('tests/other/savesphere-x.spec.ts')).toBe(false);
    expect(globToRegExp('apps/hub/**/*.spec.ts').test('apps/hub/src/a/b.spec.ts')).toBe(true);
    expect(globToRegExp('apps/mobile/src/tools/**/*.spec.{ts,tsx}').test('apps/mobile/src/tools/a.spec.tsx')).toBe(true);
    expect(globToRegExp('apps/hub/**/*.spec.ts').test('apps/web/src/a.spec.ts')).toBe(false);
  });

  it.each(ALL_ROWS)('%s: every cited spec exists, is picked up by its runner and still mentions what ties it to the row', (_name, row) => {
    expect(row.evidence.length).toBeGreaterThan(0);
    for (const evidence of row.evidence) {
      expect(existsSync(path.join(ROOT, evidence.spec)), `${evidence.spec} exists`).toBe(true);
      expect(isPickedUp(evidence), `${evidence.spec} is included by the ${evidence.config} runner`).toBe(true);
      expect(new RegExp(evidence.mentions, 'i').test(read(evidence.spec)), `${evidence.spec} mentions /${evidence.mentions}/`).toBe(true);
      expect(evidence.asserts.length, `${evidence.spec} says what it asserts`).toBeGreaterThan(20);
    }
  });

  it('every Hub-half kind a row declares is one this spec replays below (a new kind is not silently skipped)', () => {
    const kinds = new Set(Object.values(CHANNEL_REPLAY_MATRIX).map((row) => row.hubReplay));
    expect([...kinds].sort()).toEqual(['device', 'ingest', 'mail-driver', 'owner', 'service']);
    for (const [, row] of Object.entries(EXTRA_REPLAY_PATHS)) expect(row.hubReplay).toBeNull();
  });
});

// ---- (b) the Hub-reachable halves, replayed through one kit ------------------------------------------------------------------------------------------------------

const GENEROUS = { perMinute: 6_000_000, burst: 1_000_000 };
const TAG = randomBytes(5).toString('hex');
let hub: UploadHub;
let deviceToken = '';
let deviceId = '';
let ingestToken = '';
let counter = 0;
const key = (): string => `mx${Date.now().toString(36)}${(counter += 1).toString(36)}${randomBytes(6).toString('hex')}`;
const count = (sql: string, ...params: Array<string | number>): number => Number((hub.sdb.db.prepare(sql).get(...params) as { n: number | bigint }).n);
const hubAudit = (event: string): Array<{ detail_json: string }> => hub.hub.hub.db.prepare('SELECT detail_json FROM audit_events WHERE event = ?').all(event) as never;

beforeAll(async () => {
  hub = await startUploadHub({ saveSphere: true, rateLimit: { flood: GENEROUS, read: GENEROUS, ingestToken: GENEROUS, ingestUpload: GENEROUS, ingestFailure: GENEROUS } });
  const sim = newDevice();
  deviceToken = (await enrolled(hub, hub.owner, sim)).token;
  deviceId = sim.deviceId;
  const flags = wireCategoryFlags({ ...Object.fromEntries(SYNC_WIRE_CATEGORY_IDS.map((id) => [id, false])), savesphere: true });
  const state = await hub.call('PUT', '/sync/state', { bearer: deviceToken, noOrigin: true, body: { cursor: 0, pending: 0, quarantined: 0, conflicts: 0, stranded: 0, categories: flags, lastSyncAt: null } });
  expect(state.status, state.raw.body).toBe(200);
  const minted = await hub.call('POST', '/admin/ingest-tokens', { cookie: hub.owner.cookie, csrf: hub.owner.csrf, body: { label: 'matrix', scopes: ['ingest:capture', 'ingest:upload'] } });
  expect(minted.status, minted.raw.body).toBe(201);
  ingestToken = minted.json.secret as string;
}, 120_000);
afterAll(async () => { await hub.close(); });

/** The channel's own credential and route, as its real client uses them. */
function post(kind: 'owner' | 'device' | 'ingest', envelope: Record<string, unknown>): Promise<ApiResult> {
  if (kind === 'owner') return hub.call('POST', '/savesphere/captures', { cookie: hub.owner.cookie, csrf: hub.owner.csrf, body: envelope });
  if (kind === 'ingest') return hub.call('POST', '/ingest/captures', { bearer: ingestToken, noOrigin: true, body: envelope });
  return hub.call('POST', '/savesphere/captures', { bearer: deviceToken, noOrigin: true, body: { ...envelope, source: { deviceId } } });
}

interface Snapshot { items: number; captured: number; receipts: number; feedItems: number }
const snapshot = (): Snapshot => ({
  items: count('SELECT COUNT(*) AS n FROM items'), captured: count("SELECT COUNT(*) AS n FROM capture_events WHERE kind = 'captured'"), receipts: count('SELECT COUNT(*) AS n FROM capture_receipts'),
  feedItems: count("SELECT COUNT(*) AS n FROM change_feed WHERE entity_kind = 'item'"),
});
const delta = (before: Snapshot): Snapshot => { const now = snapshot(); return { items: now.items - before.items, captured: now.captured - before.captured, receipts: now.receipts - before.receipts, feedItems: now.feedItems - before.feedItems }; };

const REACHABLE = (Object.entries(CHANNEL_REPLAY_MATRIX) as Array<[CaptureChannel, ReplayRow]>).filter(([, row]) => row.hubReplay === 'owner' || row.hubReplay === 'device' || row.hubReplay === 'ingest');
const SERVER_SIDE = (Object.entries(CHANNEL_REPLAY_MATRIX) as Array<[CaptureChannel, ReplayRow]>).filter(([, row]) => row.hubReplay === 'service');

describe('the Hub half: an offline burst per channel, replayed after a lost receipt, in reverse and in parallel, writes nothing the second time', () => {
  it('derives its channel list from the matrix: owner, device and ingest channels here, the capture service next, the mail drivers after that', () => {
    const covered = [...REACHABLE.map(([c]) => c), ...SERVER_SIDE.map(([c]) => c), ...MAIL_CHANNELS.map((m) => (m === 'ingest' ? 'mail-forward' : m))].sort();
    expect([...new Set(covered)].sort()).toEqual([...CAPTURE_CHANNELS].sort());
  });

  it.each(REACHABLE)('%s: three captures queued offline (a note, a link, a note with a link), sent, sent again, sent reversed and in parallel: one item, one receipt, one captured event, one audit row each', async (channel, row) => {
    const kind = row.hubReplay as 'owner' | 'device' | 'ingest';
    const before = snapshot();
    const queued = [
      { idempotencyKey: key(), channel, text: `matrix note ${channel} ${TAG}`, clientAt: '2026-02-28T22:00:00Z' },
      { idempotencyKey: key(), channel, url: `https://matrix.example/${channel}/${TAG}/${key()}` },
      { idempotencyKey: key(), channel, text: `matrix both ${channel} ${TAG}`, url: `https://matrix.example/${channel}/${TAG}/both-${key()}`, remark: 'saved offline' },
    ];
    const first: ApiResult[] = [];
    for (const envelope of queued) first.push(await post(kind, envelope));
    expect(first.map((r) => r.status), first.map((r) => r.raw.body).join(' ')).toEqual([201, 201, 201]);
    const ids = first.map((r) => r.json.itemId as string);
    expect(new Set(ids).size).toBe(3);
    const second: ApiResult[] = [];
    for (const envelope of queued) second.push(await post(kind, envelope));
    const third = await Promise.all([...queued].reverse().map((envelope) => post(kind, envelope)));
    for (const [index, replay] of [...second, ...third.reverse()].entries()) {
      const original = first[index % 3]!;
      expect([replay.status, replay.json.duplicate, replay.json.itemId, replay.json.key], `replay ${index}`).toEqual([200, true, original.json.itemId, original.json.key]);
    }
    expect(delta(before)).toEqual({ items: 3, captured: 3, receipts: 3, feedItems: 3 });
    for (const id of ids) {
      expect(hub.sdb.db.prepare('SELECT kind, channel FROM capture_events WHERE item_id = ?').all(id)).toEqual([{ kind: 'captured', channel }]);
      expect(hubAudit('savesphere.capture-received').filter((r) => r.detail_json.includes(id)), id).toHaveLength(1);
    }
  });

  it.each(SERVER_SIDE)('%s (no producer route, the one capture service with a derived key): the same source captured again after a crash or a cursor reset is a replay, not a second note', async (channel) => {
    const before = snapshot();
    const sha = (data: Uint8Array): string => createHash('sha256').update(data).digest('hex');
    const envelope = { idempotencyKey: deriveCaptureKey(channel, `matrix-${TAG}-${channel}`, sha), channel, text: `matrix server-side ${channel} ${TAG}`, title: `Matrix ${channel}` };
    const caller = { actor: { kind: 'system' as const, id: 'matrix' }, principal: { kind: 'ingest' as const, id: 'matrix' } };
    const first = hub.ss!.capture.capture(envelope, caller);
    expect(first.result).toMatchObject({ outcome: 'created', duplicate: false });
    for (let i = 0; i < 3; i += 1) {
      const again = hub.ss!.capture.capture(envelope, caller);
      expect(again.result, `replay ${i}`).toMatchObject({ itemId: first.result.itemId, duplicate: true });
    }
    expect(delta(before)).toEqual({ items: 1, captured: 1, receipts: 1, feedItems: 1 });
  });
});

describe('the mail channels: the same message delivered twice, then after a rewind and a cursor reset, is one note on every channel', () => {
  let channels: MailChannels;
  beforeAll(async () => { channels = await openMailChannels(); }, 60_000);
  afterAll(async () => { await channels?.close(); });

  it.each(MAIL_CHANNELS)('%s', async (name) => {
    const driver = channels.drivers[name];
    const before = mailState(channels.fx);
    const m = msg({ subject: `Matrix ${name} ${TAG}` });
    await driver.deliver(rawOf(m));
    const once = mailState(channels.fx);
    expect(once.items - before.items, 'one note').toBe(1);
    expect(once.messages - before.messages, 'one source row').toBe(1);
    await driver.deliver(rawOf(m));
    await driver.poll();
    await driver.rewind();
    await driver.reset();
    const after = mailState(channels.fx);
    expect({ items: after.items, messages: after.messages, sections: after.sections, attachments: after.attachments }).toEqual({ items: once.items, messages: once.messages, sections: once.sections, attachments: once.attachments });
    // The channel's own redelivery may add a seen-again event and a receipt, never an item or a captured event.
    expect(after.captured).toBe(once.captured);
  }, 60_000);
});

describe('the importers: a second run of the same source is a no-op, for every registered importer', () => {
  it.each(IMPORTER_FIXTURES.map((f) => [f.kind, f] as const))('%s', async (_kind, fixture) => {
    const r = openSuiteRig(fixture);
    try {
      const first = await r.previewed();
      await r.commit(first);
      const created = r.fx.rows("SELECT id FROM items WHERE title NOT LIKE 'Import report:%'").length;
      expect(created).toBe(fixture.expected.items);
      const second = await r.previewed();
      // A Graph source fetches only what changed: nothing is staged, and the run still commits (empty).
      if (r.run(second).staged.items === 0) expect(fixture.graph).toBeDefined();
      else expect(r.service.preview(second).plan).toEqual({ create: 0, newVersion: 0, unchanged: fixture.expected.items });
      await r.commit(second);
      expect(r.run(second).commit).toMatchObject({ created: 0, versioned: 0, failed: 0 });
      expect(r.fx.rows("SELECT id FROM items WHERE title NOT LIKE 'Import report:%'")).toHaveLength(created);
    } finally { r.close(); }
  }, 90_000);
});
