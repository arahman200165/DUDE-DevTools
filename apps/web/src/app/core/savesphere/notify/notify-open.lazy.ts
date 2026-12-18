import { inject, provideAppInitializer, type EnvironmentProviders } from '@angular/core';
import { Router } from '@angular/router';
import { PLATFORM_BRIDGE } from '../../platform/platform-bridge.adapter';

/**
 * Where a clicked SaveSphere reminder toast opens the app (32-SS5, Milestone 1040, PD-260): an app initializer that does nothing unless the desktop bridge has `savesphere.onNotifyOpen` (so Pages, standalone web, Hub web
 * and older desktops load nothing). Electron main already validated the path; this re-checks it with the portable `isNotifyDeepLink` (loaded only when a toast is clicked) and navigates ONLY to one of the fixed
 * SaveSphere or Home paths, or to one item by id. A toast carries no content, so the link is a path and nothing else: a list or an item is read from the replica after the click, under whatever the app itself requires.
 * Anything that is not such a path is dropped without a message.
 */
export function provideSaveSphereNotifyOpen(): EnvironmentProviders {
  return provideAppInitializer(() => {
    const bridge = inject(PLATFORM_BRIDGE).get()?.savesphere;
    if (bridge?.onNotifyOpen === undefined) return;
    const router = inject(Router);
    bridge.onNotifyOpen((path) => {
      // The narrow module, never the package root: a dynamic import of the root is a whole-namespace use, so the bundler stops tree-shaking it and pulls ~130 kB of the package into `main` (found at the Milestone 1045 gate).
      void import('@dude-devtools/savesphere/notify/payload').then(({ isNotifyDeepLink }) => {
        if (isNotifyDeepLink(path)) void router.navigateByUrl(path);
      }).catch(() => undefined);
    });
  });
}
