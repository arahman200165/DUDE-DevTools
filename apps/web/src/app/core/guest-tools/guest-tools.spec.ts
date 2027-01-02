import { TestBed } from '@angular/core/testing';
import { provideRouter, type ActivatedRouteSnapshot, type RouterStateSnapshot } from '@angular/router';
import { HUB_ADMIN } from '../hub/hub-admin.token';
import { HUB_ADMIN_UNAVAILABLE } from '../hub/hub-admin.port';
import { hubSessionGuard, hubWebOnlyMatch } from '../hub/hub-guards';
import { HUB_NOTIFICATIONS } from '../notifications/notifications.port';
import { PersistenceService } from '../persistence/persistence.service';
import { isGuestTools, setGuestTools } from '../platform/guest-tools-flag';
import { resolveHostKind } from '../platform/host-kind';
import { PlatformService } from '../platform/platform.service';
import { PRESENCE_PORT } from '../presence/presence.port';
import { SAVESPHERE } from '../savesphere/savesphere.token';
import { SYNC_PORT } from '../sync/sync.port';
import { enterGuestTools, isOwnerEntryPath, probeGuestSession } from './guest-boot';
import { GUEST_STORAGE_PREFIX, installGuestStorage } from './guest-storage';

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() { return values.size; },
    key: (index) => [...values.keys()][index] ?? null,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, String(value)),
    removeItem: (key) => void values.delete(key),
    clear: () => values.clear(),
  };
}

function fakeIndexedDb(names: string[]) {
  const opened: string[] = [];
  const deleted: string[] = [];
  const factory = {
    cmp: () => 0,
    databases: async () => names.map((name) => ({ name, version: 1 })),
    open: (name: string) => (opened.push(name), {} as IDBOpenDBRequest),
    deleteDatabase: (name: string) => (deleted.push(name), {} as IDBOpenDBRequest),
  } as IDBFactory;
  return { factory, opened, deleted };
}

function guestWindow() {
  const local = memoryStorage();
  const session = memoryStorage();
  local.setItem('dude-devtools:v1:base64:input', 'owner');
  const idb = fakeIndexedDb(['dude-devtools-history', `${GUEST_STORAGE_PREFIX}dude-devtools-history`]);
  const target = { localStorage: local, sessionStorage: session, indexedDB: idb.factory } as Pick<Window, 'localStorage' | 'sessionStorage' | 'indexedDB'>;
  installGuestStorage(target);
  return { target, local, session, idb };
}

const allKeys = (storage: Storage): string[] => Array.from({ length: storage.length }, (_, i) => storage.key(i)!);

describe('guest storage', () => {
  it('writes every key under the guest prefix and never shows, reads or clears anything else', () => {
    const { target, local, session } = guestWindow();
    expect(target.localStorage.getItem('dude-devtools:v1:base64:input')).toBeNull();
    expect(target.localStorage.length).toBe(0);
    target.localStorage.setItem('a', '1');
    target.localStorage.setItem('b', '2');
    target.sessionStorage.setItem('c', '3');
    expect(allKeys(target.localStorage)).toEqual(['a', 'b']);
    expect(allKeys(local)).toEqual(['dude-devtools:v1:base64:input', 'dude-guest:a', 'dude-guest:b']);
    expect(allKeys(session)).toEqual(['dude-guest:c']);
    target.localStorage.clear();
    expect(allKeys(local)).toEqual(['dude-devtools:v1:base64:input']);
  });

  it('prefixes IndexedDB names and lists only its own databases', async () => {
    const { target, idb } = guestWindow();
    target.indexedDB.open('dude-devtools-history', 1);
    target.indexedDB.deleteDatabase('dude-devtools-savesphere-cache');
    expect(idb.opened).toEqual(['dude-guest:dude-devtools-history']);
    expect(idb.deleted).toEqual(['dude-guest:dude-devtools-savesphere-cache']);
    expect(await target.indexedDB.databases()).toEqual([{ name: 'dude-devtools-history', version: 1 }]);
  });

  it('keeps what the app persists, and Clear data, inside the prefix', () => {
    const { target, local } = guestWindow();
    const spy = vi.spyOn(window, 'localStorage', 'get').mockReturnValue(target.localStorage);
    try {
      TestBed.configureTestingModule({});
      const persistence = TestBed.inject(PersistenceService);
      persistence.signal('base64', 'guestDraft', 'local', '').set('typed by a guest');
      TestBed.tick();
      const added = allKeys(local).filter((key) => key !== 'dude-devtools:v1:base64:input');
      expect(added.length).toBeGreaterThan(0);
      expect(added.filter((key) => !key.startsWith(GUEST_STORAGE_PREFIX))).toEqual([]);
      persistence.clearAll();
      expect(local.getItem('dude-devtools:v1:base64:input')).toBe('owner');
    } finally {
      spy.mockRestore();
    }
  });
});

