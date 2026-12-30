import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openSqliteDatabase } from '@dude-devtools/sqlite-store';
import { createGuestStore } from '../auth/guest/guest-store.js';
import { hubPaths } from '../config/data-dir.js';
import type { HubDb } from '../db/open-hub-db.js';
import { createNotesServices } from '../savesphere/index.js';
import { createPublicLinkService } from '../savesphere/sharing/link-service.js';
import { readSharingSettings, writeSharingSettings } from '../savesphere/sharing/sharing-settings.js';
import { openFixtureHub, openSaveSphereFixture, randomCheapDeps, seedHubDb, tempRoot } from './backup-fixture.js';
import { createBackupExportFile } from './create-export.js';
import { applyRestore, previewRestore } from './restore.js';

/** 32-SS6 Milestone 1059 (PD-282): guests are backed up, sessions and invites are not, and a restored, transferred or promoted Hub starts with sharing paused. */
const PASSPHRASE = 'restore sharing spec';
const AT = Date.parse('2026-12-30T10:00:00.000Z');
const roots: string[] = [];
const hubs: HubDb[] = [];
const closers: Array<() => void> = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
  for (const hub of hubs.splice(0)) hub.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('restoring a Hub that was sharing', () => {
  it('keeps the guests and the switch, pauses sharing with an audit row and carries no guest session or invite', { timeout: 120_000 }, async () => {
    const root = tempRoot('sharing-restore');
    roots.push(root);
    const { hub, paths } = openFixtureHub(root);
    hubs.push(hub);
    seedHubDb(hub.db);
    mkdirSync(paths.configDir, { recursive: true });
    writeFileSync(paths.configFile, JSON.stringify({ port: 9123, bind: 'lan', exposure: { mode: 'private', names: ['hub.lan'] } }));
    const ss = openSaveSphereFixture(paths, () => AT);
    closers.push(ss.close);
    writeSharingSettings(ss.sdb, { enabled: true, paused: false, aiGuestDefault: 'full' }, AT);
    const guests = createGuestStore({ db: hub.db, now: () => AT });
    const invite = guests.createInvite({ email: 'friend@example.com', shareId: 's1', ownerId: 'owner-1' });
    if (invite.status !== 'ok') throw new Error(invite.status);
    guests.createSession(invite.guest.guestId);
    ss.sdb.prepare("INSERT INTO items(id, type, title, created_at, updated_at) VALUES('n1', 'note', 'published', '2026-12-30T00:00:00.000Z', '2026-12-30T00:00:00.000Z')").run();
    const link = createPublicLinkService(createNotesServices({ db: ss.sdb, now: () => AT }).ctx).create({ target: { kind: 'item', id: 'n1' } }, { kind: 'owner', id: 'owner-1' });
    ss.sdb.prepare("INSERT INTO public_link_days(link_id, day, visits) VALUES(?, '2026-12-30', 3)").run(link.link.id);
    ss.sdb.prepare('INSERT INTO public_visits(visit_hash, link_id, view_no, address_hash, created_at, expires_at) VALUES(?, ?, 1, ?, ?, ?)').run('v'.repeat(64), link.link.id, 'a'.repeat(64), '2026-12-30T10:00:00.000Z', '2026-12-30T11:00:00.000Z');
    const deps = randomCheapDeps(() => new Date(AT));
    const created = await createBackupExportFile({
      db: hub.db, paths, hubVersion: '1.2.3', hubInstanceId: hub.hubInstanceId, forTransfer: true, targetDir: path.join(root, 'out'),
      passphrase: PASSPHRASE, deps, now: () => AT, workDir: path.join(paths.backupsDir, '.tmp'), saveSphereDb: ss.sdb,
    });

    const target = tempRoot('sharing-target');
    roots.push(target);
    const targetPaths = hubPaths(target);
    mkdirSync(targetPaths.dataDir, { recursive: true });
    await previewRestore({ file: created.file, passphrase: PASSPHRASE, dataRoot: target, deps, now: () => AT, newToken: () => 'tok-1' });
    await applyRestore({ file: created.file, passphrase: PASSPHRASE, dataRoot: target, confirmToken: 'tok-1', deps, now: () => AT, newId: () => 'restored-id', oldHubGoneConfirmed: true });

    const content = openSqliteDatabase(targetPaths.saveSphereDbPath);
    const restored = openSqliteDatabase(targetPaths.dbFile);
    closers.push(() => { content.close(); restored.close(); });
    expect(readSharingSettings(content)).toEqual({ enabled: true, paused: true, aiGuestDefault: 'full' });
    expect(content.prepare('SELECT event, actor_kind FROM audit_outbox').all()).toEqual([{ event: 'sharing.paused', actor_kind: 'cli' }]);
    // Public links and their counts come back (closed while sharing is paused); visit sessions do not.
    const rows = (table: string): number => Number((content.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n);
    expect([rows('public_links'), rows('public_link_days'), rows('public_visits')]).toEqual([1, 1, 0]);
    const count = (table: string): number => Number((restored.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n);
    expect([count('guests'), count('guest_sessions'), count('guest_invites')]).toEqual([1, 0, 0]);
    // The source Hub is untouched.
    expect(readSharingSettings(ss.sdb).paused).toBe(false);
  });
});
