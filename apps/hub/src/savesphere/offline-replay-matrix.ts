import type { CaptureChannel } from '@dude-devtools/savesphere';

/**
 * The 32-SS3 offline-replay matrix (Milestone 923, PD-201 first bullet): for EVERY capture channel, where "captures offline and replays without a duplicate" is proven. The channel list is the closed enum of
 * `@dude-devtools/savesphere` (`CAPTURE_CHANNELS`): `Record<CaptureChannel, ...>` makes adding a channel without an entry a type error, and `savesphere-offline-replay-matrix.spec.ts` fails at run time as well. Next to
 * the channels, the non-channel paths of the exit gate (the client queues, the importers' re-run, the mirror catch-up) are rows of their own.
 *
 * Every row lists the specs that prove it: the config that runs each spec (the matrix spec checks that the file exists, that the config's include globs really pick it up and that the file still mentions
 * the words `mentions` names), and one sentence of what the spec asserts. The Hub-reachable channels are also REPLAYED once more by the matrix spec through one shared kit. Spec support only: production code
 * never imports this file.
 */
export type SpecConfig = 'hub' | 'electron' | 'mobile' | 'web' | 'packages' | 'jvm';

export interface ReplayEvidence {
  /** Repository-relative path, forward slashes. */
  readonly spec: string;
  /** Which runner picks the file up (`hub`, `electron`, `mobile`, `packages` are the vitest configs; `web` is `ng test`; `jvm` is the Gradle unit-test source set of the Android modules). */
  readonly config: SpecConfig;
  /** A regular expression (source) the spec file must still match: ties the file to the row. */
  readonly mentions: string;
  /** What the spec asserts for this row. */
  readonly asserts: string;
}

export interface ReplayRow {
  readonly evidence: readonly ReplayEvidence[];
  /** The Hub half of the row: run again by the matrix spec through the shared kit. Absent for a row that has no Hub-reachable half. */
  readonly hubReplay: 'owner' | 'device' | 'ingest' | 'service' | 'mail-driver' | null;
}

const REPLAY = 'apps/hub/src/server/savesphere-capture-replay.spec.ts';
const REDELIVERY = 'apps/hub/src/server/savesphere-mail-redelivery.spec.ts';

const hubReplay = (channel: string): ReplayEvidence => ({
  spec: REPLAY, config: 'hub', mentions: channel,
  asserts: 'An offline burst replayed with the same key (in order, reversed, parallel, after a lost receipt): 200 duplicate:true, one item, one receipt, one captured event, one audit row; a different key with the same URL or hash is a seen-again event; no orphan blob.',
});
const mailRedelivery = (channel: string): ReplayEvidence => ({
  spec: REDELIVERY, config: 'hub', mentions: channel,
  asserts: 'The same message twice, a crash between the staged blobs and the transaction, a crash before the cursor advance, a cursor reset: the final tables hold one note, one source row and no duplicate section.',
});
const agentQueue: ReplayEvidence = {
  spec: 'apps/device-agent/src/savesphere/capture/capture-runtime.spec.ts', config: 'electron', mentions: 'idempotency key',
  asserts: 'The desktop Agent queue acknowledges locally without a network call, keeps ONE key across retries, resumes the same upload session, treats duplicate:true as done and holds on 401, 403 and a paused sync.',
};
const webQueue: ReplayEvidence = {
  spec: 'apps/web/src/app/core/savesphere/savesphere-capture-queue-runner.spec.ts', config: 'web', mentions: 'idempotencyKey|key',
  asserts: 'The web capture queue (IndexedDB) sends a waiting entry with its stored key after a reconnect, treats a replay answer as done and keeps the entry on a 401.',
};
const androidQueue: ReplayEvidence = {
  spec: 'apps/mobile/src/savesphere/capture/runner.spec.ts', config: 'mobile', mentions: 'duplicate: true',
  asserts: 'The Android file-queue runner sends the oldest capture first with its key, retries with the SAME key and upload session, resumes after a kill and accepts a duplicate:true answer as done.',
};

