import Type, { type Static } from 'typebox';
import { SAVESPHERE_ID_PATTERN } from './savesphere-notes.schema.js';
import { SAVESPHERE_SHARE_TARGET_KINDS, SAVESPHERE_SHARING_LIMITS, SaveSphereShareCapabilities } from './savesphere-sharing.schema.js';

/**
 * Sharing, the GUEST side (32-SS6, Milestone 1054; PD-270): what a signed-in guest may be told about themselves and their shares. These shapes are a list of ALLOWED fields, closed to anything else, and are
 * never built by trimming an owner DTO. Deliberately absent: other guests, included or target IDs, the AI policy, revisions, owner data and every credential. The item read model arrives with Milestone 1056.
 */
const closed = { additionalProperties: false } as const;

export const SaveSphereGuestSelf = Type.Object({
  displayName: Type.String({ maxLength: SAVESPHERE_SHARING_LIMITS.guestDisplayNameMaxLength }),
  email: Type.String({ maxLength: SAVESPHERE_SHARING_LIMITS.guestEmailMaxLength }),
}, closed);
export type SaveSphereGuestSelf = Static<typeof SaveSphereGuestSelf>;

/** One row of "Shared with me". */
export const SaveSphereGuestShare = Type.Object({
  shareId: Type.String({ pattern: SAVESPHERE_ID_PATTERN, maxLength: 64 }),
  kind: Type.Unsafe<(typeof SAVESPHERE_SHARE_TARGET_KINDS)[number]>(Type.String({ enum: [...SAVESPHERE_SHARE_TARGET_KINDS] })),
  /** The name of the shared thing. */
  title: Type.String({ maxLength: 300 }),
  capabilities: SaveSphereShareCapabilities,
  expiresAt: Type.Union([Type.String({ minLength: 1, maxLength: 40 }), Type.Null()]),
}, closed);
export type SaveSphereGuestShare = Static<typeof SaveSphereGuestShare>;

export const SaveSphereGuestSharesResponse = Type.Object({ shares: Type.Array(SaveSphereGuestShare, { maxItems: SAVESPHERE_SHARING_LIMITS.shares }) }, closed);
export type SaveSphereGuestSharesResponse = Static<typeof SaveSphereGuestSharesResponse>;
