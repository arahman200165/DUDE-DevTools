import { ApplicationConfig, inject, provideAppInitializer, provideBrowserGlobalErrorListeners, isDevMode } from '@angular/core';
import { TitleStrategy, provideRouter } from '@angular/router';
import { LocationStrategy } from '@angular/common';
import { routes } from './core/routing/app.routes';
import { provideServiceWorker } from '@angular/service-worker';
import { isElectronRuntime } from './core/platform/platform.service';
import { BUILD_HOST } from './core/platform/host-flag';
import { TOOL_COMMAND_SOURCE_PROVIDERS } from './core/registry/tool-command-source';
import { WORKSPACE_COMMAND_SOURCE_PROVIDERS } from './core/workspace/workspace-command-source';
import { PROJECT_COMMAND_SOURCE_PROVIDERS } from './core/project/project-command-source';
import { PIPELINE_COMMAND_SOURCE_PROVIDERS } from './core/pipeline/pipeline-command-source';
import { NATIVE_COMMAND_SOURCE_PROVIDERS } from './core/platform/native-command-source';
import { RECENTS_COMMAND_SOURCE_PROVIDERS } from './core/recents/recents-command-source';
import { PREFERENCES_COMMAND_SOURCE_PROVIDERS } from './core/platform/preferences-command-source';
import { SHARE_COMMAND_SOURCE_PROVIDERS } from './core/share/share-command-source';
import { DESKTOP_HANDOFF_COMMAND_SOURCE_PROVIDERS } from './core/deep-link/desktop-handoff-command-source';
import { HUB_WEB_COMMAND_SOURCE_PROVIDERS } from './core/hub/hub-web-command-source';
import { SAVESPHERE_COMMAND_SOURCE_PROVIDERS } from './core/savesphere/savesphere-command-source';
import { provideSaveSphereCaptureQueue } from './core/savesphere/savesphere-capture-queue.lazy';
import { provideSaveSphereMirrorDriver } from './core/savesphere/mirror/mirror-driver.lazy';
import { provideSaveSphereEditorSessions } from './core/savesphere/editor-session/editor-session.lazy';
import { provideSaveSphereNotifyOpen } from './core/savesphere/notify/notify-open.lazy';
import { AppearanceService } from './core/appearance/appearance.service';
import { SyncStatusService } from './core/sync/sync-status.service';
import { PresenceService } from './core/presence/presence.service';
import { NAVIGATION_COMMAND_SOURCE_PROVIDERS } from './shell/navigation-command-source';
import { AppTitleStrategy } from './core/seo/app-title.strategy';
import { primeFirstVisit } from './core/offline/prime-first-visit';
import { isSampleRenderer } from './core/platform/sample-host';
import { isGuestTools } from './core/platform/guest-tools-flag';
import { SampleLocationStrategy } from './core/platform/sample-location-strategy';

/** A function because `main.ts` builds it again once it knows the visitor is a guest (guest tools mode, 32-SS6, PD-278): no capture queue and no service worker for them. */
export function buildAppConfig(): ApplicationConfig {
  return {
    providers: [
      provideBrowserGlobalErrorListeners(),
      // Applies the saved theme/density/fonts to <html> at bootstrap (index.html pre-paints the attributes).
      provideAppInitializer(() => {
        inject(AppearanceService);
      }),
      // Desktop only (inert on web): subscribes the Device Agent's applied-changes stream so remote changes reach
      // open signals even when Settings > Sync is never opened.
      provideAppInitializer(() => {
        inject(SyncStatusService);
      }),
      // Desktop and Hub web only (inert elsewhere, and while the device-local opt-in is off): shares the current tool or destination with the Hub (PD-108).
      provideAppInitializer(() => {
        inject(PresenceService);
      }),
      ...TOOL_COMMAND_SOURCE_PROVIDERS,
      ...NAVIGATION_COMMAND_SOURCE_PROVIDERS,
      ...WORKSPACE_COMMAND_SOURCE_PROVIDERS,
      ...PROJECT_COMMAND_SOURCE_PROVIDERS,
      ...PIPELINE_COMMAND_SOURCE_PROVIDERS,
      ...NATIVE_COMMAND_SOURCE_PROVIDERS,
      ...RECENTS_COMMAND_SOURCE_PROVIDERS,
      ...PREFERENCES_COMMAND_SOURCE_PROVIDERS,
      ...SHARE_COMMAND_SOURCE_PROVIDERS,
      ...DESKTOP_HANDOFF_COMMAND_SOURCE_PROVIDERS,
      ...HUB_WEB_COMMAND_SOURCE_PROVIDERS,
      ...SAVESPHERE_COMMAND_SOURCE_PROVIDERS,
      // The Hub web build's encrypted capture queue (32-SS3, Milestone 900, PD-187): the capture submitter and the Waiting-to-upload view. The queue code is a lazy chunk that loads when the browser is idle after bootstrap (or on the first submit or sign-out check), keeping it out of the initial bundle. Every other build keeps the direct submitter.
      ...(BUILD_HOST === 'hub' && !isSampleRenderer() && !isGuestTools() ? provideSaveSphereCaptureQueue() : []),
      // The desktop's Markdown mirror driver (32-SS3, Milestone 919 part B, PD-195): only an initializer that, where the bridge has `savesphereMirror`, imports the driver when the browser is idle; every other build loads nothing.
      provideSaveSphereMirrorDriver(),
      // The desktop's external-editor round-trip (32-SS3, Milestone 921, PD-196): only an initializer that, where the bridge has `savesphereEditor`, imports the session service when the browser is idle; every other build loads nothing.
      provideSaveSphereEditorSessions(),
      // Where a clicked desktop reminder toast opens the app (32-SS5, Milestone 1040, PD-260): only an initializer that, where the bridge has `savesphere.onNotifyOpen`, subscribes and navigates to a validated SaveSphere path; every other build loads nothing.
      provideSaveSphereNotifyOpen(),
      provideRouter(routes),
      ...(isSampleRenderer() ? [{ provide: LocationStrategy, useClass: SampleLocationStrategy }] : []),
      // Per-route title, description, canonical, Open Graph and JSON-LD (Phase 32-DX D2); only the public web build marks pages indexable.
      { provide: TitleStrategy, useClass: AppTitleStrategy },
      // Pages and Hub web both register a worker; the hub config (ngsw-config.hub.json) caches public static files only, never /api or /sandbox (PD-053).
      // The Hub build registers `hub-worker.js` (the stock worker plus the Hub-offline navigation fallback, Milestone 844); Pages keeps the stock worker.
      provideServiceWorker(BUILD_HOST === 'hub' ? 'hub-worker.js' : 'ngsw-worker.js', {
        enabled: !isSampleRenderer() && !isGuestTools() && !isDevMode() && !isElectronRuntime() && (BUILD_HOST === 'web' || BUILD_HOST === 'hub'),
        registrationStrategy: 'registerWhenStable:30000',
      }),
      provideAppInitializer(() => {
        if (!isSampleRenderer() && !isDevMode() && !isElectronRuntime() && BUILD_HOST === 'web') primeFirstVisit();
      }),
    ],
  };
}

export const appConfig: ApplicationConfig = buildAppConfig();
