import { app, BrowserWindow } from 'electron';
import './engine-host.adapter';
import { join, resolve } from 'node:path';
import { APP_BASE_URL, installAppProtocol, registerAppSchemePrivileges } from './app-protocol';
import { registerFsHandlers } from './fs-bridge';
import { loadRememberedGrants } from './fs-grants';
import { registerFsJobHandlers, stopFsWorker } from './fs-jobs-bridge';
import { registerMutationHandlers } from './fs-mutation';
import { registerSnapshotHandlers } from './fs-snapshots';
import { loadFolderWatches, registerFolderWatchHandlers, setFolderWatchTrayUpdater, stopFolderWatches } from './fs-watch-service';
import { registerNetworkHandlers, cancelAllNetworkJobs } from './network-bridge';
import { registerSysHandlers } from './sys-bridge';
import { cancelAllPowerShellRuns, registerPowerShellWorkbenchHandlers } from './powershell-workbench';
import { registerSysMutationHandlers } from './sys-mutation';
import { cancelAllBundles, registerSysBundleHandlers } from './sys-bundle';
import { registerRuntimeProbeHandlers } from './runtime-probe';
import { registerSysSnapshotHandlers } from './sys-snapshots';
import { registerElevationHandlers } from './elevation-bridge';
import { stopSysHelper } from './sys-helper';
import { registerWatchHandlers, stopWatchScheduler, setTrayUpdater } from './network-watch';
import { updateFolderWatchTray, updateWatchTray } from './tray';
import { registerSecretsHandlers } from './secrets-bridge';
import { registerLlmHandlers } from './llm-bridge';
import { registerAiProviderHandlers } from './ai-provider-config';
import { createTray, isAppQuitting, registerShellChromeHandlers, setTrayQuickCapture } from './tray';
import { registerHotkeyHandlers, unregisterAllHotkeys } from './hotkey-bridge';
import { registerSmartPasteHotkey, registerSmartPasteRenderer } from './smart-paste-hotkey';
import { registerNotificationHandlers } from './notifications-bridge';
import { closeAllFileWatches, registerFileWatchHandlers } from './file-watch-bridge';
import { registerCollabHandlers, stopCollabServerOnQuit } from './collab-bridge';
import { checkForUpdatesOnStartup, registerUpdateHandlers } from './update-bridge';
import { getDesktopPreferences, loadDesktopPreferences, registerDesktopPreferencesHandlers } from './desktop-preferences';
import { initialWindowBounds, trackWindowBounds } from './window-state';
import { enqueueCommandLine, registerOpenHandlers } from './open-bridge';
import { enqueueDeepLinkArguments, extractDeepLinkArgument, registerDeepLinkHandlers } from './deep-link-bridge';
import { registerExternalLinkHandlers } from './external-link-bridge';
import { registerDeviceInfoHandlers } from './device-info-bridge';
import { applyNativeThemeSource, loadNativeAppearance, registerAppearanceBridge } from './appearance-bridge';
import { registerNativeMenu, sendMenuAction } from './native-menu';
import { registerQuickLauncherHotkey, registerQuickLauncherRenderer } from './quick-launcher';
import { isAllowedRendererNavigation } from './navigation-guard';
import { registerSampleWindows } from './sample-windows';
import { checkAndMarkLaunch, markCleanExit } from './crash-detection';
import { currentAppInfo, deviceCapabilities, startDeviceAgent } from './device-store/agent-host';
import { getAgentBackground } from './device-store/agent-background';
import { registerAgentHandlers } from './device-store/agent-bridge';
import { registerHubHandlers } from './device-store/hub-bridge';
import { registerOwnerBridgeHandlers } from './device-store/owner-bridge';
import { registerStandbyHandlers } from './device-store/standby-bridge';
import { registerSaveSphereHandlers } from './device-store/savesphere-bridge';
import { registerSaveSphereAttachHandlers } from './device-store/savesphere-attach-bridge';
import { registerCaptureHandlers } from './device-store/capture-bridge';
import { registerFolderImportHandlers } from './savesphere-import/folder-import-bridge';
import { registerPackageHandlers } from './savesphere-package/package-bridge';
import { registerMirrorHandlers } from './savesphere-mirror/mirror-bridge';
import { registerEditorHandlers } from './savesphere-editor/editor-bridge';
import { destroyQuickCapture, prewarmQuickCapture, registerQuickCaptureHandlers, registerQuickCaptureHotkey, summonQuickCapture, unregisterQuickCaptureHotkey } from './quick-capture/quick-capture';
import { installHubNotificationToasts } from './hub-notification-toasts';
import { installSaveSphereNotifyToasts } from './savesphere-notify-toasts';
import { registerSaveSphereVaultHandlers } from './savesphere-vault-ipc';
import { registerSyncHandlers } from './device-store/sync-bridge';
import { registerPresenceHandlers } from './device-store/presence-bridge';
import { registerCollabHubHandlers } from './collab-hub-bridge';
import { installQuitCoordinator } from './device-store/quit-coordinator';
import { getDeviceStoreHost, setDeviceStoreHost } from './device-store/store-client';
import { startStoreMaintenance } from './device-store/store-maintenance';
import { importLegacyUserData } from './device-store/legacy-import';
import { registerDeviceStoreHandlers } from './device-store/store-bridge';
import { defaultStoreResetDeps, registerStoreResetHandlers } from './device-store/store-reset';
import { markPerf } from './perf-log';

