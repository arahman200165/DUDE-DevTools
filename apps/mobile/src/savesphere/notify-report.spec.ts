import { describe, expect, it } from 'vitest';
import { reportNotifyEvents } from './notify-report';
import type { RuntimeMeta } from './runtime';

const memory = (): RuntimeMeta => {
  const values = new Map<string, string>();
  return { read: async (key) => values.get(key) ?? null, write: async (key, value) => void values.set(key, value), remove: async (key) => void values.delete(key) };
};

describe('phone notification reports', () => {
  it('sends only what is new, notices a cleared counter and a changed exact choice, and retries a failed send', async () => {
    const meta = memory();
    const sent: unknown[] = [];
    let online = false;
    const report = (deniedCount: number, exactOptIn = false) => reportNotifyEvents({ deniedCount, exactOptIn }, meta, async (event) => {
      if (!online) throw new Error('offline');
      sent.push(event);
    });

    await expect(report(2)).rejects.toThrow('offline');
    online = true;
    await report(2);
    await report(2);
    await report(5);
    await report(1);
    await report(1, true);
    await report(1, true);
    await report(1, false);

    expect(sent).toEqual([
      { event: 'permission-denied', channel: 'android-notification', count: 2 },
      { event: 'permission-denied', channel: 'android-notification', count: 3 },
      { event: 'permission-denied', channel: 'android-notification', count: 1 },
      { event: 'consent-granted', channel: 'android-notification', consent: 'exact-alarms', count: 1 },
      { event: 'consent-withdrawn', channel: 'android-notification', consent: 'exact-alarms', count: 1 },
    ]);
  });

  it('reports the handwriting model answer once, and again only when it changes', async () => {
    const meta = memory();
    const sent: unknown[] = [];
    const report = (handwritingConsent: unknown) => reportNotifyEvents({ deniedCount: 0, exactOptIn: false, handwritingConsent }, meta, async (event) => void sent.push(event));
    for (const answer of [undefined, 'unset', 'declined', 'declined', 'accepted']) await report(answer);
    expect(sent).toEqual([
      { event: 'handwriting-model-consent', answer: 'declined', count: 1 },
      { event: 'handwriting-model-consent', answer: 'accepted', count: 1 },
    ]);
  });
});
