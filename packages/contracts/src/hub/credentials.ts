/**
 * The closed list of credential types a Hub route can declare (every route names exactly the ones it accepts). `ingest-token` (`dit_`,
 * 32-SS1 Milestone 843, PD-119) is accepted ONLY by routes under `/api/v1/ingest/` and by no other route; the other bearer families are
 * the owner session (`dob_`) and the device token (`ddt_`). `vault-token` (`dvt_`, 32-SS2 Milestone 883, PD-177) is the short-lived Android vault bearer minted from a device token plus the owner password: it is accepted ONLY by the vault routes under `/api/v1/savesphere/vault/` (and by none of the owner routes). `phone-owner-token` (`dpt_`, 32-SS6 Milestone 1082, PD-283) is the 15-minute owner token of a signed-in Android phone: accepted ONLY by the listed owner routes (`apps/hub/src/security/phone-route-allowlist.ts`). `guest-cookie` (32-SS6 Milestone 1055, PD-269, PD-270) is the `__Host-dude_guest` session cookie of an invited Google guest: accepted ONLY by routes under `/api/v1/guest/`, which in turn accept no owner, device or ingest credential. The sign-in gate's allowlist (`apps/hub/src/security/route-gating-allowlist.ts`)
 * is expressed in these terms.
 */
export const HUB_CREDENTIAL_TYPES = ['none', 'setup-token', 'owner-cookie', 'owner-bearer', 'device-token', 'ingest-token', 'vault-token', 'phone-owner-token', 'guest-cookie'] as const;
export type HubCredentialType = (typeof HUB_CREDENTIAL_TYPES)[number];

/** The bearer token prefixes, one per family. Every prefix is distinct and no prefix is a prefix of another. */
export const HUB_BEARER_PREFIXES = { 'owner-bearer': 'dob_', 'device-token': 'ddt_', 'ingest-token': 'dit_', 'vault-token': 'dvt_', 'phone-owner-token': 'dpt_' } as const;

/** `dvt_`: the vault token's prefix (PD-177). */
export const VAULT_TOKEN_PREFIX = HUB_BEARER_PREFIXES['vault-token'];
