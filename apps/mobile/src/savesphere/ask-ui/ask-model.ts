import { isPublicCaDomain } from '@dude-devtools/contracts/hub';

/**
 * What "Ask" is on Android (32-SS5, Milestone 1042, PD-258): the Copilot, summaries and related items are Hub web components, and the Hub does all of the AI work. This app holds a DEVICE token, and every
 * Copilot route is OWNER-only (a device token is 403), and it hosts no Hub web page (its WebViews load bundled editors only and refuse every remote request). So the phone makes NO Copilot call and
 * sends no question. What it does:
 *   - not connected to a Hub: says "The Copilot needs your Hub", offers nothing, calls nothing;
 *   - connected through a PUBLIC certificate (`public-ca`): offers to open the Hub's own web interface in the phone's browser (Ask, or an item's page where the summary and related panels are), where the owner
 *     signs in with their Hub password as on any computer; the link carries an item ID at most, never text;
 *   - connected through a pinned certificate (a LAN Hub): the browser cannot verify it, so this says so and offers no link.
 * The inbox's suggestions slot (Milestone 1042) reuses the same plan and the same `handOff` for ONE more plan-built URL, `https://<domain>/savesphere/inbox`.
 * Export and import (Milestone 1087) reuse it for `https://<domain>/settings/savesphere`.
 * The vault is never offered (`canAskAboutItem`), and no Hub address or credential is ever put in a link beyond the stored public domain.
 */

export type AskPlan =
  | { readonly kind: 'needs-hub'; readonly title: string; readonly body: string }
  | { readonly kind: 'pinned'; readonly title: string; readonly body: string }
  | { readonly kind: 'browser'; readonly title: string; readonly body: string; readonly domain: string; readonly askUrl: string; readonly itemUrl: string | null; readonly itemAskUrl: string | null; readonly inboxUrl: string; readonly settingsUrl: string };

export interface AskConnection {
  readonly kind: string;
  readonly trustMode?: 'pinned' | 'public-ca';
  readonly trustDomain?: string;
}

export const NEEDS_HUB_TITLE = 'The Copilot needs your Hub';
export const NEEDS_HUB_BODY = 'Ask answers from your own notes through an AI provider you set up on your Hub, so this phone has to be connected to your Hub first (Settings, Connection). Nothing was sent and nothing is called while it is not.';
export const PINNED_TITLE = 'Open your Hub from a computer';
export const PINNED_BODY = 'This phone reaches your Hub through a pinned certificate, which a browser cannot verify, so the Copilot cannot be opened from here. Use the Hub address in a browser on a computer, or connect this phone through a public Hub address.';
export const BROWSER_TITLE = 'Ask runs on your Hub';
export const BROWSER_BODY = 'The Copilot, summaries and related items run on your Hub, which does all of the AI work, and they open in your Hub\'s web interface. This app does not hold that sign-in and sends no question itself: your browser opens your Hub and you sign in there with your Hub password.';
export const OPEN_FAILED = 'No app could open this link.';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** An item ID from a route parameter: a UUID or nothing (anything else, an array, text, is dropped). */
export function parseAskItemParam(value: unknown): string | null {
  return typeof value === 'string' && UUID.test(value) ? value.toLowerCase() : null;
}

/**
 * Whether an item can be asked about: a live item that is not a vault item. The Android replica holds no vault row at all (a vault item is never an `items` row); this is the second wall, so a type the app
 * does not know, a trashed item or anything vault-like is never offered.
 */
export function canAskAboutItem(item: { readonly type: string; readonly trashedAt: string | null }): boolean {
  return item.trashedAt === null && item.type !== 'vault' && !/vault/i.test(item.type);
}

/** Decides what the Ask screen offers. Pure: it reads the stored connection facts only. */
export function resolveAsk(connection: AskConnection, itemId: string | null): AskPlan {
  if (connection.kind !== 'connected') return { kind: 'needs-hub', title: NEEDS_HUB_TITLE, body: NEEDS_HUB_BODY };
  const domain = connection.trustMode === 'public-ca' ? connection.trustDomain : undefined;
  if (typeof domain !== 'string' || !isPublicCaDomain(domain)) return { kind: 'pinned', title: PINNED_TITLE, body: PINNED_BODY };
  const origin = `https://${domain}`;
  return {
    kind: 'browser', title: BROWSER_TITLE, body: BROWSER_BODY, domain,
    askUrl: `${origin}/savesphere/ask`,
    itemUrl: itemId === null ? null : `${origin}/savesphere/${itemId}`,
    itemAskUrl: itemId === null ? null : `${origin}/savesphere/ask?item=${itemId}`,
    inboxUrl: `${origin}/savesphere/inbox`,
    settingsUrl: `${origin}/settings/savesphere`,
  };
}

/** The one effect of the screen: hand a URL of a `browser` plan to the system. Any other plan, and any URL the plan did not produce, makes NO call. */
export async function handOff(plan: AskPlan, url: string, open: (url: string) => Promise<unknown>): Promise<{ readonly ok: boolean; readonly message: string | null }> {
  if (plan.kind !== 'browser' || ![plan.askUrl, plan.itemUrl, plan.itemAskUrl, plan.inboxUrl, plan.settingsUrl].includes(url)) return { ok: false, message: null };
  try { await open(url); return { ok: true, message: null }; } catch { return { ok: false, message: OPEN_FAILED }; }
}
