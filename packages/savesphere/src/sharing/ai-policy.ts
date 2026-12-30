/** What the owner's AI may do with guest writing (PD-280): a policy per share, started from a global default. */
export const GUEST_AI_POLICIES = ['full', 'read', 'excluded'] as const;
export type GuestAiPolicy = (typeof GUEST_AI_POLICIES)[number];

export const DEFAULT_GUEST_AI_POLICY: GuestAiPolicy = 'read';

export function isGuestAiPolicy(value: unknown): value is GuestAiPolicy {
  return typeof value === 'string' && (GUEST_AI_POLICIES as readonly string[]).includes(value);
}

/** The class is the strictest policy among the contributing shares (spike 1050). No policy, or an unknown one, is `excluded`. */
export function strictestAiPolicy(policies: readonly unknown[]): GuestAiPolicy {
  if (policies.length === 0 || policies.some((p) => p === 'excluded' || !isGuestAiPolicy(p))) return 'excluded';
  return policies.includes('read') ? 'read' : 'full';
}
