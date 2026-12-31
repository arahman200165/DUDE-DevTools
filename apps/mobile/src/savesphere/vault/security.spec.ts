import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HubClient } from '@dude-devtools/api-client';
import { migrateMobileDatabase } from '../../storage/migrations';
import type { SqlConnection, SqlDatabase, SqlValue } from '../../storage/sql';
import type { BlobFileStore } from '../file-store';
import { createSaveSphereRuntime } from '../runtime';
import { CLIPBOARD_CLEAR_MS } from './model';
import { createVaultHubPort } from './hub-port';
import { PASSWORD, PLAINTEXT_MARKER, TOKEN, fakeClipboard, fakeClock, fakeHub, flush } from './vault-test-kit';

/** Everything the replica DB is asked to run is recorded, so a vault value or token in any statement or parameter would show. */
class RecordingSql implements SqlDatabase {
  readonly db = new DatabaseSync(':memory:');
  readonly statements: string[] = [];
  private queue = Promise.resolve();
  private note(sql: string, values: readonly SqlValue[]): void { this.statements.push(`${sql} ${JSON.stringify(values)}`); }
  async exec(sql: string): Promise<void> { this.note(sql, []); this.db.exec(sql); }
  async run(sql: string, ...values: SqlValue[]): Promise<void> { this.note(sql, values); this.db.prepare(sql).run(...values); }
  async all<T>(sql: string, ...values: SqlValue[]): Promise<T[]> { this.note(sql, values); return this.db.prepare(sql).all(...values) as T[]; }
  async first<T>(sql: string, ...values: SqlValue[]): Promise<T | null> { this.note(sql, values); return (this.db.prepare(sql).get(...values) as T | undefined) ?? null; }
  async exclusive<T>(work: (tx: SqlConnection) => Promise<T>): Promise<T> {
    const previous = this.queue; let release!: () => void; this.queue = new Promise((resolve) => { release = resolve; }); await previous;
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = await work(this); this.db.exec('COMMIT'); return result; } catch (error) { this.db.exec('ROLLBACK'); throw error; } finally { release(); }
  }
  async close(): Promise<void> { this.db.close(); }
  dump(): string {
    const tables = (this.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]).map((row) => row.name);
    return tables.map((name) => JSON.stringify(this.db.prepare(`SELECT * FROM "${name}"`).all(), (_k, v) => (v instanceof Uint8Array ? Buffer.from(v).toString('latin1') : v))).join('\n');
  }
}

const opened: RecordingSql[] = [];
afterEach(() => { for (const db of opened.splice(0)) { try { void db.close(); } catch { /* closed */ } } vi.restoreAllMocks(); });

/** A `HubClient` whose vault methods are the fake Hub's, so the whole path (runtime, port, controller) runs. */
function rig() {
  const clock = fakeClock();
  const hub = fakeHub({ now: clock.now });
  hub.state.seed({ id: 'cred-1', type: 'credential', title: 'Mail', fields: { username: 'ada', password: PLAINTEXT_MARKER, url: '', notes: '' } });
  const bearers: { method: string; bearer: string }[] = [];
  const track = <A extends unknown[], R>(method: string, fn: (token: string, ...rest: A) => Promise<R>) => (bearer: string, ...rest: A): Promise<R> => { bearers.push({ method, bearer }); return fn(bearer, ...rest); };
  const p = hub.port;
  const api = {
    hello: async () => p.probe(),
    saveSphereVaultMintToken: async (bearer: string, password: string) => { bearers.push({ method: 'mint', bearer }); return p.mintToken(password); },
    saveSphereVaultStatus: track('status', p.status), saveSphereVaultUnlock: track('unlock', p.unlock), saveSphereVaultLock: track('lock', p.lock),
    saveSphereVaultListItems: track('list', p.listItems), saveSphereVaultGetItem: track('get', p.getItem), saveSphereVaultCreateItem: track('create', p.createItem),
    saveSphereVaultUpdateItem: track('update', p.updateItem), saveSphereVaultTrashItem: track('trash', p.trashItem), saveSphereVaultRestoreItem: track('restore', p.restoreItem),
    saveSphereVaultListRevisions: track('revisions', p.listRevisions), saveSphereVaultGetRevision: track('revision', p.getRevision), saveSphereVaultSearch: track('search', p.search),
    saveSphereVaultCopyField: track('copy', p.copyField),
  } as unknown as HubClient;
  const withTokenCalls: { options: unknown }[] = [];
  const session = {
    withToken: async <T,>(fn: (client: HubClient, token: string) => Promise<T>, options?: unknown) => { withTokenCalls.push({ options }); return fn(api, 'ddt_DEVICE_TOKEN'); },
    client: () => api,
  };
  return { clock, hub, bearers, session, withTokenCalls };
}

