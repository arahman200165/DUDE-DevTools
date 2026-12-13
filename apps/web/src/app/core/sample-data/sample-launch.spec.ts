import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SampleRecipe } from '@dude-devtools/sample-data';
import { IDBFactory } from 'fake-indexeddb';
import { SAMPLE_LAUNCH_FRAGMENT, SAMPLE_SESSION_PARAM, sampleSessionId } from '../platform/sample-host';
import { launchSampleSession, noteSampleStorage, sampleLaunchUrl, scheduleSampleCleanup } from './sample-launch';

type FakeChild = {
  sessionStorage: { clear: ReturnType<typeof vi.fn> };
  opener: unknown;
  location: { replace: ReturnType<typeof vi.fn> };
  close: ReturnType<typeof vi.fn>;
};

function fakeChild(overrides: Partial<FakeChild> = {}): FakeChild {
  return {
    sessionStorage: { clear: vi.fn() },
    opener: {},
    location: { replace: vi.fn() },
    close: vi.fn(),
    ...overrides,
  };
}

describe('sample launch', () => {
  // The launcher only serializes the recipe, so a structural stand-in is enough here.
  const recipe = { preset: 'new-user', seed: 7, quantities: { pipelines: 3 }, label: 'caf\u00e9 & "quotes" #1' } as unknown as SampleRecipe;

  beforeEach(() => localStorage.clear());

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    delete (window as { dude?: unknown }).dude;
    localStorage.clear();
  });

  describe('sampleLaunchUrl', () => {
    it('puts a fresh session id in the query and the recipe in the hash fragment', () => {
      const url = sampleLaunchUrl('https://dudetools.top/app?old=1#/tools/x', recipe);
      expect(url.origin + url.pathname).toBe('https://dudetools.top/app');
      expect([...url.searchParams.keys()]).toEqual([SAMPLE_SESSION_PARAM]);
      expect(sampleSessionId(url.href)).not.toBeNull();
      expect(url.hash.startsWith(SAMPLE_LAUNCH_FRAGMENT)).toBe(true);
      const encoded = url.hash.slice(SAMPLE_LAUNCH_FRAGMENT.length);
      expect(encoded).not.toMatch(/[{}"\s]/);
      expect(JSON.parse(decodeURIComponent(encoded))).toEqual(JSON.parse(JSON.stringify(recipe)));
    });

    it('uses a different session id each time', () => {
      const ids = new Set(Array.from({ length: 5 }, () => sampleLaunchUrl('https://dudetools.top/', recipe).searchParams.get(SAMPLE_SESSION_PARAM)));
      expect(ids.size).toBe(5);
    });
  });

  describe('launchSampleSession', () => {
    it('hands the recipe to the desktop bridge when one exists, without opening a window', async () => {
      const launch = vi.fn().mockResolvedValue(undefined);
      (window as { dude?: unknown }).dude = { sampleData: { launch } };
      const open = vi.spyOn(window, 'open');
      await launchSampleSession('simulation', recipe, 'req-1');
      expect(launch).toHaveBeenCalledWith('req-1', 'simulation', JSON.stringify(recipe));
      expect(open).not.toHaveBeenCalled();
    });

    it('refuses a Hub sample outside the desktop app before opening a tab', async () => {
      const open = vi.spyOn(window, 'open');
      await expect(launchSampleSession('hub', recipe, 'req-2')).rejects.toThrow(/desktop app/);
      expect(open).not.toHaveBeenCalled();
    });

    it('reports a blocked pop-up with an actionable message and does not mark storage for cleanup', async () => {
      vi.spyOn(window, 'open').mockReturnValue(null);
      await expect(launchSampleSession('simulation', recipe, 'req-3')).rejects.toThrow(/blocked the sample tab.*pop-ups/i);
      expect(localStorage.getItem('dude:sample:cleanup')).toBeNull();
    });

    it('opens about:blank, clears the inherited session storage, detaches the opener, then navigates to the launch URL', async () => {
      const child = fakeChild();
      const order: string[] = [];
      child.sessionStorage.clear.mockImplementation(() => order.push('clear'));
      child.location.replace.mockImplementation(() => order.push('replace'));
      const open = vi.spyOn(window, 'open').mockReturnValue(child as unknown as Window);
      await launchSampleSession('simulation', recipe, 'req-4');

      expect(open).toHaveBeenCalledWith('about:blank', '_blank');
      expect(order).toEqual(['clear', 'replace']);
      expect(child.opener).toBeNull();
      const target = new URL(child.location.replace.mock.calls[0][0] as string);
      expect(sampleSessionId(target.href)).not.toBeNull();
      expect(target.hash.startsWith(SAMPLE_LAUNCH_FRAGMENT)).toBe(true);
      expect(child.close).not.toHaveBeenCalled();
      expect(localStorage.getItem('dude:sample:cleanup')).toBe('true');
    });

    it('closes the tab and explains when storage cannot be isolated', async () => {
      const child = fakeChild({ sessionStorage: { clear: vi.fn(() => { throw new DOMException('denied', 'SecurityError'); }) } });
      vi.spyOn(window, 'open').mockReturnValue(child as unknown as Window);
      await expect(launchSampleSession('simulation', recipe, 'req-5')).rejects.toThrow(/could not isolate storage/);
      expect(child.close).toHaveBeenCalledTimes(1);
      expect(child.location.replace).not.toHaveBeenCalled();
    });

    it('closes the tab when the navigation itself throws', async () => {
      const child = fakeChild();
      child.location.replace.mockImplementation(() => { throw new Error('nope'); });
      vi.spyOn(window, 'open').mockReturnValue(child as unknown as Window);
      await expect(launchSampleSession('simulation', recipe, 'req-6')).rejects.toThrow(/could not isolate storage/);
      expect(child.close).toHaveBeenCalledTimes(1);
    });
  });

  describe('noteSampleStorage', () => {
    it('records that sample databases may exist', () => {
      noteSampleStorage();
      expect(localStorage.getItem('dude:sample:cleanup')).toBe('true');
    });

    it('survives Web Storage being unavailable', () => {
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
      expect(() => noteSampleStorage()).not.toThrow();
    });
  });

  describe('scheduleSampleCleanup', () => {
    let scheduled: { callback: () => void; delay: number }[];

    beforeEach(() => {
      scheduled = [];
      const real = window.setTimeout.bind(window);
      // Capture only the 5 second cleanup timer; let everything else (fake-indexeddb internals) run normally.
      vi.spyOn(window, 'setTimeout').mockImplementation(((callback: () => void, delay?: number, ...args: unknown[]) => {
        if (delay === 5000) { scheduled.push({ callback, delay }); return 0; }
        return real(callback, delay, ...args);
      }) as typeof window.setTimeout);
    });

    it('schedules nothing when no sample tab has ever been launched', () => {
      vi.stubGlobal('indexedDB', new IDBFactory());
      scheduleSampleCleanup();
      expect(scheduled).toEqual([]);
    });

    it('schedules nothing where indexedDB.databases is unavailable', () => {
      noteSampleStorage();
      vi.stubGlobal('indexedDB', {});
      scheduleSampleCleanup();
      expect(scheduled).toEqual([]);
    });

    it('schedules nothing when Web Storage throws', () => {
      vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new DOMException('denied', 'SecurityError'); });
      vi.stubGlobal('indexedDB', new IDBFactory());
      expect(() => scheduleSampleCleanup()).not.toThrow();
      expect(scheduled).toEqual([]);
    });

    it('after 5 seconds removes sample sessions whose lease expired and keeps the rest', async () => {
      const factory = new IDBFactory();
      vi.stubGlobal('indexedDB', factory);
      const stale = `dude:sample:${crypto.randomUUID()}:journal`;
      const fresh = `dude:sample:${crypto.randomUUID()}:journal`;
      for (const [name, lease] of [[stale, 1], [fresh, Date.now()]] as const) {
        const request = factory.open(name, 1);
        request.onupgradeneeded = () => request.result.createObjectStore('entries').put(lease, 'lease');
        await new Promise((resolve, reject) => { request.onsuccess = resolve; request.onerror = reject; });
        request.result.close();
      }
      noteSampleStorage();
      scheduleSampleCleanup();
      expect(scheduled).toHaveLength(1);
      expect(scheduled[0].delay).toBe(5000);

      scheduled[0].callback();
      await vi.waitFor(async () => expect((await factory.databases()).map(({ name }) => name)).toEqual([fresh]));
    });

    it('swallows a failing cleanup', async () => {
      const databases = vi.fn().mockRejectedValue(new Error('broken'));
      vi.stubGlobal('indexedDB', { databases });
      noteSampleStorage();
      scheduleSampleCleanup();
      scheduled[0].callback();
      await vi.waitFor(() => expect(databases).toHaveBeenCalled());
    });
  });
});
