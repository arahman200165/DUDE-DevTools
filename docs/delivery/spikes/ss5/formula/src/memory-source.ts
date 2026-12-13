// In-memory DataSource: the stand-in for the Agent replica, the web read cache and the Android host's property cache.
import type { CProp } from './compile.ts';
import type { DataSource } from './interp.ts';

export interface ItemRec {
  id: string;
  type: string;
  /** Stored non-relation values by property name (raw, as the Hub stores them). */
  v: Record<string, unknown>;
  /** Relation targets by property name. */
  r: Record<string, string[]>;
}

export class MemorySource implements DataSource {
  items = new Map<string, ItemRec>();
  constructor(items?: Iterable<ItemRec>) { if (items) for (const i of items) this.items.set(i.id, i); }
  add(i: ItemRec): void { this.items.set(i.id, i); }
  getValue(itemId: string, prop: CProp): unknown {
    const it = this.items.get(itemId);
    if (it === undefined) return undefined;
    return Object.hasOwn(it.v, prop.name) ? it.v[prop.name] : null;
  }
  getRelated(itemId: string, prop: CProp): readonly string[] | undefined {
    const it = this.items.get(itemId);
    if (it === undefined) return undefined;
    return Object.hasOwn(it.r, prop.name) ? it.r[prop.name]! : [];
  }
}
