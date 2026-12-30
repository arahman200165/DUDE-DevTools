import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { HUB_JOB_IDS, saveSphereBlobServing } from '@dude-devtools/contracts/hub';
import { SYS_READ_METHODS } from '@dude-devtools/contracts/system/system-types';
import { DOC_KINDS, ITEM_TYPES, REPLICA_PASSAGE_KINDS, noteBodyDocId } from '@dude-devtools/savesphere';
import { EDITOR_SCHEMA_VERSION } from '@dude-devtools/savesphere-doc';
import { CLOUD_REFUSALS } from './recognition/cloud-slot.js';
import { OCR_WORKER_MEMORY_MB } from './recognition/ocr-limits.js';
import { WINDOWS_INK_ENV_ALLOWLIST } from './recognition/windows-ink-engine.js';
import { WORKER_ENV_ALLOWLIST } from '../workers/worker-pool.js';

/**
 * The 32-SS4 as-built constraint audit (Milestone 996, PD-237 last bullet, PD-238): the EXECUTABLE successor of `savesphere-ss3-asbuilt-audit.spec.ts`, in the same style. It READS the table of PD-238 in
 * `docs/delivery/PHASE32SS4_PLAN.md` and every 32-SS4 row of the as-built table in `docs/delivery/PHASE32SS_PLAN.md` (the eight rows and the one extended row Milestone 962 added), requires every row to be
 * claimed by an audit entry here (a row added without a check fails; an entry whose row is gone fails), and asserts each resolution in code and configuration. Where a row is also proven by an existing spec
 * the spec is CITED (the file must exist) and the audit asserts only the wiring that spec cannot see. What only a device, a Gradle build, a packaged app or a person can show is an `OWED` entry below: it
 * names the entry (row) it belongs to, says what is owed, and is listed again in the Milestone 996 entry of the plan, so a row is never silently passed. The Milestone 997 acceptance document must
 * carry every OWED id (checked here as soon as that file exists).
 */
const ROOT = path.resolve(__dirname, '../../../..');
const file = (p: string): string => path.join(ROOT, p);
const read = (p: string): string => readFileSync(file(p), 'utf8');
const exists = (p: string): boolean => existsSync(file(p));
/** The non-spec, non-fixture sources under a directory (relative paths, forward slashes). */
function sources(dir: string, ext = /\.(tsx?|kt|mjs|cjs)$/): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const entry of readdirSync(file(d), { withFileTypes: true })) {
      const rel = `${d}/${entry.name}`;
      if (entry.isDirectory()) { if (!['node_modules', 'build', 'dist', 'test'].includes(entry.name)) walk(rel); continue; }
      if (ext.test(entry.name) && !/\.(spec|test|testing)\.[a-z]+$/.test(entry.name) && !/(fixture|test-kit|test-utils|harness)/.test(entry.name)) out.push(rel);
    }
  };
  walk(dir);
  return out;
}
/** Source text without its comments (a comment may name what the code must not do). */
const withoutComments = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:"'])\/\/.*$/gm, '$1');
const importLines = (text: string): string[] => text.split('\n').filter((l) => /^\s*(import|export)\b.*\bfrom\b/.test(l));

/**
 * What the code and the configuration cannot show. Each names the audit entry it belongs to; each is also listed in the Milestone 996 entry of the plan (this spec reads the entry and requires every id),
 * and the Milestone 997 acceptance document must carry it as a guided step (checked here once that document exists).
 */