// Must run before app ready: the privileged scheme gives the renderer a stable secure origin.
registerAppSchemePrivileges();

const DEV_SERVER_URL = process.env['DUDE_ELECTRON_DEV_SERVER_URL'];
let primaryWindow: BrowserWindow | null = null;
let closeSampleWindows: (() => Promise<void>) | undefined;

async function resolveWindowUrl(): Promise<string> {
  if (DEV_SERVER_URL) {
    return DEV_SERVER_URL;
  }
  // `__dirname` here is always `dist/electron` (esbuild's outdir), sibling to
  // `dist/dude-devtools/browser` — not `app.getAppPath()`, which resolves to the
  // entry script's own directory (not the repo root) when Electron is
  // launched with a direct file path (`electron dist/electron/main.js`)
  // rather than a project directory.
  const browserDistRoot = join(__dirname, '../dude-devtools/browser');
  installAppProtocol(browserDistRoot);
  return APP_BASE_URL;
}

/** The renderer's base URL once the window has one (the vault IPC checks the sender frame against it). */
let rendererBaseUrl: string | null = null;

async function createWindow(wasRestoredAfterCrash: boolean): Promise<void> {
  markPerf('createWindow-start');
  const preferences = getDesktopPreferences();
  // Neither depends on the other -- start both now instead of waiting on bounds resolution
  // (reads window-bounds.json + queries connected displays) before even installing the app
  // protocol, since window construction below only ever needs `bounds`.
  const boundsPromise = initialWindowBounds();
  const baseUrlPromise = resolveWindowUrl();
  const nativeAppearancePromise = loadNativeAppearance();
  const bounds = await boundsPromise;
  const nativeAppearance = await nativeAppearancePromise;
  applyNativeThemeSource(nativeAppearance);
  markPerf('bounds-resolved');
  const shouldShowOnLaunch =
    !preferences.launchMinimized || process.argv.includes('--open-with-dude') || !!extractDeepLinkArgument(process.argv);
  const window = new BrowserWindow({
    ...bounds,
    backgroundColor: nativeAppearance.background,
    // Created hidden and shown on 'ready-to-show' below instead of showing immediately, so the
    // window never displays a blank/white frame before its first real paint.
    show: false,
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // A static, preload-computed flag (Phase 25 Item 6) -- passed this way (not IPC) so it's
      // known synchronously at preload time, the same way `platform.isDesktop` already is.
      additionalArguments: [`--dude-was-restored-after-crash=${wasRestoredAfterCrash}`],
    },
  });
  primaryWindow = window;
  window.once('closed', () => { if (primaryWindow === window) primaryWindow = null; });

  // Stage 5: closing the window hides it to the tray instead of quitting —
  // `isAppQuitting()` (set via `before-quit`) is what allows a real close.
  window.on('close', (event) => {
    if (!isAppQuitting() && getDesktopPreferences().closeToTray) {
      event.preventDefault();
      window.hide();
    }
  });

  window.once('ready-to-show', () => {
    markPerf('ready-to-show');
    if (shouldShowOnLaunch) window.show();
  });

  // The tray's "Quick capture" and "Open inbox" (32-SS3, PD-188). Registered before the tray is built so its first menu already has them.
  setTrayQuickCapture({ open: () => { void summonQuickCapture(); } });
  createTray(window);
  setTrayUpdater(updateWatchTray);
  setFolderWatchTrayUpdater(updateFolderWatchTray);
  trackWindowBounds(window);
  registerDesktopPreferencesHandlers(window);
  registerOpenHandlers(window);
  registerDeepLinkHandlers(window);
  registerExternalLinkHandlers(window);
  registerDeviceInfoHandlers(window);
  registerDeviceStoreHandlers(window);
  registerAgentHandlers(window);
  registerHubHandlers(window);
  registerOwnerBridgeHandlers(window);
  // OS notifications for live Hub notifications (PD-110): raised here, not in the renderer, so they work while the window is hidden in the tray.
  installHubNotificationToasts(window, getDeviceStoreHost);
  // SaveSphere reminder toasts (32-SS5, Milestone 1040, PD-260): the Agent decides what is due and asks main to raise one content-free toast; a click opens the app at a validated path.
  installSaveSphereNotifyToasts(window, getDeviceStoreHost);
  registerSyncHandlers(window);
  registerPresenceHandlers(window);
  registerStandbyHandlers(window);
  registerSaveSphereAttachHandlers(window);
  registerSaveSphereHandlers(window);
  // Desktop capture (32-SS3, Milestone 901): the DUDE-DevTools window's queue bridge and the quick-capture window (its own preload and page; created hidden, lazily).
  registerCaptureHandlers(window);
  registerQuickCaptureHandlers(window, getDeviceStoreHost, () => { window.show(); window.focus(); sendMenuAction('savesphere:inbox'); });
  // Folder import (32-SS3, Milestone 913): preview and start over a folder the native picker granted; read-only on the source.
  registerFolderImportHandlers();
  registerPackageHandlers();
  // Markdown mirror (32-SS3, Milestone 919, PD-195): a previewed standing folder grant and the outgoing writer; never overwrites; a trashed item goes to the Recycle Bin, and only a vaulted or permanently removed item has its unchanged copies deleted.
  registerMirrorHandlers(window);
  // External-editor round-trip (32-SS3, Milestone 921, PD-196): a Markdown copy in a DUDE-DevTools-owned temp folder, opened in the default app; each save comes back through the mirror's merge.
  registerEditorHandlers(window);
  // The desktop vault (32-SS5, Milestone 1043, PD-261): main holds the session (password, token, decrypted values); the renderer asks per request over a sender-, rate-, size- and grammar-checked allowlist.
  registerSaveSphereVaultHandlers(window, () => rendererBaseUrl);
  registerCollabHubHandlers(window);
  registerStoreResetHandlers(window, defaultStoreResetDeps(() => app.getPath('userData'), async () => {
    await startDeviceStore();
    const host = getDeviceStoreHost();
    host?.onHealth((health) => { if (!window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send('dude:store:health', health); });
    return host;
  }));
  registerLlmHandlers(window);
  registerAiProviderHandlers(window);
  registerSecretsHandlers(window);
  registerAppearanceBridge(window);
  registerSmartPasteRenderer(window);
  registerUpdateHandlers(window);
  registerNativeMenu(window);
  registerQuickLauncherRenderer(window);

  markPerf('window-constructed');
  const baseUrl = await baseUrlPromise;
  rendererBaseUrl = baseUrl;
  closeSampleWindows = registerSampleWindows(window, baseUrl);
  markPerf('app-protocol-ready');
  window.webContents.on('will-navigate', (event, target) => {
    if (!isAllowedRendererNavigation(target, baseUrl)) event.preventDefault();
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const destination = preferences.startupDestination === 'workspace' ? 'workspace' : 'app';
  await window.loadURL(new URL(destination, baseUrl).toString());
  markPerf('load-url-done');
  checkForUpdatesOnStartup();
  // Create the quick-capture window hidden a few seconds after startup, so the first hotkey press shows it at once without competing with the first paint.
  setTimeout(() => { void prewarmQuickCapture(); }, 3_000).unref();
}

/**
 * Starts the Device State Store first so everything after it can use it. Bounded: a store that
 * fails or stalls never blocks the app, it just starts degraded (the host reports its status).
 */
async function startDeviceStore(): Promise<void> {
  try {
    const host = await startDeviceAgent({
      userDataDir: app.getPath('userData'),
      appInfo: currentAppInfo(),
      capabilities: await deviceCapabilities(),
    });
    setDeviceStoreHost(host);
  } catch {
    setDeviceStoreHost(null);
  }
}

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) app.quit();
else {
  app.on('second-instance', (_event, args) => {
    enqueueCommandLine(args);
    enqueueDeepLinkArguments(args);
    const window = primaryWindow;
    if (window) { if (window.isMinimized()) window.restore(); window.show(); window.focus(); }
  });
}

// Orderly quit: renderer flush, clean-exit marker, store checkpoint, then the real quit. Not for a
// second instance that is about to exit: it must not touch the first instance's markers.
if (hasSingleInstanceLock) {
  let sampleQuit: 'idle' | 'running' | 'done' = 'idle';
  app.on('before-quit', (event) => {
    if (!closeSampleWindows || sampleQuit === 'done') return;
    event.preventDefault();
    if (sampleQuit === 'running') return;
    sampleQuit = 'running';
    const timeout = setTimeout(() => { sampleQuit = 'done'; app.quit(); }, 15_000);
    void closeSampleWindows().finally(() => {
      clearTimeout(timeout);
      if (sampleQuit === 'done') return;
      sampleQuit = 'done';
      app.quit();
    });
  });
  installQuitCoordinator({
    app,
    getWindow: () => primaryWindow,
    host: getDeviceStoreHost,
    markCleanExit,
    // A packaged build with "start at sign-in" on leaves the agent running after quit; everything else shuts it down.
    keepAgentRunning: () => getAgentBackground().keepAgentRunning(),
  });
}

if (hasSingleInstanceLock) void app.whenReady().then(async () => {
  markPerf('app-ready');
  await startDeviceStore();
  markPerf('device-store-started');
  await importLegacyUserData(app.getPath('userData'));
  startStoreMaintenance();
  await loadDesktopPreferences();
  markPerf('preferences-loaded');
  void getAgentBackground().init();
  const wasRestoredAfterCrash = await checkAndMarkLaunch();
  enqueueCommandLine(process.argv);
  enqueueDeepLinkArguments(process.argv);
  if (!app.isPackaged && process.argv[1]) {
    app.setAsDefaultProtocolClient('dude-devtools', process.execPath, [resolve(process.argv[1])]);
  }
  registerFsHandlers();
  registerFsJobHandlers();
  registerMutationHandlers();
  registerSnapshotHandlers();
  registerFolderWatchHandlers();
  await loadRememberedGrants();
  void loadFolderWatches();
  registerNetworkHandlers();
  registerSysHandlers();
  registerSysMutationHandlers();
  registerSysBundleHandlers();
  registerPowerShellWorkbenchHandlers();
  registerSysSnapshotHandlers();
  registerRuntimeProbeHandlers();
  registerElevationHandlers();
  registerWatchHandlers();
  registerShellChromeHandlers();
  registerNotificationHandlers();
  registerFileWatchHandlers();
  registerCollabHandlers();
  // None of these three hotkey registrations depend on the window, and createWindow() doesn't
  // depend on them either -- run all four concurrently instead of blocking window creation on
  // hotkey setup finishing first.
  await Promise.all([
    registerHotkeyHandlers().then(() => markPerf('quick-actions-hotkeys-registered')),
    registerSmartPasteHotkey().then(() => markPerf('smart-paste-hotkey-registered')),
    registerQuickLauncherHotkey().then(() => markPerf('quick-launcher-hotkey-registered')),
    registerQuickCaptureHotkey().then(() => markPerf('quick-capture-hotkey-registered')),
    createWindow(wasRestoredAfterCrash),
  ]);
});

app.on('window-all-closed', () => {
  app.quit();
});

app.on('will-quit', () => {
  unregisterQuickCaptureHotkey();
  destroyQuickCapture();
  unregisterAllHotkeys();
  closeAllFileWatches();
  stopFsWorker();
  stopFolderWatches();
  cancelAllNetworkJobs();
  cancelAllBundles();
  stopSysHelper();
  cancelAllPowerShellRuns();
  stopWatchScheduler();
  stopCollabServerOnQuit();
});
