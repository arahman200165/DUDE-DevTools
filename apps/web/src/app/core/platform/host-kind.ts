/**
 * Where this copy of the app runs. `desktop` is the Electron shell, `web-standalone` the zero-install Pages/PWA
 * build and `hub-web` the build the Hub serves from its own origin (an administration entry point). A guest using the tools in that build is `web-standalone` (32-SS6, PD-278).
 */
export type HostKind = 'desktop' | 'web-standalone' | 'hub-web';

export function resolveHostKind(desktop: boolean, buildHost: 'web' | 'hub', guestTools = false): HostKind {
  if (desktop) return 'desktop';
  return buildHost === 'hub' && !guestTools ? 'hub-web' : 'web-standalone';
}
