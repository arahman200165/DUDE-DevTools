import type { AiErrorCode } from './errors.js';
import type { AiSlot, AiTask, EgressClass } from './slots.js';

/** Time and timers, injected (the package names no host global). `now` is epoch milliseconds. */
export interface ClockPort {
  now(): number;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** The owner's choice for one task. */
export interface AiTaskSetting {
  enabled: boolean;
  providerId?: string;
  /** Overrides the provider's first model for the slot. */
  model?: string;
  timeoutMs?: number;
}

/** `savesphere.ai.*` Hub settings (PD-263), read per call so a change applies at once. */
export interface AiSettingsPort {
  task(task: AiTask): Promise<AiTaskSetting>;
  /** Monthly cloud cap in micro-USD. The default is 0, so no cloud call is possible until the owner sets one. */
  monthlyCapMicroUsd(): Promise<number>;
  /** The global AI pause (PD-254); every task then reports `task-disabled`. */
  paused?(): Promise<boolean>;
}

/** Item-level guards (PD-229, PD-264). Both answer true when ANY of the IDs is excluded, so one flagged item refuses the whole call. */
export interface ItemGuardPort {
  isVault(itemIds: readonly string[]): Promise<boolean>;
  neverCloud(itemIds: readonly string[]): Promise<boolean>;
}

/** Closed outcome: `ok`, `failed:<code>` (after a send) or `refused:<code>` (before a send). Never free text. */
export type DisclosureOutcome = 'ok' | `failed:${AiErrorCode}` | `refused:${AiErrorCode}`;

/** What a call disclosed. Counts and closed codes only: never content, prompts, item IDs or keys. */
export interface DisclosureRecord {
  task: AiTask;
  slot: AiSlot;
  providerId: string;
  model: string;
  egress: EgressClass;
  /** Bytes sent (0 when refused before the send). */
  bytes: number;
  inputTokens: number;
  outputTokens: number;
  /** How many items the call covered, not which. */
  itemCount: number;
  at: number;
  outcome: DisclosureOutcome;
}

/** One usage-ledger row. Its only strings are ids and closed names, so no content can reach it by construction. */
export interface LedgerRow {
  task: AiTask;
  providerId: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  /** Cost estimate in micro-USD; 0 for a local or failed call. */
  costMicroUsd: number;
  at: number;
}

/**
 * The Hub's ledger store. `record` is called once per call: a call refused before a send passes `ledger: null` (nothing was spent),
 * a failed call passes a zero-cost row. `monthToDateMicroUsd` takes a UTC `YYYY-MM` key and sums that month's ledger costs.
 */
export interface DisclosureLedgerPort {
  record(disclosure: DisclosureRecord, ledger: LedgerRow | null): Promise<void>;
  monthToDateMicroUsd(month: string): Promise<number>;
}

export const AI_AUDIT_EVENTS = ['ai-call', 'ai-spend-cap-exceeded', 'ai-provider-failed'] as const;
export type AiAuditEvent = (typeof AI_AUDIT_EVENTS)[number];

/** An audit event's payload: counts and closed names only (PD-263). */
export interface AiAuditPayload {
  task: AiTask;
  providerId: string;
  model: string;
  egress: EgressClass;
  itemCount: number;
  inputTokens: number;
  outputTokens: number;
  costMicroUsd: number;
  code?: AiErrorCode;
}

/** The Hub writes the `savesphere.*` audit event. An audit failure never fails a call. */
export interface AuditPort {
  emit(event: AiAuditEvent, payload: AiAuditPayload): void | Promise<void>;
}
