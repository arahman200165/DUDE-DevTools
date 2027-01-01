/** Tells an open desktop editor that another part of this window wrote to a replica document (32-SS6, Milestone 1096). */
const listeners = new Set<(itemId: string) => void>();

export function onReplicaDocWritten(listener: (itemId: string) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function replicaDocWritten(itemId: string): void {
  for (const listener of listeners) listener(itemId);
}