export const CHANNEL_REPLAY_MATRIX: Readonly<Record<CaptureChannel, ReplayRow>> = {
  quick: { hubReplay: 'device', evidence: [hubReplay('quick'), agentQueue, webQueue, androidQueue] },
  'share-android': {
    hubReplay: 'device',
    evidence: [
      hubReplay('share-android'), androidQueue,
      { spec: 'apps/mobile/src/savesphere/capture/upload-job.spec.ts', config: 'mobile', mentions: 'capture', asserts: 'The upload job (the TypeScript twin of the WorkManager job) resumes a stored session and posts the same key.' },
      { spec: 'apps/mobile/modules/dude-devtools-hub/android/src/test/java/expo/modules/dudedevtoolshub/CaptureQueueMachineTest.kt', config: 'jvm', mentions: 'class CaptureQueueMachineTest', asserts: 'The Kotlin queue state machine behind the WorkManager job (JVM unit test; the app-closed run on a device is owed).' },
    ],
  },
  'share-pwa': { hubReplay: 'owner', evidence: [hubReplay('share-pwa'), webQueue, { spec: 'apps/hub/src/server/hub-share-target.spec.ts', config: 'hub', mentions: 'share', asserts: 'The Hub web share target hands the shared text to the queue page.' }] },
  drop: { hubReplay: 'device', evidence: [hubReplay('drop'), agentQueue, { spec: 'apps/web/src/app/core/savesphere/savesphere-capture-drop.spec.ts', config: 'web', mentions: 'drop', asserts: 'A browser drop is queued and replays through the same queue.' }] },
  ingest: {
    hubReplay: 'ingest',
    evidence: [hubReplay('ingest'), { spec: 'apps/hub/src/server/savesphere-ingest-security.spec.ts', config: 'hub', mentions: 'ingest', asserts: 'An ingest token keeps its own receipt namespace; scope, rate and origin rules.' }],
  },
  'mail-forward': { hubReplay: 'mail-driver', evidence: [mailRedelivery('mail-forward')] },
  gmail: { hubReplay: 'mail-driver', evidence: [mailRedelivery('gmail')] },
  'graph-mail': { hubReplay: 'mail-driver', evidence: [mailRedelivery('graph-mail')] },
  teams: { hubReplay: 'service', evidence: [mailRedelivery('teams')] },
  imap: { hubReplay: 'mail-driver', evidence: [mailRedelivery('imap')] },
  'watch-folder': {
    hubReplay: 'device',
    evidence: [
      {
        spec: 'tests/savesphere-watch-catchup.spec.ts', config: 'electron', mentions: 'catch-?up',
        asserts: 'Files created, changed and deleted while DUDE-DevTools was closed are handled at the next start, each captured exactly once; a scan stopped half way resumes without a duplicate; sources are untouched.',
      },
      { spec: 'apps/hub/src/savesphere/capture/capture-versions.spec.ts', config: 'hub', mentions: 'watch-folder', asserts: 'A changed watched file is a new version under the same version key, an unchanged one is seen-again, never a second note.' },
      { spec: 'apps/device-agent/src/savesphere/capture/capture-watch.spec.ts', config: 'electron', mentions: 'watch-folder', asserts: 'The Agent side of the watch journal and queue.' },
      { spec: 'apps/desktop/watch-capture/capture-engine.spec.ts', config: 'electron', mentions: 'cursor', asserts: 'The catch-up scan engine: cursor, batches, journal.' },
    ],
  },
  bookmarklet: {
    hubReplay: 'owner',
    evidence: [hubReplay('bookmarklet'), { spec: 'apps/web/src/app/core/savesphere/savesphere-capture-bookmarklet.spec.ts', config: 'web', mentions: 'bookmarklet', asserts: 'The bookmarklet popup submits one capture with one key.' }],
  },
};

