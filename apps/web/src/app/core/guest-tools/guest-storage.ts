/**
 * A guest's tools state lives in the owner's origin, so it gets its own names (32-SS6, PD-278): every `localStorage` and `sessionStorage` key and every IndexedDB database is prefixed, and nothing
 * without the prefix can be listed, read or cleared. The same technique as `core/sample-data/sample-storage.ts`, but persisted by the browser.
 */
export const GUEST_STORAGE_PREFIX = 'dude-guest:';

class PrefixedStorage implements Storage {
  /** A hard-private field: the owner's real `Storage` is neither listed by `Object.keys` nor reachable from the shim. */
  readonly #base: Storage;

  constructor(base: Storage) {
    this.#base = base;
  }

  private keys(): string[] {
    const own: string[] = [];
    for (let i = 0; i < this.#base.length; i++) {
      const key = this.#base.key(i);
      if (key?.startsWith(GUEST_STORAGE_PREFIX)) own.push(key.slice(GUEST_STORAGE_PREFIX.length));
    }
    return own;
  }

  get length(): number { return this.keys().length; }
  key(index: number): string | null { return this.keys()[index] ?? null; }
  getItem(key: string): string | null { return this.#base.getItem(GUEST_STORAGE_PREFIX + key); }
  setItem(key: string, value: string): void { this.#base.setItem(GUEST_STORAGE_PREFIX + key, value); }
  removeItem(key: string): void { this.#base.removeItem(GUEST_STORAGE_PREFIX + key); }
  clear(): void {
    for (const key of this.keys()) this.removeItem(key);
  }
}

function prefixedIndexedDb(factory: IDBFactory): IDBFactory {
  return {
    cmp: factory.cmp.bind(factory),
    databases: async () => (await factory.databases()).flatMap(({ name, version }) => (name?.startsWith(GUEST_STORAGE_PREFIX) ? [{ name: name.slice(GUEST_STORAGE_PREFIX.length), version }] : [])),
    deleteDatabase: (name) => factory.deleteDatabase(GUEST_STORAGE_PREFIX + name),
    open: (name, version) => factory.open(GUEST_STORAGE_PREFIX + name, version),
  };
}

/** Replaces every direct browser-storage entrance, before any Angular service exists. A failure aborts bootstrap: tools must not run over the owner's names. */
export function installGuestStorage(target: Pick<Window, 'localStorage' | 'sessionStorage' | 'indexedDB'> = window): void {
  const factory = target.indexedDB;
  Object.defineProperties(target, {
    localStorage: { value: new PrefixedStorage(target.localStorage), configurable: false },
    sessionStorage: { value: new PrefixedStorage(target.sessionStorage), configurable: false },
    indexedDB: { value: factory === undefined ? undefined : prefixedIndexedDb(factory), configurable: false },
  });
}
