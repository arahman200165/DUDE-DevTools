import type { SaveSphereResurfaceActionResponse, SaveSphereResurfaceResponse, SaveSphereResurfaceSettings, SaveSphereResurfaceSettingsUpdate } from '@dude-devtools/contracts/hub';

/**
 * The resurfacing port (32-SS5, Milestone 1038; PD-259): the list, its settings, and dismiss, snooze or never-resurface on an item with undo. Hub web answers from the Hub (the engine and the optional re-rank run there); a
 * desktop computes the rule list on this device from its replica with the same portable engine (no re-rank, no settings; choices are stored on the replica and synced: see `desktop-resurface.adapter.ts`); everywhere else it is unavailable.
 * Lives under `/savesphere`'s lazy folder so nothing here reaches the eager bundle (PD-262). Every method rejects with a `SaveSphereError`.
 */
export interface SaveSphereResurfacePort {
  readonly kind: 'hub-web' | 'desktop' | 'unavailable';
  readonly available: boolean;
  list(mode: 'home' | 'review'): Promise<SaveSphereResurfaceResponse>;
  settings(): Promise<SaveSphereResurfaceSettings>;
  updateSettings(patch: SaveSphereResurfaceSettingsUpdate): Promise<SaveSphereResurfaceSettings>;
  act(itemId: string, action: 'dismiss' | 'snooze' | 'never', until?: string): Promise<SaveSphereResurfaceActionResponse>;
  undo(itemId: string): Promise<SaveSphereResurfaceActionResponse>;
}

export const RESURFACE_NEEDS_HUB = 'This needs the Hub: open DUDE-DevTools from your Hub in a browser.';
export const RESURFACE_SETTINGS_NEED_HUB = 'The resurfacing settings live on the Hub: open DUDE-DevTools from your Hub in a browser to change them. This computer uses the defaults.';