describe('the vault never reaches storage, the replica, files or logs', () => {
  it('a whole session through the runtime (unlock, open, reveal, copy, edit, trash, lock) leaves no vault value, token or password in any SQL statement, table, file call or log line', async () => {
    const { clock, hub, session } = rig();
    const sql = new RecordingSql(); opened.push(sql);
    await migrateMobileDatabase(sql);
    const fileCalls: string[] = [];
    const files = new Proxy({} as BlobFileStore, { get: (_t, name) => async (...args: unknown[]) => { fileCalls.push(`${String(name)} ${JSON.stringify(args)}`); return name === 'partialSize' ? 0 : null; } });
    const logs: string[] = [];
    for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { logs.push(args.map(String).join(' ')); });
    const clipboard = fakeClipboard();
    const runtime = createSaveSphereRuntime({ db: sql, files, now: () => new Date(clock.now()), vaultClipboard: clipboard, vaultTimers: clock.timers });
    const before = sql.statements.length;
    await runtime.attach({ session, binding: { environmentId: 'env-a', deviceId: 'dev-a', hubInstanceId: 'hub-a' } });
    const { vault } = runtime;
    vault.setAvailability({ enrolled: true });
    expect(vault.view().state).toBe('locked');
    const statementsBeforeVault = sql.statements.length;

    vault.openPrompt();
    expect(await vault.unlock(PASSWORD)).toMatchObject({ ok: true });
    await vault.loadItems();
    await vault.openItem('cred-1');
    vault.reveal('password');
    await vault.copy('password');
    await vault.saveDraft({ ...vault.startEdit()!, title: 'Mail 2', fields: { username: 'ada', password: `${PLAINTEXT_MARKER}-new`, url: '', notes: '' } });
    await vault.search('mail');
    await vault.trash('cred-1');
    const viewJson = JSON.stringify(vault.view());
    expect(viewJson).not.toContain(TOKEN);
    expect(viewJson).not.toContain(PASSWORD);
    await vault.lock();
    clock.advance(CLIPBOARD_CLEAR_MS);
    await flush();

    const secrets = [PLAINTEXT_MARKER, TOKEN, PASSWORD, 'dvt_'];
    const everything = [sql.statements.slice(before).join('\n'), sql.dump(), fileCalls.join('\n'), logs.join('\n'), JSON.stringify(vault.view())].join('\n');
    for (const secret of secrets) expect(everything).not.toContain(secret);
    // The vault itself ran no SQL at all (attach and the category switch are the runtime's own, before the first vault call).
    expect(sql.statements.length).toBe(statementsBeforeVault);
    expect(fileCalls).toEqual([]);
    expect(logs).toEqual([]);
    expect(hub.state.calls.length).toBeGreaterThan(5);
  });

  it('the token goes only to the vault routes as the bearer, the password only to mint with the device token and authRetryOn403 off, and no other call touches the device token', async () => {
    const { clock, hub, bearers, session, withTokenCalls } = rig();
    const sql = new RecordingSql(); opened.push(sql);
    await migrateMobileDatabase(sql);
    const runtime = createSaveSphereRuntime({ db: sql, files: {} as BlobFileStore, now: () => new Date(clock.now()), vaultClipboard: fakeClipboard(), vaultTimers: clock.timers });
    await runtime.attach({ session, binding: { environmentId: 'env-a', deviceId: 'dev-a', hubInstanceId: 'hub-a' } });
    runtime.vault.setAvailability({ enrolled: true });
    runtime.vault.openPrompt();
    await runtime.vault.unlock(PASSWORD);
    await runtime.vault.loadItems();
    await runtime.vault.openItem('cred-1');
    await runtime.vault.copy('username');
    await runtime.vault.lock({ remote: true });
    expect(bearers.filter((entry) => entry.method === 'mint')).toEqual([{ method: 'mint', bearer: 'ddt_DEVICE_TOKEN' }]);
    expect(bearers.filter((entry) => entry.method !== 'mint').every((entry) => entry.bearer === TOKEN)).toBe(true);
    expect(withTokenCalls).toEqual([{ options: { authRetryOn403: false } }]);
    // The password was handed to the mint call and to nothing else.
    expect(hub.state.calls.filter((call) => JSON.stringify(call.args).includes(PASSWORD)).map((call) => call.name)).toEqual(['mintToken']);
  });

  it('the hub port has no route for create-vault, unlock-with-recovery, rotate, destroy or purge (the Hub refuses the token there and Android never offers them)', () => {
    const port = createVaultHubPort(() => null);
    expect(Object.keys(port).sort()).toEqual(['copyField', 'createItem', 'deleteFile', 'downloadFile', 'getItem', 'getRevision', 'listFiles', 'listItems', 'listRevisions', 'lock', 'mintToken', 'previewFileDelete', 'probe', 'restoreItem', 'search', 'status', 'trashItem', 'unlock', 'updateItem', 'uploadFile']);
  });

  it('without a session every call refuses with not-enrolled and nothing is attempted', async () => {
    const port = createVaultHubPort(() => null);
    await expect(port.mintToken('x')).rejects.toMatchObject({ code: 'not-enrolled' });
    await expect(port.listItems('t')).rejects.toMatchObject({ code: 'not-enrolled' });
    await expect(createVaultHubPort(() => ({ withToken: async () => { throw new Error('unused'); } }) as never).status('t')).rejects.toMatchObject({ code: 'not-enrolled' });
  });

  it('a change of Hub or an unenroll drops the token through the runtime', async () => {
    const { clock, session } = rig();
    const sql = new RecordingSql(); opened.push(sql);
    await migrateMobileDatabase(sql);
    const runtime = createSaveSphereRuntime({ db: sql, files: { deleteAll: async () => undefined } as unknown as BlobFileStore, now: () => new Date(clock.now()), vaultClipboard: fakeClipboard(), vaultTimers: clock.timers });
    const a = { environmentId: 'env-a', deviceId: 'dev-a', hubInstanceId: 'hub-a' };
    await runtime.attach({ session, binding: a });
    runtime.vault.setAvailability({ enrolled: true });
    runtime.vault.openPrompt();
    await runtime.vault.unlock(PASSWORD);
    await runtime.attach({ session, binding: a });
    expect(runtime.vault.view().state).toBe('unlocked');
    await runtime.attach({ session, binding: { ...a, hubInstanceId: 'hub-b' } });
    // A different Hub also wipes the replica and switches the category off, so the vault is unavailable until SaveSphere is turned on again.
    expect(runtime.vault.view()).toMatchObject({ state: 'unavailable', expiresAt: null, items: [], item: null });
    runtime.vault.setAvailability({ enrolled: true });
    expect(runtime.vault.view().state).toBe('locked');
    runtime.vault.openPrompt();
    await runtime.vault.unlock(PASSWORD);
    await runtime.attach(null);
    expect(runtime.vault.view()).toMatchObject({ state: 'unavailable', reason: 'not-connected', expiresAt: null });
  });
});

