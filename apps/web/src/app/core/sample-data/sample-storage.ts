const PREFIX = 'dude:sample:';
const JOURNAL = 'journal';
const STORE = 'entries';
const LEASE = 'lease';
const LEASE_PERIOD_MS = 60_000;
const ORPHAN_AFTER_MS = 24 * 60 * 60_000;
const SAMPLE_DATABASE = /^dude:sample:[0-9a-f-]{36}:journal$/;

function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function prefix(id: string): string {
  return `${PREFIX}${id}:`;
}

/** Delete only names returned by this origin's IndexedDB factory and owned by this session. */
async function deleteSampleDatabases(factory: IDBFactory, namespace: string): Promise<void> {
  const databases = await factory.databases();
  await Promise.all(databases.flatMap(({ name }) => name?.startsWith(namespace) ? [result(factory.deleteDatabase(name))] : []));
}

export async function cleanOrphanedSampleStorage(factory: IDBFactory, now = Date.now()): Promise<void> {
  if (!factory.databases) return;
  const candidates = (await factory.databases()).filter(({ name }) => name && SAMPLE_DATABASE.test(name));
  await Promise.all(candidates.map(async ({ name, version }) => {
    if (!name || version !== 1) return;
    const db = await result(factory.open(name));
    try {
      if (!db.objectStoreNames.contains(STORE)) return;
      const lease: unknown = await result(db.transaction(STORE).objectStore(STORE).get(LEASE));
      if (typeof lease !== 'number' || now - lease < ORPHAN_AFTER_MS) return;
    } finally {
      db.close();
    }
    await deleteSampleDatabases(factory, name.slice(0, -JOURNAL.length));
  }));
}

class JournalStorage implements Storage {
  private readonly values: Map<string, string>;

  constructor(
    initial: ReadonlyMap<string, string>,
    private readonly write: (key: string, value: string | undefined) => void,
  ) {
    this.values = new Map(initial);
  }

  get length(): number { return this.values.size; }
  getItem(key: string): string | null { return this.values.get(String(key)) ?? null; }
  key(index: number): string | null { return [...this.values.keys()][index] ?? null; }

  setItem(key: string, value: string): void {
    const stringKey = String(key);
    const stringValue = String(value);
    if (this.values.get(stringKey) === stringValue) return;
    this.values.set(stringKey, stringValue);
    this.write(stringKey, stringValue);
  }

  removeItem(key: string): void {
    const stringKey = String(key);
    if (this.values.delete(stringKey)) this.write(stringKey, undefined);
  }

  clear(): void {
    for (const key of this.values.keys()) this.removeItem(key);
  }
}

export interface SampleStorage {
  readonly local: Storage;
  readonly session: Storage;
  readonly documents: Storage;
  expose(): void;
  flush(): Promise<void>;
  dispose(): Promise<void>;
}

/** Scoped Storage façades for synchronous codecs, backed by a journal large enough for documents. */
export async function openSampleStorage(id: string, factory = window.indexedDB): Promise<SampleStorage> {
  const namespace = prefix(id);
  const open = factory.open(namespace + JOURNAL, 1);
  open.onupgradeneeded = () => open.result.createObjectStore(STORE);
  const db = await result(open);
  db.onversionchange = () => db.close();

  const reader = db.transaction(STORE).objectStore(STORE);
  const [keys, values] = await Promise.all([result(reader.getAllKeys()), result(reader.getAll())]);
  const entries = keys.flatMap((key, index): [string, string][] => {
    const value: unknown = values[index];
    return typeof key === 'string' && typeof value === 'string' ? [[key, value]] : [];
  });
  let disposed = false;
  let failure: unknown;
  const pending = new Set<Promise<unknown>>();
  const connections = new Set<IDBDatabase>();

  const update = (key: string, value: string | number | undefined): void => {
    if (disposed) return;
    const tx = db.transaction(STORE, 'readwrite');
    const store = tx.objectStore(STORE);
    if (value === undefined) store.delete(key);
    else store.put(value, key);
    const writing = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
    pending.add(writing);
    void writing.catch((error: unknown) => { failure = error; }).finally(() => pending.delete(writing));
  };

  const area = (name: string): Storage => {
    const start = `${name}:`;
    const initial = new Map(entries.filter(([key]) => key.startsWith(start)).map(([key, value]) => [key.slice(start.length), value]));
    return new JournalStorage(initial, (key, value) => update(start + key, value));
  };
  const local = area('local');
  const session = area('session');
  const documents = area('documents');
  const databaseNamespace = `${namespace}db:`;
  const scopedFactory: IDBFactory = {
    cmp: factory.cmp.bind(factory),
    databases: async () => (await factory.databases()).flatMap(({ name, version }) => {
      if (!name?.startsWith(databaseNamespace)) return [];
      return [{ name: name.slice(databaseNamespace.length), version }];
    }),
    deleteDatabase: (name) => factory.deleteDatabase(databaseNamespace + name),
    open: (name, version) => {
      const request = factory.open(databaseNamespace + name, version);
      request.addEventListener('success', () => {
        const connection = request.result;
        if (disposed) connection.close();
        else {
          connections.add(connection);
          connection.addEventListener('close', () => connections.delete(connection), { once: true });
          connection.addEventListener('versionchange', () => connection.close(), { once: true });
        }
      });
      return request;
    },
  };

  const refreshLease = (): void => update(LEASE, Date.now());
  refreshLease();
  const heartbeat = window.setInterval(refreshLease, LEASE_PERIOD_MS);
  window.addEventListener('pagehide', refreshLease);
  return {
    local, session, documents,
    expose() {
      // Replace every direct browser-storage entrance before Angular services construct. A failure aborts bootstrap.
      Object.defineProperties(window, {
        localStorage: { value: local, configurable: false },
        sessionStorage: { value: session, configurable: false },
        indexedDB: { value: scopedFactory, configurable: false },
      });
    },
    async flush() {
      await Promise.all(pending);
      if (failure) throw failure;
    },
    async dispose() {
      if (disposed) return;
      disposed = true;
      window.clearInterval(heartbeat);
      window.removeEventListener('pagehide', refreshLease);
      await Promise.allSettled(pending);
      db.close();
      for (const connection of connections) connection.close();
      await deleteSampleDatabases(factory, namespace);
    },
  };
}
