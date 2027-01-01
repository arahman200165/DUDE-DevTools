import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MAIL_INGEST_MAX_BYTES, SAVESPHERE_CAPTURE_BODY_LIMIT } from '@dude-devtools/contracts/hub';
import { CAPTURE_TEXT_MAX_BYTES } from '@dude-devtools/savesphere';
import { HUB_BODY_LIMIT } from '../server/create-server.js';

/**
 * The 32-SS3 as-built constraint audit (Milestone 923, PD-201 last bullet, PD-202): an EXECUTABLE audit, the successor of the prose audits of 32-SS1 (Milestone 855) and 32-SS2 (Milestone 887). It READS the
 * table of PD-202 in `docs/delivery/PHASE32SS3_PLAN.md` and every 32-SS3 row of the as-built table in `docs/delivery/PHASE32SS_PLAN.md`, requires every row to be claimed by an audit entry here (a row added
 * without a check fails; an entry whose row is gone fails), and asserts each row's resolution in code and configuration. Where a row is satisfied by an existing spec it is CITED by name (the file must exist
 * and be picked up by a runner) and the audit asserts only what that spec cannot see: the wiring. A thing the code cannot show (a device, a Gradle build, a packaged app) is listed in `OWED` below and in
 * the milestone entry, never silently passed.
 */
const ROOT = path.resolve(__dirname, '../../../..');
const file = (p: string): string => path.join(ROOT, p);
const read = (p: string): string => readFileSync(file(p), 'utf8');
const exists = (p: string): boolean => existsSync(file(p));
/** The non-spec, non-fixture TypeScript sources under a directory (relative paths, forward slashes). */
function sources(dir: string, ext = /\.tsx?$/): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const entry of readdirSync(file(d), { withFileTypes: true })) {
      const rel = `${d}/${entry.name}`;
      if (entry.isDirectory()) { if (entry.name !== 'node_modules' && entry.name !== 'build') walk(rel); continue; }
      if (ext.test(entry.name) && !/\.(spec|test|testing)\.[a-z]+$/.test(entry.name) && !/(fixture|test-kit|test-utils|harness)/.test(entry.name)) out.push(rel);
    }
  };
  walk(dir);
  return out;
}

/** What the code and the configuration cannot show: each is also listed in the Milestone 923 entry of the plan. */
export const OWED = [
  'The merged release manifest of a fresh Gradle build (the privacy test checks the real merged manifest only when a build exists; the mobile-package CI job builds one).',
  'The WorkManager upload with the app closed, the widget, the Quick Settings tile and the share target on a device (PD-201 owed live passes).',
  'The capture queue sign-out warning and the encrypted IndexedDB in a real browser (the specs run on a fake IndexedDB).',
  'Start at login and the catch-up scan after a real shutdown in a packaged desktop build.',
  'A 25 MiB message through the real parser (the route spec proves the boundary with a stub parser; the real parser run would cost minutes).',
] as const;

// ---- the documents ------------------------------------------------------------------------------------------------------------------------------------------------

interface DocRow { cells: string[]; text: string }
const splitCells = (line: string): string[] => line.replace(/^\s*\|/, '').replace(/\|\s*$/, '').split(/(?<!\\)\|/).map((c) => c.trim());
/** The rows of the first table after `heading` (a line of the document), header and separator rows removed. */
function tableAfter(markdown: string, heading: string): DocRow[] {
  const lines = markdown.split('\n');
  const start = lines.findIndex((l) => l.startsWith(heading));
  expect(start, `heading ${heading}`).toBeGreaterThanOrEqual(0);
  const rows: DocRow[] = [];
  let inTable = false;
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith('|')) { inTable = true; rows.push({ cells: splitCells(line), text: line }); }
    else if (inTable) break;
  }
  return rows.slice(2);
}
const SS3 = read('docs/delivery/PHASE32SS3_PLAN.md');
const SS = read('docs/delivery/PHASE32SS_PLAN.md');
const PD202 = tableAfter(SS3, '### PD-202');
const SS_ALL = tableAfter(SS, '## As-built constraints the phases must resolve');
const SS_SS3 = SS_ALL.filter((r) => /32-SS3|PHASE32SS3_PLAN\.md/.test(r.cells[3] ?? ''));

