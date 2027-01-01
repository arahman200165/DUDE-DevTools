import { spawn } from 'node:child_process';
import path from 'node:path';
import { build } from 'esbuild';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanupTemp, tempDir } from '../testing/test-utils.js';
import { createMemoryBlobStore } from './blob-store.js';
import { openReplicaDatabase } from './replica-db.js';
import { createSaveSphereReplica } from './replica.js';

/** The replica's hard-kill durability (32-SS6, Milestone 1106): what an offline edit was acknowledged for survives a killed Agent, each with the operation that will send it. */

afterEach(cleanupTemp);

describe('replica hard-kill durability', () => {
  it('keeps every acknowledged item, its body update and its unsent operations', async () => {
    const work = tempDir();
    const bundle = path.join(work, 'replica-crash-writer.cjs');
    await build({
      entryPoints: [path.resolve(__dirname, '../testing/replica-crash-writer.ts')],
      outfile: bundle,
      bundle: true,
      platform: 'node',
      format: 'cjs',
      logLevel: 'silent',
    });

    const dbDir = path.join(work, 'replica');
    const child = spawn(process.execPath, [bundle, dbDir], { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    let stderr = '';
    child.stderr.on('data', (d: Buffer) => { stderr += d.toString(); });
    const closed = new Promise<void>((resolve) => child.once('close', () => resolve()));
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`writer too slow. ${stderr}`)), 30_000);
      child.stdout.on('data', (d: Buffer) => {
        output += d.toString();
        if (output.split('\n').length > 50) { clearTimeout(timer); resolve(); }
      });
      child.once('exit', () => { clearTimeout(timer); reject(new Error(`writer exited early. ${stderr}`)); });
    });
    child.kill('SIGKILL');
    await closed;

    // Only complete lines count as acknowledged.
    const acknowledged = output.split('\n').slice(0, -1).map((line) => line.split(' '));
    expect(acknowledged.length).toBeGreaterThanOrEqual(50);

    const opened = openReplicaDatabase(dbDir);
    if (opened.status !== 'ready') throw new Error(opened.message);
    const replica = createSaveSphereReplica({ db: opened.db, blobs: createMemoryBlobStore() });
    try {
      expect(opened.db.prepare('PRAGMA quick_check').get()).toEqual({ quick_check: 'ok' });
      const ops = replica.listOps();
      const opsFor = (id: string, type: string): number => ops.filter((o) => o.type === type && o.itemId === id).length;
      for (const [, id, state] of acknowledged as Array<[string, string, string]>) {
        const item = replica.getItem(id);
        expect(item, id).not.toBeNull();
        expect(opsFor(id, 'item.create'), id).toBe(1);
        expect(replica.materializeDoc(id), id).not.toBeNull();
        expect(item!.trashedAt !== null, id).toBe(state === 'trashed');
        expect(opsFor(id, 'item.trash'), id).toBe(state === 'trashed' ? 1 : 0);
      }
    } finally {
      replica.close();
    }
  }, 60_000);
});