/** The paths of the exit gate that are not capture channels: each is a row, none has a Hub half the matrix spec could replay through the capture routes. */
export const EXTRA_REPLAY_PATHS = {
  'web-queue': { hubReplay: null, evidence: [webQueue, { spec: 'apps/web/src/app/core/savesphere/savesphere-capture-queue.spec.ts', config: 'web', mentions: 'queue', asserts: 'The queue rules: waiting, locally saved, failed, retry, wipe.' }] },
  'desktop-agent-queue': { hubReplay: null, evidence: [agentQueue] },
  'android-file-queue': { hubReplay: null, evidence: [androidQueue, { spec: 'apps/mobile/src/savesphere/capture/store.spec.ts', config: 'mobile', mentions: 'queue|store', asserts: 'The file queue store.' }] },
  'android-workmanager-job': {
    hubReplay: null,
    evidence: [
      { spec: 'apps/mobile/src/savesphere/capture/upload-job.spec.ts', config: 'mobile', mentions: 'capture', asserts: 'The job logic at queue level (the Kotlin worker with the app closed is a Maestro and device pass: owed).' },
      { spec: 'apps/mobile/modules/dude-devtools-hub/android/src/test/java/expo/modules/dudedevtoolshub/CaptureUploadCoordinationTest.kt', config: 'jvm', mentions: 'class CaptureUploadCoordinationTest', asserts: 'The Kotlin upload coordination.' },
    ],
  },
  'importer-rerun': {
    hubReplay: null,
    evidence: [{ spec: 'apps/hub/src/savesphere/import/savesphere-import-suite.spec.ts', config: 'hub', mentions: 're-imports the same source as a no-op', asserts: 'All ten importers: a second run of the same source creates nothing and skips every item as unchanged; a changed run adds versions, never duplicates; a crash between batches resumes with each item once.' }],
  },
  'mirror-catchup': {
    hubReplay: null,
    evidence: [
      { spec: 'tests/savesphere-mirror-roundtrip.spec.ts', config: 'electron', mentions: 'catch|rescan', asserts: 'The mirror both ways over a real folder: a scan after the app was closed applies what changed once; a re-run is a no-op.' },
      { spec: 'apps/desktop/savesphere-mirror/mirror-incoming.spec.ts', config: 'electron', mentions: 'scan', asserts: 'The incoming scan: bounded batches, a resumable cursor, no duplicate event.' },
    ],
  },
} as const satisfies Readonly<Record<string, ReplayRow>>;

// ---- 32-SS4 (Milestone 996, PD-237): ink, annotations, scans, canvas and recognition -------------------------------------------------------------------------------

/**
 * The 32-SS4 half of the offline-replay matrix. 32-SS4 added no capture channel (a scan is a `share-android` file capture and a note's pages go through the attachment route), so its rows are the
 * PATHS an offline device, a crash or a duplicate delivery can reach: a document update (ink in a note, ink on an image overlay, a PDF annotation layer, a canvas), the annotated-copy export
 * job, a scanner-created PDF or page set, and the recognition jobs. Each row lists the specs that prove its client side and its merge (cited like the 32-SS3 rows) and names the Hub-half kind
 * `savesphere-ss4-replay-matrix.spec.ts` REPLAYS through the real Hub: every operation is sent twice, and once more after a simulated crash, and must leave no extra item, document update, passage,
 * artifact, job or blob reference.
 */
export interface Ss4ReplayRow {
  readonly evidence: readonly ReplayEvidence[];
  /** The Hub-half kind the 32-SS4 spec replays: a document update, a queued job, a file capture or an attachment placement. */
  readonly hubReplay: 'doc' | 'job' | 'capture';
}

const ev = (spec: string, config: SpecConfig, mentions: string, asserts: string): ReplayEvidence => ({ spec, config, mentions, asserts });
const MERGE_DOC = 'Offline edits from three replicas merge in every order with duplicate deliveries and the result has no lost and no doubled element, stroke or block.';

