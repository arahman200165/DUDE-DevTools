import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ITEM_TYPES, VAULT_ITEM_TYPES } from '@dude-devtools/savesphere';
import { AI_TASKS, TASK_SLOTS } from '@dude-devtools/savesphere-ai';
import { HUB_AUDIT_EVENTS, SAVESPHERE_NOTIFY_CONSENTS } from '@dude-devtools/contracts/hub';
import { SETTING_DEFINITIONS } from '@dude-devtools/persistence';
import type { Db } from '@dude-devtools/sqlite-store';
import { hubPaths } from '../config/data-dir.js';
import { openSaveSphereDb } from '../savesphere-db/open.js';
import { SAVESPHERE_MIGRATIONS } from '../savesphere-db/migrations/index.js';
import { openHubDb } from '../db/open-hub-db.js';
import { HUB_MIGRATIONS } from '../db/migrations/index.js';
import { JOB_KINDS } from '../queue/job-kinds.js';
import { AI_KIND_TASK } from './ai/pipeline/job-kinds.js';
import { VECTORS_DB_FILE } from './ai/vectors/vector-constants.js';

/**
 * The 32-SS5 as-built constraint audit for the WHOLE phase (Milestone 1046; PD-265 "the as-built constraint audit", PD-266, PD-267), the executable successor of `ai/gate/as-built-audit-track-c.spec.ts` and
 * `savesphere-ss4-asbuilt-audit.spec.ts`, in the same style. It READS three documents:
 *
 *  - the PD-266 table of `docs/delivery/PHASE32SS5_PLAN.md`: every row is claimed by EXACTLY ONE entry here (a row added without an entry fails; an entry whose row is gone fails). Rows the earlier tracks built are
 *    claimed by an entry that checks the minimal wiring in code and CITES the Track A, B or C suite that proves it (the cited file must exist; Track C's own audit is not repeated), and the Track D rows (the Home
 *    placeholders, the Android permission rows, the bundle budget, the carried SS4 items) are asserted here in code and configuration;
 *  - PD-267 "Inherited gaps": every "closes" claim and every "stays open" bullet is claimed by exactly one entry, and each bullet is recorded in the plan's "Open items after Track D" list (SS5's history). What the
 *    code must say today is asserted per entry: a gap still open is asserted STILL open (so one closed silently, or one that quietly changed, fails here); a gap 32-SS6 closed is asserted closed, next to the
 *    decision of `PHASE32SS6_PLAN.md` that closes it;
 *  - every `OWED-*` id the plan mentions: each is in the table below and is declared in that final list (nothing is left owed only in a milestone entry), and the acceptance document of Milestone 1047.
 *
 * The acceptance document `docs/delivery/PHASE32SS5_ACCEPTANCE.md` does not exist until Milestone 1047 writes it; its assertions are in the describe block "acceptance document (activated by Milestone 1047)" and run as
 * soon as the file exists. The bundle budgets themselves (PD-262) are held by `tests/savesphere-bundle-exit.spec.ts` and measured by `scripts/check-savesphere-bundle-budgets.mjs` after a build; this file asserts
 * only that the budget row's resolution is wired.
 */
const ROOT = path.resolve(__dirname, '../../../..');
const file = (p: string): string => path.join(ROOT, p);
const read = (p: string): string => readFileSync(file(p), 'utf8');
const exists = (p: string): boolean => existsSync(file(p));
const withoutComments = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:"'])\/\/.*$/gm, '$1');

