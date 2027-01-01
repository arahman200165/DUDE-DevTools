import { HubApiError, type HubClient } from '@dude-devtools/api-client';
import { PHONE_OWNER_TOKEN_PREFIX, PHONE_OWNER_TOKEN_TTL_MS } from '@dude-devtools/contracts/hub';
import { publicCaDomainOf } from '../../hub/trust';
import type { MobileHubEnrollment } from '../../hub/types';

/**
 * The phone's owner sign-in (32-SS6, Milestone 1082, PD-283). The password, typed once, is exchanged by the native module for a 30-day credential it keeps behind a strong biometric; this
 * controller never sees it, only the 15-minute owner tokens, which live in memory and are dropped when the app goes to the background. A password entry gives the current token 5 minutes of
 * step-up (needed to create an invite or a public link); a biometric never does. The token opens only sharing, comments, the Copilot, summaries, related items and notification preferences: `withOwnerToken` is how
 * those screens call them.
 */
export interface PhoneOwnerTarget { readonly hubUrl: string; readonly pins: readonly string[]; readonly publicCaDomain: string | null; readonly deviceId: string; readonly deviceToken: string }
export type PhoneOwnerNativeResult =
  | { readonly outcome: 'response'; readonly status: number; readonly body: string; readonly stored: boolean }
  /** Nothing usable is stored (none, another Hub, or a changed biometric set): the password is needed. */
  | { readonly outcome: 'none' }
  | { readonly outcome: 'cancelled' };
export interface PhoneOwnerPort {
  status(): Promise<{ readonly biometrics: boolean; readonly stored: { readonly deviceId: string; readonly origin: string; readonly credentialExpiresAt: string } | null }>;
  signIn(target: PhoneOwnerTarget, password: string): Promise<PhoneOwnerNativeResult>;
  exchange(target: PhoneOwnerTarget): Promise<PhoneOwnerNativeResult>;
  forget(): Promise<void>;
}
/** The part of the device session this needs. */
export interface PhoneOwnerSession {
  getEnrollment?(): MobileHubEnrollment;
  token?(): Promise<string>;
  client?(): HubClient;
}

export interface PhoneOwnerView {
  /** `stored`: a credential is kept, a biometric opens it. `signed-in`: a token is in memory. */
  readonly state: 'unavailable' | 'signed-out' | 'stored' | 'signed-in';
  readonly biometrics: boolean;
  readonly busy: boolean;
  readonly credentialExpiresAt: string | null;
  /** Until when this token counts as password-confirmed (ms), or null. */
  readonly steppedUpUntil: number | null;
  readonly message: string | null;
}

export class PhoneOwnerError extends Error {
  constructor(message: string) { super(message); this.name = 'PhoneOwnerError'; }
}

export const PHONE_OWNER_MESSAGES = {
  password: 'That password was not accepted. Check it and try again.',
  locked: 'Too many wrong passwords. The Hub is not accepting passwords right now; wait a few minutes before trying again.',
  again: 'This phone is no longer signed in. Enter your password again.',
  cancelled: 'Sign-in was cancelled.',
  device: 'Your Hub did not accept this phone. Review the connection in Settings, Environment & Hub.',
  unsupported: 'This Hub does not offer phone sign-in. Update the Hub.',
  offline: 'Could not reach your Hub.',
  refused: 'The Hub could not complete that. Try again.',
  notKept: 'Signed in for 15 minutes. This phone has no strong biometric set up, so your password will be asked again.',
  notConnected: 'Connect this phone to your Hub first (Settings, Environment & Hub).',
} as const;

export interface PhoneOwnerController {
  view(): PhoneOwnerView;
  subscribe(listener: () => void): () => void;
  /** The enrolled Hub's address (for a public link the Hub gave only a path for), or null. */
  origin(): string | null;
  refresh(): Promise<void>;
  signIn(password: string): Promise<boolean>;
  /** Biometric, then a new token. */
  unlock(): Promise<boolean>;
  /** A password entry: 5 minutes of step-up on the current token (a fresh sign-in when there is none). */
  stepUp(password: string): Promise<boolean>;
  signOut(): Promise<void>;
  /** Forgets the token in memory (app in the background, or the enrollment changed). The stored credential stays. */
  drop(): void;
  /** Runs an owner call, asking for the biometric when no live token is held. Throws `PhoneOwnerError` when there is none to be had. */
  withOwnerToken<T>(run: (api: HubClient, token: string) => Promise<T>): Promise<T>;
}

