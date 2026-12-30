import Type, { type Static } from 'typebox';
import { SaveSphereGuestSelf } from './savesphere-guest-view.schema.js';

/**
 * Guest sign-in and sessions (32-SS6, Milestone 1055; PD-269, PD-270). A guest is a named Google account the owner invited; it is never the owner and never gets an owner session.
 *
 * Credential types, route by route:
 * - `POST /guest/invite/start`   none (rate limited): begins redeeming an invite. The one-time invite token travels in the BODY only, never in a path or query.
 * - `POST /guest/sign-in/start`  none (rate limited, never reveals whether any account is a guest): begins a returning guest's sign-in.
 * - `GET  /guest/session`        guest cookie (`__Host-dude_guest`): who is signed in, plus the CSRF value for the guest's mutating requests.
 * - `POST /guest/sign-out`       guest cookie plus the `x-dude-csrf` header: ends this session.
 *
 * Both starts answer an authorization URL the browser navigates to, and set a short-lived cookie that binds the flow to that browser; the provider comes back to the shared `GET /auth/oidc/callback`, which redirects to
 * `/shared`, on a refusal with `?signIn=failed|unavailable|locked|retry` (`retry`: finish in the browser that started, or start again).
 * Every route refuses (403) unless the owner has sharing turned on and not paused.
 */
export const HUB_GUEST_PATH_PREFIX = '/api/v1/guest/';
export const HUB_GUEST_PATHS = {
  inviteStart: '/api/v1/guest/invite/start',
  signInStart: '/api/v1/guest/sign-in/start',
  session: '/api/v1/guest/session',
  signOut: '/api/v1/guest/sign-out',
} as const;

/** The guest app's page (it arrives with Milestone 1063): the only place the guest side of the callback ever redirects to. */
export const HUB_GUEST_APP_PAGE = '/shared';
/** An invite link is `<origin>/shared#invite=<token>` (Milestone 1059): in the fragment, so the token never reaches a request line. */
export const HUB_GUEST_INVITE_FRAGMENT = 'invite';
export const HUB_GUEST_SIGN_IN_QUERY = 'signIn';
export const HUB_GUEST_SIGN_IN_RESULTS = ['failed', 'unavailable', 'locked', 'retry'] as const;
export type HubGuestSignInResult = (typeof HUB_GUEST_SIGN_IN_RESULTS)[number];

/** A wrong or malformed token is refused by the handler (and counted), not by the schema. */
export const GuestInviteStartRequest = Type.Object({ inviteToken: Type.String({ minLength: 1, maxLength: 256 }) }, { additionalProperties: false });
export type GuestInviteStartRequest = Static<typeof GuestInviteStartRequest>;

export const GuestSignInStartRequest = Type.Object({}, { additionalProperties: false });
export type GuestSignInStartRequest = Static<typeof GuestSignInStartRequest>;

export const GuestStartResponse = Type.Object({ authorizationUrl: Type.String(), expiresAt: Type.String() }, { additionalProperties: false });
export type GuestStartResponse = Static<typeof GuestStartResponse>;

export const GuestSessionResponse = Type.Object({ guest: SaveSphereGuestSelf, csrfToken: Type.String(), expiresAt: Type.String() }, { additionalProperties: false });
export type GuestSessionResponse = Static<typeof GuestSessionResponse>;
