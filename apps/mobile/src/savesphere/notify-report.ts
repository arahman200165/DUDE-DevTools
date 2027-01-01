import type { SaveSphereNotifyClientEventRequest } from '@dude-devtools/contracts/hub';
import type { RuntimeMeta } from './runtime';

/**
 * What only this phone knows about its notifications, sent to the Hub's audit while the app is on screen (32-SS6, Milestone 1090, PD-291): how often Android refused one since the last report, and whether
 * exact alarms were turned on or off,
 * and (Milestone 1113) the answer to the handwriting model download. Ids, closed words and counts only. What was reported is remembered, so a failed send is retried at the next foreground.
 */
const DENIED_KEY = 'savesphere_notify_denied_reported';
const EXACT_KEY = 'savesphere_notify_exact_reported';
const HANDWRITING_KEY = 'savesphere_handwriting_consent_reported';

export async function reportNotifyEvents(
  status: { readonly deniedCount: number; readonly exactOptIn: boolean; readonly handwritingConsent?: unknown },
  meta: RuntimeMeta,
  send: (event: SaveSphereNotifyClientEventRequest) => Promise<unknown>,
): Promise<void> {
  const reported = Number(await meta.read(DENIED_KEY) ?? 0);
  const denied = status.deniedCount;
  // A smaller counter means it was cleared on the phone since the last report, so all of it is new.
  const fresh = denied >= reported ? denied - reported : denied;
  if (fresh > 0) await send({ event: 'permission-denied', channel: 'android-notification', count: Math.min(fresh, 100_000) });
  if (denied !== reported) await meta.write(DENIED_KEY, String(denied));

  const answer = status.handwritingConsent;
  if ((answer === 'accepted' || answer === 'declined') && answer !== await meta.read(HANDWRITING_KEY)) {
    await send({ event: 'handwriting-model-consent', answer, count: 1 });
    await meta.write(HANDWRITING_KEY, answer);
  }

  const exact = status.exactOptIn ? 'on' : 'off';
  if (exact === (await meta.read(EXACT_KEY) ?? 'off')) return;
  await send({ event: status.exactOptIn ? 'consent-granted' : 'consent-withdrawn', channel: 'android-notification', consent: 'exact-alarms', count: 1 });
  await meta.write(EXACT_KEY, exact);
}
