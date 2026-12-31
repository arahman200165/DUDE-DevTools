import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { hubPaths } from '../../config/data-dir.js';
import { createScrubbedSnapshotFile, SAVESPHERE_SNAPSHOT_SPEC } from '../../backup/snapshot.js';
import { openSaveSphereDb } from '../../savesphere-db/open.js';
import { createSecretStore } from '../../secrets/secret-store.js';
import { createSaveSphereContext } from '../context.js';
import { createVaultMachineKeyStore } from './machine-key.js';
import { createVaultService } from './vault-service.js';
import { memoryMachineKeys, openVaultFixture, OWNER } from './vault-fixture.js';
import type { VaultFixture } from './vault-fixture.js';
import { VAULT_REVISION_LIMIT, VaultError } from './vault-types.js';
import type { VaultCaller, VaultErrorCode } from './vault-types.js';

const open: VaultFixture[] = [];
const fixture = (options: Parameters<typeof openVaultFixture>[0] = {}): VaultFixture => {
  const f = openVaultFixture(options);
  open.push(f);
  return f;
};
afterEach(() => {
  while (open.length > 0) {
    const f = open.pop()!;
    try { f.close(); } catch { /* closed by the test */ }
    rmSync(f.root, { recursive: true, force: true });
  }
  vi.restoreAllMocks();
});

const MARKER = 'ZEBRA-MARKER-7731-quartz';
const code = (fn: () => unknown): VaultErrorCode | 'no-throw' => {
  try { fn(); } catch (error) { if (error instanceof VaultError) return error.code; throw error; }
  return 'no-throw';
};
const credential = (title = 'Bank', password = 'p4ss-word') => ({ type: 'credential' as const, title, fields: { username: 'me@example.test', password, url: 'https://bank.test', notes: '' } });