export const SS4_REPLAY_PATHS: Readonly<Record<string, Ss4ReplayRow>> = {
  'ink-note': {
    hubReplay: 'doc',
    evidence: [
      ev('apps/hub/src/savesphere/docs/ink-merge-matrix.spec.ts', 'hub', 'replays? are duplicates|duplicate', MERGE_DOC),
      ev('packages/savesphere-doc/src/ink-merge-matrix.spec.ts', 'packages', 'duplicate|again|twice', MERGE_DOC),
      ev('packages/savesphere-editor/src/ink-merge-matrix.spec.ts', 'packages', 'duplicate|again|twice|echo', 'The Android WebView host merges remote ink updates in both orders and never echoes the update it received.'),
      ev('apps/web/src/app/core/savesphere/ink-merge-matrix.spec.ts', 'web', 'duplicate|again|twice|every order', 'The desktop replica applier merges the same offline ink edits in every order.'),
    ],
  },
  'ink-image-overlay': {
    hubReplay: 'doc',
    evidence: [
      ev('apps/hub/src/savesphere/savesphere-ss4-replay-matrix.spec.ts', 'hub', 'image overlay', 'Ink on an image overlay sent twice and once more after a crash writes no second update, passage or job.'),
      ev('packages/savesphere-doc/src/ink-merge-matrix.spec.ts', 'packages', 'image', 'The portable merge matrix includes the image atom.'),
    ],
  },
  'pdf-annotations': {
    hubReplay: 'doc',
    evidence: [
      ev('apps/hub/src/savesphere/docs/annotation-merge-matrix.spec.ts', 'hub', 'duplicate delivery', 'Agent and Android replicas edit every annotation kind offline; any order, with duplicates, ends in one document and the log a replica pulls rebuilds it.'),
      ev('packages/savesphere-pdf/src/annotation-merge-matrix.spec.ts', 'packages', 'duplicate|twice|again', MERGE_DOC),
      ev('apps/device-agent/src/savesphere/replica-annotation-replay.spec.ts', 'electron', 'replay', 'The Device Agent replica replays a queued annotation update after a crash and after a lost acknowledgement without doubling it.'),
      ev('apps/mobile/src/savesphere/replica-annotation-replay.spec.ts', 'mobile', 'replay', 'The Android replica does the same over its own SQLite store.'),
    ],
  },
  'annotated-copy-export': {
    hubReplay: 'job',
    evidence: [
      ev('apps/hub/src/server/savesphere-pdf-export-routes.spec.ts', 'hub', 'idempotent', 'The same layer and flag answers the existing copy and queues nothing; a second request while queued is the same job.'),
      ev('apps/hub/src/savesphere/pdf-export/export-runner.spec.ts', 'hub', 'worker-failed', 'A crashed or hung child is `worker-failed` or `timeout`, retried by the queue, and leaves no file behind.'),
    ],
  },
  'scanner-captures': {
    hubReplay: 'capture',
    evidence: [
      ev('apps/mobile/src/savesphere/scanner/scanner-replay-matrix.spec.ts', 'mobile', 'twice', 'A scan delivered twice (in a row or at once) queues one capture; a kill between the copy and the queue or the queue and the cleanup replays nothing twice.'),
      ev('apps/mobile/src/savesphere/scanner/scanner-replay-resume.spec.ts', 'mobile', 'attach', 'Pages of a scan placed in a note upload once each across kills, partial failures and an offline start; a resume pass run twice or three times at once attaches each page once.'),
      ev('apps/mobile/src/savesphere/scanner/scanner-replay-safety.spec.ts', 'mobile', 'pending', 'A hostile or truncated pending record is refused and no path escapes the scan directory.'),
      ev('apps/hub/src/server/savesphere-capture-replay.spec.ts', 'hub', 'files', 'A file capture: a crash between the upload and the capture post reuses the finished upload, a replay is a no-op and the same bytes under another key create no item and no orphan blob.'),
    ],
  },
  'canvas-edits': {
    hubReplay: 'doc',
    evidence: [
      ev('apps/hub/src/savesphere/docs/canvas-merge-matrix.spec.ts', 'hub', 'pull', 'Three clients push a canvas to a real Hub in all six orders; the document, the card links and the passages are equal in every order and each client converges after a pull.'),
      ev('packages/savesphere-canvas/src/merge-matrix.spec.ts', 'packages', 'twice|duplicate|again', 'Three replicas, six bundle orders, shuffled updates each delivered twice: one document, no lost and no doubled element.'),
      ev('apps/web/src/app/core/savesphere/canvas-merge-matrix.spec.ts', 'web', 'order', 'The Agent leg through the real replica document applier: pending edits already stored on open merge once.'),
      ev('packages/savesphere-editor/src/canvas-merge-matrix.spec.ts', 'packages', 'echo|order', 'The Android leg through the real canvas host and bridge frames: no echo in the update frames.'),
    ],
  },
  'recognition-jobs': {
    hubReplay: 'job',
    evidence: [
      ev('apps/hub/src/savesphere/recognition/ocr-image-job.spec.ts', 'hub', 'idempotent', 'The same image with the same engine build is read once however often the job runs; a crashed worker records nothing, so a later run still reads the image.'),
      ev('apps/hub/src/savesphere/recognition/recognition-paths.spec.ts', 'hub', 'idempotent', 'An interrupted backfill resumes from its cursor; run again, and the sweep, no job, passage, artifact or engine call is added.'),
      ev('apps/hub/src/savesphere/recognition/recognition-artifacts.spec.ts', 'hub', 'idempotent', 'An artifact is idempotent on (item, source, processor, version).'),
      ev('apps/hub/src/savesphere/recognition/ink-recognition-service.spec.ts', 'hub', 'sweep', 'The handwriting sweep queues one job per container with an idempotency key and a record that covers the strokes is never queued again.'),
    ],
  },
};
