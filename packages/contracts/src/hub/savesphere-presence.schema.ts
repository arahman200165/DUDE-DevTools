import Type, { type Static } from 'typebox';

/**
 * "Who is here" (32-SS6, Milestone 1072, PD-275): the people who have one item open, computed by the Hub with names it sets. A person is a kind and a name, never an ID, an email or a cursor, and each
 * receiver gets the OTHERS: the owner's list holds guests, a guest's list holds the owner and other guests. The owner hears it on the realtime socket (`item-presence`); a guest cannot join that socket,
 * so a guest hears it on a presence socket of the guest document path (`HUB_GUEST_PRESENCE_PATH`), which also says "I have this item open" for a guest who only views it.
 */
export const SAVESPHERE_PRESENCE_MAX_PEOPLE = 50;
export const SAVESPHERE_PRESENCE_NAME_MAX_LENGTH = 100;

const ItemId = Type.String({ pattern: '^[A-Za-z0-9_-]{1,64}$' });

export const SaveSpherePresencePerson = Type.Object(
  { kind: Type.Union([Type.Literal('owner'), Type.Literal('guest')]), name: Type.String({ minLength: 1, maxLength: SAVESPHERE_PRESENCE_NAME_MAX_LENGTH }) },
  { additionalProperties: false },
);
export type SaveSpherePresencePerson = Static<typeof SaveSpherePresencePerson>;

export const SaveSpherePresencePeople = Type.Array(SaveSpherePresencePerson, { maxItems: SAVESPHERE_PRESENCE_MAX_PEOPLE });

/** The payload of the realtime `item-presence` event (owner browser sockets only). An empty list means nobody else has the item open. */
export const SaveSphereItemPresence = Type.Object({ itemId: ItemId, people: SaveSpherePresencePeople });
export type SaveSphereItemPresence = Static<typeof SaveSphereItemPresence>;

/** What a guest sends on a presence socket. `watch` names the one item this socket has open (a second `watch` replaces it). */
export const SaveSphereGuestPresenceClientControl = Type.Union([
  Type.Object({ type: Type.Literal('hello'), protocolVersion: Type.Integer({ minimum: 1 }), minHubProtocol: Type.Integer({ minimum: 1 }) }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('watch'), item: ItemId }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('heartbeat') }, { additionalProperties: false }),
]);
export type SaveSphereGuestPresenceClientControl = Static<typeof SaveSphereGuestPresenceClientControl>;
