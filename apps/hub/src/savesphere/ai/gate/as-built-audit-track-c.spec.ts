import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mkdtempSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AI_TASKS, TASK_SLOTS } from '@dude-devtools/savesphere-ai';
import type { Db } from '@dude-devtools/sqlite-store';
import { HUB_AUDIT_EVENTS } from '@dude-devtools/contracts/hub';
import { SETTING_DEFINITIONS } from '@dude-devtools/persistence';
import { hubPaths } from '../../../config/data-dir.js';
import { openSaveSphereDb } from '../../../savesphere-db/open.js';
import { JOB_KINDS } from '../../../queue/job-kinds.js';
import { CLOUD_REFUSALS } from '../../recognition/cloud-slot.js';
import { AI_ARTIFACT_KINDS, AI_JOB_KINDS, AI_KIND_TASK } from '../pipeline/job-kinds.js';
import { VECTORS_DB_FILE } from '../vectors/vector-constants.js';
import { openStoreHarness, realLibraryLoads } from '../vectors/vectors-fixture.js';

/**
 * The Track C as-built constraint audit (32-SS5, Milestone 1034; PD-263, PD-264, PD-266, PD-265 "the as-built constraint audit"), in the style of `savesphere-ss4-asbuilt-audit.spec.ts`: it READS the PD-266 table in
 * `docs/delivery/PHASE32SS5_PLAN.md`, requires every row to be claimed by exactly one entry (a row added without a check fails; an entry whose row is gone fails), and asserts each Track C resolution in code and
 * configuration. Rows that belong to Track A, B or D are claimed by an entry that names the track and is checked by that track's gate (their suites are cited and must exist). The bundle budget (PD-262) is
 * measured at the full gate (Milestone 1034 chunk B), not here: deliberately NOT asserted in this file.
 */
const ROOT = path.resolve(__dirname, '../../../../../..');
const file = (p: string): string => path.join(ROOT, p);
const read = (p: string): string => readFileSync(file(p), 'utf8');
const exists = (p: string): boolean => existsSync(file(p));
const withoutComments = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:"'])\/\/.*$/gm, '$1');

interface DocRow { cells: string[] }
const splitCells = (line: string): string[] => line.replace(/^\s*\|/, '').replace(/\|\s*$/, '').split(/(?<!\\)\|/).map((c) => c.trim());
function tableAfter(markdown: string, heading: string): DocRow[] {
  const lines = markdown.split('\n');
  const start = lines.findIndex((l) => l.startsWith(heading));
  expect(start, `heading ${heading}`).toBeGreaterThanOrEqual(0);
  const rows: DocRow[] = [];
  let inTable = false;
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith('|')) { inTable = true; rows.push({ cells: splitCells(line) }); } else if (inTable) break;
  }
  return rows.slice(2);
}
const PLAN = read('docs/delivery/PHASE32SS5_PLAN.md');
const PD266 = tableAfter(PLAN, '### PD-266');

// ---- the entries --------------------------------------------------------------------------------------------------------------------------------------------------
function openHubDb(): { db: Db; close: () => void } {
  const opened = openSaveSphereDb(hubPaths(mkdtempSync(path.join(os.tmpdir(), 'ss-audit-c-'))));
  if (opened.status !== 'ready') throw new Error('expected ready');
  return { db: opened.store.db, close: () => opened.store.close() };
}

