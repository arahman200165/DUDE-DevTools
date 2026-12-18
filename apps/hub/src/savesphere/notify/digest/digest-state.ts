import { DIGEST_FAILURE_CODES, DIGEST_OUTCOMES } from '@dude-devtools/contracts/hub';
import type { DigestFailureCode, DigestOutcome } from '@dude-devtools/contracts/hub';
import type { Db } from '@dude-devtools/sqlite-store';

/**
 * The digest's own Hub-side state (32-SS5, Milestone 1041): ONE `settings` row named `notify.digest` in `savesphere.db` (no migration). The SCHEDULE is not here (it is the `digest` group of the notification preferences, so every
 * client and the Hub read one document); this is what only the Hub knows: which connected account sends, the baseline the schedule counts from, the last send and outcome, the breaker and the retry clock.
 * Strictly typed on the way in and out: a damaged or unknown row reads as the empty state. No address, token or content is ever in it.
 */
export const DIGEST_STATE_ROW = 'notify.digest';

export interface DigestStateRow {
  /** The connection (Gmail or Microsoft) that sends. */
  accountId: string | null;
  /** The baseline of `nextDigestAt`: the last send, or the instant the schedule was last turned on or changed. */
  since: string | null;
  lastSentAt: string | null;
  lastOutcome: { at: string; outcome: DigestOutcome; code: DigestFailureCode | null } | null;
  /** Consecutive counted failures. */
  failures: number;
  /** The earliest instant the next attempt may run (a backoff or a set-up problem's recheck). */
  nextAttemptAt: string | null;
  /** The breaker or a problem only the owner can fix: nothing is attempted until the owner saves the schedule again or a test send succeeds. */
  disabled: DigestFailureCode | null;
}

export const emptyDigestState = (): DigestStateRow => ({ accountId: null, since: null, lastSentAt: null, lastOutcome: null, failures: 0, nextAttemptAt: null, disabled: null });

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const instant = (value: unknown): string | null => (typeof value === 'string' && value.length <= 40 && !Number.isNaN(Date.parse(value)) ? value : null);
const id = (value: unknown): string | null => (typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value) ? value : null);
const failureCode = (value: unknown): DigestFailureCode | null => ((DIGEST_FAILURE_CODES as readonly unknown[]).includes(value) ? value as DigestFailureCode : null);

export function decodeDigestState(text: string | undefined): DigestStateRow {
  if (text === undefined) return emptyDigestState();
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return emptyDigestState(); }
  if (!isRecord(raw)) return emptyDigestState();
  const outcome = raw['lastOutcome'];
  const at = isRecord(outcome) ? instant(outcome['at']) : null;
  const kind = isRecord(outcome) && (DIGEST_OUTCOMES as readonly unknown[]).includes(outcome['outcome']) ? outcome['outcome'] as DigestOutcome : null;
  const failures = raw['failures'];
  return {
    accountId: id(raw['accountId']),
    since: instant(raw['since']),
    lastSentAt: instant(raw['lastSentAt']),
    lastOutcome: at !== null && kind !== null && isRecord(outcome) ? { at, outcome: kind, code: failureCode(outcome['code']) } : null,
    failures: typeof failures === 'number' && Number.isInteger(failures) && failures >= 0 && failures <= 1000 ? failures : 0,
    nextAttemptAt: instant(raw['nextAttemptAt']),
    disabled: failureCode(raw['disabled']),
  };
}

export const encodeDigestState = (row: DigestStateRow): string => JSON.stringify(decodeDigestState(JSON.stringify(row)));

export function readDigestState(db: Db): DigestStateRow {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(DIGEST_STATE_ROW) as { value: string } | undefined;
  return decodeDigestState(row?.value);
}

export function writeDigestState(db: Db, row: DigestStateRow, at: string): void {
  db.prepare('INSERT INTO settings(key, value, updated_at) VALUES(?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at').run(DIGEST_STATE_ROW, encodeDigestState(row), at);
}
