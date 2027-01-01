import { isPublicCaDomain } from '@dude-devtools/contracts/hub';

/**
 * Ask on Android (32-SS6, Milestone 1107, PD-288): a native screen over the phone's owner sign-in (PD-283). Here are its item rules and, for the two things the phone still leaves to Hub web (the inbox's
 * suggestions slot and export/import), the browser hand-off plan: for a PUBLIC certificate (`public-ca`) Hub a plan-built URL of the Hub's own web interface; a pinned (LAN) certificate is not
 * browser-verifiable, so it gets no link. No Hub address or credential is ever put in a link beyond the stored public domain, and never an item, a title or text. The vault is never offered.
 */

export type AskPlan =
  | { readonly kind: 'needs-hub' }
  | { readonly kind: 'pinned' }
  | { readonly kind: 'browser'; readonly domain: string; readonly inboxUrl: string; readonly settingsUrl: string };

export interface AskConnection {
  readonly kind: string;
  readonly trustMode?: 'pinned' | 'public-ca';
  readonly trustDomain?: string;
}

export const NEEDS_HUB_TITLE = 'The Copilot needs your Hub';
export const NEEDS_HUB_BODY = 'Ask answers from your own notes through an AI provider you set up on your Hub, so this phone has to be connected to your Hub (Settings, Environment & Hub). Nothing was sent and nothing is called while it is not.';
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

/** Decides what a browser hand-off offers. Pure: it reads the stored connection facts only. */
export function resolveAsk(connection: AskConnection): AskPlan {
  if (connection.kind !== 'connected') return { kind: 'needs-hub' };
  const domain = connection.trustMode === 'public-ca' ? connection.trustDomain : undefined;
  if (typeof domain !== 'string' || !isPublicCaDomain(domain)) return { kind: 'pinned' };
  const origin = `https://${domain}`;
  return { kind: 'browser', domain, inboxUrl: `${origin}/savesphere/inbox`, settingsUrl: `${origin}/settings/savesphere` };
}

/** The one effect of a hand-off: give a URL of a `browser` plan to the system. Any other plan, and any URL the plan did not produce, makes NO call. */
export async function handOff(plan: AskPlan, url: string, open: (url: string) => Promise<unknown>): Promise<{ readonly ok: boolean; readonly message: string | null }> {
  if (plan.kind !== 'browser' || ![plan.inboxUrl, plan.settingsUrl].includes(url)) return { ok: false, message: null };
  try { await open(url); return { ok: true, message: null }; } catch { return { ok: false, message: OPEN_FAILED }; }
}
