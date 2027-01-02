import { bootstrapApplication } from '@angular/platform-browser';
import { findSettingDefinition } from '@dude-devtools/persistence';
import './app/core/platform/engine-host.adapter';
import { appConfig, buildAppConfig } from './app/app.config';
import { App } from './app/app';
import { BUILD_HOST } from './app/core/platform/host-flag';
import { isGuestTools } from './app/core/platform/guest-tools-flag';
import { currentPlatformBridge } from './app/core/platform/platform-bridge.adapter';
import { installLocalBackend } from './app/core/persistence/local-backend-registry';
import { createDegradedMemoryBackend, createDeviceKvBackend } from './app/core/persistence/device-store/device-kv-backend';
import { loadBootSnapshot, provideBootSnapshot, type BootSnapshot } from './app/core/persistence/device-store/boot-snapshot';
import { importRendererLegacyStorage } from './app/core/persistence/device-store/renderer-legacy-import';
import { isHubSampleRenderer, isSampleRenderer } from './app/core/platform/sample-host';
import { scheduleSampleCleanup } from './app/core/sample-data/sample-launch';

const LEGACY_IMPORT_TIMEOUT_MS = 3000;

/**
 * Desktop: hydrate the Device Store and install it as the `local` backend BEFORE bootstrap, so
 * AppearanceService and every PersistenceService.signal initialise from the hydrated cache. This is
 * deliberately not an app initializer: those run concurrently and would race AppearanceService.
 */
async function prepareLocalStorage(): Promise<BootSnapshot> {
  const bridge = currentPlatformBridge();
  const snapshot = await loadBootSnapshot(bridge);
  if (!bridge?.store) return snapshot;

  if (snapshot.boot?.status === 'ready' && !snapshot.degradedReason) {
    const backend = createDeviceKvBackend(snapshot.boot, bridge.store, {
      immediate: (namespace, key) => findSettingDefinition(namespace, key)?.journal === true,
    });
    installLocalBackend(backend);
    try {
      await Promise.race([
        importRendererLegacyStorage(backend),
        new Promise<void>((resolve) => setTimeout(resolve, LEGACY_IMPORT_TIMEOUT_MS)),
      ]);
    } catch (error) {
      console.warn('[DUDE-DevTools] renderer legacy import failed', error);
    }
    return snapshot;
  }

  // Hydration failed or timed out: run from memory so the UI works, and tell the user changes are not saved.
  console.warn(`[DUDE-DevTools] device store unavailable (${snapshot.degradedReason ?? 'unknown'}); changes will not be saved.`);
  installLocalBackend(createDegradedMemoryBackend());
  return { boot: snapshot.boot, degradedReason: snapshot.degradedReason ?? 'unavailable' };
}

/**
 * Hub-served web only (`hub` build, no desktop bridge): attach to the Hub and install the Hub-backed `local` backend before
 * bootstrap. A dynamic import, so the Pages and desktop bundles never load any of it (nor the Hub client).
 */
async function prepareHubWeb() {
  if (BUILD_HOST !== 'hub' || currentPlatformBridge()) return null;
  const [{ bootHubWeb }, runtime] = await Promise.all([import('./app/core/hub-web/hub-web-boot'), import('./app/core/hub-web/hub-web-runtime')]);
  return { result: await bootHubWeb(), runtime };
}

async function start(): Promise<void> {
  if (isSampleRenderer()) {
    const { prepareNativeSample, prepareSimulationSample, showSampleError } = await import('./app/core/sample-data/sample-bootstrap');
    try {
      if (currentPlatformBridge()) throw new Error('Launch the isolated sample window from Settings → Sample Data.');
      const native = await prepareNativeSample();
      if (!native && isHubSampleRenderer()) throw new Error('Open the linked Hub window from its desktop sample session.');
      const providers = native?.providers ?? await prepareSimulationSample();
      if (!providers) return;
      const hub = native?.linkedHub ? await prepareHubWeb() : null;
      if (native?.linkedHub && (!hub?.result.boot || hub.result.mode === 'blocked')) throw new Error('The temporary Hub session could not attach. Reopen it from the desktop sample.');
      const appRef = await bootstrapApplication(App, { ...appConfig, providers: [...appConfig.providers, ...providers, ...(hub ? hub.runtime.hubWebProviders(hub.result) : [])] });
      if (hub) hub.runtime.startHubWebRuntime(appRef, hub.result);
      if (native && !native.linkedHub) await window.dudeSampleSession?.ready();
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Launch a fresh sample session from the original workspace.';
      showSampleError(message);
      await window.dudeSampleSession?.ready(message).catch(() => undefined);
    }
    return;
  }
  scheduleSampleCleanup();
  let hub = await prepareHubWeb();
  if (hub?.result.mode === 'blocked') {
    // The Hub is transferred or older than this browser's record (PD-071): show only the notice, never the app.
    await hub.runtime.showAuthorityGate(hub.result);
    return;
  }
  // Guest tools mode (32-SS6, PD-278): only when the owner session check answered 401, and never on the Hub's root or the owner's `/hub/` pages, so a guest cookie cannot keep the owner from signing in. Nothing of the Hub web attaches.
  if (hub?.result.ownerUnauthenticated) {
    const { enterGuestTools, isOwnerEntryPath } = await import('./app/core/guest-tools/guest-boot');
    if (!isOwnerEntryPath(location.pathname) && (await enterGuestTools())) hub = null;
  }
  const snapshot = await prepareLocalStorage();
  const config = isGuestTools() ? buildAppConfig() : appConfig;
  const providers = [...config.providers, provideBootSnapshot(snapshot), ...(hub ? hub.runtime.hubWebProviders(hub.result) : [])];
  const appRef = await bootstrapApplication(App, { ...config, providers });
  if (hub) hub.runtime.startHubWebRuntime(appRef, hub.result);
}

start().catch((err) => console.error(err));
