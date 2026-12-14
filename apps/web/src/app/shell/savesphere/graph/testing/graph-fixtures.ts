import { vi } from 'vitest';
import type { SaveSphereGraphResponse } from '@dude-devtools/contracts/hub';
import { layoutCacheKey } from '@dude-devtools/savesphere';
import type { GraphEnvironment } from '../graph.token';
import type { SaveSphereGraphPort } from '../graph.port';
import type { LayoutTransport } from '../layout/graph-layout-client';
import type { LayoutEvent, LayoutRequest } from '../layout/graph-layout-protocol';

export const AT = '2026-12-14T17:00:00.000Z';

type Node = SaveSphereGraphResponse['nodes'][number];
type Edge = SaveSphereGraphResponse['edges'][number];

export const node = (id: string, overrides: Partial<Node> = {}): Node => ({ id, title: `Title ${id}`, type: 'note', updatedAt: AT, ...overrides });
export const edge = (source: string, target: string, overrides: Partial<Edge> = {}): Edge => ({ id: `${source}>${target}`, source, target, kind: 'wikilink', ...overrides });

export function response(nodes: Node[], edges: Edge[], overrides: Partial<SaveSphereGraphResponse> = {}): SaveSphereGraphResponse {
  const connected = new Set(edges.flatMap((e) => [e.source, e.target]));
  return {
    nodes, edges, aggregated: false, truncated: false, clusters: [], refusedExpansions: [],
    counts: { nodes: nodes.length, edges: edges.length, orphans: nodes.filter((n) => !connected.has(n.id)).length },
    layoutCacheKey: layoutCacheKey({ nodes, edges }), ...overrides,
  };
}

/** a - b - c, d alone. */
export const sampleResponse = (overrides: Partial<SaveSphereGraphResponse> = {}): SaveSphereGraphResponse =>
  response([node('a'), node('b', { type: 'task' }), node('c', { type: 'bookmark' }), node('d')], [edge('a', 'b'), edge('b', 'c', { kind: 'derived-from', dashed: true })], overrides);

/** A scriptable `SaveSphereGraphPort`. */
export function createFakeGraphPort(overrides: Partial<Record<keyof SaveSphereGraphPort, unknown>> = {}) {
  const defaults = {
    kind: 'hub-web' as const,
    available: true,
    local: vi.fn(async (_itemId: string, _depth: number) => sampleResponse()),
    global: vi.fn(async (_query: unknown) => sampleResponse()),
  };
  return { ...defaults, ...overrides } as unknown as typeof defaults satisfies SaveSphereGraphPort;
}

/** A transport that answers `init` at once with positions on a grid (settled), and records every request. */
export function createFakeTransport(kind: 'worker' | 'inline' = 'worker') {
  const posted: LayoutRequest[] = [];
  let handler: ((event: LayoutEvent) => void) | null = null;
  const transport: LayoutTransport & { posted: LayoutRequest[]; emit(event: LayoutEvent): void; terminated: boolean } = {
    kind, posted, terminated: false,
    post(request) {
      posted.push(request);
      if (request.type === 'init') {
        const positions = new Float32Array(request.nodes.length * 2);
        request.nodes.forEach((_, i) => { positions[2 * i] = (i % 5) * 40; positions[2 * i + 1] = Math.floor(i / 5) * 40; });
        queueMicrotask(() => handler?.({ type: 'settled', positions, iterations: 10, converged: true }));
      }
    },
    onEvent(next) { handler = next; },
    terminate() { this.terminated = true; handler = null; },
    emit(event) { handler?.(event); },
  };
  return transport;
}

export function createFakeEnvironment(overrides: Partial<GraphEnvironment> = {}) {
  const transports: ReturnType<typeof createFakeTransport>[] = [];
  const environment: GraphEnvironment = {
    createTransport: () => { const t = createFakeTransport(); transports.push(t); return t; },
    prefersReducedMotion: () => false,
    devicePixelRatio: () => 1,
    ...overrides,
  };
  return { environment, transports };
}