describe('entering guest tools mode', () => {
  afterEach(() => setGuestTools(false));

  const answer = (status: number, body: unknown) => vi.fn<typeof fetch>(async () => new Response(JSON.stringify(body), { status }));

  it('needs a live guest session: a refusal, sharing off or no answer is not one', async () => {
    expect(await probeGuestSession(answer(200, { guest: { displayName: 'Sam' }, csrfToken: 't' }))).toBe(true);
    expect(await probeGuestSession(answer(401, {}))).toBe(false);
    expect(await probeGuestSession(answer(403, {}))).toBe(false);
    expect(await probeGuestSession(answer(200, {}))).toBe(false);
    expect(await probeGuestSession(vi.fn<typeof fetch>(async () => { throw new TypeError('offline'); }))).toBe(false);
  });

  it('renames storage before it sets the flag, and does neither without a session', async () => {
    const install = vi.fn(() => expect(isGuestTools()).toBe(false));
    expect(await enterGuestTools(answer(401, {}), install)).toBe(false);
    expect(install).not.toHaveBeenCalled();
    expect(isGuestTools()).toBe(false);
    expect(await enterGuestTools(answer(200, { guest: {} }), install)).toBe(true);
    expect(install).toHaveBeenCalledOnce();
    expect(isGuestTools()).toBe(true);
  });
});

describe('owner entry paths', () => {
  it('keeps the Hub root and /hub/ pages out of guest tools, and nothing else', () => {
    expect(['/', '/hub/sign-in', '/hub/recover'].map(isOwnerEntryPath)).toEqual([true, true, true]);
    expect(['/app', '/tools/base64', '/hubble'].map(isOwnerEntryPath)).toEqual([false, false, false]);
  });
});

describe('owner surfaces in guest tools mode', () => {
  it('are all absent, as on the public web build', async () => {
    const hostKind = resolveHostKind(false, 'hub', true);
    expect(hostKind).toBe('web-standalone');
    expect(resolveHostKind(false, 'hub', false)).toBe('hub-web');
    TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: PlatformService, useValue: { hostKind, isDesktop: () => false } }] });
    await expect(TestBed.inject(HUB_ADMIN).status()).rejects.toMatchObject({ code: HUB_ADMIN_UNAVAILABLE });
    expect(TestBed.inject(SAVESPHERE).available).toBe(false);
    expect(TestBed.inject(SYNC_PORT)).toBeNull();
    expect(TestBed.inject(HUB_NOTIFICATIONS)).toBeNull();
    expect(TestBed.inject(PRESENCE_PORT)).toBeNull();
    let guarded: unknown;
    TestBed.runInInjectionContext(() => {
      expect(hubWebOnlyMatch({} as never, [], {} as never)).toBe(false);
      guarded = hubSessionGuard({} as ActivatedRouteSnapshot, { url: '/app' } as RouterStateSnapshot);
    });
    expect(await guarded).toBe(true);
  });
});