// ---- the entries --------------------------------------------------------------------------------------------------------------------------------------------------

interface Entry {
  readonly id: string;
  /** A substring of the row's first cell in PD-202. */
  readonly pd202: string;
  /** A substring of the first cell of each 32-SS3 row of the program's table that this entry audits. */
  readonly ss: readonly string[];
  readonly check: () => void;
}

/** Kotlin without its comments (a comment may name what the code must not do). */
const withoutComments = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:"'])\/\/.*$/gm, '$1');
const quotedList = (text: string): string[] => [...text.matchAll(/'([^']+)'/g)].map((m) => m[1]!);

function auditCaptureQueueDb(): void {
  // PD-053 / PD-187: its own database, never the read cache, encrypted, warn-then-wipe.
  const db = read('apps/web/src/app/core/savesphere/savesphere-capture-db.ts');
  const cache = read('apps/web/src/app/core/savesphere/savesphere-cache-idb.ts');
  const captureName = /SAVESPHERE_CAPTURE_DB_NAME\s*=\s*'([^']+)'/.exec(db)?.[1];
  const cacheName = /SAVESPHERE_CACHE_DB_NAME\s*=\s*'([^']+)'/.exec(cache)?.[1];
  expect(captureName).toBe('dude-devtools:v1:savesphere-capture');
  expect(cacheName).toBe('dude-devtools:v1:savesphere-cache');
  expect(captureName).not.toBe(cacheName);
  const store = read('apps/web/src/app/core/savesphere/savesphere-capture-queue-store.ts');
  expect(store, 'the store opens the capture database by its own name').toContain('SAVESPHERE_CAPTURE_DB_NAME');
  expect(store).not.toContain('SAVESPHERE_CACHE_DB_NAME');
  expect(store, 'non-extractable AES-GCM key, sealed payloads').toMatch(/generateKey\(\{ name: 'AES-GCM', length: 256 \}, false,/);
  expect(store).toMatch(/subtle\.encrypt\(\{ name: 'AES-GCM'/);
  // The read cache never holds the queue and the queue never the read cache.
  expect(cache).not.toContain('savesphere-capture');
  // Sign-out: warn first, wipe only after the Hub accepted the sign-out and the owner confirmed; the origin wipe skips the queue otherwise.
  const signOut = read('apps/web/src/app/core/hub-web/hub-web-sign-out.service.ts');
  expect(signOut).toContain('this.captures.confirmSignOut()');
  expect(signOut).toContain('SAVESPHERE_CAPTURE_DB_NAME');
  const guard = read('apps/web/src/app/core/savesphere/savesphere-capture-sign-out.service.ts');
  expect(guard).toMatch(/prepareWipe/);
  expect(guard).toMatch(/keepQueue/);
  expect(guard).toMatch(/control\.wipe\(\)/);
  for (const spec of ['apps/web/src/app/core/hub-web/hub-web-sign-out.confirmation-boundary.spec.ts', 'apps/web/src/app/core/savesphere/savesphere-capture-sign-out.service.spec.ts', 'apps/web/src/app/core/savesphere/savesphere-capture-queue-store.spec.ts']) expect(exists(spec), spec).toBe(true);
  // The boundary spec is a gate member (the wipe is destructive).
  expect(read('scripts/check-high-consequence-gate.mjs')).toContain('hub-web-sign-out.confirmation-boundary.spec.ts');
  // The queue is `local-only` in the data-scope inventory.
  expect(inventory().some((e) => e.source === 'apps/web/src/app/core/savesphere/savesphere-capture-queue-store.ts' && e.scope === 'local-only')).toBe(true);
}

function auditAndroidSharePath(): void {
  // PD-186: a separate SaveSphere path (module, intake, trampoline) with a FILE queue; the tool share path keeps its 2 MiB in-memory rule.
  expect(exists('apps/mobile/modules/dude-devtools-savesphere-capture')).toBe(true);
  expect(exists('apps/mobile/modules/dude-devtools-share')).toBe(true);
  for (const f of ['queue.ts', 'store.ts', 'fs.ts', 'intake.ts', 'runner.ts', 'upload-job.ts', 'target-file.ts']) expect(exists(`apps/mobile/src/savesphere/capture/${f}`), f).toBe(true);
  expect(read('apps/mobile/src/savesphere/capture/fs.ts'), 'the queue lives in files').toMatch(/documentDirectory|FileSystem|expo-file-system|\bfs\b/i);
  // The capture path imports nothing from the tool share path, and the tool path nothing from the capture path.
  for (const f of sources('apps/mobile/src/savesphere/capture')) {
    expect(read(f).split('\n').filter((l) => /^\s*(import|export)\b.*\bfrom\b/.test(l) && /['"][^'"]*\/share\//.test(l)), `${f} imports the tool share path`).toEqual([]);
  }
  for (const f of sources('apps/mobile/src/share')) {
    expect(read(f).split('\n').filter((l) => /^\s*(import|export)\b.*\bfrom\b/.test(l) && /savesphere\/capture/.test(l)), `${f} imports the capture path`).toEqual([]);
  }
  // The tool path's cap is still the 2 MiB default, held in memory.
  expect(read('apps/mobile/src/kit/file-io-core.ts')).toMatch(/DEFAULT_FILE_INPUT_BYTES = 2 \* 1024 \* 1024/);
  // The trampoline activity and the SEND_MULTIPLE filter belong to the capture module, not to the tool share plugin.
  expect(read('apps/mobile/modules/dude-devtools-savesphere-capture/android/src/main/AndroidManifest.xml')).toContain('android.intent.action.SEND_MULTIPLE');
  expect(read('apps/mobile/modules/dude-devtools-savesphere-capture/android/src/main/AndroidManifest.xml')).toContain('SaveSphereLaunchActivity');
  expect(read('apps/mobile/plugins/with-share-intent.cjs')).not.toMatch(/SaveSphereLaunchActivity/);
  expect(read('apps/mobile/AGENTS.md')).toMatch(/SaveSphere/);
  for (const spec of ['apps/mobile/src/savesphere/capture/intake.spec.ts', 'apps/mobile/src/savesphere/capture/runner.spec.ts', 'apps/mobile/src/savesphere/capture/store.spec.ts']) expect(exists(spec), spec).toBe(true);
}

function auditAndroidManifest(): void {
  // PD-186: the exact allowlist, plus POST_NOTIFICATIONS and the opt-in SCHEDULE_EXACT_ALARM from 32-SS5 Milestone 1040 and USE_BIOMETRIC from 32-SS6 Milestone 1082, PD-283 (the privacy test is the owner of the assertion; this audit reads the SAME plugin and pins the same set, and cites the test).
  const privacy = createRequire(file('package.json'))('./apps/mobile/plugins/with-android-privacy.cjs') as { allowedPermissions: string[]; blockedPermissions: string[] };
  expect([...privacy.allowedPermissions].sort()).toEqual([
    'android.permission.ACCESS_NETWORK_STATE', 'android.permission.CAMERA', 'android.permission.INTERNET', 'android.permission.POST_NOTIFICATIONS', 'android.permission.RECEIVE_BOOT_COMPLETED', 'android.permission.SCHEDULE_EXACT_ALARM', 'android.permission.USE_BIOMETRIC', 'android.permission.VIBRATE', 'android.permission.WAKE_LOCK',
  ]);
  expect(privacy.allowedPermissions).not.toContain('android.permission.FOREGROUND_SERVICE');
  for (const p of privacy.allowedPermissions) expect(privacy.blockedPermissions, p).not.toContain(p);
  const capture = createRequire(file('package.json'))('./apps/mobile/plugins/with-savesphere-capture.cjs') as Record<string, unknown>;
  expect(capture['FOREGROUND_SERVICE_PERMISSION']).toBe('android.permission.FOREGROUND_SERVICE');
  expect(capture['WORK_FOREGROUND_SERVICE']).toBe('androidx.work.impl.foreground.SystemForegroundService');
  expect(read('apps/mobile/app.config.ts')).toContain('./plugins/with-savesphere-capture.cjs');
  // The privacy test exists, runs in `npm run test:mobile`, and asserts the same list, the strips and the real merged manifest.
  const privacyTest = read('tests/mobile-native-privacy.test.mjs');
  expect(JSON.parse(read('package.json')).scripts['test:mobile']).toContain('tests/mobile-native-privacy.test.mjs');
  expect(privacyTest).toContain("assert.deepEqual([...allowedPermissions].sort()");
  expect(privacyTest).toMatch(/!allowedPermissions\.includes\('android\.permission\.FOREGROUND_SERVICE'\)/);
  expect(privacyTest).toMatch(/no foreground-service permission/);
  expect(privacyTest).toMatch(/no foreground-service component/);
  // The one background job: exactly one WorkManager worker class in the modules; sync stays foreground-only.
  const workers = ['dude-devtools-hub', 'dude-devtools-savesphere-capture', 'dude-devtools-share'].flatMap((m) => sources(`apps/mobile/modules/${m}/android/src/main`, /\.kt$/))
    .filter((f) => /:\s*(CoroutineWorker|ListenableWorker|Worker)\(/.test(read(f)));
  expect(workers.map((f) => path.basename(f))).toEqual(['CaptureUploadWorker.kt']);
  expect(read('apps/mobile/src/sync/driver.ts')).toMatch(/Android foreground-only sync/);
  for (const f of sources('apps/mobile/modules/dude-devtools-hub/android/src/main', /\.kt$/)) expect(withoutComments(read(f)), f).not.toMatch(/setForeground|setExpedited|ForegroundInfo|startForeground/);
}

function auditWatchAndAgent(): void {
  // PD-194, PD-195: watching and the mirror live in Electron main, with a catch-up scan; the Agent's role is unchanged.
  for (const f of ['apps/desktop/watch-capture/capture-engine.ts', 'apps/desktop/watch-capture/capture-service.ts', 'apps/desktop/savesphere-mirror/mirror-incoming.ts', 'apps/desktop/savesphere-mirror/mirror-watcher.ts']) expect(exists(f), f).toBe(true);
  const engine = read('apps/desktop/watch-capture/capture-engine.ts');
  expect(engine, 'the capture engine scans from a cursor (catch-up)').toMatch(/cursor/);
  expect(read('apps/desktop/watch-capture/capture-service.ts')).toMatch(/catch-?up|reconcile|start/i);
  expect(read('apps/desktop/savesphere-mirror/mirror-incoming-service.ts')).toMatch(/reconcile|rescan/);
  // The offer to start DUDE-DevTools at login exists on the desktop (the packaged behaviour is owed).
  expect(read('apps/desktop/desktop-preferences.ts') + read('apps/desktop/fs-watch-service.ts') + read('apps/desktop/tray.ts')).toMatch(/openAtLogin|setLoginItemSettings|startAtLogin/);
  // The watch capture's file system facade has exactly the four read verbs.
  const verbs = quotedList(/CAPTURE_FS_VERBS = \[([^\]]*)\]/.exec(read('apps/desktop/watch-capture/capture-fs.ts'))![1]!);
  expect(verbs).toEqual(['readdir', 'lstat', 'readFile', 'hashFile']);
  // The Agent: no watcher of any kind, no import of the desktop workspace, no file system at all in its mirror runtime, and file access under savesphere/ only in the modules that own its own state.
  const agentSources = sources('apps/device-agent/src');
  expect(agentSources.length).toBeGreaterThan(50);
  for (const f of agentSources) {
    const text = read(f);
    expect(text, `${f} watches files`).not.toMatch(/\bfs\.watch\b|\bwatchFile\b|\bFSWatcher\b|chokidar|@parcel\/watcher|from 'node:fs'.*\bwatch\b/);
    expect(text.split('\n').filter((l) => /^\s*(import|export)\b.*\bfrom\b/.test(l) && /(\.\.\/)+desktop\/|apps\/desktop/.test(l)), `${f} imports the desktop`).toEqual([]);
  }
  const fsUsers = agentSources.filter((f) => f.startsWith('apps/device-agent/src/savesphere/') && /from 'node:fs(\/promises)?'/.test(read(f))).sort();
  expect(fsUsers).toEqual([
    'apps/device-agent/src/savesphere/blob-store.ts', 'apps/device-agent/src/savesphere/capture/capture-runtime.ts', 'apps/device-agent/src/savesphere/capture/capture-staging.ts',
    'apps/device-agent/src/savesphere/import/stage-import-file.ts', 'apps/device-agent/src/savesphere/replica-db.ts', 'apps/device-agent/src/savesphere/replica-runtime.ts',
    'apps/device-agent/src/savesphere/write-deck-partial.ts',
  ]);
  // The one write outside the Agent's state directory (a deck export, Milestone 1102): only the partial main names beside the picked file, and never over an existing one.
  expect(read('apps/device-agent/src/savesphere/write-deck-partial.ts')).toMatch(/OWNER_DECK_PARTIAL\.test\(basename\(path\)\)[\s\S]*flag: 'wx'/);
  expect(sources('apps/device-agent/src/savesphere/mirror').filter((f) => /from 'node:(fs|path)|from 'fs'/.test(read(f)))).toEqual([]);
  // The Agent's reads of a path main hands it (a staged copy, a zipped folder) never write or remove outside its own state directory: the staging area and the stage-import read are the only ones.
  expect(read('apps/device-agent/src/savesphere/import/stage-import-file.ts')).not.toMatch(/\b(writeFile|createWriteStream|rm|rename|unlink|mkdir)\(/);
  // The cited specs.
  for (const spec of ['tests/savesphere-watch-catchup.spec.ts', 'tests/savesphere-mirror-roundtrip.spec.ts', 'apps/desktop/watch-capture/watch-sender-checks.suite.spec.ts', 'apps/desktop/savesphere-mirror/mirror-grant.confirmation-boundary.spec.ts']) expect(exists(spec), spec).toBe(true);
  expect(read('scripts/check-high-consequence-gate.mjs')).toContain('mirror-grant.confirmation-boundary.spec.ts');
}

function auditJsonLimits(): void {
  expect(HUB_BODY_LIMIT, 'every other route keeps 64 KiB').toBe(64 * 1024);
  expect(CAPTURE_TEXT_MAX_BYTES).toBe(256 * 1024);
  expect(SAVESPHERE_CAPTURE_BODY_LIMIT, 'the scoped capture body limit').toBe(512 * 1024);
  expect(MAIL_INGEST_MAX_BYTES, 'the mail raw route').toBe(25 * 1024 * 1024);
  // The scoped limit is on the capture routes and nowhere else; the mail limit on the mail route only; nothing raised the global default.
  const withLimit = (name: string): string[] => sources('apps/hub/src/server/routes').filter((f) => new RegExp(`bodyLimit:\\s*${name}\\b`).test(read(f)));
  expect(withLimit('SAVESPHERE_CAPTURE_BODY_LIMIT')).toEqual(['apps/hub/src/server/routes/savesphere-capture.ts']);
  expect(withLimit('MAIL_INGEST_MAX_BYTES')).toEqual(['apps/hub/src/server/routes/savesphere-mail.ts']);
  expect(read('apps/hub/src/server/create-server.ts')).toMatch(/bodyLimit:\s*HUB_BODY_LIMIT/);
  expect(read('apps/hub/src/server/routes/savesphere-capture.ts').match(/bodyLimit:/g)).toHaveLength(2); // the owner/device route and the ingest route
  // Files do not go through a JSON body: resumable uploads carry them, and the capture envelope names an upload.
  expect(read('apps/hub/src/server/routes/uploads.ts')).toMatch(/bodyLimit:\s*UPLOAD_BODY_LIMIT/);
  // The 413 boundaries are pinned by specs that run in the Hub config.
  expect(read('apps/hub/src/server/savesphere-ingest-security.spec.ts')).toMatch(/413/);
  expect(read('apps/hub/src/server/savesphere-mail-routes.spec.ts') + read('apps/hub/src/server/savesphere-mail-security.spec.ts')).toMatch(/413/);
}

function auditExtensionOrigins(): void {
  // PD-189: an exact allowlist for the ingest routes only, no credentials mode, never `*`.
  const withCors = sources('apps/hub/src').filter((f) => /Access-Control-Allow-Origin/i.test(read(f))).sort();
  expect(withCors, 'the only places that write a CORS allow-origin header').toEqual(['apps/hub/src/security/cross-site-get.ts', 'apps/hub/src/security/headers.ts', 'apps/hub/src/server/routes/ingest.ts']);
  const ingest = read('apps/hub/src/server/routes/ingest.ts');
  expect(ingest).toMatch(/isAllowed\(origin\)/);
  expect(ingest).not.toMatch(/Access-Control-Allow-Credentials/i);
  expect(ingest).not.toMatch(/Allow-Origin['"]?\s*[:,]\s*['"]\*['"]/);
  expect(read('apps/hub/src/server/create-server.ts')).toMatch(/ingestOriginAllowed:\s*\(origin\)\s*=>\s*extensionOrigins\?\.isAllowed\(origin\)\s*===\s*true/);
  // The guard consults the allowlist only on ingest routes.
  const guard = sources('apps/hub/src/server').concat(sources('apps/hub/src/security')).find((f) => /ingestOriginAllowed/.test(read(f)) && /function registerRequestGuard|export function registerRequestGuard/.test(read(f)))!;
  expect(guard, 'the request guard').toBeDefined();
  expect(read(guard)).toMatch(/bearer\.startsWith\(INGEST_BEARER_PREFIX\) \|\| !INGEST_PATH\.test\(/);
  expect(read(guard)).toMatch(/options\.ingestOriginAllowed\?\.\(origin\) === true/);
  // The allowlist is an owner setting, audited.
  expect(read('apps/hub/src/server/routes/ingest.ts')).toContain('savesphere.ingest-origin-changed');
  expect(exists('apps/hub/src/ingest/extension-origins.ts')).toBe(true);
  expect(read('apps/hub/src/server/savesphere-ingest-security.spec.ts')).toMatch(/extension-origin CORS/);
  // The bookmarklet needs no CORS: it opens the Hub's own capture page.
  expect(read('apps/web/src/app/core/savesphere/savesphere-capture-bookmarklet.ts')).not.toMatch(/\bfetch\(|XMLHttpRequest/);
}

function auditItemsType(): void {
  // PD-182: `bookmark` is in the type CHECK of all three stores.
  const hub = read('apps/hub/src/savesphere-db/migrations/0015-capture-items.ts');
  const agent = read('apps/device-agent/src/savesphere/replica-migrations.ts');
  const mobile = read('apps/mobile/src/storage/migrations.ts');
  const CHECK = /type TEXT NOT NULL CHECK \(type IN \('note', 'file', 'bookmark'\)\)/;
  expect(hub).toMatch(CHECK);
  expect(agent).toMatch(CHECK);
  expect(mobile).toMatch(CHECK);
  // The versions the milestones named: Hub 0015, desktop replica version 2, Android migration 3.
  expect(exists('apps/hub/src/savesphere-db/migrations/0015-capture-items.spec.ts')).toBe(true);
  expect(agent).toMatch(/version:\s*2,\s*\n\s*name:\s*'replica-inbox-bookmarks'/);
  expect(read('apps/mobile/src/storage/migrations.spec.ts')).toMatch(/mobile migration 3 \(Milestone 898\)/);
  expect(mobile, 'the bookmark rebuild is the third migration of the Android database (later migrations are appended after it)').toMatch(/REPLICA_MIGRATION,\r?\n {2}INBOX_BOOKMARKS_MIGRATION,\r?\n/);
  // No vault type was admitted by any of them.
  for (const text of [hub, agent, mobile]) expect(text).not.toMatch(/CHECK \(type IN \([^)]*(credential|secure-note|id-record)/);
}

function auditMobileUploads(): void {
  // PD-184, PD-186: device-principal uploads and a streaming binary body in the pinned transport.
  expect(read('apps/hub/src/uploads/upload-service.ts')).toMatch(/kind:\s*'owner' \| 'device' \| 'ingest'/);
  const uploads = read('apps/hub/src/server/routes/uploads.ts');
  expect(uploads).toMatch(/device/);
  const native = read('apps/mobile/src/hub/native.ts');
  expect(native).toMatch(/putFileRange\(/);
  expect(native).toMatch(/FILE_RANGE_MAX_BYTES\s*=\s*32 \* 1024 \* 1024/);
  expect(native, 'a real byte array is still refused').toMatch(/refus/i);
  expect(read('apps/mobile/src/savesphere/capture/runner.ts') + read('apps/mobile/src/savesphere/capture/capture-runtime.ts')).toMatch(/fileRange|FileRange|putFileRange/);
  expect(exists('apps/mobile/modules/dude-devtools-hub/android/src/test/java/expo/modules/dudedevtoolshub/FileRangeTest.kt')).toBe(true);
  // Device uploads are real: the replay spec drives the upload routes with a device token, and the device principal cannot read another's session.
  expect(read('apps/hub/src/server/savesphere-capture-replay.spec.ts')).toMatch(/device/);
  expect(read('apps/hub/src/server/savesphere-ingest-security.spec.ts')).toMatch(/upload sessions belong to their principal/);
}

interface InventoryEntry { source: string; key: string | null; scope: string; classificationBasis: string }
let inventoryCache: InventoryEntry[] | undefined;
function inventory(): InventoryEntry[] {
  inventoryCache ??= (JSON.parse(read('docs/architecture/data-scope-inventory.json')) as { entries: InventoryEntry[] }).entries;
  return inventoryCache;
}

function auditDataScope(): void {
  // The inventory generator's own gate passes (a source that does not exist, an unreviewed heuristic or a stale file fails it).
  const out = execFileSync(process.execPath, ['scripts/data-scope-inventory.mjs', '--check'], { cwd: ROOT, encoding: 'utf8' });
  expect(out).toMatch(/0 unreviewed/);
  // Every 32-SS3 entity is in the inventory with the scope PD-199 gives it: queued captures and the watch and mirror journals `local-only`, the mirror grants `device`.
  const scopeOf = (key: string): string[] => [...new Set(inventory().filter((e) => e.key === key).map((e) => e.scope))];
  expect(scopeOf('capture_queue')).toEqual(['local-only']);
  expect(scopeOf('capture_queue_files')).toEqual(['local-only']);
  expect(scopeOf('watch_journal')).toEqual(['local-only']);
  expect(scopeOf('mirror_journal')).toEqual(['local-only']);
  expect(scopeOf('savesphere-mirror')).toEqual(['device']);
  // The entity list names only sources that exist, and every device-scope SaveSphere source of 32-SS3 is a real file.
  const entities = JSON.parse(read('docs/architecture/data-scope-entities.json')) as Array<{ id: string; source: string }>;
  for (const e of entities) expect(exists(e.source), `${e.id} -> ${e.source}`).toBe(true);
  expect(entities.map((e) => e.id)).toContain('folder-watch');
  for (const f of ['apps/desktop/savesphere-editor/editor-fs.ts', 'apps/desktop/savesphere-mirror/agent-mirror-port.ts', 'apps/desktop/watch-capture/capture-settings.ts']) expect(exists(f), f).toBe(true);
  expect(read('scripts/data-scope-inventory.mjs')).toContain('apps/desktop/savesphere-editor/editor-fs.ts::*');
}

const ENTRIES: readonly Entry[] = [
  { id: 'capture-queue-db', pd202: 'PD-053: nothing authenticated is stored in the browser', ss: ['Hub web shared writes are online-only'], check: auditCaptureQueueDb },
  { id: 'android-share-path', pd202: 'The Android share target is in memory', ss: ['The Android share target reads'], check: auditAndroidSharePath },
  { id: 'android-manifest', pd202: 'The Android manifest strip list', ss: ['The Android manifest strips media'], check: auditAndroidManifest },
  { id: 'watch-and-agent', pd202: 'File watching only while DUDE runs', ss: ['Phase 29 file watching runs'], check: auditWatchAndAgent },
  { id: 'json-limits', pd202: "The Hub's 64 KiB JSON bodies", ss: ['The Hub accepts JSON bodies only'], check: auditJsonLimits },
  { id: 'extension-origins', pd202: 'The cross-site bearer guard on ingest', ss: ["The Hub's cross-site bearer guard"], check: auditExtensionOrigins },
  { id: 'items-type', pd202: '`items.type` is', ss: ['`items.type` holds only'], check: auditItemsType },
  { id: 'mobile-uploads', pd202: 'Mobile uploads are not wired', ss: ['Mobile uploads are not wired'], check: auditMobileUploads },
  { id: 'data-scope', pd202: '`data-scope-entities.json` accepts only existing sources', ss: ['`data-scope-entities.json` accepts only entities'], check: auditDataScope },
];

// ---- the audit ----------------------------------------------------------------------------------------------------------------------------------------------------

describe('the tables are read, and every row is claimed by exactly one entry', () => {
  it('finds the nine PD-202 rows and the 32-SS3 rows of the program table (a parser that read nothing would pass everything)', () => {
    expect(PD202).toHaveLength(9);
    for (const row of PD202) expect(row.cells).toHaveLength(2);
    expect(SS_ALL.length).toBeGreaterThanOrEqual(15);
    expect(SS_SS3.length).toBeGreaterThanOrEqual(9);
    for (const row of SS_SS3) expect(row.cells).toHaveLength(4);
  });

  it('every PD-202 row has an entry, and every entry names a PD-202 row', () => {
    for (const row of PD202) expect(ENTRIES.filter((e) => row.cells[0]!.includes(e.pd202)), `PD-202 row "${row.cells[0]!.slice(0, 60)}"`).toHaveLength(1);
    for (const entry of ENTRIES) expect(PD202.filter((row) => row.cells[0]!.includes(entry.pd202)), entry.id).toHaveLength(1);
  });

  it('every 32-SS3 row of the program table has an entry, and every entry points at the rows that exist', () => {
    const claimed = new Map<string, string>();
    for (const entry of ENTRIES) {
      for (const needle of entry.ss) {
        const rows = SS_SS3.filter((row) => row.cells[0]!.includes(needle));
        expect(rows, `${entry.id}: "${needle}"`).toHaveLength(1);
        expect(claimed.has(rows[0]!.cells[0]!), `${needle} claimed twice`).toBe(false);
        claimed.set(rows[0]!.cells[0]!, entry.id);
      }
    }
    for (const row of SS_SS3) expect(claimed.has(row.cells[0]!), `unaudited 32-SS3 row "${row.cells[0]!.slice(0, 70)}"`).toBe(true);
  });

  it('every decision a row cites (PD-181 to PD-204) is a decision of the 32-SS3 plan', () => {
    const decided = new Set([...SS3.matchAll(/^### (PD-\d+)/gm)].map((m) => m[1]));
    for (const row of [...PD202, ...SS_SS3]) {
      for (const cited of new Set(row.text.match(/PD-(18[1-9]|19\d|20[0-4])\b/g) ?? [])) expect(decided.has(cited), `${cited} in "${row.cells[0]!.slice(0, 50)}"`).toBe(true);
    }
  });

  it('lists what it cannot check automatically', () => {
    expect(OWED.length).toBeGreaterThan(0);
  });
});

describe.each(ENTRIES.map((e) => [e.id, e] as const))('as-built row: %s', (_id, entry) => {
  it('the resolution holds in code and configuration', () => { entry.check(); }, 60_000);
});