interface Token { readonly value: string; readonly expiresAt: number; steppedUpUntil: number | null }

export function createPhoneOwnerController(options: { readonly port: PhoneOwnerPort | undefined; readonly session: () => PhoneOwnerSession | null; readonly now?: () => number }): PhoneOwnerController {
  const { port, session } = options;
  const now = options.now ?? Date.now;
  const listeners = new Set<() => void>();
  let token: Token | null = null;
  let biometrics = false;
  let stored: string | null = null;
  let busy = false;
  let message: string | null = null;
  /** Bumped by `drop`: an answer that arrives for an older generation is not kept. */
  let generation = 0;
  let flight: Promise<boolean> | null = null;
  let snapshot: PhoneOwnerView = { state: port === undefined ? 'unavailable' : 'signed-out', biometrics: false, busy: false, credentialExpiresAt: null, steppedUpUntil: null, message: null };

  const live = (): Token | null => (token !== null && token.expiresAt > now() + 30_000 ? token : null);
  const emit = (): void => {
    const current = live();
    snapshot = {
      state: port === undefined ? 'unavailable' : current !== null ? 'signed-in' : stored !== null ? 'stored' : 'signed-out',
      biometrics, busy, credentialExpiresAt: stored,
      steppedUpUntil: current?.steppedUpUntil != null && current.steppedUpUntil > now() ? current.steppedUpUntil : null,
      message,
    };
    for (const listener of listeners) listener();
  };

  const enrolled = (): Required<PhoneOwnerSession> => {
    const current = session();
    if (current?.getEnrollment === undefined || current.token === undefined || current.client === undefined) throw new PhoneOwnerError(PHONE_OWNER_MESSAGES.notConnected);
    return current as Required<PhoneOwnerSession>;
  };
  const targetOf = async (): Promise<PhoneOwnerTarget> => {
    const current = enrolled();
    // The device token first: it re-checks authority and refreshes the stored pins.
    const deviceToken = await current.token();
    const enrollment = current.getEnrollment();
    return { hubUrl: enrollment.hubUrl, pins: enrollment.pins, publicCaDomain: publicCaDomainOf(enrollment), deviceId: enrollment.deviceId, deviceToken };
  };

  const sentence = (status: number, context: 'password' | 'exchange'): string => {
    if (status === 423 || status === 429) return PHONE_OWNER_MESSAGES.locked;
    if (status === 403) return context === 'password' ? PHONE_OWNER_MESSAGES.password : PHONE_OWNER_MESSAGES.device;
    if (status === 401) return context === 'exchange' ? PHONE_OWNER_MESSAGES.again : PHONE_OWNER_MESSAGES.device;
    if (status === 404) return PHONE_OWNER_MESSAGES.unsupported;
    return PHONE_OWNER_MESSAGES.refused;
  };
  const describe = (error: unknown, context: 'password' | 'exchange'): string => {
    if (error instanceof PhoneOwnerError) return error.message;
    if (error instanceof HubApiError) return sentence(error.status, context);
    return PHONE_OWNER_MESSAGES.offline;
  };

  /** Reads a 200 answer of sign-in or exchange. A malformed one is refused. */
  const tokenFrom = (body: string, password: boolean): Token => {
    const parsed = JSON.parse(body) as { accessToken?: unknown; expiresAt?: unknown; credentialExpiresAt?: unknown; steppedUpUntil?: unknown };
    const expiresAt = typeof parsed.expiresAt === 'string' ? Date.parse(parsed.expiresAt) : NaN;
    if (typeof parsed.accessToken !== 'string' || !parsed.accessToken.startsWith(PHONE_OWNER_TOKEN_PREFIX) || !Number.isFinite(expiresAt)) throw new PhoneOwnerError(PHONE_OWNER_MESSAGES.refused);
    const until = password && typeof parsed.steppedUpUntil === 'string' ? Date.parse(parsed.steppedUpUntil) : NaN;
    return { value: parsed.accessToken, expiresAt: Math.min(expiresAt, now() + PHONE_OWNER_TOKEN_TTL_MS), steppedUpUntil: Number.isFinite(until) ? until : null };
  };
  const expiryOf = (body: string): string | null => {
    const value = (JSON.parse(body) as { credentialExpiresAt?: unknown }).credentialExpiresAt;
    return typeof value === 'string' ? value : null;
  };

  /** One at a time, so two screens never raise two biometric prompts. */
  const guard = (context: 'password' | 'exchange', work: (mine: number) => Promise<boolean>): Promise<boolean> => {
    if (flight !== null) return flight;
    busy = true; message = null; emit();
    const mine = generation;
    const pending = (async () => {
      try { return await work(mine); }
      catch (error) { message = describe(error, context); return false; }
      finally { busy = false; flight = null; emit(); }
    })();
    flight = pending;
    return pending;
  };

  const signIn = (password: string): Promise<boolean> => guard('password', async (mine) => {
    if (port === undefined) return false;
    const result = await port.signIn(await targetOf(), password);
    if (result.outcome !== 'response') { token = null; stored = null; message = PHONE_OWNER_MESSAGES.cancelled; return false; }
    if (result.status !== 200) { message = sentence(result.status, 'password'); return false; }
    const next = tokenFrom(result.body, true);
    stored = result.stored ? expiryOf(result.body) : null;
    if (!result.stored) message = PHONE_OWNER_MESSAGES.notKept;
    if (mine !== generation) return false;
    token = next;
    return true;
  });

  const unlock = (): Promise<boolean> => guard('exchange', async (mine) => {
    if (port === undefined) return false;
    const result = await port.exchange(await targetOf());
    if (result.outcome === 'cancelled') { message = PHONE_OWNER_MESSAGES.cancelled; return false; }
    if (result.outcome === 'none' || result.status === 401) { token = null; stored = null; message = PHONE_OWNER_MESSAGES.again; return false; }
    if (result.status !== 200) { message = sentence(result.status, 'exchange'); return false; }
    const next = tokenFrom(result.body, false);
    stored = expiryOf(result.body) ?? stored;
    if (mine !== generation) return false;
    token = next;
    return true;
  });

  const controller: PhoneOwnerController = {
    view: () => snapshot,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    origin: () => session()?.getEnrollment?.().hubUrl ?? null,
    async refresh() {
      if (port === undefined) return;
      try {
        const status = await port.status();
        const enrollment = session()?.getEnrollment?.();
        biometrics = status.biometrics;
        // A record for another device or Hub is not this enrollment's sign-in (the native side removes it on first use).
        stored = status.stored !== null && enrollment !== undefined && status.stored.deviceId === enrollment.deviceId && status.stored.origin === enrollment.hubUrl && Date.parse(status.stored.credentialExpiresAt) > now()
          ? status.stored.credentialExpiresAt : null;
      } catch { stored = null; }
      emit();
    },
    signIn,
    unlock,
    stepUp(password) {
      const current = live();
      if (current === null) return signIn(password);
      return guard('password', async (mine) => {
        const answer = await enrolled().client().phoneOwnerStepUp(current.value, password);
        if (mine !== generation) return false;
        current.steppedUpUntil = Date.parse(answer.steppedUpUntil);
        return true;
      });
    },
    async signOut() {
      generation++; token = null; stored = null; message = null;
      try { const current = enrolled(); await current.client().phoneOwnerSignOut(await current.token()); }
      catch { message = 'Signed out on this phone. The Hub was not reached: end the sign-in under Devices in the Hub.'; }
      finally { await port?.forget(); emit(); }
    },
    drop() { generation++; token = null; message = null; emit(); },
    async withOwnerToken(run) {
      const obtain = async (): Promise<string> => {
        const current = live();
        if (current !== null) return current.value;
        await unlock();
        const next = live();
        if (next === null) throw new PhoneOwnerError(message ?? PHONE_OWNER_MESSAGES.again);
        return next.value;
      };
      const first = await obtain();
      try { return await run(enrolled().client(), first); }
      catch (error) {
        // The token ended early (revoked, or the Hub restarted its clock): one more try with a new one.
        if (!(error instanceof HubApiError) || error.status !== 401) throw error;
        if (token?.value === first) token = null;
        return run(enrolled().client(), await obtain());
      }
    },
  };
  return controller;
}