const splitCells = (line: string): string[] => line.replace(/^\s*\|/, '').replace(/\|\s*$/, '').split(/(?<!\\)\|/).map((c) => c.trim());
function tableAfter(markdown: string, heading: string): string[][] {
  const lines = markdown.split('\n');
  const start = lines.findIndex((l) => l.startsWith(heading));
  expect(start, `heading ${heading}`).toBeGreaterThanOrEqual(0);
  const rows: string[][] = [];
  let inTable = false;
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith('|')) { inTable = true; rows.push(splitCells(line)); } else if (inTable) break;
  }
  return rows.slice(2);
}
/** The text of a `###` section (to the next `##` or `###` heading). */
function section(markdown: string, heading: string): string {
  const start = markdown.indexOf(`\n${heading}`);
  expect(start, `section ${heading}`).toBeGreaterThanOrEqual(0);
  const rest = markdown.slice(start + 1);
  const next = rest.slice(heading.length).search(/\n##+ /);
  return next < 0 ? rest : rest.slice(0, heading.length + next);
}

const PLAN = read('docs/delivery/PHASE32SS5_PLAN.md');
const PD266 = tableAfter(PLAN, '### PD-266');
const PD267 = section(PLAN, '### PD-267');
const SS6_PLAN = read('docs/delivery/PHASE32SS6_PLAN.md');
const PD267_CLOSES = /32-SS5 closes: ([^\n]+)/.exec(PD267)?.[1] ?? '';
const PD267_OPEN = PD267.slice(PD267.indexOf('These stay open')).split('\n').filter((l) => l.startsWith('- ')).map((l) => l.slice(2));
const OPEN_ITEMS_AT = PLAN.indexOf('**Open items after Track D**');
const OPEN_ITEMS = OPEN_ITEMS_AT < 0 ? '' : PLAN.slice(OPEN_ITEMS_AT);

function openContentDb(): { db: Db; close: () => void } {
  const opened = openSaveSphereDb(hubPaths(mkdtempSync(path.join(os.tmpdir(), 'ss-audit-5-'))));
  if (opened.status !== 'ready') throw new Error('expected ready');
  return { db: opened.store.db, close: () => opened.store.close() };
}
/** Every table of both databases at the schema 32-SS5 shipped: the migration prefixes it ended with. */
const SS5_SAVESPHERE_VERSION = 38;
const SS5_HUB_VERSION = 14;
function ss5Tables(): string[] {
  const root = hubPaths(mkdtempSync(path.join(os.tmpdir(), 'ss-audit-5-schema-')));
  const content = openSaveSphereDb(root, { migrations: SAVESPHERE_MIGRATIONS.slice(0, SS5_SAVESPHERE_VERSION) });
  const hub = openHubDb({ dbFile: root.dbFile, preMigrationDir: root.preMigrationDir, migrations: HUB_MIGRATIONS.slice(0, SS5_HUB_VERSION) });
  if (content.status !== 'ready' || hub.status !== 'ready') throw new Error('expected ready');
  const names = (db: Db): string[] => (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as unknown as Array<{ name: string }>).map((r) => r.name);
  try {
    return [...names(content.store.db), ...names(hub.hub.db)];
  } finally {
    content.store.close();
    hub.hub.close();
  }
}
const walkSources = (dir: string, out: string[] = []): string[] => {
  for (const entry of readdirSync(file(dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) { if (entry.name !== 'node_modules' && entry.name !== 'build') walkSources(rel, out); continue; }
    if (/\.(ts|tsx|kt)$/.test(entry.name) && !/\.(spec|test)\.(ts|tsx)$/.test(entry.name) && !rel.includes('/testing/')) out.push(rel);
  }
  return out;
};

// ---- PD-266: the entries ------------------------------------------------------------------------------------------------------------------------------------------

/** Track A: one rebuild added the five built-in kinds; owner types are `item_types` rows on a base kind (PD-243), so no further rebuild is needed. */
function auditItemTypes(): void {
  expect([...ITEM_TYPES]).toEqual(['note', 'file', 'bookmark', 'canvas', 'task', 'journal', 'flashcard', 'person', 'event', 'secure-note', 'credential', 'id-record']);
  expect([...VAULT_ITEM_TYPES]).toEqual(['secure-note', 'credential', 'id-record']);
  const hub = openContentDb();
  try {
    const columns = (hub.db.prepare('PRAGMA table_info(item_types)').all() as unknown as Array<{ name: string }>).map((c) => c.name);
    expect(columns).toEqual(expect.arrayContaining(['id', 'name', 'base_kind', 'builtin']));
  } finally { hub.close(); }
  for (const proof of ['apps/hub/src/savesphere/structure/builtin-types.spec.ts', 'apps/hub/src/savesphere-db/migrations/0028-structure.ts']) expect(exists(proof), proof).toBe(true);
}

/** Track A: promotion is an idempotent queued job and never deletes `source_meta` (PD-244). */
function auditSourceMeta(): void {
  expect(JOB_KINDS).toContain('structure.promote-source-meta');
  const job = withoutComments(read('apps/hub/src/savesphere/structure/promotion-job.ts'));
  expect(job).toMatch(/idempotencyKey: `promote:\$\{typeId\}`/);
  expect(job).not.toMatch(/DROP COLUMN|source_meta\s*=\s*NULL|UPDATE items SET source_meta/i);
  expect(exists('apps/hub/src/savesphere/structure/promotion-job.spec.ts') || exists('apps/hub/src/savesphere/structure/item-properties-service.spec.ts')).toBe(true);
}

/** Track C: the vector table is derived, lives in `vectors.db` and never in `savesphere.db` (PD-255); Track C's audit proves it, this entry pins the file name and the migration list. */
function auditVectorTable(): void {
  expect(VECTORS_DB_FILE).toBe('vectors.db');
  const migrations = file('apps/hub/src/savesphere-db/migrations');
  for (const name of readdirSync(migrations).filter((n) => /\.ts$/.test(n) && !/\.spec\./.test(n))) {
    expect(withoutComments(readFileSync(path.join(migrations, name), 'utf8')), name).not.toMatch(/vec0|CREATE VIRTUAL TABLE[^;]*vec/i);
  }
  expect(exists('apps/hub/src/savesphere/ai/gate/as-built-audit-track-c.spec.ts')).toBe(true);
}

/** Track C: the cloud recognition slot is filled by the broker adapter alone (PD-252, PD-253). */
function auditCloudSlot(): void {
  expect(withoutComments(read('apps/hub/src/cli/run.ts'))).toMatch(/framework\.cloud\.register\(createBrokerCloudProvider\(\{ ai: saveSphereAi \}\)\)/);
  expect(TASK_SLOTS['cloud-recognition']).toEqual(['vision', 'handwriting']);
  expect(AI_KIND_TASK['ai.recognize-cloud']).toBe('cloud-recognition');
}

/** Track D: the Resurfaced and Reminders Home panels are real (PD-259, PD-260), and no placeholder text is left in the Home panel code. */
function auditHomePanels(): void {
  const panels = 'apps/web/src/app/shell/savesphere/home-panels';
  const resurfaced = read(`${panels}/savesphere-resurfaced.panel-manifest.ts`);
  expect(resurfaced).toMatch(/id: 'savesphere-resurfaced'/);
  expect(resurfaced).toMatch(/import\('\.\.\/resurface\/savesphere-resurfaced-panel'\)/); // the real panel, lazy
  expect(read(`${panels}/savesphere-reminders.panel-manifest.ts`)).toMatch(/SaveSphereHomeRemindersPanel/);
  expect(exists('apps/web/src/app/shell/savesphere/resurface/savesphere-resurfaced-panel.ts')).toBe(true);
  // No manifest, panel or section of the Home area calls itself a placeholder any more (the Milestone 1023 doc comment said "stays a placeholder until Track D").
  for (const f of walkSources(panels)) expect(read(f), `${f} still describes a placeholder`).not.toMatch(/placeholder/i);
  for (const f of ['apps/web/src/app/shell/savesphere/resurface/savesphere-resurfaced-panel.ts', 'apps/web/src/app/shell/savesphere/resurface/savesphere-resurface-list.ts']) expect(read(f), f).not.toMatch(/placeholder/i);
  // The panels are the PD-160 Home panels the plan names, and a spec renders each (the Track D gate cites the resurfacing suites).
  expect(exists('apps/web/src/app/shell/savesphere/resurface/savesphere-resurfaced.spec.ts')).toBe(true);
  expect(exists('tests/savesphere-track-b-convergence.spec.ts')).toBe(true);
}

/** Track D: the Android background and permission rows (PD-260, spike 1004): two permissions, a BOOT_COMPLETED-only receiver, USE_EXACT_ALARM never, sync foreground-only, recorded as a security decision. */
function auditAndroidPermissions(): void {
  const manifest = read('apps/mobile/modules/dude-devtools-alarms/android/src/main/AndroidManifest.xml');
  expect([...manifest.matchAll(/<uses-permission android:name="([^"]+)"/g)].map((m) => m[1]).sort()).toEqual(['android.permission.POST_NOTIFICATIONS', 'android.permission.SCHEDULE_EXACT_ALARM']);
  const live = manifest.replace(/<!--[\s\S]*?-->/g, '');
  expect(live).toContain('android.intent.action.BOOT_COMPLETED');
  expect(live).not.toMatch(/LOCKED_BOOT_COMPLETED|USE_EXACT_ALARM|FOREGROUND_SERVICE|WAKE_LOCK|INTERNET|directBootAware/);
  expect(manifest, 'the manifest records the security decision').toMatch(/RECORDED SECURITY DECISION \(32-SS5, Milestones 1004 and 1040/);
  // The privacy test owns the allowlist and the exact component set; USE_EXACT_ALARM is never allowed anywhere.
  const privacy = read('tests/mobile-native-privacy.test.mjs');
  expect(privacy).toMatch(/!allowedPermissions\.includes\('android\.permission\.USE_EXACT_ALARM'\)/);
  expect(privacy).toMatch(/the alarms module declares exactly the two reminder permissions/);
  // Sync stays foreground-only: no foreground service, WorkManager sync worker or periodic sync is declared by the reminder module or the Hub client.
  for (const f of walkSources('apps/mobile/modules/dude-devtools-alarms/android/src/main')) {
    expect(withoutComments(read(f)), f).not.toMatch(/WorkManager|JobScheduler|startForeground|setAlarmClock|USE_EXACT_ALARM|java\.net\.|okhttp/);
  }
  // The recorded decision is in the plan and the privacy decision log of the 1040 entry.
  expect(section(PLAN, '### Milestone 1040')).toMatch(/BOOT_COMPLETED/);
}

/** Track D: the bundle budget row. PD-262 is held by `tests/savesphere-bundle-exit.spec.ts` and measured by the budget script; this entry pins that the resolution is wired and still the dated values. */
function auditBundleBudget(): void {
  const angular = JSON.parse(read('angular.json')) as { projects: { dude: { architect: { build: { configurations: { production: { budgets: Array<Record<string, string>> } } } } } } };
  const initial = angular.projects.dude.architect.build.configurations.production.budgets.find((b) => b['type'] === 'initial');
  expect(initial).toEqual({ type: 'initial', maximumWarning: '1.5MB', maximumError: '1.6MB' });
  const baseline = JSON.parse(read('scripts/savesphere-bundle-baseline.json')) as { baselineInitialBytes: number; growthCeilingBytes: number; ceilingBytes: number; lastMeasured: { initialBytes: number } };
  expect(baseline.baselineInitialBytes).toBe(1_427_570); // "1.43 MB (1,427.57 kB) measured at Milestone 1000"
  expect(baseline.growthCeilingBytes).toBe(40_000); // "a 40 kB growth ceiling asserted"
  expect(baseline.ceilingBytes).toBe(baseline.baselineInitialBytes + baseline.growthCeilingBytes);
  expect(baseline.lastMeasured.initialBytes).toBeLessThanOrEqual(baseline.ceilingBytes);
  const script = read('scripts/check-savesphere-bundle-budgets.mjs');
  expect(script).toMatch(/BASELINE\.ceilingBytes/);
  expect(read('package.json')).toContain('node scripts/check-savesphere-bundle-budgets.mjs');
  for (const proof of ['tests/savesphere-bundle-exit.spec.ts', 'tests/savesphere-bundle-budgets.spec.ts']) expect(exists(proof), proof).toBe(true);
}

/** Track D: PD-261, the four carried SS4 items and the inbox on both clients. */
function auditCarriedItems(): void {
  // FLAG_SECURE on the vault screens, built natively and failing closed (Milestone 1042).
  expect(read('apps/mobile/modules/dude-devtools-secure-screen/android/src/main/java/expo/modules/dudedevtoolssecurescreen/ActivityWindow.kt')).toContain('FLAG_SECURE');
  expect(exists('apps/mobile/src/savesphere/vault/secure-screen.hostile.spec.ts')).toBe(true);
  // The desktop vault IPC: one table of channels over the main-process session, no passthrough (Milestone 1043).
  const ipc = read('apps/desktop/savesphere-vault-ipc.ts');
  expect(ipc).toMatch(/VAULT_REQUESTS/);
  expect(ipc).toMatch(/VAULT_CHANNEL_PREFIX = 'dude:savesphereVault:'/);
  expect(exists('apps/desktop/savesphere-vault-ipc.hostile.spec.ts')).toBe(true);
  expect(HUB_AUDIT_EVENTS).toEqual(expect.arrayContaining(['savesphere.vault-desktop-unlock', 'savesphere.vault-desktop-lock']));
  // The desktop purge: the Destructive-Action Contract (Milestone 1044), its boundary specs registered in the high-consequence gate, the audit event closed.
  expect(HUB_AUDIT_EVENTS).toContain('savesphere.purge-desktop');
  const gate = read('scripts/check-high-consequence-gate.mjs');
  for (const spec of ['savesphere-desktop-purge.confirmation-boundary.spec.ts', 'owner-purge.confirmation-boundary.spec.ts']) expect(gate, spec).toContain(spec);
  // The Hub's own boundary spec is picked up by the gate's `confirmation-boundary` pattern run, and exists.
  expect(gate).toMatch(/'--config','vitest\.hub\.config\.mts','confirmation-boundary'/);
  expect(exists('apps/hub/src/server/savesphere-purge-desktop.confirmation-boundary.spec.ts')).toBe(true);
  const purge = read('apps/web/src/app/core/savesphere/desktop-purge.ts');
  expect(purge).toMatch(/DESKTOP_PURGE_CONSEQUENCE_CLASS/);
  // The inbox on both clients (Milestone 1022) and the suggestions slots (Milestone 1042).
  expect(exists('apps/web/src/app/core/savesphere/desktop-inbox.ts')).toBe(true);
  expect(exists('apps/mobile/src/savesphere/inbox-ui/inbox-model.ts')).toBe(true);
  expect(exists('tests/savesphere-inbox-parity.spec.ts')).toBe(true);
}

/** Track C: transcription moved into 32-SS5 (PD-256). */
function auditTranscription(): void {
  expect(AI_KIND_TASK['ai.transcribe']).toBe('transcription');
  expect(JOB_KINDS).toContain('ai.transcribe');
  expect(exists('apps/hub/src/savesphere/ai/transcription/transcription-service.ts')).toBe(true);
  expect(AI_TASKS).toContain('transcription');
}

/** The data scope rows and codecs: Track C's audit proves its entities; this entry runs the inventory gate again over the WHOLE phase and pins the Track B and D entities. */
function auditDataScope(): void {
  const entities = JSON.parse(read('docs/architecture/data-scope-entities.json')) as Array<{ id: string; source: string; scope?: string; storage: string }>;
  const byId = new Map(entities.map((e) => [e.id, e]));
  for (const id of ['savesphere-reminders', 'savesphere-item-resurface', 'savesphere-copilot-threads', 'savesphere-summaries', 'savesphere-ai-usage', 'savesphere-ai-proposals', 'savesphere-ai-prior']) {
    const entity = byId.get(id);
    expect(entity, id).toBeDefined();
    expect(exists(entity!.source), `${id} -> ${entity!.source}`).toBe(true);
  }
  // Derived Hub-only artifacts (threads, summaries, the AI tables) are never synchronized, exported or replicated; reminders and the resurfacing state are owner data on the structure codec.
  for (const id of ['savesphere-copilot-threads', 'savesphere-summaries', 'savesphere-ai-usage', 'savesphere-ai-proposals', 'savesphere-ai-prior']) expect(byId.get(id)!.scope, id).toBe('local-only');
  for (const id of ['savesphere-reminders', 'savesphere-item-resurface']) expect(byId.get(id)!.scope, id).toBe('environment');
  const out = execFileSync(process.execPath, ['scripts/data-scope-inventory.mjs', '--check'], { cwd: ROOT, encoding: 'utf8' });
  expect(out).toMatch(/0 unreviewed/);
  // Every Track D settings key exists with the environment scope and no secret.
  const keys = SETTING_DEFINITIONS.filter((d) => /^savesphere\.(resurface|notify)/.test(d.namespace));
  expect(keys.length).toBeGreaterThanOrEqual(12);
  for (const d of keys) {
    expect(d.scope, d.key).toBe('environment');
    expect(d.sensitivity, d.key).toBe('non-sensitive');
  }
}

interface Claim { readonly id: string; readonly row: string; readonly track: 'A' | 'B' | 'C' | 'D'; readonly check: () => void }
const PD266_ENTRIES: readonly Claim[] = [
  { id: 'items-type-enum', row: '`items.type` is a closed enum', track: 'A', check: auditItemTypes },
  { id: 'source-meta', row: '`source_meta` holds front-matter keys', track: 'A', check: auditSourceMeta },
  { id: 'vector-table', row: 'The `vec0` table does not exist', track: 'C', check: auditVectorTable },
  { id: 'cloud-slot', row: 'The cloud recognition slot is empty', track: 'C', check: auditCloudSlot },
  { id: 'home-placeholders', row: 'Resurfaced and Reminders Home panels', track: 'D', check: auditHomePanels },
  { id: 'transcription-moved', row: 'Transcription was moved from 32-SS3', track: 'C', check: auditTranscription },
  { id: 'android-permissions', row: 'Android background and permissions rows', track: 'D', check: auditAndroidPermissions },
  { id: 'bundle-budget', row: 'Initial bundle 1.43 MB', track: 'D', check: auditBundleBudget },
  { id: 'ss4-open-items', row: 'The SS4 open items', track: 'D', check: auditCarriedItems },
  { id: 'data-scope', row: 'The initial `data-scope-entities.json`', track: 'D', check: auditDataScope },
];

describe('the PD-266 table is read and every row is claimed by exactly one entry', () => {
  it('finds the ten rows of the table (a parser that read nothing would pass everything)', () => {
    expect(PD266).toHaveLength(10);
    for (const row of PD266) expect(row).toHaveLength(2);
  });

  it('claims every row once; an entry whose row is gone fails', () => {
    for (const row of PD266) expect(PD266_ENTRIES.filter((c) => row[0]!.includes(c.row)), row[0]).toHaveLength(1);
    for (const claim of PD266_ENTRIES) expect(PD266.filter((r) => r[0]!.includes(claim.row)), `entry ${claim.id}`).toHaveLength(1);
    expect(new Set(PD266_ENTRIES.map((c) => c.id)).size).toBe(PD266_ENTRIES.length);
  });

  it('every row states a resolution that names a decision of this phase (PD-242 to PD-267)', () => {
    for (const row of PD266) expect(row[1], row[0]).toMatch(/PD-2(4[2-9]|5\d|6[0-7])/);
  });
});

describe('every PD-266 resolution holds in code and configuration', () => {
  for (const entry of PD266_ENTRIES) it(`row "${entry.row}" (${entry.id}, Track ${entry.track})`, entry.check, 60_000);
});

// ---- PD-267: inherited gaps -----------------------------------------------------------------------------------------------------------------------------------

/** What each "closes" claim of PD-267 rests on: the PD-266 entry that proves it. */
const CLOSES: ReadonlyArray<{ claim: string; entry: string }> = [
  { claim: 'the four carried SS4 items (PD-261)', entry: 'ss4-open-items' },
  { claim: 'the placeholder Home panels', entry: 'home-placeholders' },
  { claim: 'the empty cloud-slot', entry: 'cloud-slot' },
  { claim: 'the vector table', entry: 'vector-table' },
  { claim: 'transcription', entry: 'transcription-moved' },
  { claim: 'the `source_meta` promotion', entry: 'source-meta' },
];

/** The gaps SS5 left open: the bullet it claims, the assertion of its state in code today (still open, or closed by the 32-SS6 decision it cites), and the phrase SS5's final open-items list carries. */
const STAYS_OPEN: ReadonlyArray<{ id: string; bullet: string; recorded: RegExp; check: () => void }> = [
  {
    id: 'convert-to-text-palette', bullet: 'the Android "Convert to text" palette entry', recorded: /Convert to text/,
    // Closed by 32-SS6 (PD-290, Milestone 1110): both Android palettes offer it.
    check: () => {
      expect(section(SS6_PLAN, '### PD-290')).toMatch(/"Convert to text"/);
      for (const f of ['apps/mobile/src/savesphere/editor-host/canvas-toolbar.ts', 'apps/mobile/src/ui/savesphere-ink-palette.tsx']) expect(read(f), f).toMatch(/Convert to text/);
    },
  },
  {
    id: 'client-to-hub-audit-events', bullet: 'the `handwriting-model-consent` and `image-links-upgraded` audit events', recorded: /handwriting-model-consent/,
    // Still open. 32-SS6 (PD-291, Milestone 1090) added the client-to-Hub audit path, but the only consent it records is the exact-alarm one: neither event exists.
    check: () => {
      const events: readonly string[] = HUB_AUDIT_EVENTS;
      for (const name of ['handwriting-model-consent', 'image-links-upgraded']) expect(events.filter((e) => e.includes(name)), name).toEqual([]);
      expect([...SAVESPHERE_NOTIFY_CONSENTS]).toEqual(['exact-alarms']);
    },
  },
  {
    id: 'replica-attach-idempotency', bullet: 'a Hub-side idempotency key for replica attachment attach', recorded: /idempotency key for replica attachment/,
    // Closed by 32-SS6 (Milestone 1089) without a key: attaching the same bytes, name, role and author again answers the live attachment already there.
    check: () => {
      expect(section(SS6_PLAN, '### Milestone 1089')).toMatch(/answer the live attachment already there/);
      const service = withoutComments(read('apps/hub/src/savesphere/attachments-service.ts'));
      expect(service).toMatch(/a\.item_id = \? AND a\.role = \? AND a\.name = \? AND a\.trashed_at IS NULL/);
      expect(service).toMatch(/return toRecord\(rowOf\(same\.id\)!\)/);
      expect(read('apps/hub/src/savesphere/attachments-service.spec.ts')).toMatch(/answers the attachment already there when the same file is attached again/);
    },
  },
  {
    id: 'waived-passes', bullet: 'any physical pass the owner waives', recorded: /PD-140/,
    check: () => { expect(section(PLAN, '### PD-265')).toMatch(/runs or waives under a dated PD-140 entry/); },
  },
  {
    id: 'out-of-scope', bullet: 'AI languages other than English, a hosted or push notification service', recorded: /AI languages other than English/,
    check: () => {
      // No hosted or push notification service: no FCM or APNs dependency in the app, no push endpoint in the Hub, notifications are local toasts, local alarms and the owner's own mail account.
      const mobile = JSON.parse(read('apps/mobile/package.json')) as { dependencies?: Record<string, string> };
      expect(Object.keys(mobile.dependencies ?? {}).filter((d) => /firebase|fcm|onesignal|apns|expo-notifications/i.test(d))).toEqual([]);
      for (const kind of JOB_KINDS) expect(kind, 'no push job kind').not.toMatch(/push|fcm|apns/i);
      // The Android global graph is the one part of this bullet 32-SS6 closed (PD-290, Milestone 1111): the phone computes it from its replica with the portable graph core.
      expect(section(SS6_PLAN, '### PD-290')).toMatch(/global graph is computed on the phone from the replica/);
      expect(withoutComments(read('apps/mobile/src/screens/savesphere-graph-screen.tsx'))).toMatch(/readGlobalGraph\(/);
      expect(withoutComments(read('apps/mobile/src/savesphere/replica.ts'))).toMatch(/graphSource: \(\) => readGraphSource\(db\)/);
      // No guest principal, share or public link in 32-SS5 (32-SS6 adds them from Milestone 1054). This reads the schema AS SS5 SHIPPED IT: both databases migrated only as far as SS5's last migration
      // (savesphere.db 38, dude-devtools.db 14). A later phase cannot change what those prefixes create, because a shipped migration is never edited.
      for (const table of ss5Tables()) expect(table).not.toMatch(/guest|share|public_link/i);
    },
  },
];

describe('the PD-267 inherited gaps are each claimed by exactly one entry', () => {
  it('reads the closes claim and the stay-open bullets (a parser that read nothing would pass everything)', () => {
    expect(PD267_CLOSES.length).toBeGreaterThan(40);
    expect(PD267_OPEN).toHaveLength(5);
  });

  it('every closes claim names one PD-266 entry that exists, and every part of the sentence is claimed', () => {
    for (const c of CLOSES) {
      expect(PD267_CLOSES, c.claim).toContain(c.claim);
      expect(PD266_ENTRIES.filter((e) => e.id === c.entry), c.entry).toHaveLength(1);
    }
    expect(new Set(CLOSES.map((c) => c.claim)).size).toBe(CLOSES.length);
    // The sentence has exactly the six claims (a seventh added to the plan without an entry fails: counting the separators of "a, b, c, d, e, and f").
    expect(PD267_CLOSES.replace(/\.$/, '').split(/,\s+(?:and\s+)?/).filter((p) => p.trim().length > 0 && !/^\(PD-\d+\)/.test(p))).toHaveLength(CLOSES.length);
  });

  it('every stay-open bullet is claimed once, every entry has its bullet, and each gap is in the state the code and the later decisions say', () => {
    for (const bullet of PD267_OPEN) expect(STAYS_OPEN.filter((g) => bullet.includes(g.bullet)), bullet).toHaveLength(1);
    for (const gap of STAYS_OPEN) expect(PD267_OPEN.filter((b) => b.includes(gap.bullet)), gap.id).toHaveLength(1);
    for (const gap of STAYS_OPEN) gap.check();
  });

  it('each stay-open gap is recorded in the final "Open items after Track D" list', () => {
    expect(OPEN_ITEMS_AT, 'the plan has the open-items list').toBeGreaterThan(0);
    for (const gap of STAYS_OPEN) expect(OPEN_ITEMS, gap.id).toMatch(gap.recorded);
  });
});

// ---- the OWED ids ---------------------------------------------------------------------------------------------------------------------------------------------

/**
 * Every `OWED-*` id the plan mentions (OWED-LIVE-PASS is a CLASS label on the spike items, not an id). `milestone` is the milestone that raised it (informational); `kind` says what the owner does: `pass` (a live run or a
 * device pass), `check` (a build-time or record check that is not a run on the owner's hardware) or `record` (a licence statement). The Milestone 1047 acceptance document carries each as a guided script.
 */
const OWED_IDS: ReadonlyArray<{ id: string; milestone: number; kind: 'pass' | 'check' | 'record' }> = [
  { id: 'OWED-ANDROID-ALARMS-DEVICE', milestone: 1040, kind: 'pass' },
  { id: 'OWED-ANDROID-FORMULA-DEVICE', milestone: 1021, kind: 'pass' },
  { id: 'OWED-HUB-SERVICE-ACCOUNT-SIDECARS', milestone: 1028, kind: 'pass' },
  { id: 'OWED-ORT-TELEMETRY', milestone: 1028, kind: 'pass' },
  { id: 'OWED-REF-HOST-RETIME', milestone: 1046, kind: 'pass' },
  { id: 'OWED-RECORDINGS-REAL', milestone: 1003, kind: 'pass' },
  { id: 'OWED-DOCKER-GLIBC-RECHECK', milestone: 1030, kind: 'check' },
  { id: 'OWED-MODEL-LICENCE', milestone: 1028, kind: 'record' },
  { id: 'OWED-ANKI-REAL-DECKS', milestone: 1019, kind: 'pass' },
  { id: 'OWED-ANKI-DESKTOP-OPEN', milestone: 1019, kind: 'pass' },
  { id: 'OWED-GRAPH-DEVICE-FPS', milestone: 1020, kind: 'pass' },
  { id: 'OWED-ANDROID-FLAG-SECURE-DEVICE', milestone: 1042, kind: 'pass' },
  { id: 'OWED-ANDROID-COPILOT-NATIVE', milestone: 1042, kind: 'pass' },
  { id: 'OWED-DESKTOP-VAULT-LIVE', milestone: 1043, kind: 'pass' },
  { id: 'OWED-DESKTOP-PURGE-LIVE', milestone: 1044, kind: 'pass' },
];
const ID_PATTERN = /OWED-[A-Z0-9]+(?:-[A-Z0-9]+)*/g;
const idsIn = (text: string): string[] => [...new Set(text.match(ID_PATTERN) ?? [])];
const CLASS_LABELS = new Set(['OWED-LIVE-PASS']);

describe('every OWED id of the plan is declared in the final open-items list', () => {
  it('the table lists every id the plan mentions, once, and nothing the plan does not mention', () => {
    const inPlan = idsIn(PLAN).filter((id) => !CLASS_LABELS.has(id)).sort();
    expect(OWED_IDS.map((o) => o.id).sort()).toEqual(inPlan);
    expect(new Set(OWED_IDS.map((o) => o.id)).size).toBe(OWED_IDS.length);
  });

  it('every id is declared in the "Open items after Track D" list (not only in a milestone entry)', () => {
    expect(OPEN_ITEMS_AT).toBeGreaterThan(0);
    for (const o of OWED_IDS) expect(OPEN_ITEMS, `${o.id} in the final open-items list`).toContain(o.id);
    // The list names no id the table does not know (an id added to the list only is a new owed item that needs a row).
    expect(idsIn(OPEN_ITEMS).filter((id) => !CLASS_LABELS.has(id)).sort()).toEqual(OWED_IDS.map((o) => o.id).sort());
  });

  it('the findings of the exit suites that are not owner passes are in the list too (the related-items kNN cost and the summaries vault-id exception)', () => {
    expect(OPEN_ITEMS).toMatch(/Related items.*(kNN|brute-force)/s);
    expect(OPEN_ITEMS).toMatch(/summaries.*(409|vault)/is);
  });
});

// ---- the acceptance document (Milestone 1047) -----------------------------------------------------------------------------------------------------------------------

const ACCEPTANCE = 'docs/delivery/PHASE32SS5_ACCEPTANCE.md';
describe.skipIf(!existsSync(file(ACCEPTANCE)))('acceptance document (activated by Milestone 1047)', () => {
  const text = existsSync(file(ACCEPTANCE)) ? read(ACCEPTANCE) : '';
  const earlier = new Set(['PHASE32SS1_ACCEPTANCE.md', 'PHASE32SS2_ACCEPTANCE.md', 'PHASE32SS3_ACCEPTANCE.md', 'PHASE32SS4_ACCEPTANCE.md'].flatMap((n) => idsIn(read(`docs/delivery/${n}`))));
  const headings = text.split('\n').filter((l) => /^#{2,4} /.test(l));

  it('carries every OWED id of the plan open-items list as a guided script with the same id (in a heading)', () => {
    for (const o of OWED_IDS) expect(headings.filter((h) => h.includes(o.id)).length, `${o.id} has a guided-script heading`).toBeGreaterThanOrEqual(1);
  });

  it('carries no SS5 id the plan does not list (an id found only here fails); ids of 32-SS1 to 32-SS4 are allowed', () => {
    const known = new Set([...OWED_IDS.map((o) => o.id), ...CLASS_LABELS, ...earlier]);
    for (const id of idsIn(text)) expect(known.has(id), `${id} appears only in the acceptance document`).toBe(true);
  });

  it('declares the release-gate checklist and a guided owner script section', () => {
    expect(headings.some((h) => /release[- ]gate checklist/i.test(h)), 'a "Release gate checklist" heading').toBe(true);
    expect(headings.some((h) => /guided owner script/i.test(h)), 'a "Guided owner script" heading').toBe(true);
    // It follows "SaveSphere First Release Definition of Done" and lists the owner's choice for each owed pass: run, or waive under a dated PD-140 entry.
    expect(text).toMatch(/Definition of Done/i);
    expect(text).toMatch(/PD-140/);
  });

  it('lists the owed passes of 32-SS1 to 32-SS4 in the checklist (every earlier id of the SS3 and SS4 acceptance documents is mentioned)', () => {
    for (const id of idsIn(read('docs/delivery/PHASE32SS4_ACCEPTANCE.md'))) expect(text, `${id} (32-SS4) in the release checklist`).toContain(id);
  });
});