function auditCloudSlot(): void {
  // PD-252/PD-253: the slot has ONE registered provider path, the broker, registered by the Hub wiring and refused closed otherwise.
  const run = withoutComments(read('apps/hub/src/cli/run.ts'));
  expect(run).toMatch(/framework\.cloud\.register\(createBrokerCloudProvider\(\{ ai: saveSphereAi \}\)\)/);
  const adapter = read('apps/hub/src/savesphere/ai/recognition/broker-cloud-recognition.ts');
  expect(adapter).toContain("BROKER_CLOUD_PROVIDER_ID = 'broker'");
  expect(adapter).toMatch(/broker\.(vision|handwriting)\(/);
  expect([...CLOUD_REFUSALS]).toEqual(['no-provider', 'vault', 'never-cloud', 'page-cap', 'unsupported-kind', 'spend-cap']);
  // The slot's own text says it is filled (no "empty" claim left in the doc comment's first sentence).
  expect(read('apps/hub/src/savesphere/recognition/cloud-slot.ts')).toMatch(/Milestone 1031 fills it/);
  // Cloud recognition runs on the vision and handwriting slots only; the task exists and has a job kind.
  expect(TASK_SLOTS['cloud-recognition']).toEqual(['vision', 'handwriting']);
  expect(AI_KIND_TASK['ai.recognize-cloud']).toBe('cloud-recognition');
}

function auditVectorTable(): void {
  // PD-255 amended: the vector table lives in `data/vectors.db` and never in `savesphere.db`.
  expect(VECTORS_DB_FILE).toBe('vectors.db');
  expect(hubPaths('X').vectorsDbPath.replace(/\\/g, '/')).toMatch(/\/data\/vectors\.db$/);
  const migrations = path.join(ROOT, 'apps/hub/src/savesphere-db/migrations');
  for (const name of readdirSync(migrations).filter((n) => /\.ts$/.test(n) && !/\.spec\./.test(n))) {
    expect(withoutComments(readFileSync(path.join(migrations, name), 'utf8')), name).not.toMatch(/vec0|CREATE VIRTUAL TABLE[^;]*vec/i);
  }
  const hub = openHubDb();
  try {
    const rows = hub.db.prepare("SELECT name, sql FROM sqlite_master WHERE sql LIKE '%vec0%' OR name LIKE 'vec%' OR name LIKE '%vectors%' OR name LIKE '%embedding%'").all() as unknown as Array<{ name: string; sql: string }>;
    expect(rows).toEqual([]);
  } finally { hub.close(); }
  if (realLibraryLoads) {
    const harness = openStoreHarness();
    try {
      harness.store.open();
      expect(path.basename(harness.file)).toBe('vectors.db');
      expect(harness.store.available()).toBe(true);
    } finally { harness.cleanup(); }
  }
  // The store is opened only inside `savesphere/ai/` (and the Hub wiring and the support-copy/restore code that DELETES it).
  const vectorsImporters: string[] = [];
  const walk = (d: string): void => {
    for (const entry of readdirSync(file(d), { withFileTypes: true })) {
      const rel = `${d}/${entry.name}`;
      if (entry.isDirectory()) { if (entry.name !== 'node_modules') walk(rel); continue; }
      if (/\.ts$/.test(entry.name) && !/\.(spec|test)\.ts$/.test(entry.name) && /createVectorStore\(/.test(read(rel))) vectorsImporters.push(rel);
    }
  };
  walk('apps/hub/src');
  expect(vectorsImporters.filter((f) => !/\/savesphere\/ai\/|\/cli\/run\.ts$/.test(f))).toEqual([]);
  // DATA_SYNC says so.
  expect(read('docs/architecture/DATA_SYNC_ARCHITECTURE.md')).toMatch(/vectors\.db/);
}

function auditDockerGlibc(): void {
  const docker = read('apps/hub/Dockerfile');
  const bases = [...docker.matchAll(/^FROM\s+(\S+)/gm)].map((m) => m[1]);
  expect(bases.length).toBeGreaterThanOrEqual(3); // whisper, build, runtime
  for (const base of bases) expect(base, 'every stage is the glibc base').toBe('node:24-slim');
  expect(docker.replace(/^\s*#.*$/gm, '')).not.toMatch(/alpine|\bapk\b/i);
  expect(read('scripts/check-dockerfiles.mjs')).toMatch(/glibc/);
}

function auditQueueKinds(): void {
  // PD-254 / PD-263: the Track C queue kinds are EXACTLY the six `ai.*` kinds, all accepted by the queue and handled by one handler shape.
  expect([...AI_JOB_KINDS]).toEqual(['ai.embed', 'ai.transcribe', 'ai.organize', 'ai.summarize', 'ai.recognize-cloud', 'ai.resurface-rank']);
  expect(JOB_KINDS.filter((k) => k.startsWith('ai.'))).toEqual([...AI_JOB_KINDS]);
  expect(Object.keys(AI_KIND_TASK).sort()).toEqual([...AI_JOB_KINDS].sort());
  for (const task of Object.values(AI_KIND_TASK)) expect(AI_TASKS).toContain(task);
  expect(withoutComments(read('apps/hub/src/queue/handlers.ts'))).toMatch(/AI_JOB_KINDS\.map\(\(kind\) =>/);
  // The structure kinds PD-263 lists that Track A and B built are present too; the notify/srs.apkg kinds belong to Track B/D and are not asserted here.
  for (const kind of ['structure.promote-source-meta', 'structure.recompute-formulas']) expect(JOB_KINDS).toContain(kind);
  // The derived artifact kinds this track writes; only transcript and summary text are passages and reach replicas.
  expect([...AI_ARTIFACT_KINDS]).toEqual(['embedding', 'transcript', 'summary', 'proposal', 'thread']);
}

/** The Track C audit events of PD-263 (the Copilot, notification and mail events belong to Track D and are not required yet). */
const TRACK_C_EVENTS = [
  'ai-task-enabled', 'ai-task-disabled', 'ai-provider-added', 'ai-provider-removed', 'ai-provider-failed', 'ai-key-set', 'ai-key-cleared', 'ai-call', 'ai-spend-cap-set', 'ai-spend-cap-exceeded',
  'ai-proposal-applied', 'ai-proposal-rejected', 'ai-pin-set', 'embedding-model-set', 'embeddings-rebuilt', 'transcription-completed',
].map((name) => `savesphere.${name}`);

function auditAuditEvents(): void {
  const events: readonly string[] = HUB_AUDIT_EVENTS;
  for (const event of TRACK_C_EVENTS) expect(events, event).toContain(event);
  // The AI family in the closed list is exactly the PD-263 list plus the recorded as-built additions (undo, transcription model, pin removal of 32-SS6); a new member must be reviewed here.
  const family = events.filter((e) => /^savesphere\.(ai-|embedding|transcription)/.test(e)).sort();
  expect(family).toEqual([...TRACK_C_EVENTS, 'savesphere.ai-proposal-undone', 'savesphere.transcription-model-set', 'savesphere.ai-pin-removed'].sort());
  // Each has a human label in the web audit view; content-free by construction (labels never interpolate).
  const labels = read('apps/web/src/app/shell/settings/sections/security-settings.ts');
  for (const event of family) expect(labels, `label for ${event}`).toContain(`'${event}':`);
  expect(labels).not.toMatch(/'savesphere\.ai-[a-z-]+': `/);
}

function auditSettingKeys(): void {
  const keys = SETTING_DEFINITIONS.filter((d) => d.namespace.startsWith('savesphere.ai'));
  expect(keys.map((d) => d.key).sort()).toEqual([
    'savesphere.ai.embeddings:quantization', 'savesphere.ai.transcription:model', 'savesphere.ai:autoApplyThreshold', 'savesphere.ai:monthlyCapMicroUsd', 'savesphere.ai:organizeAutoFields',
    'savesphere.ai:paused', 'savesphere.ai:providers', 'savesphere.ai:tasks',
  ]);
  // Hub AI settings are environment-scoped and never session (PD-263); none carries a secret.
  for (const d of keys) {
    expect(d.scope, d.key).toBe('environment');
    expect(d.sensitivity, d.key).toBe('non-sensitive');
  }
  expect(keys.find((d) => d.key === 'savesphere.ai:monthlyCapMicroUsd')!.defaultValue).toBe(0); // the cap defaults to zero: no cloud call possible
  expect(keys.find((d) => d.key === 'savesphere.ai:paused')!.defaultValue).toBe(false);
  expect(keys.find((d) => d.key === 'savesphere.ai:tasks')!.defaultValue).toEqual({}); // every task off
}

function auditDataScope(): void {
  const entities = JSON.parse(read('docs/architecture/data-scope-entities.json')) as Array<{ id: string; source: string; scope?: string; storage: string }>;
  const byId = new Map(entities.map((e) => [e.id, e]));
  for (const id of ['savesphere-ai-usage', 'savesphere-ai-proposals', 'savesphere-ai-prior']) {
    const entity = byId.get(id);
    expect(entity, id).toBeDefined();
    expect(exists(entity!.source), `${id} -> ${entity!.source}`).toBe(true);
    expect(entity!.scope, id).toBe('local-only'); // derived and Hub-only artifacts are never synchronized, exported or replicated (PD-263)
  }
  expect(byId.get('savesphere-ai-usage')!.storage).toMatch(/ai_disclosures[\s\S]*ai_ledger/);
  expect(byId.get('savesphere-ai-proposals')!.storage).toMatch(/ai_proposals/);
  const out = execFileSync(process.execPath, ['scripts/data-scope-inventory.mjs', '--check'], { cwd: ROOT, encoding: 'utf8' });
  expect(out).toMatch(/0 unreviewed/);
  // The tables the entries name really exist in a migrated Hub database (and the scrub list names them).
  const hub = openHubDb();
  try {
    const tables = new Set((hub.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as unknown as Array<{ name: string }>).map((r) => r.name));
    for (const table of ['ai_disclosures', 'ai_ledger', 'ai_proposals', 'ai_organize_prior', 'recognition_item_flags']) expect(tables.has(table), table).toBe(true);
  } finally { hub.close(); }
}

/** Every Track C route: `METHOD expression` as registered (the path expression as written in the route file) mapped to the contract's path symbol the typed client uses. */
const TRACK_C_ROUTES: Readonly<Record<string, string>> = {
  'get HUB_SAVESPHERE_AI_SETTINGS_PATH': 'HUB_SAVESPHERE_AI_SETTINGS_PATH',
  'put HUB_SAVESPHERE_AI_SETTINGS_PATH': 'HUB_SAVESPHERE_AI_SETTINGS_PATH',
  'post HUB_SAVESPHERE_AI_PROVIDERS_PATH': 'HUB_SAVESPHERE_AI_PROVIDERS_PATH',
  'delete `${HUB_SAVESPHERE_AI_PROVIDERS_PATH}/:id`': 'saveSphereAiProviderPath',
  'put `${HUB_SAVESPHERE_AI_PROVIDERS_PATH}/:id/models`': 'saveSphereAiProviderModelsPath',
  'put `${HUB_SAVESPHERE_AI_PROVIDERS_PATH}/:id/key`': 'saveSphereAiProviderKeyPath',
  'delete `${HUB_SAVESPHERE_AI_PROVIDERS_PATH}/:id/key`': 'saveSphereAiProviderKeyPath',
  'put HUB_SAVESPHERE_AI_CAP_PATH': 'HUB_SAVESPHERE_AI_CAP_PATH',
  'get HUB_SAVESPHERE_AI_LEDGER_PATH': 'HUB_SAVESPHERE_AI_LEDGER_PATH',
  'get HUB_SAVESPHERE_AI_USAGE_PATH': 'HUB_SAVESPHERE_AI_USAGE_PATH',
  'get HUB_SAVESPHERE_AI_DISCLOSURE_PATH': 'HUB_SAVESPHERE_AI_DISCLOSURE_PATH',
  'post `${HUB_SAVESPHERE_PATH}/items/:id/recognize-cloud`': 'saveSphereItemRecognizeCloudPath',
  'put `${HUB_SAVESPHERE_PATH}/items/:id/never-cloud`': 'saveSphereItemNeverCloudPath',
  'get HUB_SAVESPHERE_AI_EMBEDDINGS_PATH': 'HUB_SAVESPHERE_AI_EMBEDDINGS_PATH',
  'get HUB_SAVESPHERE_AI_EMBEDDINGS_MODEL_PATH': 'HUB_SAVESPHERE_AI_EMBEDDINGS_MODEL_PATH',
  'post HUB_SAVESPHERE_AI_EMBEDDINGS_MODEL_INSTALL_PATH': 'HUB_SAVESPHERE_AI_EMBEDDINGS_MODEL_INSTALL_PATH',
  'post HUB_SAVESPHERE_AI_EMBEDDINGS_DRIFT_PATH': 'HUB_SAVESPHERE_AI_EMBEDDINGS_DRIFT_PATH',
  'post HUB_SAVESPHERE_AI_EMBEDDINGS_REBUILD_PREVIEW_PATH': 'HUB_SAVESPHERE_AI_EMBEDDINGS_REBUILD_PREVIEW_PATH',
  'post HUB_SAVESPHERE_AI_EMBEDDINGS_REBUILD_PATH': 'HUB_SAVESPHERE_AI_EMBEDDINGS_REBUILD_PATH',
  'get HUB_SAVESPHERE_AI_PROPOSALS_PATH': 'HUB_SAVESPHERE_AI_PROPOSALS_PATH',
  'get `${HUB_SAVESPHERE_PATH}/items/:id/proposal`': 'saveSphereItemProposalPath',
  'post `${HUB_SAVESPHERE_AI_PROPOSALS_PATH}/:id/accept`': 'saveSphereAiProposalAcceptPath',
  'post `${HUB_SAVESPHERE_AI_PROPOSALS_PATH}/:id/reject`': 'saveSphereAiProposalRejectPath',
  'post `${HUB_SAVESPHERE_AI_PROPOSALS_PATH}/:id/undo`': 'saveSphereAiProposalUndoPath',
  'put `${HUB_SAVESPHERE_PATH}/items/:id/pins`': 'saveSphereItemPinsPath',
  'delete `${HUB_SAVESPHERE_PATH}/items/:id/pins/:field`': 'saveSphereItemPinPath',
  'post `${HUB_SAVESPHERE_PATH}/items/:id/organize`': 'saveSphereItemOrganizePath',
  'get `${HUB_SAVESPHERE_PATH}/items/:id/near-duplicates`': 'saveSphereItemNearDuplicatesPath',
  'get HUB_SAVESPHERE_AI_PROCESSING_PATH': 'HUB_SAVESPHERE_AI_PROCESSING_PATH',
  'post HUB_SAVESPHERE_AI_PROCESSING_PAUSE_PATH': 'HUB_SAVESPHERE_AI_PROCESSING_PAUSE_PATH',
  'post HUB_SAVESPHERE_AI_PROCESSING_RESUME_PATH': 'HUB_SAVESPHERE_AI_PROCESSING_RESUME_PATH',
  'post HUB_SAVESPHERE_AI_PROCESSING_CANCEL_PATH': 'HUB_SAVESPHERE_AI_PROCESSING_CANCEL_PATH',
  'get `${HUB_SAVESPHERE_PATH}/items/:id/derived`': 'saveSphereItemDerivedPath',
  'get HUB_SAVESPHERE_AI_TRANSCRIPTION_PATH': 'HUB_SAVESPHERE_AI_TRANSCRIPTION_PATH',
  'post HUB_SAVESPHERE_AI_TRANSCRIPTION_MODEL_INSTALL_PATH': 'HUB_SAVESPHERE_AI_TRANSCRIPTION_MODEL_INSTALL_PATH',
  'put HUB_SAVESPHERE_AI_TRANSCRIPTION_SETTINGS_PATH': 'HUB_SAVESPHERE_AI_TRANSCRIPTION_SETTINGS_PATH',
  'get `${HUB_SAVESPHERE_PATH}/items/:id/transcript`': 'saveSphereItemTranscriptPath',
  'post `${HUB_SAVESPHERE_PATH}/items/:id/transcribe`': 'saveSphereItemTranscribePath',
};
const ROUTE_FILES = ['savesphere-ai', 'savesphere-ai-cloud-recognition', 'savesphere-ai-embeddings', 'savesphere-ai-organize', 'savesphere-ai-processing', 'savesphere-ai-transcription'].map((n) => `apps/hub/src/server/routes/${n}.ts`);

function auditRoutes(): void {
  const found: Record<string, string> = {};
  for (const f of ROUTE_FILES) {
    for (const line of read(f).split('\n')) {
      const m = /typed\.(get|put|post|delete|patch)\(((?:`[^`]*`|[A-Z_]+)),/.exec(line);
      if (m === null) continue;
      // Every route declares a credential (`preHandler`) and TypeBox schemas for params/body AND response.
      expect(line, `${f}: ${m[2]} has a credential preHandler`).toMatch(/preHandler/);
      expect(line, `${f}: ${m[2]} has a response schema`).toMatch(/schema: \{[^}]*response: \{ 200: /);
      found[`${m[1]} ${m[2]}`] = f;
    }
  }
  expect(Object.keys(found).sort(), 'every registered Track C route is in the table, and every table row is registered').toEqual(Object.keys(TRACK_C_ROUTES).sort());
  // The typed client has a method for each, and each method has a parity entry (api-client-parity.spec.ts fails without one).
  const client = read('packages/api-client/src/client.ts');
  const parity = read('apps/hub/src/server/api-client-parity.spec.ts');
  const methods = new Map<string, string[]>();
  for (const line of client.split('\n')) {
    const m = /^\s{4}(\w+): \(.*\bpath: ([^,}]*)/.exec(line);
    if (m !== null) methods.set(m[1] as string, [...(methods.get(m[1] as string) ?? []), m[2] as string]);
  }
  for (const symbol of new Set(Object.values(TRACK_C_ROUTES))) {
    const users = [...methods.entries()].filter(([, paths]) => paths.some((p) => p.includes(symbol))).map(([name]) => name);
    expect(users.length, `an api-client method uses ${symbol}`).toBeGreaterThan(0);
    for (const name of users) expect(parity, `a parity entry for ${name}`).toMatch(new RegExp(`^\\s+${name}:`, 'm'));
  }
  // No Track C route is anonymous: none of them is in the gating allowlist.
  const allowlist = read('apps/hub/src/security/route-gating-allowlist.ts');
  expect(allowlist).not.toMatch(/savesphere\/ai|HUB_SAVESPHERE_AI/);
  // The search route carries the mode and the header in its contract (Milestone 1029) and the client passes the options through.
  const search = read('packages/contracts/src/hub/savesphere-search.schema.ts');
  expect(search).toMatch(/SAVESPHERE_SEARCH_DEGRADED_REASONS/);
  expect(search).toMatch(/matchedBy/);
}

function auditBrokerOnlyPath(): void {
  // PD-252: the broker is the only path to a provider. Outside `ai/` and the adapters nothing builds an adapter or reaches the provider host.
  const offenders: string[] = [];
  const walk = (d: string): void => {
    for (const entry of readdirSync(file(d), { withFileTypes: true })) {
      const rel = `${d}/${entry.name}`;
      if (entry.isDirectory()) { if (entry.name !== 'node_modules') walk(rel); continue; }
      if (!/\.ts$/.test(entry.name) || /\.(spec|test)\.ts$/.test(entry.name) || rel.includes('/savesphere/ai/')) continue;
      if (/api\.anthropic\.com|createAnthropicProvider|createLocalOpenAiProvider/.test(withoutComments(read(rel)))) offenders.push(rel);
    }
  };
  walk('apps/hub/src');
  expect(offenders).toEqual([]);
}

/** Rows owned by another track: claimed here so a new row cannot be silently unaudited; each cites the suite that proves it, which must exist. */
const OTHER_TRACK: ReadonlyArray<{ id: string; row: string; track: string; proof: readonly string[] }> = [
  { id: 'items-type-enum', row: '`items.type` is a closed enum', track: 'A', proof: ['apps/hub/src/savesphere/structure/builtin-types.spec.ts'] },
  { id: 'source-meta', row: '`source_meta` holds front-matter keys', track: 'A', proof: ['apps/hub/src/savesphere/structure/promotion-job.ts'] },
  { id: 'home-placeholders', row: 'Resurfaced and Reminders Home panels', track: 'B/D', proof: ['tests/savesphere-track-b-convergence.spec.ts'] },
  { id: 'android-permissions', row: 'Android background and permissions rows', track: 'D', proof: [] },
  { id: 'bundle-budget', row: 'Initial bundle 1.43 MB', track: 'chunk B (measured at the full gate; not asserted here)', proof: ['tests/savesphere-bundle-budgets.spec.ts'] },
  { id: 'ss4-open-items', row: 'The SS4 open items', track: 'D', proof: [] },
];

const ENTRIES: ReadonlyArray<{ id: string; row: string; check: () => void }> = [
  { id: 'vector-table', row: 'The `vec0` table does not exist', check: auditVectorTable },
  { id: 'cloud-slot', row: 'The cloud recognition slot is empty', check: auditCloudSlot },
  { id: 'transcription-moved', row: 'Transcription was moved from 32-SS3', check: () => { expect(AI_KIND_TASK['ai.transcribe']).toBe('transcription'); expect(exists('apps/hub/src/savesphere/ai/transcription/transcription-service.ts')).toBe(true); expect(JOB_KINDS).toContain('ai.transcribe'); } },
  { id: 'data-scope', row: 'The initial `data-scope-entities.json`', check: auditDataScope },
];

describe('the PD-266 table is read and every row is claimed by exactly one entry', () => {
  it('finds the ten rows of the table (a parser that read nothing would pass everything)', () => {
    expect(PD266).toHaveLength(10);
    for (const row of PD266) expect(row.cells).toHaveLength(2);
  });

  it('claims every row once; an entry whose row is gone fails', () => {
    const claimers = [...ENTRIES.map((e) => ({ id: e.id, row: e.row })), ...OTHER_TRACK.map((e) => ({ id: e.id, row: e.row }))];
    for (const row of PD266) expect(claimers.filter((c) => row.cells[0]!.includes(c.row)), row.cells[0]).toHaveLength(1);
    for (const claim of claimers) expect(PD266.filter((r) => r.cells[0]!.includes(claim.row)), `entry ${claim.id}`).toHaveLength(1);
    for (const other of OTHER_TRACK) for (const proof of other.proof) expect(exists(proof), `${other.id} cites ${proof}`).toBe(true);
  });
});

describe('every Track C resolution holds in code and configuration', () => {
  for (const entry of ENTRIES) it(`PD-266 row "${entry.row}" (${entry.id})`, entry.check);
});

describe('the Track C catalogue of PD-263 and the invariants of PD-252, PD-264', () => {
  it('the Docker base is glibc in every stage (the vec0.so and onnxruntime-node need it)', auditDockerGlibc);
  it('the queue kinds are the PD-254 list and every one has a handler and a task', auditQueueKinds);
  it('every Track C audit event exists in the closed list and has a web label', auditAuditEvents);
  it('the AI settings keys exist with environment scope, a zero cap and everything off by default', auditSettingKeys);
  it('every Track C route has a credential, TypeBox schemas, an api-client method and a parity entry', auditRoutes);
  it('only the AI layer builds an adapter or names the provider host; the broker is the one path', auditBrokerOnlyPath);
});
