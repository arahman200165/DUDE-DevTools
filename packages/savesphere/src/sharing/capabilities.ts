/**
 * The closed capability set of a share (32-SS6, Milestone 1054; PD-272). Reading is implicit in every live share and is not a capability. `tasks` is "work tasks", `move` is "move within the share",
 * `trash` is "trash and restore" and `organize` is "tags and properties". A value outside this list grants nothing.
 */
export const SHARE_CAPABILITIES = ['comment', 'edit', 'add', 'tasks', 'move', 'trash', 'organize', 'history', 'download', 'search', 'aiText'] as const;
export type ShareCapability = (typeof SHARE_CAPABILITIES)[number];

export function isShareCapability(value: unknown): value is ShareCapability {
  return typeof value === 'string' && (SHARE_CAPABILITIES as readonly string[]).includes(value);
}

/** The known capabilities of `values`, once each, in `SHARE_CAPABILITIES` order. */
const canonical = (values: readonly unknown[]): ShareCapability[] => SHARE_CAPABILITIES.filter((capability) => values.includes(capability));

/** For a write: the canonical set, or null when the input is not an array of distinct known capabilities (nothing is silently dropped). */
export function validateShareCapabilities(values: unknown): ShareCapability[] | null {
  if (!Array.isArray(values)) return null;
  const set = canonical(values);
  return set.length === values.length ? set : null;
}

/** For a read of stored JSON text: the known capabilities, or none when the text is not a JSON array. Never throws. */
export function parseStoredCapabilities(text: unknown): ShareCapability[] {
  if (typeof text !== 'string') return [];
  try {
    const value: unknown = JSON.parse(text);
    return Array.isArray(value) ? canonical(value) : [];
  } catch {
    return [];
  }
}

/** Several shares reaching one item: the guest holds the union (PD-271). */
export function unionCapabilities(sets: readonly (readonly ShareCapability[])[]): ShareCapability[] {
  return canonical(sets.flat());
}
