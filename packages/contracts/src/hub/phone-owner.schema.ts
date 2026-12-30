import { Type } from 'typebox';
import type { Static } from 'typebox';
import { HUB_API_PREFIX } from './protocol.js';
import { HUB_BEARER_PREFIXES } from './credentials.js';

/**
 * Android owner sign-in (32-SS6, Milestone 1082, PD-283). The owner password, typed once on an enrolled Android phone, mints a device-bound credential (`dpc_`, 30 days) that
 * the phone keeps in the Android Keystore behind strong biometrics. It is exchanged, together with the device token, for a 15-minute owner token (`dpt_`) held in memory. The token is accepted
 * only by the route families the Hub lists (sharing, comments, Copilot, summaries, related items); it is never stepped up except for STEP_UP_WINDOW after a password entry.
 * The Hub cannot verify that a biometric was used: the biometric is a phone-side gate only.
 */
export const PHONE_OWNER_CREDENTIAL_PREFIX = 'dpc_';
export const PHONE_OWNER_TOKEN_PREFIX = HUB_BEARER_PREFIXES['phone-owner-token'];
export const PHONE_OWNER_CREDENTIAL_TTL_MS = 30 * 24 * 3600_000;
export const PHONE_OWNER_TOKEN_TTL_MS = 15 * 60_000;

export const HUB_PHONE_OWNER_PATHS = {
  signIn: `${HUB_API_PREFIX}/auth/owner/phone/sign-in`,
  token: `${HUB_API_PREFIX}/auth/owner/phone/token`,
  stepUp: `${HUB_API_PREFIX}/auth/owner/phone/step-up`,
  signOut: `${HUB_API_PREFIX}/auth/owner/phone/sign-out`,
  /** Owner web session: the phones that are signed in, and revoking one. */
  list: `${HUB_API_PREFIX}/owner/phone-sign-ins`,
} as const;

const Iso = Type.String({ minLength: 20, maxLength: 40 });
const Password = Type.String({ minLength: 1, maxLength: 1024 });
const Token = Type.String({ pattern: '^dpt_[A-Za-z0-9_-]{43}$' });
const Secret = Type.String({ pattern: '^dpc_[A-Za-z0-9_-]{43}$' });
const Owner = Type.Object({ ownerId: Type.String(), displayName: Type.String() });

export const PhoneOwnerSignInRequest = Type.Object(
  {
    password: Password,
    /** `true` asks for the 30-day credential (the phone can hold it behind biometrics); `false` gets a 15-minute token only. */
    persist: Type.Boolean(),
  },
  { additionalProperties: false },
);
export type PhoneOwnerSignInRequest = Static<typeof PhoneOwnerSignInRequest>;

export const PhoneOwnerSignInResponse = Type.Object({
  /** Returned once, and only for `persist: true`. */
  secret: Type.Union([Secret, Type.Null()]),
  credentialExpiresAt: Iso,
  accessToken: Token,
  expiresAt: Iso,
  steppedUpUntil: Iso,
  owner: Owner,
});
export type PhoneOwnerSignInResponse = Static<typeof PhoneOwnerSignInResponse>;

export const PhoneOwnerTokenRequest = Type.Object({ secret: Secret }, { additionalProperties: false });
export type PhoneOwnerTokenRequest = Static<typeof PhoneOwnerTokenRequest>;

export const PhoneOwnerTokenResponse = Type.Object({ accessToken: Token, expiresAt: Iso, credentialExpiresAt: Iso, owner: Owner });
export type PhoneOwnerTokenResponse = Static<typeof PhoneOwnerTokenResponse>;

export const PhoneOwnerStepUpRequest = Type.Object({ password: Password }, { additionalProperties: false });
export type PhoneOwnerStepUpRequest = Static<typeof PhoneOwnerStepUpRequest>;

export const PhoneOwnerStepUpResponse = Type.Object({ ok: Type.Literal(true), steppedUpUntil: Iso });
export type PhoneOwnerStepUpResponse = Static<typeof PhoneOwnerStepUpResponse>;

export const PhoneSignIn = Type.Object({
  credentialId: Type.String({ minLength: 1, maxLength: 64 }),
  deviceId: Type.String(),
  deviceName: Type.String(),
  createdAt: Iso,
  expiresAt: Iso,
  lastUsedAt: Type.Union([Iso, Type.Null()]),
});
export type PhoneSignIn = Static<typeof PhoneSignIn>;
export const PhoneSignInListResponse = Type.Array(PhoneSignIn);
export type PhoneSignInListResponse = Static<typeof PhoneSignInListResponse>;
export const PhoneSignInParams = Type.Object({ credentialId: Type.String({ minLength: 1, maxLength: 64, pattern: '^[A-Za-z0-9_-]+$' }) });