export const OWED = [
  { id: 'OWED-S25-TAB-INK', entry: 'no-yjs-native', what: 'The androidx.ink wet layer, the 33 ms handoff, palm rejection, the S Pen button as eraser and airplane-mode ink merged with the desktop, on the S25 Ultra and the Galaxy Tab (PD-222, PD-237).' },
  { id: 'OWED-WINDOWS-PEN', entry: 'editor-schema', what: 'Desktop and Hub web ink with a Windows pen (pressure, tilt, the eraser end, barrel button), the canvas, and the display-paced 60 fps canvas figure (PD-221, PD-233, PD-237).' },
  { id: 'OWED-CANVAS-FPS', entry: 'canvas-type', what: 'Display-paced 60 fps and the S25 Ultra 50 fps for drag-50-selected (the Milestone 995 numbers are uncapped main-thread work, not frames) and a real OS IME in a canvas text element (PD-233).' },
  { id: 'OWED-PDF-VIEWERS', entry: 'pdf-rendering', what: 'An annotated copy opened in Samsung Notes, Acrobat Reader and Edge, and the pdf.js viewer in the locked Android WebView on a device (PD-225, PD-227, PD-237).' },
  { id: 'OWED-SCANNER-DEVICE', entry: 'play-services', what: 'The Play services document scanner (both destinations) and the ML Kit model consent on a physical device: CI emulators have no Play services (PD-228, PD-237).' },
  { id: 'OWED-MERGED-MANIFEST', entry: 'android-manifest', what: 'The real merged release manifest of a fresh Gradle build with the scanner dependency (the privacy test checks it only when a build exists; the Gradle JVM suites were not run in this milestone).' },
  { id: 'OWED-WEBVIEW-CSP-DEVICE', entry: 'webview-csp', what: 'The CSP and lockdown of the three WebView bundles in a real Android WebView (the pdf.js worker from a blob: URL, the one native-answered connect-src origin).' },
  { id: 'OWED-SERVICE-ACCOUNT', entry: 'worker-env', what: 'The Windows ink recognizer under the Hub service account (`-Contexts service`, elevated): ink recognition on a Windows Hub is not claimed until it passes (PD-229).' },
  { id: 'OWED-DOCKER-SEA-OCR', entry: 'worker-memory', what: 'The Docker image build and container OCR at the 512 MB class, and Tesseract in the packaged SEA (the spikes proved both; the release artifacts were not rebuilt here).' },
  { id: 'OWED-SAMSUNG-EXPORT', entry: 'vector-fixture', what: 'The owner\'s real Samsung Notes exports through the fidelity pass, counts recorded and no content (PD-231, PD-237).' },
  { id: 'OWED-MLKIT-INK', entry: 'derived-artifacts', what: 'ML Kit Digital Ink handwriting recognition on the S25 Ultra and its threshold (PD-224).' },
  { id: 'OWED-HUB-INTEGRATION', entry: 'doc-kinds', what: 'The elevated `apps/device-agent/src/hub/hub-integration.spec.ts` (Administrator terminal) against the document-kind routes and the replica feed.' },
  { id: 'OWED-BROWSER-NAV', entry: 'bundle-lazy', what: 'A hard navigation to the production build\'s /savesphere/<id>/canvas and the PDF reader route in a browser, and the Hub web build\'s budget (the Hub web build was not run in this milestone).' },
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
const SS4 = read('docs/delivery/PHASE32SS4_PLAN.md');
const SS = read('docs/delivery/PHASE32SS_PLAN.md');
const PD238 = tableAfter(SS4, '### PD-238');
const SS_ALL = tableAfter(SS, '## As-built constraints the phases must resolve');
const SS_SS4 = SS_ALL.filter((r) => /32-SS4|PHASE32SS4_PLAN\.md/.test(r.cells[3] ?? ''));

// ---- the entries --------------------------------------------------------------------------------------------------------------------------------------------------

interface Entry {
  readonly id: string;
  /** A substring of the first cell of each PD-238 row this entry audits. */
  readonly pd238: readonly string[];
  /** A substring of the first cell of each 32-SS4 row of the program's table this entry audits. */
  readonly ss: readonly string[];
  readonly check: () => void;
}

function auditDocKinds(): void {
  // PD-218: kinds and a doc_id; the item-keyed routes stay as `note-body` aliases; one migration, three stores, versions pinned.
  expect([...DOC_KINDS]).toEqual(['note-body', 'canvas', 'pdf-annotations']);
  expect(noteBodyDocId('abc')).toBe('note-body:abc');
  const hub = read('apps/hub/src/savesphere-db/migrations/0026-document-kinds.ts');
  expect(hub).toContain("'note-body:' || item_id");
  expect(hub).toMatch(/kind TEXT NOT NULL DEFAULT 'note-body' CHECK \(kind IN \('note-body', 'canvas', 'pdf-annotations'\)\)/);
  expect(read('apps/hub/src/savesphere-db/migrations/index.ts')).toMatch(/saveSphereMigration0026,[\s\S]*saveSphereMigration0027/);
  const agent = read('apps/device-agent/src/savesphere/replica-migrations.ts');
  expect(agent).toMatch(/version:\s*3,\s*\n\s*name:\s*'replica-document-kinds'/);
  const mobile = read('apps/mobile/src/storage/migrations.ts');
  expect(mobile).toMatch(/Migration 4 \(32-SS4, Milestone 967, PD-218\)/);
  expect(mobile).toMatch(/MOBILE_SCHEMA_VERSION = (?:[5-9]|\d\d+);/); // 4 was the document kinds; later 32-SS4 milestones appended (5: derived passages)
  // The item-keyed routes remain and take an optional doc id.
  const routes = read('apps/hub/src/server/routes/savesphere.ts');
  expect(routes).toContain('`${ITEM}/doc`');
  expect(routes).toContain('`${ITEM}/doc/updates`');
  expect(routes).toMatch(/docRefOf\(request\.params\.id, request\.query\.docId\)/);
  for (const spec of ['apps/hub/src/savesphere-db/migrations/0026-document-kinds.spec.ts', 'apps/hub/src/savesphere/docs/doc-kinds.spec.ts', 'apps/hub/src/savesphere/docs/doc-kinds-contract-parity.spec.ts', 'packages/savesphere/src/doc-kinds.spec.ts']) expect(exists(spec), spec).toBe(true);
}

function auditCanvasType(): void {
  // PD-218: `canvas` joins the closed enum in ALL THREE stores in the same rebuild, and no vault type was admitted.
  expect(ITEM_TYPES.slice(0, 4)).toEqual(['note', 'file', 'bookmark', 'canvas']);
  const CHECK = /type TEXT NOT NULL CHECK \(type IN \('note', 'file', 'bookmark', 'canvas'\)\)/;
  const stores = [read('apps/hub/src/savesphere-db/migrations/0026-document-kinds.ts'), read('apps/device-agent/src/savesphere/replica-migrations.ts'), read('apps/mobile/src/storage/migrations.ts')];
  for (const text of stores) {
    expect(text).toMatch(CHECK);
    expect(text).not.toMatch(/CHECK \(type IN \([^)]*(credential|secure-note|id-record)/);
  }
  // Track D shows it: the New menus of the web app offer a canvas (Milestone 994) and the Hub creates one through the ordinary items service.
  expect(sources('apps/web/src/app/shell/savesphere').some((f) => /type:\s*'canvas'|'canvas'/.test(read(f)))).toBe(true);
  for (const spec of ['apps/hub/src/savesphere-db/migrations/0026-document-kinds.spec.ts', 'apps/mobile/src/storage/migrations.spec.ts', 'packages/savesphere-canvas/src/merge-matrix.spec.ts']) expect(exists(spec), spec).toBe(true);
}

function auditNoYjsOnNative(): void {
  // PD-222: androidx.ink draws the wet stroke ONLY; the WebView commits and merges. Neither Hermes nor Kotlin nor the Agent has a Yjs or document package.
  const forbidden = /\b(yjs|lib0|@dude-devtools\/savesphere-(doc|ink|canvas|pdf|editor))\b/;
  for (const pkg of ['apps/mobile/package.json', 'apps/device-agent/package.json']) {
    const deps = { ...(JSON.parse(read(pkg)) as { dependencies?: Record<string, string> }).dependencies };
    expect(Object.keys(deps).filter((d) => forbidden.test(d)), pkg).toEqual([]);
  }
  for (const f of [...sources('apps/mobile/src'), ...sources('apps/device-agent/src')]) {
    expect(importLines(read(f)).filter((l) => forbidden.test(l)), `${f} imports a Yjs-side package`).toEqual([]);
  }
  for (const f of sources('apps/mobile/modules/dude-devtools-ink/android/src/main', /\.kt$/)) expect(withoutComments(read(f)), f).not.toMatch(/\b(yjs|Y\.Doc|YDoc|lib0)\b/i);
  const gradle = read('apps/mobile/modules/dude-devtools-ink/android/build.gradle');
  expect(gradle).toContain('androidx.ink:ink-authoring:1.0.0');
  expect(gradle.replace(/^\s*\/\/.*$/gm, '')).not.toMatch(/ink-authoring-compose|ink-strokes-compose/);
  // The WebView commits: the bridge carries Yjs updates and the wet-layer messages, never a document.
  expect(exists('packages/savesphere/src/bridge/bridge-fuzz.spec.ts')).toBe(true);
  expect(read('packages/AGENTS.md')).toMatch(/never `apps\/mobile` or `apps\/device-agent`/);
}

function auditEditorSchema(): void {
  // PD-223: `inkBlock` and `image` nodes, with the schema and the bridge versions bumped together.
  expect(EDITOR_SCHEMA_VERSION).toBeGreaterThanOrEqual(2);
  expect(Number(/export const BRIDGE_PROTOCOL_VERSION = (\d+);/.exec(read('packages/savesphere/src/bridge/bridge.ts'))?.[1])).toBeGreaterThanOrEqual(2);
  const doc = read('packages/savesphere-doc/src/doc.ts');
  expect(doc).toMatch(/BLOCK_ID_NODE_NAMES: readonly string\[\] = \[[^\]]*'inkBlock', 'image'\]/);
  const extensions = read('packages/savesphere-editor/src/extensions.ts');
  expect(extensions).toMatch(/inkBlock/);
  expect(extensions).toMatch(/ImageNode/);
  expect(read('packages/savesphere-editor/src/image.ts')).toMatch(/name:\s*IMAGE_NODE_NAME|name:\s*'image'/);
  // A build that does not know the schema opens the note read-only instead of rewriting it.
  expect(read('packages/savesphere-editor/src/compatibility.ts')).toMatch(/editorCompatibility/);
  for (const spec of ['packages/savesphere-editor/src/webview-bundle.spec.ts', 'packages/savesphere-doc/src/ink-blocks.spec.ts']) if (!exists(spec)) expect(exists(spec.replace('ink-blocks', 'block-ids')), spec).toBe(true);
}

function auditPdfRendering(): void {
  // PD-225 to PD-227: pdf.js on every client; the viewer FETCHES BYTES and never navigates; the download-only serving rule stands; the annotated copy is a separate layer and a Hub worker export.
  const web = JSON.parse(read('apps/web/package.json')) as { dependencies?: Record<string, string> };
  const rootPkg = JSON.parse(read('package.json')) as { dependencies?: Record<string, string> };
  expect({ ...rootPkg.dependencies, ...web.dependencies }['pdfjs-dist'], 'pdfjs-dist is a web dependency').toBeDefined();
  for (const f of sources('packages/savesphere-pdf/src').filter((x) => !x.includes('/viewer/'))) expect(importLines(read(f)).filter((l) => /pdfjs/.test(l)), `${f} imports pdf.js outside the viewer`).toEqual([]);
  expect(exists('packages/savesphere-pdf/src/viewer/index.ts')).toBe(true);
  for (const f of sources('packages/savesphere-pdf/src/viewer').filter((x) => !x.endsWith('/styles.ts'))) expect(withoutComments(read(f)), `${f} navigates`).not.toMatch(/window\.open\(|location\.(href|assign|replace)\s*[=(]|<iframe|<embed|<object\b/);
  expect(read('apps/web/src/app/core/savesphere/pdf/savesphere-pdf-runtime.ts')).toMatch(/import\('pdfjs-dist\/legacy\/build\/pdf\.mjs'\)/);
  // The serving rule: a PDF is never served under its own type inline, and a PDF is not an inert inline type.
  expect(saveSphereBlobServing('application/pdf', 'inline')).toEqual({ contentType: 'application/octet-stream', disposition: 'attachment' });
  expect(saveSphereBlobServing('application/pdf')).toEqual({ contentType: 'application/octet-stream', disposition: 'attachment' });
  // The export: an encrypted PDF is refused BEFORE the library is called, the writer is the Hub worker job, and the original is read-only.
  const engine = read('apps/hub/src/savesphere/pdf-export/export-engine.ts');
  expect(engine).toContain('@cantoo/pdf-lib');
  expect(engine.indexOf('encrypted')).toBeGreaterThanOrEqual(0);
  expect(HUB_JOB_IDS.length).toBeGreaterThan(0);
  for (const spec of ['apps/hub/src/savesphere/pdf-export/originals-untouched-scan.spec.ts', 'apps/hub/src/savesphere/pdf-export/hostile-pdf-export.spec.ts', 'apps/mobile/src/savesphere/pdf-host/pdf-originals-readonly.spec.ts', 'apps/hub/src/savesphere/pdf-export/export-parse-back.spec.ts']) expect(exists(spec), spec).toBe(true);
}

function auditAttachmentExtraction(): void {
  // PD-230: a note's attachments are extracted and recognized, not only a file item's original.
  const coverage = read('apps/hub/src/savesphere/recognition/ocr-coverage.ts');
  expect(coverage).toMatch(/\(i\.type = 'file' AND a\.role = 'original'\) OR \(i\.type = 'note' AND a\.role = 'attachment'\)/);
  for (const spec of ['apps/hub/src/savesphere/recognition/ocr-coverage.spec.ts', 'apps/hub/src/savesphere/recognition/recognition-paths.spec.ts']) expect(exists(spec), spec).toBe(true);
}

function auditRecognitionSweep(): void {
  // PD-230: `savesphere-recognition-sweep` (and the backfill job) are registered Hub jobs with their own timers.
  expect(HUB_JOB_IDS).toContain('savesphere-recognition-sweep');
  expect(HUB_JOB_IDS).toContain('savesphere-recognition-backfill');
  expect(read('apps/hub/src/savesphere/docs/wire.ts')).toContain('`savesphere-recognition-sweep` timer');
  expect(read('apps/hub/src/savesphere/recognition/ink-recognition-job.ts')).toMatch(/re-queues lost text extraction and recognition jobs/);
  const kinds = read('apps/hub/src/queue/job-kinds.ts');
  for (const kind of ['ink.recognize', 'ocr.page', 'ocr.image', 'samsung.recover-ink', 'recognition.backfill', 'pdf.export-annotated']) expect(kinds, kind).toContain(`'${kind}'`);
  for (const spec of ['apps/hub/src/savesphere/recognition/ink-recognition-service.spec.ts', 'apps/hub/src/savesphere/recognition/recognition-wiring.spec.ts']) expect(exists(spec), spec).toBe(true);
}

function auditReplicaPassages(): void {
  // PD-232: the replica feed carries derived passages (`ocr`, `annotation`), on both replicas, never for a vault item (the Hub query joins `items`, which a vault item has no row in).
  expect([...REPLICA_PASSAGE_KINDS]).toEqual(['ocr', 'annotation', 'transcript', 'summary']);
  const passages = read('apps/hub/src/savesphere/replica-passages.ts');
  expect(passages).toMatch(/PD-138: a vault item has no `items` row/);
  expect(read('apps/device-agent/src/savesphere/replica-migrations.ts')).toMatch(/version:\s*4,\s*\n\s*name:\s*'replica-derived-passages'/);
  expect(read('apps/mobile/src/storage/migrations.ts')).toMatch(/passages/);
  for (const spec of ['apps/hub/src/savesphere/replica-passages.spec.ts', 'packages/savesphere/src/derived-passages.spec.ts']) expect(exists(spec), spec).toBe(true);
}

function auditDerivedArtifacts(): void {
  // PD-224: handwriting recognition is OWNER CONTENT in the document (`inktext:<blockId>`), never a derived artifact; Hub OCR stays a `derived_artifacts` row the Hub wrote itself.
  expect(read('packages/savesphere-doc/src/doc.ts')).toContain("INK_RECOGNITION_PREFIX = 'inktext:'");
  expect(withoutComments(read('apps/hub/src/savesphere/recognition/ink-recognition-service.ts')), 'the handwriting record is document content').not.toMatch(/derived_artifacts/);
  expect(read('apps/hub/src/savesphere/recognition/recognition-artifacts.ts')).toMatch(/derived_artifacts/);
  expect(read('apps/hub/src/savesphere/recognition/recognition-artifacts.ts')).toMatch(/recognized-text/);
  for (const spec of ['apps/hub/src/savesphere/recognition/recognition-artifacts.spec.ts', 'apps/hub/src/savesphere/recognition/ink-recognition-service.spec.ts']) expect(exists(spec), spec).toBe(true);
}

function auditCloudSlot(): void {
  // PD-229: local engines now, the cloud slot built empty in 32-SS4; 32-SS5 (Milestone 1031) gives it its one adapter, the AI broker, registered by the Hub's wiring (`run.ts`), and every refusal reason stays closed
  // (`spend-cap` was appended; the earlier five keep their order).
  expect([...CLOUD_REFUSALS]).toEqual(['no-provider', 'vault', 'never-cloud', 'page-cap', 'unsupported-kind', 'spend-cap']);
  const registering = sources('apps/hub/src').filter((f) => /cloudProviders\s*:/.test(withoutComments(read(f))) && !/recognition\/recognition-framework\.ts$/.test(f));
  expect(registering, 'the only place a provider list can be supplied is the framework dependency type; the Hub registers the broker adapter with `register`').toEqual([]);
  expect(read('apps/hub/src/savesphere/recognition/ocr-engine.ts')).toMatch(/a cloud adapter is a `CloudRecognitionProvider`.*the one adapter is the AI broker/);
  expect(exists('apps/hub/src/savesphere/recognition/cloud-slot.spec.ts')).toBe(true);
}

function auditAndroidManifest(): void {
  // PD-228, PD-235: no new permission in 32-SS4 (the allowlist is the 32-SS3 one; 32-SS5 Milestones 1004 and 1040 later added POST_NOTIFICATIONS and the opt-in SCHEDULE_EXACT_ALARM, 32-SS6 Milestone 1082 (PD-283) USE_BIOMETRIC, and the privacy test owns the set); the scanner's one component is non-exported and in the privacy test's allowlist.
  const privacy = createRequire(file('package.json'))('./apps/mobile/plugins/with-android-privacy.cjs') as { allowedPermissions: string[] };
  expect([...privacy.allowedPermissions].sort()).toEqual([
    'android.permission.ACCESS_NETWORK_STATE', 'android.permission.CAMERA', 'android.permission.INTERNET', 'android.permission.POST_NOTIFICATIONS', 'android.permission.RECEIVE_BOOT_COMPLETED', 'android.permission.SCHEDULE_EXACT_ALARM', 'android.permission.USE_BIOMETRIC', 'android.permission.VIBRATE', 'android.permission.WAKE_LOCK',
  ]);
  const test = read('tests/mobile-native-privacy.test.mjs');
  expect(test).toContain("find('com.google.mlkit.vision.documentscanner.internal.GmsDocumentScanningDelegateActivity').exported, 'false'");
  expect(test).toMatch(/item\.name\.startsWith\('com\.google\.mlkit\.vision\.documentscanner\.'\)[\s\S]{0,120}\['com\.google\.mlkit\.vision\.documentscanner\.internal\.GmsDocumentScanningDelegateActivity'\]/);
  expect(JSON.parse(read('package.json')).scripts['test:mobile']).toContain('tests/mobile-native-privacy.test.mjs');
  // The two 32-SS4 modules' own manifests declare no permission and no exported component.
  for (const m of ['dude-devtools-ink', 'dude-devtools-scanner', 'dude-devtools-pdf']) {
    const manifest = `apps/mobile/modules/${m}/android/src/main/AndroidManifest.xml`;
    if (!exists(manifest)) continue;
    const text = read(manifest);
    expect(text, `${m} declares a permission`).not.toMatch(/<uses-permission/);
    expect(text, `${m} exports a component`).not.toMatch(/android:exported="true"/);
  }
}

function auditNativeMethods(): void {
  // PD-224: `recognizeInk` joins SYS_READ_METHODS with strict validators, the preload route and the fake bridge; the list stays closed.
  expect([...SYS_READ_METHODS]).toContain('recognizeInk');
  expect(new Set(SYS_READ_METHODS).size).toBe(SYS_READ_METHODS.length);
  const validation = read('apps/desktop/sys-validation.ts');
  expect(validation).toMatch(/if \(name === 'recognizeInk'\) return \{ method: name, params: validateInkRecognize\(params\) \}/);
  expect(validation).toMatch(/!\(SYS_READ_METHODS as readonly string\[\]\)\.includes\(method\)\) throw new Error\('Unknown system method\.'\)/);
  expect(read('apps/desktop/preload.ts')).toMatch(/call: \(method, params\) => ipcRenderer\.invoke\('dude:sys:call', method, params\)/);
  expect(read('apps/web/src/app/core/platform/testing/fake-electron-bridge.ts')).toMatch(/fakeInkSysCall/);
  for (const spec of ['apps/desktop/sys-validation-ink-fuzz.spec.ts', 'apps/desktop/sys-validation.spec.ts', 'apps/desktop/ink-recognize.helper.spec.ts']) expect(exists(spec), spec).toBe(true);
}

function auditBundleLazy(): void {
  // PD-238 / PD-203: ink, PDF and canvas load lazily. The routes import their pages dynamically, the pdf.js library is a dynamic import, the budgets are unchanged and gated, and the
  // measurement script that reads a real build runs as a postbuild step (its own spec: tests/savesphere-bundle-budgets.spec.ts).
  const routes = read('apps/web/src/app/core/routing/app.routes.ts');
  expect(routes).toMatch(/import\('\.\.\/\.\.\/shell\/savesphere\/canvas\/savesphere-canvas-page'\)/);
  expect(routes).toMatch(/import\('\.\.\/\.\.\/shell\/savesphere\/savesphere-pdf-page\/savesphere-pdf-page'\)/);
  const angular = JSON.parse(read('angular.json')) as { projects: Record<string, { architect: { build: { configurations: { production: { budgets: Array<{ type: string; maximumWarning?: string; maximumError?: string }> } } } } }> };
  const budgets = Object.values(angular.projects)[0]!.architect.build.configurations.production.budgets;
  // The budget was 1.4MB warning / 1.5MB error at 32-SS4; it was raised to 1.5MB / 1.6MB at 32-SS5 Milestone 1013 (PD-262 amendment).
  expect(budgets.find((b) => b.type === 'initial')).toMatchObject({ maximumWarning: '1.5MB', maximumError: '1.6MB' });
  // 800 kB until Milestone 999, which raised it to 1600 kB with the Angular 22.3 update (the builder folds the shared initial chunks into main; the initial total and transfer size did not grow).
  expect(read('scripts/check-cache-budget.mjs')).toMatch(/PREFETCH_BUDGET_BYTES = 1600 \* 1024/);
  expect(JSON.parse(read('package.json')).scripts.postbuild).toContain('scripts/check-savesphere-bundle-budgets.mjs');
  const script = read('scripts/check-savesphere-bundle-budgets.mjs');
  for (const id of ['canvas-engine', 'pdfjs-library', 'pdfjs-worker', 'ink-engine', 'pdf-reader']) expect(script, id).toContain(`id: '${id}'`);
  expect(exists('tests/savesphere-bundle-budgets.spec.ts')).toBe(true);
  // The editor package's heavy parts are loaded lazily by the web app.
  expect(read('apps/web/src/app/shell/savesphere/canvas/savesphere-canvas-page.ts')).toMatch(/savesphere-canvas-view|@defer|import\(/);
}

function auditPlayServices(): void {
  // CI emulators have no Play services: the scanner and ML Kit paths are covered by JVM tests and the "unavailable" path.
  for (const t of ['ScanCopierTest.kt', 'ScanModelTest.kt']) expect(exists(`apps/mobile/modules/dude-devtools-scanner/android/src/test/java/expo/modules/dudedevtoolsscanner/${t}`), t).toBe(true);
  const spec = read('apps/mobile/src/savesphere/scanner/scanner-replay-safety.spec.ts');
  expect(spec).toMatch(/Play services/i);
  expect(sources('apps/mobile/src/savesphere/scanner').some((f) => /play-services|unavailable/i.test(read(f)))).toBe(true);
  expect(exists('apps/mobile/.maestro/live/savesphere-scan.yaml')).toBe(true);
}

function auditWebviewCsp(): void {
  // PD-220, PD-225: the note and canvas bundles' CSP has no `'wasm-unsafe-eval'` and no `worker-src`; the PDF bundle adds `worker-src blob:` and ONE connect-src origin and nothing else.
  for (const f of ['packages/savesphere-editor/build-webview.mjs', 'packages/savesphere-editor/build-canvas-webview.mjs']) {
    const csp = /`default-src[^`]*`/.exec(read(f))?.[0] ?? '';
    expect(csp, `${f} has a CSP`).toContain("default-src 'none'");
    expect(csp, f).not.toMatch(/wasm-unsafe-eval|unsafe-eval|worker-src/);
    expect(csp, f).toContain("connect-src 'none'");
  }
  const pdf = /`default-src[^`]*`/.exec(read('packages/savesphere-editor/build-pdf-webview.mjs'))?.[0] ?? '';
  expect(pdf).toContain('worker-src blob:');
  expect(pdf).toMatch(/connect-src \$\{PDF_BLOB_ORIGIN\};/);
  expect(pdf).not.toMatch(/unsafe-eval|wasm-unsafe-eval/);
  expect(read('packages/savesphere-editor/build-pdf-webview.mjs')).toMatch(/PDF_BLOB_ORIGIN = 'https:\/\/pdf-blob\.invalid'/);
  for (const spec of ['packages/savesphere-editor/src/webview-bundle.spec.ts', 'packages/savesphere-editor/src/pdf-webview-bundle.spec.ts', 'packages/savesphere-editor/src/canvas-webview-bundle.spec.ts']) expect(read(spec), spec).toMatch(/Content-Security-Policy|csp/i);
}

function auditWorkerMemory(): void {
  // PD-229: the OCR kind is a 512 MB class with a WebAssembly cap set before the core instantiates, a pixel cap and a wall-clock kill; the V8 heap flag alone does not bound it.
  expect(OCR_WORKER_MEMORY_MB).toBe(512);
  const limits = read('apps/hub/src/savesphere/recognition/ocr-limits.ts');
  expect(limits).toContain('OCR_WASM_MAX_MB = 384');
  expect(limits).toContain('OCR_MAX_PIXELS = 25_000_000');
  const session = read('apps/hub/src/savesphere/recognition/tesseract-session.ts');
  expect(session).toContain('wasm-max-mem-pages');
  expect(session.indexOf('setFlagsFromString'), 'the cap is applied before the core factory runs').toBeLessThan(session.indexOf('await', session.indexOf('setFlagsFromString')));
  expect(read('apps/hub/src/savesphere/recognition/ocr-runner.ts')).toMatch(/memoryLimitMb = options\.memoryLimitMb \?\? OCR_WORKER_MEMORY_MB/);
  expect(read('apps/hub/src/savesphere/recognition/ocr-worker.ts')).toContain('--wasm-max-mem-pages');
  expect(exists('apps/hub/src/savesphere/recognition/ocr-runner.spec.ts')).toBe(true);
}

function auditWorkerEnv(): void {
  // PD-229: the generic worker allowlist is unchanged and has no `CommonProgramFiles`; the recognizer helper gets it through its own allowlist and restores it itself.
  expect([...WORKER_ENV_ALLOWLIST]).toEqual(['SystemRoot', 'windir', 'TZ', 'LANG', 'LC_ALL']);
  expect([...WINDOWS_INK_ENV_ALLOWLIST]).toContain('CommonProgramFiles');
  const helper = read('native/dude-recognizer/dude-recognizer.cpp');
  expect(helper).toContain('CommonProgramFiles');
  expect(helper).toMatch(/SHGetKnownFolderPath\(FOLDERID_ProgramFilesCommon\)/);
  expect(helper).toMatch(/one ink API per process|ONE JSON response/i);
  expect(exists('apps/hub/src/savesphere/recognition/windows-ink-engine.spec.ts')).toBe(true);
}

function auditNativeAddon(): void {
  // PD-230: Tesseract's core and model are INLINED (a binary loader, no side file); `@napi-rs/canvas` is a per-platform side folder staged beside the executable.
  expect(read('scripts/build-hub.mjs')).toMatch(/loader:\s*\{[^}]*'\.traineddata':\s*'binary'/);
  expect(read('apps/hub/src/savesphere/recognition/pdf-page-renderer.ts')).toContain("PDF_CANVAS_DIR = 'pdf-canvas'");
  const stage = read('scripts/stage-hub.mjs');
  expect(stage).toMatch(/pdf-canvas/);
  expect(stage).toMatch(/napiRs/);
  expect(read('scripts/build-hub.mjs'), 'the addon is not bundled into the executable').not.toMatch(/napi-rs\/canvas-win32|\.node'\s*:\s*'(binary|file)'/);
  expect(exists('apps/hub/src/savesphere/recognition/pdf-page-renderer.spec.ts')).toBe(true);
}

function auditVectorFixture(): void {
  // PD-231: Track C adds the vector Samsung-like fixture; the raster `inkNotePdf` stays for the raster paths.
  const fixtures = read('apps/hub/src/savesphere/import/importers/samsung-notes/samsung-fixtures.ts');
  expect(fixtures).toMatch(/export const vectorInkNotePdf/);
  expect(read('apps/hub/src/savesphere/recognition/samsung/samsung-vector-fixtures.ts')).toMatch(/export function samsungVectorPdf/);
  expect(fixtures).toMatch(/inkNotePdf/);
  for (const spec of ['apps/hub/src/savesphere/recognition/samsung/ink-recovery.spec.ts', 'apps/hub/src/savesphere/recognition/samsung/render-check.spec.ts']) expect(exists(spec), spec).toBe(true);
}

function auditWebviewProps(): void {
  // PD-238 last row: `dataDetectorTypes: 'none'` crashed the Android WebView (SIGSEGV in the codegen of an iOS-only prop); it is ABSENT from both hosts' props.
  for (const f of ['apps/mobile/src/savesphere/editor-host/security.ts']) {
    const text = withoutComments(read(f));
    const props = /export const WEBVIEW_SECURITY_PROPS = \{([\s\S]*?)\} as const/.exec(text)?.[1] ?? '';
    expect(props.length, `${f} props`).toBeGreaterThan(20);
    expect(props).not.toContain('dataDetectorTypes');
  }
  expect(read('apps/mobile/src/savesphere/pdf-host/security.ts')).toContain('WEBVIEW_SECURITY_PROPS as PDF_WEBVIEW_SECURITY_PROPS');
  expect(read('apps/mobile/src/savesphere/editor-host/security.spec.ts')).toMatch(/omits the iOS-only dataDetectorTypes/);
  expect(read('apps/mobile/src/savesphere/pdf-host/pdf-host.spec.ts')).toMatch(/not\.toContain\('dataDetectorTypes'\)/);
}

interface InventoryEntry { source: string; key: string | null; scope: string }
function auditDataScope(): void {
  // 32-SS4 adds its entities with its code (PD-218, PD-235): each is in the entity list with an existing source, and the generator's own gate passes.
  const out = execFileSync(process.execPath, ['scripts/data-scope-inventory.mjs', '--check'], { cwd: ROOT, encoding: 'utf8' });
  expect(out).toMatch(/0 unreviewed/);
  const entities = JSON.parse(read('docs/architecture/data-scope-entities.json')) as Array<{ id: string; source: string; scope: string }>;
  for (const e of entities) expect(exists(e.source), `${e.id} -> ${e.source}`).toBe(true);
  const byId = new Map(entities.map((e) => [e.id, e]));
  for (const id of ['savesphere-documents', 'savesphere-pdf-annotation-layers', 'savesphere-recognition']) {
    expect(byId.has(id), id).toBe(true);
    expect(byId.get(id)!.source, id).toMatch(/^apps\/hub\/src\//);
  }
  const inventory = (JSON.parse(read('docs/architecture/data-scope-inventory.json')) as { entries: InventoryEntry[] }).entries;
  // The replicas' derived passages are device-scope rows (a replica holds them, never the Hub's secret).
  expect(inventory.filter((e) => e.key === 'passages').map((e) => e.scope)).toEqual(expect.arrayContaining(['device']));
}

const ENTRIES: readonly Entry[] = [
  { id: 'doc-kinds', pd238: ['A Yjs document is keyed by item'], ss: ['A Yjs document is keyed by its item'], check: auditDocKinds },
  { id: 'canvas-type', pd238: ['`items.type` CHECK is'], ss: ['`items.type` holds `note'], check: auditCanvasType },
  { id: 'no-yjs-native', pd238: ['Hermes and Kotlin never run Yjs'], ss: ['Hermes and Kotlin never run Yjs'], check: auditNoYjsOnNative },
  { id: 'editor-schema', pd238: ['The editor schema has no image or ink node'], ss: [], check: auditEditorSchema },
  { id: 'pdf-rendering', pd238: ['No client renders PDFs; blobs are served download-only'], ss: ['No client renders PDFs'], check: auditPdfRendering },
  { id: 'attachment-extraction', pd238: ['Only file-item originals are extracted'], ss: [], check: auditAttachmentExtraction },
  { id: 'recognition-sweep', pd238: ['No sweep re-queues lost extraction jobs'], ss: [], check: auditRecognitionSweep },
  { id: 'replica-passages', pd238: ['Derived passages are Hub-only'], ss: ['Text extraction covers only file-item originals'], check: auditReplicaPassages },
  { id: 'derived-artifacts', pd238: ['Derived artifacts are never trusted from a writer'], ss: ['Derived artifacts are never trusted from a writer'], check: auditDerivedArtifacts },
  { id: 'cloud-slot', pd238: ['PD-135 defers local versus cloud OCR'], ss: [], check: auditCloudSlot },
  { id: 'android-manifest', pd238: ['The Android permission and exported-component allowlists'], ss: ['Renderer-callable native methods are a closed allowlist, and the Android'], check: auditAndroidManifest },
  { id: 'native-methods', pd238: ['Renderer-callable native methods are a closed allowlist'], ss: [], check: auditNativeMethods },
  { id: 'bundle-lazy', pd238: ['The initial web bundle budget (PD-203)'], ss: ['The initial web bundle is over its warning budget'], check: auditBundleLazy },
  { id: 'play-services', pd238: ['CI emulators have no Play services'], ss: [], check: auditPlayServices },
  { id: 'webview-csp', pd238: ["The Android editor WebView's CSP"], ss: [], check: auditWebviewCsp },
  { id: 'worker-memory', pd238: ['Hub worker heaps are bounded'], ss: [], check: auditWorkerMemory },
  { id: 'worker-env', pd238: ["The Hub's allowlisted worker environment"], ss: [], check: auditWorkerEnv },
  { id: 'native-addon', pd238: ['A native addon cannot go inside the Hub SEA'], ss: [], check: auditNativeAddon },
  { id: 'vector-fixture', pd238: ['`inkNotePdf()` is a raster fixture'], ss: [], check: auditVectorFixture },
  { id: 'webview-props', pd238: ["The note editor's WebView props"], ss: [], check: auditWebviewProps },
  { id: 'data-scope', pd238: [], ss: ['`data-scope-entities.json` accepts only entities'], check: auditDataScope },
];

// ---- the audit ----------------------------------------------------------------------------------------------------------------------------------------------------

describe('the tables are read, and every row is claimed by exactly one entry', () => {
  it('finds the PD-238 rows and the 32-SS4 rows of the program table (a parser that read nothing would pass everything)', () => {
    expect(PD238).toHaveLength(20);
    for (const row of PD238) expect(row.cells).toHaveLength(2);
    expect(SS_ALL.length).toBeGreaterThanOrEqual(25);
    // The eight rows and the one extended row Milestone 962 added.
    expect(SS_SS4).toHaveLength(9);
    for (const row of SS_SS4) expect(row.cells).toHaveLength(4);
  });

  it('every PD-238 row has exactly one entry, and every entry names PD-238 rows that exist', () => {
    const claimed = new Map<string, string>();
    for (const entry of ENTRIES) {
      for (const needle of entry.pd238) {
        const rows = PD238.filter((row) => row.cells[0]!.includes(needle));
        expect(rows, `${entry.id}: "${needle}"`).toHaveLength(1);
        expect(claimed.has(rows[0]!.cells[0]!), `${needle} claimed twice`).toBe(false);
        claimed.set(rows[0]!.cells[0]!, entry.id);
      }
    }
    for (const row of PD238) expect(claimed.has(row.cells[0]!), `unaudited PD-238 row "${row.cells[0]!.slice(0, 70)}"`).toBe(true);
  });

  it('every 32-SS4 row of the program table has exactly one entry, and every entry points at rows that exist', () => {
    const claimed = new Map<string, string>();
    for (const entry of ENTRIES) {
      for (const needle of entry.ss) {
        const rows = SS_SS4.filter((row) => row.cells[0]!.includes(needle));
        expect(rows, `${entry.id}: "${needle}"`).toHaveLength(1);
        expect(claimed.has(rows[0]!.cells[0]!), `${needle} claimed twice`).toBe(false);
        claimed.set(rows[0]!.cells[0]!, entry.id);
      }
    }
    for (const row of SS_SS4) expect(claimed.has(row.cells[0]!), `unaudited 32-SS4 row "${row.cells[0]!.slice(0, 70)}"`).toBe(true);
  });

  it('every decision a row cites (PD-217 to PD-239) is a decision of the 32-SS4 plan, and every PD-238 row states a resolution', () => {
    const decided = new Set([...SS4.matchAll(/^### (PD-\d+)/gm)].map((m) => m[1]));
    for (const row of [...PD238, ...SS_SS4]) {
      for (const cited of new Set(row.text.match(/PD-(21[7-9]|22\d|23\d)\b/g) ?? [])) expect(decided.has(cited), `${cited} in "${row.cells[0]!.slice(0, 50)}"`).toBe(true);
    }
    for (const row of PD238) expect(row.cells[1]!.length, row.cells[0]!).toBeGreaterThan(30);
  });

  it('entry ids are unique', () => {
    expect(new Set(ENTRIES.map((e) => e.id)).size).toBe(ENTRIES.length);
  });
});

describe('what only a device or a person can show is listed, never silently passed', () => {
  const ids = new Set(ENTRIES.map((e) => e.id));
  const plan = SS4;
  const entryStart = plan.indexOf('### Milestone 996');

  it('every OWED item names an audit entry that exists, says what is owed, and has a unique id', () => {
    expect(OWED.length).toBeGreaterThan(0);
    expect(new Set(OWED.map((o) => o.id)).size).toBe(OWED.length);
    for (const o of OWED) {
      expect(ids.has(o.entry), `${o.id} -> ${o.entry}`).toBe(true);
      expect(o.what.length, o.id).toBeGreaterThan(40);
      expect(o.id, o.id).toMatch(/^OWED-[A-Z0-9-]+$/);
    }
  });

  it('the rows that name a device, a packaged app or a person all carry an OWED item (the entries whose resolution is only partly mechanical)', () => {
    const owedEntries = new Set<string>(OWED.map((o) => o.entry));
    for (const id of ['no-yjs-native', 'pdf-rendering', 'play-services', 'android-manifest', 'webview-csp', 'worker-env', 'worker-memory', 'vector-fixture', 'bundle-lazy', 'canvas-type', 'doc-kinds']) expect(owedEntries.has(id), id).toBe(true);
  });

  it('the Milestone 996 entry of the plan lists every OWED id', () => {
    expect(entryStart, 'the plan has a "Milestone 996" entry').toBeGreaterThanOrEqual(0);
    const entry = plan.slice(entryStart);
    for (const o of OWED) expect(entry, o.id).toContain(o.id);
  });

  it('the acceptance document (Milestone 997), once it exists, carries every OWED id as a guided step', () => {
    const acceptance = 'docs/delivery/PHASE32SS4_ACCEPTANCE.md';
    if (!exists(acceptance)) return;
    const text = read(acceptance);
    for (const o of OWED) expect(text, `${o.id} in ${acceptance}`).toContain(o.id);
  });
});

describe.each(ENTRIES.map((e) => [e.id, e] as const))('as-built row: %s', (_id, entry) => {
  it('the resolution holds in code and configuration', () => { entry.check(); }, 60_000);
});
