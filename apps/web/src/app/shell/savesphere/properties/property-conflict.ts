import type { SaveSpherePropertyDef, SaveSpherePropertyWriteResult } from '@dude-devtools/contracts/hub';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { formatValue, isSetKind, setEntryNames, setMinus, type StoredValue, type TitleLookup } from './property-values';

/**
 * The view model of a property write's outcome (32-SS5, Milestone 1010; PD-244): what the Hub did with an edit made at an older revision, said in plain words. The Hub merges a stale write three ways
 * (multi-select and relation values as an add-wins set, text on the Hub, anything else last-writer-wins) and answers with the value NOW stored, so an edit is never silently dropped: a lossy merge names the
 * value that did not make it and offers it back (`restoreValue`). Pure: sentences are fixed text, and values and titles are returned as data for the template to show in their own elements.
 */

type Def = Pick<SaveSpherePropertyDef, 'kind' | 'config'>;

export type OutcomeTone = 'saved' | 'unchanged' | 'cleared' | 'merged' | 'conflict';

export interface WriteOutcome {
  readonly tone: OutcomeTone;
  /** A fixed sentence. */
  readonly message: string;
  /** What the property holds now, in plain words (`empty` when cleared). */
  readonly nowShows: string;
  /** The value that did not make it, in plain words, or null. */
  readonly notKept: string | null;
  /** The value that did not make it, as stored, so "Use this instead" can write it back. Null when nothing was lost. */
  readonly restoreValue: StoredValue | null;
  /** Set kinds: what each side added, in plain words. */
  readonly yourAdditions: readonly string[];
  readonly elsewhereAdditions: readonly string[];
}

export interface WriteContext {
  /** What the editor sent. */
  readonly attempted: StoredValue | null;
  /** The value the editor saw when it started (the merge base). */
  readonly base: StoredValue | null;
}

/** The sentence for a lossy merge's reason. */
export const CONFLICT_TEXT: Readonly<Record<'concurrent-edit' | 'limit-exceeded', string>> = {
  'concurrent-edit': 'This was changed somewhere else at the same time. The Hub kept one value; the other is shown below, and nothing was thrown away.',
  'limit-exceeded': 'Combining the two changes would go past the limit of 100 entries, so the Hub kept one list; the other is shown below, and nothing was thrown away.',
};

export function describeWrite(def: Def, context: WriteContext, result: Pick<SaveSpherePropertyWriteResult, 'status' | 'value' | 'conflict'>, lookup: TitleLookup): WriteOutcome {
  const stored = (result.value ?? null) as StoredValue | null;
  const nowShows = formatValue(def, stored, lookup);
  const base = { nowShows, notKept: null, restoreValue: null, yourAdditions: [] as string[], elsewhereAdditions: [] as string[] };
  if (result.conflict !== null) {
    const lost = (result.conflict.lost ?? null) as StoredValue | null;
    return {
      ...base, tone: 'conflict', message: CONFLICT_TEXT[result.conflict.reason],
      notKept: formatValue(def, lost, lookup), restoreValue: lost,
    };
  }
  if (result.status === 'cleared') return { ...base, tone: 'cleared', message: 'Cleared.' };
  if (result.status === 'unchanged') return { ...base, tone: 'unchanged', message: 'Nothing changed: the Hub already held this value.' };
  if (result.status === 'merged') {
    if (isSetKind(def)) {
      const yours = setMinus(context.attempted, context.base);
      const elsewhere = setMinus(setMinus(stored, context.attempted), context.base);
      return {
        ...base, tone: 'merged',
        message: 'This list was also changed somewhere else. The Hub kept the entries added in both places.',
        yourAdditions: setEntryNames(def as SaveSpherePropertyDef, yours, lookup), elsewhereAdditions: setEntryNames(def as SaveSpherePropertyDef, elsewhere, lookup),
      };
    }
    return {
      ...base, tone: 'merged',
      message: def.kind === 'text' ? 'This text was also changed somewhere else. The Hub merged both edits; the merged text is shown.' : 'This was also changed somewhere else. The Hub combined both changes; the result is shown.',
    };
  }
  return { ...base, tone: 'saved', message: 'Saved.' };
}

/** The sentence for a write that did not arrive: the edit stays in the field and can be retried. */
export function describeFailure(error: unknown): string {
  if (error instanceof SaveSphereError) {
    if (error.kind === 'unreachable' || error.kind === 'unavailable') return `Not saved. ${error.message} Your edit is kept in the field.`;
    return `Not saved. ${error.message}`;
  }
  return 'Not saved. Something went wrong; your edit is kept in the field.';
}
