import { expect, type Page } from '@playwright/test';

/*
 * Shared helpers for the Sample Data Generator (Quick Simulation) acceptance specs. Selectors are role/label based
 * and taken from the real templates in apps/web/src/app/shell/settings/sections/sample-data-settings.html and
 * apps/web/src/app/shell/sample-data/sample-session-badge.html.
 */

/** Every Quick Simulation database is `dude:sample:<uuid>:journal` or `dude:sample:<uuid>:db:<name>`. */
export const SAMPLE_DATABASE_PREFIX = 'dude:sample:';
/** Written to the OPENER's localStorage by `noteSampleStorage()` so a later startup can clean abandoned journals. */
export const SAMPLE_CLEANUP_MARKER = 'dude:sample:cleanup';

export interface OriginSnapshot {
  local: Record<string, string>;
  session: Record<string, string>;
  /** Names of databases that are not sample databases, sorted. */
  ordinaryDatabases: string[];
  /** Names of `dude:sample:*` databases, sorted. */
  sampleDatabases: string[];
  /** Serialised key/value content of every ordinary database store (blobs and buffers reduced to their byte size). */
  ordinaryContents: Record<string, string>;
}

/** Reads the origin's web storage and IndexedDB as seen by `page` (the ordinary, non-sample tab). */
export async function snapshotOrigin(page: Page): Promise<OriginSnapshot> {
  return page.evaluate(async (samplePrefix) => {
    const dump = (storage: Storage): Record<string, string> => {
      const out: Record<string, string> = {};
      const keys: string[] = [];
      for (let i = 0; i < storage.length; i++) keys.push(storage.key(i)!);
      for (const key of keys.sort()) out[key] = storage.getItem(key) ?? '';
      return out;
    };
    const replacer = (_key: string, value: unknown): unknown => {
      if (value instanceof Blob) return `blob:${value.size}`;
      if (value instanceof ArrayBuffer) return `bytes:${value.byteLength}`;
      if (ArrayBuffer.isView(value)) return `view:${value.byteLength}`;
      return value;
    };
    const openDatabase = (name: string): Promise<IDBDatabase | null> =>
      new Promise((resolve) => {
        const request = indexedDB.open(name);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => resolve(null);
        request.onblocked = () => resolve(null);
      });
    const readStore = (db: IDBDatabase, store: string): Promise<string> =>
      new Promise((resolve) => {
        try {
          const tx = db.transaction(store, 'readonly');
          const objectStore = tx.objectStore(store);
          const keys = objectStore.getAllKeys();
          const values = objectStore.getAll();
          tx.oncomplete = () => resolve(JSON.stringify({ keys: keys.result, values: values.result }, replacer));
          tx.onerror = () => resolve('unreadable');
          tx.onabort = () => resolve('unreadable');
        } catch {
          resolve('unreadable');
        }
      });

    const names = ((await indexedDB.databases()).map((d) => d.name ?? '')).sort();
    const ordinary = names.filter((name) => !name.startsWith(samplePrefix));
    const contents: Record<string, string> = {};
    for (const name of ordinary) {
      const db = await openDatabase(name);
      if (!db) {
        contents[name] = 'unopenable';
        continue;
      }
      try {
        for (const store of Array.from(db.objectStoreNames).sort()) contents[`${name}/${store}`] = await readStore(db, store);
      } finally {
        db.close();
      }
    }
    return {
      local: dump(localStorage),
      session: dump(sessionStorage),
      ordinaryDatabases: ordinary,
      sampleDatabases: names.filter((name) => name.startsWith(samplePrefix)),
      ordinaryContents: contents,
    };
  }, SAMPLE_DATABASE_PREFIX);
}

/** Drops the one opener-side localStorage key that launching a session is allowed to add. */
export function withoutCleanupMarker(local: Record<string, string>): Record<string, string> {
  const { [SAMPLE_CLEANUP_MARKER]: _marker, ...rest } = local;
  return rest;
}

export async function sampleDatabaseNames(page: Page): Promise<string[]> {
  return (await snapshotOrigin(page)).sampleDatabases;
}

/** Settings > General: opt in, then open Settings > Sample Data. */
export async function openSampleSettings(page: Page): Promise<void> {
  await page.goto('/settings/general');
  const enabled = page.getByRole('checkbox', { name: 'Enable sample data generator' });
  await expect(enabled).not.toBeChecked();
  await enabled.check();
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('link', { name: /^Sample Data/ }).click();
  await expect(page).toHaveURL(/\/settings\/sample-data$/);
  await page.getByRole('radio', { name: 'Quick Simulation' }).check();
}

/** Picks a scenario by its visible label (for example `Stress Test`). */
export async function chooseScenario(page: Page, label: string): Promise<void> {
  await page.getByRole('combobox', { name: /^Scenario/ }).selectOption({ label });
}

/** Clicks Launch and returns the new sample tab without waiting for it to finish generating. */
export async function launchSamplePopup(page: Page): Promise<Page> {
  const popupPromise = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Launch sample session' }).click();
  const samplePage = await popupPromise;
  await expect(samplePage).toHaveURL(/[?&]dude-sample=[0-9a-f-]{36}/);
  return samplePage;
}

export function sampleBadge(samplePage: Page) {
  return samplePage.locator('app-sample-session-badge').getByText('Sample', { exact: true });
}

/** Launches and waits until the Sample badge shows, that is, generation and seeding have finished. */
export async function launchSample(page: Page, options: { scenario?: string; readyTimeout?: number } = {}): Promise<Page> {
  if (options.scenario) await chooseScenario(page, options.scenario);
  const samplePage = await launchSamplePopup(page);
  await expect(sampleBadge(samplePage)).toBeVisible({ timeout: options.readyTimeout ?? 60_000 });
  return samplePage;
}

/** Badge menu > Exit and discard > Confirm discard. Waits until the sample tab has closed or shows the ended panel. */
export async function discardSample(samplePage: Page): Promise<void> {
  await sampleBadge(samplePage).click();
  await samplePage.getByRole('button', { name: 'Exit and discard' }).click();
  await samplePage.getByRole('button', { name: 'Confirm discard' }).click();
  await expect
    .poll(async () => samplePage.isClosed() || (await samplePage.getByRole('heading', { name: 'Sample session ended' }).isVisible().catch(() => false)))
    .toBe(true);
}

/** Sidebar > SaveSphere, then wait for the item list. */
export async function openSaveSphere(samplePage: Page): Promise<void> {
  await samplePage.getByRole('link', { name: 'SaveSphere', exact: true }).click();
  // The search box keeps its text across navigation; while it is filled the list is 'Matching items', so clear it first.
  const search = samplePage.getByRole('searchbox', { name: 'Search notes and files' });
  await expect(search).toBeVisible({ timeout: 30_000 });
  if ((await search.inputValue()) !== '') await samplePage.getByRole('button', { name: 'Clear search' }).click();
  await expect(samplePage.getByRole('list', { name: 'Items', exact: true })).toBeVisible({ timeout: 30_000 });
}

/** Types into the SaveSphere search box and waits for the result list. Returns that list. */
export async function searchSaveSphere(samplePage: Page, text: string) {
  const search = samplePage.getByRole('searchbox', { name: 'Search notes and files' });
  await search.fill(text);
  const results = samplePage.getByRole('list', { name: 'Matching items' });
  await expect(results).toBeVisible({ timeout: 30_000 });
  return results;
}
