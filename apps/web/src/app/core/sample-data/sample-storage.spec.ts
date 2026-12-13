import { IDBDatabase, IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanOrphanedSampleStorage, openSampleStorage, type SampleStorage } from './sample-storage';

const HOUR = 60 * 60_000;

/** Reads one raw key from a session's journal database, bypassing the façades. */
async function readJournal(factory: IDBFactory, id: string, key: string): Promise<unknown> {
  const request = factory.open(`dude:sample:${id}:journal`, 1);
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    const get = db.transaction('entries').objectStore('entries').get(key);
    return await new Promise((resolve, reject) => {
      get.onsuccess = () => resolve(get.result);
      get.onerror = () => reject(get.error);
    });
  } finally {
    db.close();
  }
}

async function createDatabase(factory: IDBFactory, name: string): Promise<void> {
  const request = factory.open(name, 1);
  request.onupgradeneeded = () => request.result.createObjectStore('x');
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  db.close();
}

async function names(factory: IDBFactory): Promise<string[]> {
  return (await factory.databases()).map(({ name }) => name ?? '').sort();
}

describe('sample storage', () => {
  let factory: IDBFactory;
  let fakeWindow: EventTarget & {
    setInterval: ReturnType<typeof vi.fn>;
    clearInterval: ReturnType<typeof vi.fn>;
    indexedDB?: IDBFactory;
    localStorage?: Storage;
    sessionStorage?: Storage;
  };
  let intervals: { callback: () => void; period: number }[];
  const opened: SampleStorage[] = [];

  const open = async (id: string): Promise<SampleStorage> => {
    const storage = await openSampleStorage(id, factory);
    opened.push(storage);
    return storage;
  };

  beforeEach(() => {
    factory = new IDBFactory();
    intervals = [];
    // The session code replaces window properties with non-configurable ones, so it runs against a stand-in window.
    fakeWindow = Object.assign(new EventTarget(), {
      setInterval: vi.fn((callback: () => void, period: number) => intervals.push({ callback, period })),
      clearInterval: vi.fn(),
    });
    vi.stubGlobal('window', fakeWindow);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.allSettled(opened.splice(0).map((storage) => storage.dispose()));
    vi.unstubAllGlobals();
  });

  describe('journal', () => {
    it('persists writes in three independent areas and replays them when the session is reopened', async () => {
      const id = crypto.randomUUID();
      const first = await open(id);
      first.local.setItem('theme', 'dark');
      first.session.setItem('theme', 'light');
      first.documents.setItem('doc', '{"a":1}');
      await first.flush();

      const second = await open(id);
      expect(second.local.getItem('theme')).toBe('dark');
      expect(second.session.getItem('theme')).toBe('light');
      expect(second.documents.getItem('doc')).toBe('{"a":1}');
      expect(second.local.getItem('doc')).toBeNull();
      expect(second.local.length).toBe(1);
    });

    it('replays removals and clear() as deletions', async () => {
      const id = crypto.randomUUID();
      const first = await open(id);
      first.local.setItem('a', '1');
      first.local.setItem('b', '2');
      first.session.setItem('keep', 'yes');
      await first.flush();
      first.local.removeItem('a');
      first.local.clear();
      await first.flush();

      const second = await open(id);
      expect(second.local.length).toBe(0);
      expect(second.session.getItem('keep')).toBe('yes');
    });

    it('does not replay one session’s journal in another session', async () => {
      const first = await open(crypto.randomUUID());
      first.local.setItem('secret', 'x');
      await first.flush();
      const other = await open(crypto.randomUUID());
      expect(other.local.getItem('secret')).toBeNull();
    });

    it('behaves like Storage: string coercion, key order, null for missing, no-op removal', async () => {
      const storage = await open(crypto.randomUUID());
      storage.local.setItem('n', 5 as unknown as string);
      storage.local.setItem('m', 'x');
      expect(storage.local.getItem('n')).toBe('5');
      expect(storage.local.getItem('absent')).toBeNull();
      expect(storage.local.key(0)).toBe('n');
      expect(storage.local.key(1)).toBe('m');
      expect(storage.local.key(2)).toBeNull();
      storage.local.removeItem('absent');
      expect(storage.local.length).toBe(2);
    });

    it('does not touch the real localStorage or sessionStorage', async () => {
      const before = [localStorage.length, sessionStorage.length];
      const setItem = vi.spyOn(Storage.prototype, 'setItem');
      const storage = await open(crypto.randomUUID());
      storage.local.setItem('probe', '1');
      storage.session.setItem('probe', '1');
      storage.documents.setItem('probe', '1');
      storage.local.removeItem('probe');
      storage.session.clear();
      await storage.flush();
      expect(setItem).not.toHaveBeenCalled();
      expect([localStorage.length, sessionStorage.length]).toEqual(before);
      expect(localStorage.getItem('probe')).toBeNull();
      expect(sessionStorage.getItem('probe')).toBeNull();
    });
  });

  describe('lease', () => {
    it('writes a lease on open, refreshes it on the heartbeat and on pagehide', async () => {
      const id = crypto.randomUUID();
      const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
      const storage = await open(id);
      await storage.flush();
      expect(await readJournal(factory, id, 'lease')).toBe(1_000_000);

      expect(intervals).toHaveLength(1);
      expect(intervals[0].period).toBe(60_000);

      now.mockReturnValue(2_000_000);
      intervals[0].callback();
      await storage.flush();
      expect(await readJournal(factory, id, 'lease')).toBe(2_000_000);

      now.mockReturnValue(3_000_000);
      fakeWindow.dispatchEvent(new Event('pagehide'));
      await storage.flush();
      expect(await readJournal(factory, id, 'lease')).toBe(3_000_000);
    });

    it('keeps the lease out of the Storage façades', async () => {
      const storage = await open(crypto.randomUUID());
      await storage.flush();
      for (const area of [storage.local, storage.session, storage.documents]) expect(area.getItem('lease')).toBeNull();
    });

    it('stops refreshing after dispose', async () => {
      const storage = await open(crypto.randomUUID());
      await storage.dispose();
      expect(fakeWindow.clearInterval).toHaveBeenCalledTimes(1);
      const spy = vi.spyOn(IDBDatabase.prototype, 'transaction');
      intervals[0].callback();
      fakeWindow.dispatchEvent(new Event('pagehide'));
      expect(spy).not.toHaveBeenCalled();
    });
  });

  describe('cleanOrphanedSampleStorage', () => {
    it('removes a session whose lease is older than 24 hours and keeps fresh sessions and other databases', async () => {
      const now = 10 * 24 * HOUR;
      const stale = crypto.randomUUID();
      const fresh = crypto.randomUUID();
      const almost = crypto.randomUUID();
      const date = vi.spyOn(Date, 'now');
      date.mockReturnValue(now - 25 * HOUR);
      const staleStorage = await open(stale);
      date.mockReturnValue(now - 1 * HOUR);
      const freshStorage = await open(fresh);
      date.mockReturnValue(now - 24 * HOUR + 1000);
      const almostStorage = await open(almost);
      await Promise.all([staleStorage.flush(), freshStorage.flush(), almostStorage.flush()]);
      date.mockRestore();

      // Each session also owns a scoped application database.
      staleStorage.expose();
      await createDatabase(fakeWindow.indexedDB!, 'app');
      const unrelated = ['dude-history', 'some-other-app', 'dude:sample:not-a-session-id:journal', `dude:sample:${crypto.randomUUID()}:other`];
      for (const name of unrelated) await createDatabase(factory, name);

      await cleanOrphanedSampleStorage(factory, now);

      const remaining = await names(factory);
      expect(remaining).not.toContain(`dude:sample:${stale}:journal`);
      expect(remaining.filter((name) => name.includes(stale))).toEqual([]);
      expect(remaining).toContain(`dude:sample:${fresh}:journal`);
      expect(remaining).toContain(`dude:sample:${almost}:journal`);
      for (const name of unrelated) expect(remaining).toContain(name);
    });

    it('leaves a journal without an entries store or without a numeric lease alone', async () => {
      const empty = `dude:sample:${crypto.randomUUID()}:journal`;
      const noLease = `dude:sample:${crypto.randomUUID()}:journal`;
      await createDatabase(factory, noLease); // has store "x", not "entries"
      const request = factory.open(empty, 1);
      await new Promise((resolve, reject) => { request.onsuccess = resolve; request.onerror = reject; });
      request.result.close();
      await cleanOrphanedSampleStorage(factory, Number.MAX_SAFE_INTEGER);
      expect(await names(factory)).toEqual([empty, noLease].sort());
    });

    it('ignores databases at a different version', async () => {
      const id = crypto.randomUUID();
      const name = `dude:sample:${id}:journal`;
      const request = factory.open(name, 2);
      request.onupgradeneeded = () => request.result.createObjectStore('entries').put(1, 'lease');
      await new Promise((resolve, reject) => { request.onsuccess = resolve; request.onerror = reject; });
      request.result.close();
      await cleanOrphanedSampleStorage(factory, Number.MAX_SAFE_INTEGER);
      expect(await names(factory)).toEqual([name]);
    });

    it('does nothing where IDBFactory.databases is unavailable', async () => {
      await expect(cleanOrphanedSampleStorage({} as IDBFactory)).resolves.toBeUndefined();
    });
  });

  describe('scoped IndexedDB', () => {
    it('prefixes names per session and lists only that session’s databases without the prefix', async () => {
      const idA = crypto.randomUUID();
      const a = await open(idA);
      a.expose();
      const scopedA = fakeWindow.indexedDB!;
      await createDatabase(scopedA, 'app');
      await createDatabase(scopedA, 'history');
      expect(await names(factory)).toEqual([
        `dude:sample:${idA}:db:app`, `dude:sample:${idA}:db:history`, `dude:sample:${idA}:journal`,
      ]);
      expect((await scopedA.databases()).map(({ name }) => name).sort()).toEqual(['app', 'history']);

      // A second session sees none of A’s databases and cannot delete them through its own factory.
      const holder = fakeWindow;
      vi.stubGlobal('window', Object.assign(new EventTarget(), { setInterval: vi.fn(() => 1), clearInterval: vi.fn() }));
      const b = await open(crypto.randomUUID());
      b.expose();
      const scopedB = (window as unknown as { indexedDB: IDBFactory }).indexedDB;
      expect(await scopedB.databases()).toEqual([]);
      await createDatabase(scopedB, 'app');
      await new Promise((resolve, reject) => {
        const del = scopedB.deleteDatabase('app');
        del.onsuccess = resolve;
        del.onerror = reject;
      });
      vi.stubGlobal('window', holder);
      expect((await scopedA.databases()).map(({ name }) => name).sort()).toEqual(['app', 'history']);
    });

    it('expose() replaces localStorage, sessionStorage and indexedDB with non-configurable scoped values', async () => {
      const storage = await open(crypto.randomUUID());
      storage.expose();
      expect(fakeWindow.localStorage).toBe(storage.local);
      expect(fakeWindow.sessionStorage).toBe(storage.session);
      expect(fakeWindow.indexedDB).toBeDefined();
      expect(fakeWindow.indexedDB).not.toBe(factory);
      expect(() => Object.defineProperty(fakeWindow, 'localStorage', { value: {} })).toThrow(TypeError);
      expect(() => Object.defineProperty(fakeWindow, 'indexedDB', { value: factory })).toThrow(TypeError);
    });

    it('closes connections opened by the scoped factory when disposed', async () => {
      const storage = await open(crypto.randomUUID());
      storage.expose();
      const request = fakeWindow.indexedDB!.open('app', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('x');
      const db = await new Promise<IDBDatabase>((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = reject; });
      expect(db.name).toContain(':db:app');
      await storage.dispose();
      // The delete in dispose would block forever on an open connection; reaching here proves it was closed.
      expect((await names(factory)).filter((name) => name.includes(':db:'))).toEqual([]);
    });
  });

  describe('dispose', () => {
    it('deletes only this session’s namespace', async () => {
      const idA = crypto.randomUUID();
      const idB = crypto.randomUUID();
      const a = await open(idA);
      a.local.setItem('k', 'a');
      a.expose();
      await createDatabase(fakeWindow.indexedDB!, 'app');
      await a.flush();
      vi.stubGlobal('window', Object.assign(new EventTarget(), { setInterval: vi.fn(() => 1), clearInterval: vi.fn() }));
      const b = await open(idB);
      b.local.setItem('k', 'b');
      b.expose();
      await createDatabase((window as unknown as { indexedDB: IDBFactory }).indexedDB, 'app');
      await b.flush();
      await createDatabase(factory, 'dude-history');

      await a.dispose();

      expect(await names(factory)).toEqual([
        'dude-history', `dude:sample:${idB}:db:app`, `dude:sample:${idB}:journal`,
      ].sort());
      expect(b.local.getItem('k')).toBe('b');
    });

    it('is idempotent and silently ignores later writes', async () => {
      const id = crypto.randomUUID();
      const storage = await open(id);
      await storage.dispose();
      await expect(storage.dispose()).resolves.toBeUndefined();
      expect(() => storage.local.setItem('late', '1')).not.toThrow();
      await expect(storage.flush()).resolves.toBeUndefined();
      expect(await names(factory)).toEqual([]);
    });

    it('does not leak data to a session reopened with the same id afterwards', async () => {
      const id = crypto.randomUUID();
      const first = await open(id);
      first.local.setItem('k', 'v');
      await first.flush();
      await first.dispose();
      const second = await open(id);
      expect(second.local.getItem('k')).toBeNull();
    });
  });
});
