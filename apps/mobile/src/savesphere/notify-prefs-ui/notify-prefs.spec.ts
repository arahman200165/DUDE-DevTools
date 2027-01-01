import { describe, expect, it } from 'vitest';
import { defaultNotifyPreferences } from '@dude-devtools/savesphere/notify/model';
import type { NotifyPreferences } from '@dude-devtools/savesphere/notify/model';
import type { HubClient } from '@dude-devtools/api-client';
import { applyDraft, createNotifyPrefsPort, draftError, draftOf } from './notify-prefs';

describe('the phone notification preferences', () => {
  it('edits the Android channel, the pause and the quiet window, and keeps every other field', () => {
    const base = defaultNotifyPreferences();
    base.digest.enabled = true;
    base.channels['desktop-toast'].enabled = false;
    const next = applyDraft(base, { ...draftOf(base), pauseAll: true, kinds: { reminder: true, task: false, cards: true, review: false }, quietEnabled: true, quietStart: '23:00' });
    expect(next.pauseAll).toBe(true);
    expect(next.channels['android-notification'].kinds).toEqual({ reminder: true, task: false, cards: true, review: false });
    expect(next.quietHours).toEqual({ enabled: true, start: '23:00', end: '07:00' });
    expect(next.digest.enabled).toBe(true);
    expect(next.channels['desktop-toast'].enabled).toBe(false);
  });

  it('refuses a quiet time that is not HH:MM', () => {
    const draft = draftOf(defaultNotifyPreferences());
    expect(draftError(draft)).toBeNull();
    expect(draftError({ ...draft, quietEnd: '7' })).toMatch(/HH:MM/);
  });

  it('saves over what the Hub holds now with the owner token, and copies the answer to the phone', async () => {
    let held: NotifyPreferences = { ...defaultNotifyPreferences(), snoozeDefaultMinutes: 45 };
    const tokens: string[] = [];
    const api = {
      saveSphereNotifyPreferences: async (token: string) => { tokens.push(token); return held; },
      saveSphereUpdateNotifyPreferences: async (token: string, body: NotifyPreferences) => { tokens.push(token); held = body; return body; },
    } as unknown as HubClient;
    const stored: unknown[] = [];
    const port = createNotifyPrefsPort({ withOwnerToken: (run) => run(api, 'dpt_token') }, { get: async () => null, set: async (namespace, key, value, meta) => { stored.push([namespace, key, value, meta]); } });
    const saved = await port.save({ ...draftOf(defaultNotifyPreferences()), pauseAll: true });
    expect(saved).toMatchObject({ pauseAll: true, snoozeDefaultMinutes: 45 });
    expect(tokens).toEqual(['dpt_token', 'dpt_token']);
    expect(stored).toEqual([['savesphere.notify', 'preferences', saved, { policy: 'local', scope: 'environment' }]]);
  });
});
