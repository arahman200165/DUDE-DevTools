import type { HubClient } from '@dude-devtools/api-client';
import { NOTIFY_KINDS, isNotifyTime, parseNotifyPreferences } from '@dude-devtools/savesphere/notify/model';
import type { NotifyKind, NotifyPreferences } from '@dude-devtools/savesphere/notify/model';
import type { ToolSettingsPort } from '../../kit/tool-preference-store';
import type { PhoneOwnerController } from '../owner/phone-owner';

/**
 * The phone's notification preferences (32-SS6, Milestone 1109, PD-290). The Hub holds the owner's one document (the email digest reads it there), so the phone reads and writes it with the owner sign-in (PD-283) and keeps
 * a copy in its own setting, which is what the alarms are planned from while the Hub is away. Only the Android channel, the pause and the quiet window are edited here; every other field goes back as it was read.
 */
export const KIND_LABELS: Readonly<Record<NotifyKind, string>> = { reminder: 'Reminders', task: 'Tasks due today', cards: 'Flashcards due', review: 'Items to review' };

export interface NotifyPrefsDraft {
  readonly pauseAll: boolean;
  readonly enabled: boolean;
  readonly kinds: Readonly<Record<NotifyKind, boolean>>;
  readonly quietEnabled: boolean;
  readonly quietStart: string;
  readonly quietEnd: string;
}

export function draftOf(prefs: NotifyPreferences): NotifyPrefsDraft {
  const channel = prefs.channels['android-notification'];
  return { pauseAll: prefs.pauseAll, enabled: channel.enabled, kinds: { ...channel.kinds }, quietEnabled: prefs.quietHours.enabled, quietStart: prefs.quietHours.start, quietEnd: prefs.quietHours.end };
}

/** Why the draft cannot be saved, or null. */
export const draftError = (draft: NotifyPrefsDraft): string | null =>
  isNotifyTime(draft.quietStart) && isNotifyTime(draft.quietEnd) ? null : 'Write the quiet hours as HH:MM, for example 22:00.';

export function applyDraft(base: NotifyPreferences, draft: NotifyPrefsDraft): NotifyPreferences {
  const next = parseNotifyPreferences(base);
  next.pauseAll = draft.pauseAll;
  next.channels['android-notification'] = { enabled: draft.enabled, kinds: Object.fromEntries(NOTIFY_KINDS.map((kind) => [kind, draft.kinds[kind]])) as Record<NotifyKind, boolean> };
  next.quietHours = { enabled: draft.quietEnabled, start: draft.quietStart, end: draft.quietEnd };
  return next;
}

export interface NotifyPrefsPort {
  load(): Promise<NotifyPreferences>;
  /** Applies the draft to what the Hub holds NOW (a change made elsewhere meanwhile is kept), saves it there and copies the answer to this phone. */
  save(draft: NotifyPrefsDraft): Promise<NotifyPreferences>;
}

export function createNotifyPrefsPort(owner: Pick<PhoneOwnerController, 'withOwnerToken'>, settings: ToolSettingsPort | undefined): NotifyPrefsPort {
  const mirror = async (prefs: NotifyPreferences): Promise<NotifyPreferences> => {
    await settings?.set('savesphere.notify', 'preferences', prefs, { policy: 'local', scope: 'environment' });
    return prefs;
  };
  const read = async (api: HubClient, token: string): Promise<NotifyPreferences> => parseNotifyPreferences(await api.saveSphereNotifyPreferences(token));
  return {
    load: async () => mirror(await owner.withOwnerToken(read)),
    save: async (draft) => mirror(await owner.withOwnerToken(async (api, token) => parseNotifyPreferences(await api.saveSphereUpdateNotifyPreferences(token, applyDraft(await read(api, token), draft))))),
  };
}
