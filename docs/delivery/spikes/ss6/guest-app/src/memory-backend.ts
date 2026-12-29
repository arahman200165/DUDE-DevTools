// The "persists nothing" seam that already exists: `installLocalBackend` replaces localStorage for every PersistenceService signal.
import { installLocalBackend } from '../../../../../../apps/web/src/app/core/persistence/local-backend-registry';

const values = new Map<string, string>();
export function installGuestMemoryBackend(): void {
  installLocalBackend({
    get: (k) => values.get(k) ?? null,
    set: (k, v) => (values.set(k, v), true),
    remove: (k) => void values.delete(k),
    keys: (prefix) => [...values.keys()].filter((k) => k.startsWith(prefix)),
  });
}
