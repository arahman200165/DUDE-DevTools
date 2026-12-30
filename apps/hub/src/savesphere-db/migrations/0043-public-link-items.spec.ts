import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checksumOf, getMeta } from '@dude-devtools/sqlite-store';
import { hubPaths } from '../../config/data-dir.js';
import { openSaveSphereDb } from '../open.js';
import { SAVESPHERE_MIGRATIONS } from './index.js';
import { saveSphereMigration0043 } from './0043-public-link-items.js';

const AT = '2026-12-30T00:00:00.000Z';

describe('savesphere.db migration 0043 public link items', () => {
  it('is registered forty-third, floors the reader at 43 and loses its rows with the link or the item', () => {
    expect(SAVESPHERE_MIGRATIONS[42]).toBe(saveSphereMigration0043);
    expect(saveSphereMigration0043).toMatchObject({ version: 43, name: 'public-link-items', minReaderVersion: 43 });
    expect(checksumOf(saveSphereMigration0043)).toMatch(/^[0-9a-f]{64}$/);
    const opened = openSaveSphereDb(hubPaths(mkdtempSync(path.join(os.tmpdir(), 'ss-0043-'))));
    if (opened.status !== 'ready') throw new Error('expected ready');
    const db = opened.store.db;
    expect(Number(getMeta(db, 'schema_version'))).toBeGreaterThanOrEqual(43);
    for (const id of ['a', 'b', 'c']) db.prepare("INSERT INTO items(id, type, title, created_at, updated_at) VALUES(?, 'note', ?, ?, ?)").run(id, id, AT, AT);
    db.prepare("INSERT INTO public_links(id, token_hash, target_kind, item_id, created_at, updated_at) VALUES('l1', ?, 'item', 'a', ?, ?)").run('0'.repeat(64), AT, AT);
    for (const id of ['b', 'c']) db.prepare("INSERT INTO public_link_included_items(link_id, item_id, added_at) VALUES('l1', ?, ?)").run(id, AT);
    const count = (): number => Number((db.prepare('SELECT COUNT(*) AS n FROM public_link_included_items').get() as { n: number }).n);
    db.prepare("DELETE FROM items WHERE id = 'b'").run();
    expect(count()).toBe(1);
    db.prepare("DELETE FROM public_links WHERE id = 'l1'").run();
    expect(count()).toBe(0);
    opened.store.close();
  });
});