describe('the vault is absent from the replica schema', () => {
  it('has no vault table, and items.type still refuses a vault type', async () => {
    const sql = new RecordingSql(); opened.push(sql);
    await migrateMobileDatabase(sql);
    const names = (sql.db.prepare("SELECT name, sql FROM sqlite_master").all() as { name: string; sql: string | null }[]);
    expect(names.filter((row) => /vault|credential|secure/i.test(`${row.name} ${row.sql ?? ''}`))).toEqual([]);
    const insert = (type: string) => sql.db.prepare("INSERT INTO items(item_id, type, title, created_at, updated_at) VALUES (?, ?, 't', '2026-12-06T10:00:00.000Z', '2026-12-06T10:00:00.000Z')").run(`id-${type}`, type);
    expect(() => insert('note')).not.toThrow();
    for (const type of ['credential', 'secure-note', 'id-record', 'vault']) expect(() => insert(type)).toThrow(/CHECK/i);
  });
});

describe('source boundaries', () => {
  const here = __dirname;
  const root = path.resolve(here, '..', '..');
  const sources = (dir: string, match: RegExp): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    return entry.isDirectory() ? sources(file, match) : match.test(entry.name) && !/\.spec\.tsx?$/.test(entry.name) ? [file] : [];
  });
  const code = (file: string): string => readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
  const imports = (file: string): string[] => [...readFileSync(file, 'utf8').matchAll(/(?:from|import\()\s*['"]([^'"]+)['"]/g)].map((match) => match[1]);
  const vaultFiles = sources(here, /\.tsx?$/).filter((file) => !/vault-test-kit/.test(file));
  const uiFiles = [...sources(path.join(root, 'screens'), /^vault-.*\.tsx$/), path.join(root, 'ui', 'savesphere-parts.tsx'), path.join(root, 'ui', 'savesphere-vault-files.tsx')];
  /** The one vault module that touches files (Milestone 1088): it writes only into a new document in a folder the owner picks. */
  const DEVICE_FILES = 'device-files.ts';

  it('vault code imports no storage, SQLite, file, secure-store, replica, outbox, feed, sync or document module', () => {
    const forbidden = /(?:^|\/)(?:storage|replica|replica-settings|outbox|file-store|blobs|sync-engine|feed|docs|query|engine|editor-host)(?:\/|$|\.)|expo-sqlite|expo-file-system|expo-secure-store|async-storage|expo-crypto/;
    const offenders = [...vaultFiles.filter((file) => path.basename(file) !== DEVICE_FILES), ...uiFiles.filter((file) => /vault-/.test(path.basename(file)))].flatMap((file) => imports(file).filter((spec) => forbidden.test(spec)).map((spec) => `${path.relative(root, file)} -> ${spec}`));
    expect(offenders).toEqual([]);
  });

  it('the one file module keeps no copy of its own: no cache or document folder, no copy or move, and the picker is told not to copy', () => {
    const source = readFileSync(path.join(here, DEVICE_FILES), 'utf8');
    expect(source).not.toMatch(/Paths\.|\.copy\(|\.move\(|copyToCacheDirectory: true|SecureStore|AsyncStorage/);
    expect(source).toContain('copyToCacheDirectory: false');
  });

  it('vault code never logs, persists to a web store or calls a native storage API', () => {
    const banned = /console\.|localStorage|sessionStorage|AsyncStorage|SecureStore|writeAsStringAsync|setItemAsync|\.setItem\(|Share\.share|Notifications|Linking\.openURL/;
    const offenders = [...vaultFiles, ...uiFiles.filter((file) => /vault-/.test(path.basename(file)))].filter((file) => banned.test(code(file))).map((file) => path.relative(root, file));
    expect(offenders).toEqual([]);
  });

  it('only the runtime, the hooks, the screens and the shared parts import the vault; the replica, sync and editor code never do', () => {
    const importers = sources(root, /\.tsx?$/).filter((file) => !file.startsWith(here) && imports(file).some((spec) => /(?:^|\/)vault\//.test(spec))).map((file) => path.relative(root, file).replaceAll('\\', '/'));
    expect(importers.filter((file) => !/^(screens\/(vault-|savesphere-)|ui\/savesphere-parts|ui\/savesphere-vault-files|ui\/secure-screen-gate|savesphere\/runtime)/.test(file) && !/^\.\.\//.test(file))).toEqual([]);
  });
});
