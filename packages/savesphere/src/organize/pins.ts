import type { FieldKind } from './proposal.js';

/**
 * Pins (32-SS5, Milestone 1032, PD-257). An owner choice pins a field of an item: manually setting OR rejecting a suggestion for the title, type, tags or destination pins that field on that item, and the AI never
 * overwrites it. Pins are a field on the item and sync, so their merge is deterministic and needs no clock: the SET UNION (`pinsMerge`), which is commutative, associative and idempotent.
 *
 * Known limit: a union cannot express "unpin" across replicas (a side that removed a pin loses to a side that kept it). Un-pinning is therefore a later, separate decision (it needs a per-pin tombstone); until then a pin
 * is permanent, which is the safe direction: the worst case is an AI suggestion that is not offered.
 */
export const PIN_FIELDS = ['title', 'type', 'tags', 'destination'] as const;
export type PinField = (typeof PIN_FIELDS)[number];

export type Pins = Partial<Record<PinField, true>>;

export const NO_PINS: Readonly<Pins> = Object.freeze({});

/** The pin that guards a field kind: `notebook` is the `destination` pin; links and properties have none (they are never pinned, and links are never auto-applied). */
export function pinForField(kind: FieldKind): PinField | null {
  switch (kind) {
    case 'title':
      return 'title';
    case 'type_id':
      return 'type';
    case 'tags':
      return 'tags';
    case 'notebook':
      return 'destination';
    default:
      return null;
  }
}

/** Reads untrusted pins (a stored value, a synced one): only the four known keys, only `true`. Anything else, `__proto__` included, is dropped. Returns a fresh object with keys in canonical order. */
export function parsePins(value: unknown): Pins {
  const out: Pins = {};
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return out;
  for (const field of PIN_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(value, field) && (value as Record<string, unknown>)[field] === true) out[field] = true;
  }
  return out;
}

export function isPinned(pins: Pins | null | undefined, field: PinField): boolean {
  return pins !== null && pins !== undefined && Object.prototype.hasOwnProperty.call(pins, field) && (pins as Record<string, unknown>)[field] === true;
}

/** `pins` with `field` pinned (a new object; the input is never changed). */
export function pinField(pins: Pins | null | undefined, field: PinField): Pins {
  const out = parsePins(pins);
  if (PIN_FIELDS.includes(field)) out[field] = true;
  return parsePins(out);
}

/** The union of two pin sets, canonical key order: `pinsMerge(a, b)` equals `pinsMerge(b, a)`, merging is associative and `pinsMerge(a, a)` equals `a`. */
export function pinsMerge(a: Pins | null | undefined, b: Pins | null | undefined): Pins {
  const left = parsePins(a);
  const right = parsePins(b);
  const out: Pins = {};
  for (const field of PIN_FIELDS) if (left[field] === true || right[field] === true) out[field] = true;
  return out;
}

export function pinsEqual(a: Pins | null | undefined, b: Pins | null | undefined): boolean {
  const left = parsePins(a);
  const right = parsePins(b);
  return PIN_FIELDS.every((field) => (left[field] === true) === (right[field] === true));
}

/** The pinned fields as a list in canonical order. */
export function pinnedFields(pins: Pins | null | undefined): PinField[] {
  return PIN_FIELDS.filter((field) => isPinned(pins, field));
}

/** What an owner action on a suggestion pins: setting a field by hand, or rejecting (not accepting) the suggestion for it. Accepting a suggestion pins nothing. */
export type OwnerFieldAction = 'set' | 'reject' | 'accept';

export function pinsAfterOwnerAction(pins: Pins | null | undefined, field: PinField, action: OwnerFieldAction): Pins {
  return action === 'accept' ? parsePins(pins) : pinField(pins, field);
}
