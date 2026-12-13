import type { SaveSphereReplicaFacet } from '../savesphere.port';

/** Item changes by id: a card's preview is refreshed when the item it shows changed. */
export interface SaveSphereReplicaChangeFeed {
  subscribe(itemId: string, callback: () => void): () => void;
}

/**
 * One listener on the replica's pushed changes (`SaveSphereReplicaFacet.subscribe`: ids only, never content) fanned out to the cards that show those ids. The replica is only on the desktop; the feed is
 * opened with the first subscription and closed with the last, so a canvas with no card holds no listener. A change whose list was cut short (`itemsTruncated`) refreshes every subscribed card.
 */
export function createReplicaChangeFeed(replica: SaveSphereReplicaFacet): SaveSphereReplicaChangeFeed {
  const byItem = new Map<string, Set<() => void>>();
  let off: (() => void) | null = null;
  const dispatch = (ids: readonly string[] | 'all'): void => {
    const targets = ids === 'all' ? [...byItem.values()] : ids.map((id) => byItem.get(id)).filter((set): set is Set<() => void> => set !== undefined);
    for (const set of targets) for (const callback of [...set]) callback();
  };
  return {
    subscribe(itemId, callback) {
      let set = byItem.get(itemId);
      if (set === undefined) byItem.set(itemId, (set = new Set()));
      set.add(callback);
      off ??= replica.subscribe((event) => {
        if (event.kind !== 'changed') return;
        const { change } = event;
        dispatch(change.itemsTruncated ? 'all' : [...change.items, ...change.docs]);
      });
      return () => {
        const current = byItem.get(itemId);
        current?.delete(callback);
        if (current !== undefined && current.size === 0) byItem.delete(itemId);
        if (byItem.size === 0) {
          off?.();
          off = null;
        }
      };
    },
  };
}
