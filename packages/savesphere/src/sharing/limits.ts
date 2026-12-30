/**
 * Sharing limits (32-SS6, Milestone 1054; PD-269, PD-271, PD-274, PD-276, PD-277, PD-280). The Hub enforces them and the owner surfaces show them. Byte sizes are binary. `includedItemsPerShare`, `ownerPresets`
 * and the two name lengths are bounds the plan does not state; they keep requests and rows finite.
 */
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

export const SHARING_LIMITS = {
  guests: 25,
  shares: 200,
  includedItemsPerShare: 1000,
  ownerPresets: 50,
  presetNameMaxLength: 80,
  guestDisplayNameMaxLength: 80,
  guestEmailMaxLength: 254,
  inviteTtlMs: 7 * DAY_MS,
  /** Rolling: every use moves the expiry this far ahead. */
  guestSessionTtlMs: 30 * DAY_MS,
  guestFileMaxBytes: 100 * 1024 * 1024,
  guestStorageMaxBytes: 2 * 1024 * 1024 * 1024,
  guestRequestsPerMinute: 120,
  /** Revocation, expiry or a capability change closes affected sockets within this. */
  socketCloseDeadlineMs: 5000,
  commentMaxLength: 10_000,
  commentsPerItem: 1000,
  publicLinks: 200,
  publicLinkDefaultTtlMs: 30 * DAY_MS,
  publicLinkMinTtlMs: DAY_MS,
  publicVisitsPerMinutePerAddress: 30,
  publicPasswordAttempts: 5,
  publicPasswordWindowMs: 15 * MINUTE_MS,
  /** The ceiling over all addresses for one link in the same window: it bounds guessing from many addresses, and only people holding the link's token can reach it. */
  publicPasswordAttemptsPerLink: 50,
  publicPasswordMinLength: 8,
  publicPasswordMaxLength: 256,
  publicLinkMaxExpiryDays: 3650,
  publicViewLimitMax: 1_000_000,
  /** A visit is not extended by use; after it the link is opened again, which counts another view. */
  publicVisitTtlMs: 60 * MINUTE_MS,
  /** Live visits kept for one link from one address and in all; the oldest beyond either ends. */
  publicVisitsPerLinkAndAddress: 20,
  publicVisitsPerLink: 1000,
  /** The per-link, per-day access table: rows older than this, or beyond the row cap, are dropped. */
  publicAccessDays: 365,
  publicAccessRows: 50_000,
  /** The shortest verbatim copy of guest text the "excluded" AI policy still attributes. */
  guestPrintMinChars: 16,
} as const;
