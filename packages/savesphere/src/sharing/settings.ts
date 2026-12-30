import { DEFAULT_GUEST_AI_POLICY, isGuestAiPolicy } from './ai-policy.js';
import type { GuestAiPolicy } from './ai-policy.js';

/**
 * The owner's sharing settings (PD-268, PD-279, PD-280, PD-285): `savesphere.sharing:*` in the setting definitions. Sharing is OFF until the owner turns it on; `paused` is "Pause all sharing".
 */
export interface SharingSettings {
  readonly enabled: boolean;
  readonly paused: boolean;
  readonly aiGuestDefault: GuestAiPolicy;
}

export const DEFAULT_SHARING_SETTINGS: SharingSettings = { enabled: false, paused: false, aiGuestDefault: DEFAULT_GUEST_AI_POLICY };

/** Total and never more permissive than what was stored: only `true` enables, anything but `false` (or absent) pauses, and an unknown AI policy is `excluded`. */
export function parseSharingSettings(value: unknown): SharingSettings {
  if (typeof value !== 'object' || value === null) return DEFAULT_SHARING_SETTINGS;
  const { enabled, paused, aiGuestDefault } = value as Record<string, unknown>;
  return {
    enabled: enabled === true,
    paused: paused !== undefined && paused !== false,
    aiGuestDefault: aiGuestDefault === undefined ? DEFAULT_GUEST_AI_POLICY : isGuestAiPolicy(aiGuestDefault) ? aiGuestDefault : 'excluded',
  };
}

export function isSharingActive(settings: Pick<SharingSettings, 'enabled' | 'paused'>): boolean {
  return settings.enabled === true && settings.paused === false;
}
