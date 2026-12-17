import type { Proposal } from './proposal.js';
import { isConfidence } from './proposal.js';
import { normalizeTagName } from '../item.js';

/**
 * The learning prior (32-SS5, Milestone 1032, PD-257): "None server-side beyond the owner's own accept and reject history used as a prior (a counter per tag and destination)". It is a pure reducer over the owner's
 * decisions and a bounded nudge of a confidence. It is stored locally on the Hub, and it is NEVER an input to a provider: no prompt, request or disclosure carries a counter, and nothing here is a training signal.
 *
 * The adjustment is bounded to +/- 0.05, so a history can move a suggestion across the owner's threshold only when it is within 0.05 of it, and can never turn a low-confidence guess into an auto-applied one.
 */
export const PRIOR_KINDS = ['tag', 'destination'] as const;
export type PriorKind = (typeof PRIOR_KINDS)[number];

export const PRIOR_OUTCOMES = ['accepted', 'rejected', 'never'] as const;
export type PriorOutcome = (typeof PRIOR_OUTCOMES)[number];

export const PRIOR_MAX_ADJUSTMENT = 0.05;
/** Counters saturate: when one reaches this both halve, so the ratio survives and the state stays small. */
export const PRIOR_COUNTER_MAX = 10_000;
/** Entries kept per kind; the least-used are dropped first (deterministically). */
export const PRIOR_ENTRIES_MAX = 5000;
/** Smoothing: a key with few decisions moves the score little. */
const SMOOTHING = 4;

/** One counter. The canonical form is a sorted ARRAY, never an object keyed by tag name (a tag may be named `__proto__`). */
export interface PriorEntry {
  key: string;
  accepted: number;
  rejected: number;
  /** "Never suggest this" (the owner's explicit block). */
  never: boolean;
}

export interface OrganizePrior {
  tags: readonly PriorEntry[];
  destinations: readonly PriorEntry[];
}

export const EMPTY_PRIOR: OrganizePrior = { tags: [], destinations: [] };

export interface PriorEvent {
  kind: PriorKind;
  /** A normalised tag name, or a collection ID. */
  key: string;
  outcome: PriorOutcome;
}

const compareKey = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function reduceEntries(entries: readonly PriorEntry[], events: readonly PriorEvent[]): PriorEntry[] {
  const map = new Map<string, PriorEntry>();
  for (const entry of entries) map.set(entry.key, { ...entry });
  for (const event of events) {
    const entry = map.get(event.key) ?? { key: event.key, accepted: 0, rejected: 0, never: false };
    if (event.outcome === 'accepted') entry.accepted += 1;
    else if (event.outcome === 'rejected') entry.rejected += 1;
    else entry.never = true;
    if (entry.accepted > PRIOR_COUNTER_MAX || entry.rejected > PRIOR_COUNTER_MAX) {
      entry.accepted = Math.floor(entry.accepted / 2);
      entry.rejected = Math.floor(entry.rejected / 2);
    }
    map.set(event.key, entry);
  }
  let out = [...map.values()];
  if (out.length > PRIOR_ENTRIES_MAX) {
    out.sort((a, b) => Number(b.never) - Number(a.never) || b.accepted + b.rejected - (a.accepted + a.rejected) || compareKey(a.key, b.key));
    out = out.slice(0, PRIOR_ENTRIES_MAX);
  }
  return out.sort((a, b) => compareKey(a.key, b.key));
}

/** The prior after `events` (a new value; the input is never changed). An event of an unknown kind or outcome, or with a key that is not a string, is ignored. */
export function reducePrior(prior: OrganizePrior, events: readonly PriorEvent[]): OrganizePrior {
  const valid = events.filter((event) => event !== null && typeof event === 'object' && (PRIOR_KINDS as readonly string[]).includes(event.kind) && (PRIOR_OUTCOMES as readonly string[]).includes(event.outcome) && typeof event.key === 'string' && event.key.length > 0 && event.key.length <= 128);
  return {
    tags: reduceEntries(prior.tags, valid.filter((event) => event.kind === 'tag')),
    destinations: reduceEntries(prior.destinations, valid.filter((event) => event.kind === 'destination')),
  };
}

function find(prior: OrganizePrior, kind: PriorKind, key: string): PriorEntry | undefined {
  const entries = kind === 'tag' ? prior.tags : prior.destinations;
  return entries.find((entry) => entry.key === key);
}

/** True when the owner said "never suggest this" for a tag or a destination. */
export function isNeverSuggested(prior: OrganizePrior, kind: PriorKind, key: string): boolean {
  return find(prior, kind, key)?.never === true;
}

/** The nudge for a key, in [-0.05, 0.05]: the smoothed accept-minus-reject balance times 0.05. Zero without history. */
export function priorNudge(prior: OrganizePrior, kind: PriorKind, key: string): number {
  const entry = find(prior, kind, key);
  if (entry === undefined) return 0;
  const balance = (entry.accepted - entry.rejected) / (entry.accepted + entry.rejected + SMOOTHING);
  return Math.max(-PRIOR_MAX_ADJUSTMENT, Math.min(PRIOR_MAX_ADJUSTMENT, balance * PRIOR_MAX_ADJUSTMENT));
}

/** `confidence` nudged by the prior and clamped to [0, 1]. An invalid confidence is returned as 0 (it would be refused by the apply layer anyway). */
export function scoreAdjust(prior: OrganizePrior, kind: PriorKind, key: string, confidence: number): number {
  if (!isConfidence(confidence)) return 0;
  return Math.max(0, Math.min(1, confidence + priorNudge(prior, kind, key)));
}

/** A copy of `proposal` whose tag and notebook confidences are nudged by the prior (tags by tag name, the notebook by collection ID). Nothing else changes. */
export function applyPrior(proposal: Proposal, prior: OrganizePrior): Proposal {
  const fields = { ...proposal.fields };
  if (fields.tags !== undefined) {
    fields.tags = { values: fields.tags.values.map((tag) => ({ ...tag, confidence: scoreAdjust(prior, 'tag', normalizeTagName(tag.name) ?? tag.name, tag.confidence) })) };
  }
  if (fields.notebook?.collectionId !== undefined) {
    fields.notebook = { ...fields.notebook, confidence: scoreAdjust(prior, 'destination', fields.notebook.collectionId, fields.notebook.confidence) };
  }
  return { ...proposal, fields };
}
