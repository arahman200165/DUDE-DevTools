import type { SaveSphereNotifyPermissionDeniedRequest, SaveSphereNotifyPermissionDeniedResponse, SaveSphereNotifyPreferences, SaveSphereNotifyTestRequest, SaveSphereNotifyTestResponse } from '@dude-devtools/contracts/hub';

/**
 * The notification port (32-SS5, Milestone 1039; PD-260): the owner's preferences document, the content-free test preview and the permission-denied report, over the typed `saveSphereNotify*` api-client
 * methods with the credential taken out (the owner cookie plus CSRF on Hub web). Only Hub web answers: a desktop and every other host is `unavailable` here and the store reads and writes the preferences through
 * the local setting `savesphere.notify:preferences` (environment scope, which the settings sync carries to the owner's other devices) and builds the preview locally with the same portable functions. Lives under
 * `/savesphere`'s lazy folder so nothing here reaches the eager bundle (PD-262). Every method rejects with a `SaveSphereError`. No title or content is ever sent or returned.
 */
export interface SaveSphereNotifyPort {
  readonly kind: 'hub-web' | 'unavailable';
  readonly available: boolean;
  preferences(): Promise<SaveSphereNotifyPreferences>;
  updatePreferences(prefs: SaveSphereNotifyPreferences): Promise<SaveSphereNotifyPreferences>;
  test(request: SaveSphereNotifyTestRequest): Promise<SaveSphereNotifyTestResponse>;
  permissionDenied(request: SaveSphereNotifyPermissionDeniedRequest): Promise<SaveSphereNotifyPermissionDeniedResponse>;
}

export const NOTIFY_NEEDS_HUB = 'This needs the Hub: open DUDE-DevTools from your Hub in a browser.';
