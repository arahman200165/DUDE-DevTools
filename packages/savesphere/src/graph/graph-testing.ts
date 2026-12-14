import { createRandom } from './layout.js';
import { isDashedEdgeKind } from './graph-model.js';
import type { Graph, GraphEdge, GraphEdgeKind, GraphNode } from './graph-model.js';

/**
 * A seeded synthetic link graph for specs and benches (the shape the 1005 spike measured: Chung-Lu style power-law expected degree, Zipf-skewed collections, about 80 % of the edges inside a collection, about
 * 5 % orphans, eight node types, six edge kinds). Deterministic in its options. Not used by product code.
 */
export interface TestGraphOptions {
  nodes: number;
  edges: number;
  collections: number;
  seed?: number;
}

const TYPES = ['note', 'bookmark', 'file', 'task', 'flashcard', 'person', 'event', 'journal'];
const KINDS: GraphEdgeKind[] = ['wikilink', 'wikilink', 'wikilink', 'related', 'source', 'property', 'derived-from', 'conflict-of'];

export function generateTestGraph(options: TestGraphOptions): Graph & { collectionOf: number[] } {
  const { nodes: n, edges: m, collections: c } = options;
  const random = createRandom(options.seed ?? 1005);
  const collectionOf: number[] = [];
  const zipf: number[] = [];
  let total = 0;
  for (let i = 0; i < c; i++) { total += 1 / (i + 1); zipf.push(total); }
  const members: number[][] = Array.from({ length: c }, () => []);
  for (let i = 0; i < n; i++) {
    const u = random() * total;
    let k = zipf.findIndex((cumulative) => cumulative >= u);
    if (k < 0) k = c - 1;
    collectionOf.push(k);
    (members[k] as number[]).push(i);
  }
  // Expected degree weights (Pareto 2.2); the last 5 % of the nodes are orphans.
  const connectable = Math.floor(n * 0.95);
  const weight = (): number => Math.pow(1 - random(), -1 / 1.2);
  const cumulative: number[] = [];
  let sum = 0;
  for (let i = 0; i < connectable; i++) { sum += weight(); cumulative.push(sum); }
  const pick = (): number => {
    const u = random() * sum;
    let lo = 0; let hi = cumulative.length - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if ((cumulative[mid] as number) >= u) hi = mid; else lo = mid + 1; }
    return lo;
  };
  const edges: GraphEdge[] = [];
  const seen = new Set<string>();
  let guard = 0;
  while (edges.length < m && guard++ < m * 20) {
    const a = pick();
    let b: number;
    if (random() < 0.8) {
      const group = (members[collectionOf[a] as number] as number[]).filter((index) => index < connectable);
      b = group.length > 1 ? (group[Math.floor(random() * group.length)] as number) : pick();
    } else b = pick();
    if (a === b) continue;
    const key = a < b ? `${a}-${b}` : `${b}-${a}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const kind = KINDS[Math.floor(random() * KINDS.length)] as GraphEdgeKind;
    edges.push({ id: `e${edges.length}`, source: `n${a}`, target: `n${b}`, kind, ...(isDashedEdgeKind(kind) ? { dashed: true } : {}) });
  }
  const degree = new Map<string, number>();
  for (const edge of edges) { degree.set(edge.source, (degree.get(edge.source) ?? 0) + 1); degree.set(edge.target, (degree.get(edge.target) ?? 0) + 1); }
  const nodes: GraphNode[] = [];
  for (let i = 0; i < n; i++) {
    nodes.push({
      id: `n${i}`,
      title: `Item ${i}`,
      type: TYPES[i % TYPES.length] as string,
      collectionIds: [`c${collectionOf[i]}`],
      updatedAt: `2026-0${1 + (i % 9)}-1${i % 10}T00:00:00.000Z`,
      orphan: !degree.has(`n${i}`),
    });
  }
  return { nodes, edges, collectionOf };
}
