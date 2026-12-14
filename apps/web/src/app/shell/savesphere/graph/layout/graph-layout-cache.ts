import type { PositionCache } from '@dude-devtools/savesphere';

/**
 * The settled layouts of this session (32-SS5, Milestone 1020; PD-251 as amended by spike 1005: "the layout of a stable graph is cached rather than recomputed on every open"). Memory only: the web has no small
 * layout store and a layout costs seconds, not minutes. Two levels:
 *  - by `layoutCacheKey` (the stable hash of the node ids, edge ids and seed): an exact hit means the same graph, so its positions are used as they are and nothing is laid out;
 *  - by scope (`global`, `local:<itemId>`): the latest settled layout of that view, which seeds an INCREMENTAL layout (a changed graph reheats at `REHEAT_ALPHA` from the known positions, so existing nodes move little).
 * Both are bounded (least recently used goes first), and `clear` drops everything (sign-out).
 */
export class GraphLayoutCache {
  private readonly byKey = new Map<string, PositionCache>();
  private readonly byScope = new Map<string, PositionCache>();

  constructor(private readonly maxEntries = 8) {}

  get(key: string): PositionCache | undefined {
    const hit = this.byKey.get(key);
    if (hit !== undefined) {
      this.byKey.delete(key);
      this.byKey.set(key, hit);
    }
    return hit;
  }

  latest(scope: string): PositionCache | undefined {
    return this.byScope.get(scope);
  }

  set(key: string, scope: string, positions: PositionCache): void {
    this.byKey.delete(key);
    this.byKey.set(key, positions);
    this.byScope.delete(scope);
    this.byScope.set(scope, positions);
    for (const map of [this.byKey, this.byScope]) {
      while (map.size > this.maxEntries) map.delete(map.keys().next().value as string);
    }
  }

  clear(): void {
    this.byKey.clear();
    this.byScope.clear();
  }

  get size(): number {
    return this.byKey.size;
  }
}
