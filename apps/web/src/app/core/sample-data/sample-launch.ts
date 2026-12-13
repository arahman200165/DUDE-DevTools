import type { SampleMode, SampleRecipe } from '@dude-devtools/sample-data';
import { currentPlatformBridge } from '../platform/platform-bridge.adapter';
import { SAMPLE_LAUNCH_FRAGMENT, SAMPLE_SESSION_PARAM } from '../platform/sample-host';

const CLEANUP_KEY = 'dude:sample:cleanup';

export function noteSampleStorage(): void {
  try { localStorage.setItem(CLEANUP_KEY, 'true'); } catch { /* The journal can work without Web Storage. */ }
}

export function scheduleSampleCleanup(): void {
  try {
    if (localStorage.getItem(CLEANUP_KEY) === null || !indexedDB.databases) return;
  } catch { return; }
  window.setTimeout(() => {
    void import('./sample-storage').then(({ cleanOrphanedSampleStorage }) => cleanOrphanedSampleStorage(indexedDB)).catch(() => undefined);
  }, 5000);
}

export function sampleLaunchUrl(base: string, recipe: SampleRecipe): URL {
  const url = new URL(base);
  url.search = '';
  url.searchParams.set(SAMPLE_SESSION_PARAM, crypto.randomUUID());
  url.hash = SAMPLE_LAUNCH_FRAGMENT + encodeURIComponent(JSON.stringify(recipe));
  return url;
}

export async function launchSampleSession(mode: SampleMode, recipe: SampleRecipe, requestId: string): Promise<void> {
  const native = currentPlatformBridge()?.sampleData;
  if (native) {
    await native.launch(requestId, mode, JSON.stringify(recipe));
    return;
  }
  if (mode === 'hub') throw new Error('Open Settings in the Windows desktop app to use an installed Hub.');
  const child = window.open('about:blank', '_blank');
  if (!child) throw new Error('The browser blocked the sample tab. Allow pop-ups for DUDE and try again.');
  try {
    // A new tab with an opener starts with a copy of its session storage. Clear that copy before loading DUDE.
    child.sessionStorage.clear();
    child.opener = null;
    noteSampleStorage();
    child.location.replace(sampleLaunchUrl(document.baseURI, recipe).href);
  } catch {
    child.close();
    throw new Error('DUDE could not isolate storage in the sample tab. Check the browser’s storage settings and try again.');
  }
}
