import { readFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { readGlobalGraph } from '@dude-devtools/savesphere/graph/graph-read';
import { migrateMobileDatabase } from '../../storage/migrations';
import type { SqlDatabase, SqlValue } from '../../storage/sql';
import { readGraphSource } from '../graph-reads';
import { edgePath, fitView, hitNode, nodePath, zoomAt } from './graph-view-model';
import { runLayout } from './graph-layout-run';

function memory(): SqlDatabase & { raw: DatabaseSync } {
  const raw = new DatabaseSync(':memory:');
  const db: SqlDatabase & { raw: DatabaseSync } = {
    raw,
    async exec(sql: string) { raw.exec(sql); },
    async run(sql: string, ...values: SqlValue[]) { raw.prepare(sql).run(...values); },
    async all<T>(sql: string, ...values: SqlValue[]) { return raw.prepare(sql).all(...values) as T[]; },
    async first<T>(sql: string, ...values: SqlValue[]) { return (raw.prepare(sql).get(...values) as T | undefined) ?? null; },
    async exclusive<T>(work: (tx: SqlDatabase) => Promise<T>) { return work(db); },
    async close() { raw.close(); },
  };
  return db;
}

describe('the graph on the phone', () => {
  it('reads live items and their links from the replica, never a trashed or a non-item row', async () => {
    const db = memory();
    await migrateMobileDatabase(db);
    const at = '2026-12-31T00:00:00.000Z';
    const item = (id: string, type: string, trashed: string | null = null) => db.run('INSERT INTO items (item_id, type, title, trashed_at, revision, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)', id, type, id, trashed, at, at);
    await item('a', 'note'); await item('b', 'file'); await item('gone', 'note', at);
    for (const [link, from, to] of [['l1', 'a', 'b'], ['l2', 'a', 'gone'], ['l3', 'a', 'vault-item']]) {
      await db.run("INSERT INTO links (link_id, from_item_id, to_item_id, kind, source, created_at) VALUES (?, ?, ?, 'related', 'manual', ?)", link as string, from as string, to as string, at);
    }
    const graph = readGlobalGraph(await readGraphSource(db));
    expect(graph.nodes.map(node => node.id)).toEqual(['a', 'b']);
    expect(graph.edges.map(edge => edge.id)).toEqual(['l1']);
  });

  it('fits, zooms about a point and hits the nearest node', () => {
    const positions = [0, 0, 100, 0];
    const view = fitView(positions, 248, 248);
    expect([view.scale, view.x, view.y]).toEqual([2, 24, 124]);
    const zoomed = zoomAt(view, 2, 24, 124);
    expect([zoomed.x, zoomed.y, zoomed.scale]).toEqual([24, 124, 4]);
    expect(hitNode(positions, view, 222, 130)).toBe(1);
    expect(hitNode(positions, view, 124, 124)).toBe(-1);
  });

  it('draws solid and dashed edges apart and one circle per chosen node', () => {
    const nodes = ['a', 'b'].map(id => ({ id, title: id, type: 'note', updatedAt: '' }));
    const edges = [{ id: 'e', source: 'a', target: 'b', kind: 'derived-from' as const, dashed: true }];
    expect(edgePath(nodes, edges, [0, 0, 10, 0], false)).toBe('');
    expect(edgePath(nodes, edges, [0, 0, 10, 0], true)).toBe('M0 0L10 0');
    expect(nodePath(nodes, [0, 0, 10, 0], 1, 5, node => node.id === 'b').match(/z/g)).toHaveLength(1);
  });

  it('lays out in slices to a settled frame, and stops when cancelled', () => {
    const steps: (() => void)[] = [];
    let time = 0;
    const host = { schedule: (step: () => void) => { steps.push(step); return () => undefined; }, now: () => (time += 5) };
    const graph = { nodes: [{ id: 'a' }, { id: 'b' }], edges: [{ source: 'a', target: 'b' }] };
    const frames: boolean[] = [];
    runLayout(graph, new Map(), (_positions, done) => frames.push(done), host);
    while (steps.length > 0) steps.shift()!();
    expect(frames.at(-1)).toBe(true);

    frames.length = 0;
    const cancel = runLayout(graph, new Map(), (_positions, done) => frames.push(done), host);
    cancel();
    steps.shift()!();
    expect(frames).toEqual([false]);
  });

  it('is screenshot-protected, calls no Hub and has no hex colour', () => {
    const mobile = path.resolve(__dirname, '../../..');
    const read = (file: string) => readFileSync(path.join(mobile, file), 'utf8');
    expect(read('app/savesphere/graph.tsx')).toContain('<SecureScreenGate><SaveSphereGraphScreen /></SecureScreenGate>');
    for (const file of ['src/savesphere/graph-reads.ts', 'src/savesphere/graph-ui/graph-view-model.ts', 'src/savesphere/graph-ui/graph-layout-run.ts', 'src/screens/savesphere-graph-screen.tsx', 'src/ui/savesphere-graph-canvas.tsx']) {
      expect(read(file)).not.toMatch(/hub-port|api-client|sync-engine|owner\/|fetch\(|#[0-9a-fA-F]{3,8}\b/);
    }
  });
});
