import { parsePins, pinsEqual, pinsMerge } from '@dude-devtools/savesphere';
import type { PinField, Pins } from '@dude-devtools/savesphere';
import { appendFeed } from './change-feed.js';
import type { SaveSphereActor, SaveSphereContext } from './context.js';

/**
 * The per-item pins and the owner-edited flag (32-SS5, Milestone 1032, PD-257), the two columns migration 0035 added to `items`.
 *
 * A PIN says "the owner decided this field": the AI never overwrites a pinned title, type, tag set or destination (`applyProposal` refuses it as `pinned`). The OWNER pins a field by setting it by hand, by rejecting a
 * suggestion for it, or explicitly (`PUT /items/:id/pins`). Only the actor `owner` pins: the AI's own writes, an import's, a device replica's and the system's never do, so an applied proposal or a bookmark's fetched
 * title can never lock a field. `owner_edited` is the same rule for the automatic apply: once the owner has touched an item's metadata (or typed into its document) nothing is applied without review.
 * Pins are item metadata that SYNCS (the optional `pins` attribute of the item entity, merged as a set union); a pin is permanent in this milestone because a union cannot express an unpin across replicas.
 */
export const AI_ACTOR: SaveSphereActor = { kind: 'system', id: 'ai' };
export const isAiActor = (actor: SaveSphereActor): boolean => actor.kind === 'system' && actor.id === 'ai';

/** True for an actor whose manual change pins a field: the owner (a browser or the desktop shell with the owner credential), never a device replica, an import, the AI or the system. */
export const pinsOnManualChange = (actor: SaveSphereActor): boolean => actor.kind === 'owner';

export function readPins(ctx: SaveSphereContext, itemId: string): Pins {
  const row = ctx.db.prepare('SELECT pins FROM items WHERE id = ?').get(itemId) as { pins: string } | undefined;
  if (row === undefined) return {};
  return parsePinsText(row.pins);
}

export function parsePinsText(text: string): Pins {
  try {
    return parsePins(JSON.parse(text) as unknown);
  } catch {
    return {};
  }
}

export const pinsText = (pins: Pins): string => JSON.stringify(parsePins(pins));

/** Marks an item as edited by the owner (the automatic apply never touches it). Idempotent. */
export function markOwnerEdited(ctx: SaveSphereContext, itemId: string): void {
  ctx.db.prepare('UPDATE items SET owner_edited = 1 WHERE id = ? AND owner_edited = 0').run(itemId);
}

export function isOwnerEdited(ctx: SaveSphereContext, itemId: string): boolean {
  const row = ctx.db.prepare('SELECT owner_edited FROM items WHERE id = ?').get(itemId) as { owner_edited: number } | undefined;
  return row !== undefined && row.owner_edited === 1;
}

/**
 * The hook of the manual item paths (tags and collections) AFTER their write moved the item's revision: when the actor is the owner the item becomes owner-edited and `fields` are pinned. A changed pin set also gets a feed
 * row for the item at its current revision, because the tag or membership row of that revision alone does not tell a replica the item entity changed. No revision move of its own (the write already made one).
 */
export function noteManualChange(ctx: SaveSphereContext, itemId: string, actor: SaveSphereActor, fields: readonly PinField[], at: number): void {
  if (!pinsOnManualChange(actor)) return;
  markOwnerEdited(ctx, itemId);
  const row = ctx.db.prepare('SELECT pins, revision FROM items WHERE id = ?').get(itemId) as { pins: string; revision: number } | undefined;
  if (row === undefined) return;
  const current = parsePinsText(row.pins);
  const next = pinsMerge(current, Object.fromEntries(fields.map((field) => [field, true])) as Pins);
  if (pinsEqual(current, next)) return;
  ctx.db.prepare('UPDATE items SET pins = ? WHERE id = ?').run(pinsText(next), itemId);
  appendFeed(ctx.db, { kind: 'item', id: itemId, op: 'upsert', revision: row.revision, at, deviceId: null });
}