describe('vault lifecycle', () => {
  it('starts with no vault; create needs step-up, returns the recovery key once and leaves the vault unlocked and empty', () => {
    const f = fixture();
    expect(f.vault.status()).toMatchObject({ state: 'none', version: null, items: 0 });
    expect(code(() => f.vault.create({ actor: OWNER }))).toBe('step-up-required');
    expect(f.vault.status().state).toBe('none');
    const created = f.vault.create(f.caller());
    expect(created.recoveryKey).toMatch(/^(?:[0-9A-Z]{4}-){9}[0-9A-Z]{4}$/);
    expect(created.status).toMatchObject({ state: 'unlocked', version: 1, items: 0, idleTimeoutMs: 5 * 60_000 });
    expect(f.machineKeys.exists()).toBe(true);
    expect(code(() => f.vault.create(f.caller()))).toBe('exists');
    expect(f.outbox().map((r) => r.event)).toEqual(['savesphere.vault-created']);
  });

  it('create, lock, unlock, CRUD, rotate, recovery after the primary wrap is deleted, destroy', () => {
    const f = fixture();
    const created = f.vault.create(f.caller());
    const oldRecovery = created.recoveryKey;
    const note = f.vault.createItem(OWNER, { type: 'secure-note', title: 'Wifi codes', fields: { body: 'router: tulip-8841' } });
    const cred = f.vault.createItem(OWNER, credential());
    expect(f.vault.listItems().map((i) => i.title).sort()).toEqual(['Bank', 'Wifi codes']);
    expect(f.vault.getItem(OWNER, cred.id).fields.password).toBe('p4ss-word');

    // Lock zeroes the key: every operation is refused until the next unlock.
    expect(f.vault.lock(OWNER)).toBe(true);
    expect(f.vault.lock(OWNER)).toBe(false);
    expect(f.vault.status()).toMatchObject({ state: 'locked', items: 2 });
    expect(code(() => f.vault.getItem(OWNER, cred.id))).toBe('locked');
    expect(code(() => f.vault.listItems())).toBe('locked');
    expect(code(() => f.vault.search('bank'))).toBe('locked');
    expect(code(() => f.vault.unlock({ actor: OWNER }))).toBe('step-up-required');
    expect(f.vault.unlock(f.caller()).state).toBe('unlocked');
    expect(f.vault.getItem(OWNER, cred.id)).toMatchObject({ title: 'Bank', revision: 1, fields: { password: 'p4ss-word' } });

    // Update: last writer wins, the revision grows, the old state is kept.
    const updated = f.vault.updateItem(OWNER, cred.id, { fields: { password: 'new-p4ss' }, basedOnRevision: 1 });
    expect(updated).toMatchObject({ superseded: false, item: { revision: 2, fields: { password: 'new-p4ss', username: 'me@example.test' } } });
    expect(f.vault.updateItem(OWNER, cred.id, { title: 'Bank (old)', basedOnRevision: 1 })).toMatchObject({ superseded: true, item: { revision: 3, title: 'Bank (old)' } });
    expect(f.vault.listRevisions(cred.id).map((r) => r.revision)).toEqual([2, 1]);
    expect(f.vault.getRevision(OWNER, cred.id, 1).fields.password).toBe('p4ss-word');

    // Trash and restore flip a flag only; a trashed item is not editable and is not in the live list or search.
    f.vault.trashItem(OWNER, note.id);
    expect(f.vault.listItems().map((i) => i.id)).toEqual([cred.id]);
    expect(f.vault.listItems({ trashed: true }).map((i) => i.id)).toEqual([note.id]);
    expect(f.vault.search('tulip')).toEqual([]);
    expect(f.vault.search('tulip', { trashed: true }).map((i) => i.id)).toEqual([note.id]);
    expect(code(() => f.vault.updateItem(OWNER, note.id, { title: 'x' }))).toBe('invalid');
    expect(f.vault.restoreItem(OWNER, note.id).trashedAt).toBeNull();
    expect(f.vault.getItem(OWNER, note.id).fields.body).toBe('router: tulip-8841');
    expect(f.vault.status()).toMatchObject({ items: 2, trashed: 0, revisions: 2 });

    // Rotate: needs step-up, replaces the key and the recovery key, keeps every item readable, history included.
    expect(code(() => f.vault.rotate({ actor: OWNER }))).toBe('step-up-required');
    const before = f.db.prepare('SELECT hex(ciphertext) AS c FROM vault_items WHERE id = ?').get(cred.id) as { c: string };
    const rotated = f.vault.rotate(f.caller());
    expect(rotated).toMatchObject({ items: 2, revisions: 2 });
    expect(rotated.recoveryKey).not.toBe(oldRecovery);
    expect((f.db.prepare('SELECT hex(ciphertext) AS c FROM vault_items WHERE id = ?').get(cred.id) as { c: string }).c).not.toBe(before.c);
    expect(f.vault.getItem(OWNER, cred.id).fields.password).toBe('new-p4ss');
    expect(f.vault.getRevision(OWNER, cred.id, 1).fields.password).toBe('p4ss-word');
    expect(f.vault.status().rotatedAt).not.toBeNull();
    f.vault.lock(OWNER);
    expect(f.vault.unlock(f.caller()).state).toBe('unlocked');
    f.vault.lock(OWNER);

    // The old recovery key no longer opens the vault; the new one does, after the primary wrap is gone.
    f.db.prepare('DELETE FROM vault_primary_wrap').run();
    expect(f.vault.status().state).toBe('recovery-required');
    expect(code(() => f.vault.unlock(f.caller()))).toBe('recovery-required');
    expect(code(() => f.vault.unlockWithRecovery(f.caller(), oldRecovery))).toBe('invalid-recovery-key');
    expect(code(() => f.vault.unlockWithRecovery(f.caller(), 'not a key'))).toBe('invalid-recovery-key');
    expect(f.vault.status().state).toBe('recovery-required');
    expect(f.vault.unlockWithRecovery(f.caller(), rotated.recoveryKey.toLowerCase()).state).toBe('unlocked');
    expect(f.vault.getItem(OWNER, cred.id).fields.password).toBe('new-p4ss');
    // The primary wrap is back: a plain unlock works again.
    f.vault.lock(OWNER);
    expect(f.vault.status().state).toBe('locked');
    expect(f.vault.unlock(f.caller()).state).toBe('unlocked');

    // Destroy: two steps, deletes every row and the machine key.
    const preview = f.vault.previewDestroy(f.caller());
    expect(preview).toMatchObject({ action: 'savesphere.vault-destroy', consequenceClass: ['database-write', 'filesystem-write'], items: 2, trashed: 0, revisions: 2 });
    expect(f.vault.status().state).toBe('unlocked');
    expect(f.vault.applyDestroy(f.caller(), preview.confirmToken)).toEqual({ items: 2, revisions: 2 });
    expect(f.vault.status()).toMatchObject({ state: 'none', items: 0 });
    for (const table of ['vault_header', 'vault_primary_wrap', 'vault_items', 'vault_revisions']) expect((f.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n).toBe(0);
    expect(f.machineKeys.exists()).toBe(false);
    expect(code(() => f.vault.listItems())).toBe('no-vault');
    expect(f.vault.create(f.caller()).status.state).toBe('unlocked');
  });

  it('a primary wrap that cannot be read on this machine (missing key, unreadable key, wrong key) is recovery-required, and the recovery key repairs it', () => {
    for (const break_ of ['clear', 'unreadable', 'replaced'] as const) {
      const f = fixture();
      const { recoveryKey } = f.vault.create(f.caller());
      const item = f.vault.createItem(OWNER, credential());
      f.vault.lock(OWNER);
      if (break_ === 'clear') f.machineKeys.clear();
      else if (break_ === 'unreadable') f.machineKeys.breakIt();
      else f.machineKeys.save(new Uint8Array(32).fill(9));
      expect(code(() => f.vault.unlock(f.caller()))).toBe('recovery-required');
      expect(f.outbox().filter((r) => r.event === 'savesphere.vault-unlock-failed')).toHaveLength(1);
      f.vault.unlockWithRecovery(f.caller(), recoveryKey);
      expect(f.vault.getItem(OWNER, item.id).title).toBe('Bank');
      f.vault.lock(OWNER);
      expect(f.vault.unlock(f.caller()).state).toBe('unlocked');
    }
  });

  it('a failed unlock or recovery attempt audits a reason code only and leaves the vault locked', () => {
    const f = fixture();
    const { recoveryKey } = f.vault.create(f.caller());
    f.vault.lock(OWNER);
    f.machineKeys.clear();
    expect(code(() => f.vault.unlockWithRecovery(f.caller(), recoveryKey.replace(/^./, (c) => (c === 'A' ? 'B' : 'A'))))).toBe('invalid-recovery-key');
    expect(code(() => f.vault.unlockWithRecovery(f.caller(), `${recoveryKey.slice(0, -1)}${recoveryKey.endsWith('0') ? '1' : '0'}`))).toBe('invalid-recovery-key');
    expect(f.vault.isUnlocked()).toBe(false);
    const failed = f.outbox().filter((r) => r.event === 'savesphere.vault-unlock-failed').map((r) => JSON.parse(r.payload_json));
    expect(failed).toHaveLength(2);
    expect(JSON.stringify(failed)).not.toContain(recoveryKey.slice(0, 8));
    for (const row of failed) expect(Object.keys(row)).toEqual(['reason']);
  });

  it('validates items: closed type and field sets, title and size limits', () => {
    const f = fixture();
    f.vault.create(f.caller());
    const bad = (input: Parameters<typeof f.vault.createItem>[1]) => code(() => f.vault.createItem(OWNER, input));
    expect(bad({ type: 'note' as never, title: 'x', fields: {} })).toBe('invalid');
    expect(bad({ type: 'secure-note', title: '  ', fields: { body: '' } })).toBe('invalid');
    expect(bad({ type: 'secure-note', title: 'x'.repeat(201), fields: {} })).toBe('invalid');
    expect(bad({ type: 'secure-note', title: 'x', fields: { password: 'nope' } })).toBe('invalid');
    expect(bad({ type: 'secure-note', title: 'x', fields: { body: 5 as never } })).toBe('invalid');
    expect(bad({ type: 'secure-note', title: 'x', fields: { body: 'y'.repeat(1024 * 1024 + 1) } })).toBe('limit-exceeded');
    const longest = f.vault.createItem(OWNER, { type: 'secure-note', title: 'long', fields: { body: 'y'.repeat(1024 * 1024) } });
    expect(f.vault.getItem(OWNER, longest.id).fields['body']).toHaveLength(1024 * 1024);
    expect(bad({ type: 'credential', title: 'x', fields: { notes: 'n'.repeat(64 * 1024 + 1) } })).toBe('limit-exceeded');
    expect(bad({ type: 'id-record', title: 'x', fields: { notes: 'a'.repeat(60_000), holder: 'b'.repeat(64 * 1024 + 1), number: 'c'.repeat(60_000) } })).toBe('limit-exceeded');
    const ok = f.vault.createItem(OWNER, { type: 'id-record', title: ' Passport ', fields: { number: 'X123' } });
    expect(ok).toMatchObject({ title: 'Passport', fields: { number: 'X123', holder: '', kind: '' } });
    expect(code(() => f.vault.getItem(OWNER, 'missing'))).toBe('not-found');
  });

  it('keeps the ten most recent previous revisions and prunes the rest', () => {
    const f = fixture();
    f.vault.create(f.caller());
    const item = f.vault.createItem(OWNER, { type: 'secure-note', title: 'Log', fields: { body: 'v1' } });
    for (let i = 2; i <= 16; i += 1) f.vault.updateItem(OWNER, item.id, { fields: { body: `v${String(i)}` } });
    const revisions = f.vault.listRevisions(item.id).map((r) => r.revision);
    expect(revisions).toHaveLength(VAULT_REVISION_LIMIT);
    expect(revisions[0]).toBe(15);
    expect(revisions.at(-1)).toBe(6);
    expect(f.vault.getRevision(OWNER, item.id, 6).fields.body).toBe('v6');
    expect(code(() => f.vault.getRevision(OWNER, item.id, 5))).toBe('not-found');
    f.vault.rotate(f.caller());
    expect(f.vault.getRevision(OWNER, item.id, 6).fields.body).toBe('v6');
    expect(f.vault.getItem(OWNER, item.id)).toMatchObject({ revision: 16, fields: { body: 'v16' } });
  });
});

describe('search index and copy', () => {
  it('searches titles and non-secret fields in memory (never a password or an ID number), all terms, case-insensitive', () => {
    const f = fixture();
    f.vault.create(f.caller());
    const a = f.vault.createItem(OWNER, { type: 'credential', title: 'Bank of Tulips', fields: { username: 'Alice', password: 'sw0rdf1sh', url: 'https://tulips.test', notes: 'savings' } });
    f.vault.createItem(OWNER, { type: 'id-record', title: 'Passport', fields: { number: 'ZX998877', holder: 'Alice Smith' } });
    f.vault.createItem(OWNER, { type: 'secure-note', title: 'Garden', fields: { body: 'Plant the TULIP bulbs in autumn' } });
    expect(f.vault.search('tulip').map((i) => i.title).sort()).toEqual(['Bank of Tulips', 'Garden']);
    expect(f.vault.search('bank SAVINGS').map((i) => i.id)).toEqual([a.id]);
    expect(f.vault.search('alice').map((i) => i.title).sort()).toEqual(['Bank of Tulips', 'Passport']);
    expect(f.vault.search('sw0rdf1sh')).toEqual([]);
    expect(f.vault.search('ZX998877')).toEqual([]);
    expect(f.vault.search('   ')).toEqual([]);
    expect(f.vault.search('alice', { limit: 1 })).toHaveLength(1);
    // Summaries never carry fields or the search text.
    expect(JSON.stringify(f.vault.search('bank'))).not.toMatch(/sw0rdf1sh|haystack|fields/);
    // An edit is searchable at once; lock wipes the index (a fresh unlock rebuilds it from the ciphertext).
    f.vault.updateItem(OWNER, a.id, { fields: { notes: 'mortgage' } });
    expect(f.vault.search('mortgage')).toHaveLength(1);
    f.vault.lock(OWNER);
    f.vault.unlock(f.caller());
    expect(f.vault.search('mortgage')).toHaveLength(1);
  });

  it('copySecret returns the named field and audits the item id and the field name, never the value', () => {
    const f = fixture();
    f.vault.create(f.caller());
    const item = f.vault.createItem(OWNER, credential('Mail', `pw-${MARKER}`));
    expect(f.vault.copySecret(OWNER, item.id, 'password')).toEqual({ value: `pw-${MARKER}` });
    expect(f.vault.copySecret(OWNER, item.id, 'notes')).toEqual({ value: '' });
    expect(code(() => f.vault.copySecret(OWNER, item.id, 'cvv'))).toBe('invalid');
    expect(code(() => f.vault.copySecret(OWNER, 'missing', 'password'))).toBe('not-found');
    const copies = f.outbox().filter((r) => r.event === 'savesphere.vault-secret-copied');
    expect(copies).toHaveLength(2);
    expect(JSON.parse(copies[0]!.payload_json)).toEqual({ itemId: item.id, field: 'password' });
    expect(JSON.stringify(f.outbox())).not.toContain(MARKER);
    f.vault.lock(OWNER);
    expect(code(() => f.vault.copySecret(OWNER, item.id, 'password'))).toBe('locked');
  });
});

describe('idle lock', () => {
  it('locks after five minutes of nothing (the next call or the timer tick), and every successful operation refreshes the clock', () => {
    const f = fixture();
    f.vault.create(f.caller());
    const item = f.vault.createItem(OWNER, credential());
    expect(f.vault.status().autoLockAt).toBe(new Date(f.now() + 300_000).toISOString());
    f.advance(4 * 60_000);
    expect(f.vault.getItem(OWNER, item.id).title).toBe('Bank'); // refreshes
    f.advance(4 * 60_000);
    expect(f.vault.isUnlocked()).toBe(true);
    expect(f.vault.listItems()).toHaveLength(1);
    f.advance(4 * 60_000 + 59_000);
    expect(f.vault.search('bank')).toHaveLength(1);
    f.advance(300_000);
    expect(code(() => f.vault.getItem(OWNER, item.id))).toBe('locked');
    expect(f.vault.status().state).toBe('locked');
    const locks = f.outbox().filter((r) => r.event === 'savesphere.vault-locked');
    expect(locks).toHaveLength(1);
    expect(JSON.parse(locks[0]!.payload_json)).toEqual({ reason: 'idle' });
    expect(locks[0]!.actor_kind).toBe('system');
  });

  it('expireIfIdle is what the timer calls: true once, then false; a refused call does not refresh the clock', () => {
    const f = fixture({ idleMs: 1000 });
    f.vault.create(f.caller());
    f.advance(999);
    expect(f.vault.expireIfIdle()).toBe(false);
    expect(code(() => f.vault.getItem(OWNER, 'missing'))).toBe('not-found'); // a refusal after the idle check is not activity
    f.advance(1000);
    expect(f.vault.expireIfIdle()).toBe(true);
    expect(f.vault.expireIfIdle()).toBe(false);
    expect(f.vault.isUnlocked()).toBe(false);
  });

  it('zeroes the data key buffer at lock and wipes the index', () => {
    const f = fixture();
    const original = Uint8Array.prototype.fill;
    const wiped: Uint8Array[] = [];
    vi.spyOn(Uint8Array.prototype, 'fill').mockImplementation(function (this: Uint8Array, ...args: Parameters<Uint8Array['fill']>) {
      const result = original.apply(this, args);
      if (args[0] === 0 && this.length === 32) wiped.push(this);
      return result;
    });
    f.vault.create(f.caller());
    f.vault.createItem(OWNER, credential());
    wiped.length = 0;
    f.vault.lock(OWNER);
    // The session key (32 bytes) is zero-filled by lock, and nothing else of that size is.
    expect(wiped).toHaveLength(1);
    expect(wiped[0]!.every((b) => b === 0)).toBe(true);
    expect(code(() => f.vault.listItems())).toBe('locked');
  });
});

describe('isolation: the vault is never replicated, indexed or served by the document store', () => {
  it('has no trigger on a vault table, no feed row, no tombstone, no item revision and no passage for any vault operation', () => {
    const f = fixture();
    const feedBefore = f.db.prepare('SELECT COUNT(*) AS n FROM change_feed').get() as { n: number };
    f.vault.create(f.caller());
    const item = f.vault.createItem(OWNER, { type: 'secure-note', title: MARKER, fields: { body: MARKER } });
    f.vault.updateItem(OWNER, item.id, { fields: { body: `${MARKER} 2` } });
    f.vault.trashItem(OWNER, item.id);
    f.vault.restoreItem(OWNER, item.id);
    f.vault.rotate(f.caller());
    const count = (table: string): number => (f.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
    expect(count('change_feed')).toBe(feedBefore.n);
    for (const table of ['tombstones', 'item_revisions', 'items', 'doc_blocks', 'doc_state', 'doc_updates', 'doc_snapshots', 'links', 'attachments']) expect(count(table)).toBe(0);
    const triggers = f.db.prepare("SELECT name, tbl_name FROM sqlite_master WHERE type = 'trigger'").all() as Array<{ name: string; tbl_name: string }>;
    expect(triggers.filter((t) => t.tbl_name.startsWith('vault_'))).toEqual([]);
    // No full-text table or shadow table mentions a vault table, and the indexes hold no vault text.
    const virtual = f.db.prepare("SELECT name, sql FROM sqlite_master WHERE sql LIKE '%vault_%' AND name NOT LIKE 'vault_%' AND name NOT LIKE 'idx_vault_%' AND name NOT LIKE 'sqlite_%'").all();
    expect(virtual).toEqual([]);
    for (const table of ['items_fts', 'doc_blocks_fts']) expect((f.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${table} MATCH ?`).get('ZEBRA') as { n: number }).n).toBe(0);
    // Vault rows are not items: the notes `items` table refuses a vault type outright.
    expect(() => f.db.prepare("INSERT INTO items(id, type, title, created_at, updated_at) VALUES('v', 'credential', 't', 'x', 'x')").run()).toThrow();
  });

  it('the vault source imports no feed, search or document module and the replica and socket sources never name a vault table', () => {
    const here = path.join(__dirname);
    const read = (file: string): string => readFileSync(file, 'utf8');
    for (const name of ['vault-service.ts', 'crypto.ts', 'machine-key.ts', 'vault-types.ts']) {
      const text = read(path.join(here, name));
      expect(text, name).not.toMatch(/change-feed|search-index|search-service|docs\/|doc-store|replica-service/);
    }
    for (const rel of ['../replica-service.ts', '../change-feed.ts', '../search-service.ts', '../docs/doc-socket.ts', '../docs/doc-store.ts', '../../savesphere-db/search-index.ts']) {
      const file = path.join(here, rel);
      if (existsSync(file)) expect(read(file), rel).not.toMatch(/vault_|VaultService/);
    }
  });
});

describe('leak suite: no plaintext outside the unlocked process', () => {
  it('a marker in a title, a password and a note is absent from the raw database file, the WAL, the feed, the audit rows and every log channel', () => {
    const logs: string[] = [];
    for (const channel of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, channel).mockImplementation((...args: unknown[]) => { logs.push(args.map(String).join(' ')); });
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: unknown) => { logs.push(String(chunk)); return true; }) as never);
    vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: unknown) => { logs.push(String(chunk)); return true; }) as never);

    const f = fixture();
    const created = f.vault.create(f.caller());
    const item = f.vault.createItem(OWNER, { type: 'credential', title: `Title ${MARKER}`, fields: { username: `user-${MARKER}`, password: `pw-${MARKER}`, url: '', notes: `note ${MARKER}` } });
    f.vault.updateItem(OWNER, item.id, { fields: { notes: `edited ${MARKER}` } });
    f.vault.copySecret(OWNER, item.id, 'password');
    f.vault.search(MARKER.toLowerCase());
    f.vault.trashItem(OWNER, item.id);
    f.vault.rotate(f.caller());
    f.vault.lock(OWNER);
    f.machineKeys.clear();
    expect(code(() => f.vault.unlock(f.caller()))).toBe('recovery-required');

    const dbFile = f.paths.saveSphereDbPath;
    const files = [dbFile, `${dbFile}-wal`].filter((file) => existsSync(file));
    expect(files.length).toBeGreaterThan(0);
    const needles = [MARKER, MARKER.toLowerCase(), 'ZEBRA', 'p4ss', created.recoveryKey, created.recoveryKey.replace(/-/g, '')];
    for (const file of files) {
      const bytes = readFileSync(file).toString('latin1');
      for (const needle of needles) expect(bytes.includes(needle), `${path.basename(file)} contains ${needle.slice(0, 6)}`).toBe(false);
    }
    const feed = JSON.stringify(f.db.prepare('SELECT * FROM change_feed').all());
    const audit = JSON.stringify(f.outbox());
    for (const needle of needles) {
      expect(feed.includes(needle)).toBe(false);
      expect(audit.includes(needle)).toBe(false);
      expect(logs.join('\n').includes(needle)).toBe(false);
    }
    // Audit detail holds ids, counts and reason codes only.
    for (const row of f.outbox()) expect(row.payload_json.length).toBeLessThan(200);
  });

  it('an error never carries a title, a field value or a key', () => {
    const f = fixture();
    f.vault.create(f.caller());
    const item = f.vault.createItem(OWNER, credential(`T-${MARKER}`, `pw-${MARKER}`));
    f.db.prepare('UPDATE vault_items SET ciphertext = randomblob(length(ciphertext)) WHERE id = ?').run(item.id);
    let message = '';
    try { f.vault.getItem(OWNER, item.id); } catch (error) { message = `${(error as Error).message}${(error as Error).stack ?? ''}`; }
    expect(message).toContain('could not be decrypted');
    expect(message).not.toContain(MARKER);
    // The damaged item is reported as unreadable at unlock, the rest of the vault opens.
    f.vault.createItem(OWNER, credential('Other'));
    f.vault.lock(OWNER);
    f.vault.unlock(f.caller());
    expect(f.vault.listItems().map((i) => i.title).sort()).toEqual(['(unreadable item)', 'Other']);
    expect(JSON.parse(f.outbox().filter((r) => r.event === 'savesphere.vault-unlocked').at(-1)!.payload_json)).toEqual({ items: 2, unreadable: 1 });
  });

  it('a tampered item is refused, and a record moved to another item or revision does not open', () => {
    const f = fixture();
    f.vault.create(f.caller());
    const a = f.vault.createItem(OWNER, credential('A', 'pw-a'));
    const b = f.vault.createItem(OWNER, credential('B', 'pw-b'));
    const rowA = f.db.prepare('SELECT nonce, ciphertext, title_nonce, title_ciphertext FROM vault_items WHERE id = ?').get(a.id) as Record<string, Uint8Array>;
    f.db.prepare('UPDATE vault_items SET nonce = ?, ciphertext = ?, title_nonce = ?, title_ciphertext = ? WHERE id = ?').run(rowA.nonce!, rowA.ciphertext!, rowA.title_nonce!, rowA.title_ciphertext!, b.id);
    expect(code(() => f.vault.getItem(OWNER, b.id))).toBe('invalid');
    expect(f.vault.getItem(OWNER, a.id).fields.password).toBe('pw-a');
    // A revision bump without re-encrypting breaks the associated data as well.
    f.db.prepare('UPDATE vault_items SET revision = 9 WHERE id = ?').run(a.id);
    expect(code(() => f.vault.getItem(OWNER, a.id))).toBe('invalid');
  });
});

describe('backup and restore', () => {
  it('a scrubbed snapshot keeps the recovery wrap and the ciphertext items but not the primary wrap, and a restore on another machine opens with the recovery key', async () => {
    const f = fixture();
    const { recoveryKey } = f.vault.create(f.caller());
    const item = f.vault.createItem(OWNER, { type: 'secure-note', title: `Title ${MARKER}`, fields: { body: `body ${MARKER}` } });
    f.vault.updateItem(OWNER, item.id, { fields: { body: `body 2 ${MARKER}` } });
    f.vault.lock(OWNER);

    const workDir = mkdtempSync(path.join(os.tmpdir(), 'ss-vault-snap-'));
    const snapshot = await createScrubbedSnapshotFile(f.db, workDir, SAVESPHERE_SNAPSHOT_SPEC);
    try {
      const copy = new DatabaseSync(snapshot.file, { readOnly: true });
      const n = (table: string): number => (copy.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
      expect(n('vault_header')).toBe(1);
      expect(n('vault_items')).toBe(1);
      expect(n('vault_revisions')).toBe(1);
      expect(n('vault_primary_wrap')).toBe(0);
      const header = copy.prepare('SELECT length(recovery_wrap) AS w FROM vault_header').get() as { w: number };
      expect(header.w).toBe(72);
      copy.close();
      const bytes = readFileSync(snapshot.file).toString('latin1');
      expect(bytes.includes(MARKER)).toBe(false);
      expect(bytes.includes(recoveryKey)).toBe(false);

      // "Another machine": the snapshot becomes the database, the machine key store is empty.
      const root = mkdtempSync(path.join(os.tmpdir(), 'ss-vault-restore-'));
      const paths = hubPaths(root);
      mkdirSync(path.dirname(paths.saveSphereDbPath), { recursive: true });
      copyFileSync(snapshot.file, paths.saveSphereDbPath);
      const restored = openVaultFixture({ root, machineKeys: memoryMachineKeys() });
      open.push(restored);
      expect(restored.vault.status()).toMatchObject({ state: 'recovery-required', items: 1 });
      expect(code(() => restored.vault.unlock(restored.caller()))).toBe('recovery-required');
      expect(restored.vault.unlockWithRecovery(restored.caller(), recoveryKey).state).toBe('unlocked');
      expect(restored.vault.getItem(OWNER, item.id).fields.body).toBe(`body 2 ${MARKER}`);
      expect(restored.machineKeys.exists()).toBe(true);
      restored.vault.lock(OWNER);
      expect(restored.vault.unlock(restored.caller()).state).toBe('unlocked');
    } finally {
      snapshot.dispose();
      rmSync(workDir, { recursive: true, force: true });
    }
  });
});

describe('machine key store', () => {
  it('on the file fallback the key is a mode-0600 file under secrets/ and the service round-trips through it', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'ss-vault-mk-'));
    const paths = hubPaths(root);
    const machineKeys = createVaultMachineKeyStore(createSecretStore({ secretsDir: paths.secretsDir, platform: 'linux' }));
    const opened = openSaveSphereDb(paths);
    if (opened.status !== 'ready') throw new Error('expected ready');
    try {
      let clock = Date.parse('2026-12-01T00:00:00.000Z');
      const vault = createVaultService(createSaveSphereContext({ db: opened.store.db, now: () => clock }), { machineKeys });
      const caller: VaultCaller = { actor: OWNER, stepUp: { kind: 'step-up', bindingId: 's', verifiedAt: clock } };
      vault.create(caller);
      const file = path.join(paths.secretsDir, 'savesphere.vaultMachineKey.secret');
      expect(existsSync(file)).toBe(true);
      if (process.platform !== 'win32') expect(readFileSync(file).length).toBe(32);
      vault.lock(OWNER);
      clock += 1000;
      expect(vault.unlock({ actor: OWNER, stepUp: { ...caller.stepUp!, verifiedAt: clock } }).state).toBe('unlocked');
      expect(() => { machineKeys.save(new Uint8Array(8)); }).toThrow(/32 bytes/);
      const preview = vault.previewDestroy({ actor: OWNER, stepUp: { ...caller.stepUp!, verifiedAt: clock } });
      vault.applyDestroy({ actor: OWNER, stepUp: { ...caller.stepUp!, verifiedAt: clock } }, preview.confirmToken);
      expect(existsSync(file)).toBe(false);
    } finally {
      opened.store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
