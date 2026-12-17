import type {
  SaveSphereHistoryCompareResponse, SaveSphereHistoryDiffLine, SaveSphereHistoryRestoreResponse, SaveSphereHistorySettings, SaveSphereHistoryVersion,
} from '@dude-devtools/contracts/hub';
import { formatBytes } from './savesphere-view-model';

/**
 * The pure half of the History UI (Milestone 873, chunk B; PD-165, PD-166, PD-170): how a version reads, how the list groups by day, which two versions a
 * selection compares, how a line diff renders (a marker beside every changed line, so color is never the only cue), what a restore says, and the settings
 * check that mirrors the Hub's floors. Nothing here touches a port; the store owns the requests.
 */

export const HISTORY_KIND_LABELS: Readonly<Record<SaveSphereHistoryVersion['kind'], string>> = {
  idle: 'Idle snapshot',
  named: 'Manual snapshot',
  'pre-restore': 'Pre-restore snapshot',
  'restore-base': 'Restore base',
  metadata: 'Metadata revision',
};

/** The label of a version an applied AI organization proposal made (Milestone 1032): shown beside its kind so the owner always sees who changed what. */
export const AI_ACTOR_LABEL = 'AI organization';

/** Said beside a restore button: the whole reason a restore is safe (PD-166), so the confirm never reads as destructive. */
export const RESTORE_SAFETY_SENTENCE =
  'Restoring is not destructive: the text you have now is saved first as a pre-restore version, so you can restore that to undo it, and nothing in the history is removed.';

export const METADATA_RESTORE_SENTENCE =
  'Restoring a metadata revision puts back its title, pin and archive state as a new revision (tags and collections are not part of it). The state it replaces is already a version, so you can restore that to undo it.';

export interface HistoryVersionRow {
  readonly id: string;
  readonly source: SaveSphereHistoryVersion['source'];
  readonly kind: SaveSphereHistoryVersion['kind'];
  readonly kindLabel: string;
  /** The owner's label of a manual snapshot, or null. */
  readonly label: string | null;
  /** Clock time within the day, e.g. `14:05`. */
  readonly time: string;
  readonly createdAt: string;
  /** What else is worth saying: the size of a document snapshot or the revision number of a metadata version. */
  readonly detail: string;
  /** `AI organization` for a metadata version an applied AI organization proposal made (Milestone 1032, PD-257), else null: the history shows who made the change. */
  readonly actorLabel: string | null;
  /** The accessible name of the version: kind, label and full date. */
  readonly name: string;
}

export interface HistoryDayGroup {
  /** The calendar day, `YYYY-MM-DD`, in the zone the list was grouped in. */
  readonly day: string;
  /** `Today`, `Yesterday`, or a date like `Mon, Dec 2, 2026`. */
  readonly heading: string;
  readonly versions: readonly HistoryVersionRow[];
}

const dayKey = (date: Date, timeZone?: string): string =>
  new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', ...(timeZone === undefined ? {} : { timeZone }) }).format(date);

const timeOf = (date: Date, timeZone?: string): string =>
  new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', ...(timeZone === undefined ? {} : { timeZone }) }).format(date);

const headingOf = (date: Date, timeZone?: string): string =>
  new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', ...(timeZone === undefined ? {} : { timeZone }) }).format(date);

export function toVersionRow(version: SaveSphereHistoryVersion, timeZone?: string): HistoryVersionRow {
  const when = new Date(version.createdAt);
  const valid = !Number.isNaN(when.getTime());
  const kindLabel = HISTORY_KIND_LABELS[version.kind];
  const detail = version.source === 'document'
    ? (version.bytes === null ? '' : formatBytes(version.bytes))
    : (version.revision === null ? '' : `revision ${version.revision}`);
  const label = version.label !== null && version.label.trim() !== '' ? version.label : null;
  const actorLabel = version.actor === 'ai' ? AI_ACTOR_LABEL : null;
  const time = valid ? timeOf(when, timeZone) : version.createdAt;
  const date = valid ? headingOf(when, timeZone) : version.createdAt;
  return {
    id: version.id, source: version.source, kind: version.kind, kindLabel, label, time, createdAt: version.createdAt, detail, actorLabel,
    name: `${kindLabel}${actorLabel === null ? '' : `, ${actorLabel}`}${label === null ? '' : ` ${label}`}, ${date} ${time}`,
  };
}

/** Groups versions (already newest first, as the Hub sends them) by calendar day, keeping their order. An unparsable instant lands in its own group. */
export function groupVersionsByDay(versions: readonly SaveSphereHistoryVersion[], now: number, timeZone?: string): readonly HistoryDayGroup[] {
  const today = dayKey(new Date(now), timeZone);
  const yesterday = dayKey(new Date(now - 24 * 60 * 60 * 1000), timeZone);
  const groups: { day: string; heading: string; versions: HistoryVersionRow[] }[] = [];
  for (const version of versions) {
    const when = new Date(version.createdAt);
    const valid = !Number.isNaN(when.getTime());
    const day = valid ? dayKey(when, timeZone) : version.createdAt;
    let group = groups[groups.length - 1];
    if (group === undefined || group.day !== day) {
      group = { day, heading: !valid ? version.createdAt : day === today ? 'Today' : day === yesterday ? 'Yesterday' : headingOf(when, timeZone), versions: [] };
      groups.push(group);
    }
    group.versions.push(toVersionRow(version, timeZone));
  }
  return groups;
}

// ---- Picking two versions ------------------------------------------------------------------------------------------------------------------------------

/**
 * The new selection after the owner toggles `id`. At most two versions, and both of the same source (a document version compares with a document version,
 * a metadata revision with a metadata revision): picking a different source starts the selection over with that version; picking a third drops the older pick.
 */
export function toggleSelection(selected: readonly string[], id: string, versions: readonly SaveSphereHistoryVersion[]): readonly string[] {
  if (selected.includes(id)) return selected.filter((existing) => existing !== id);
  const added = versions.find((version) => version.id === id);
  if (added === undefined) return selected;
  const sameSource = selected.filter((existing) => versions.find((version) => version.id === existing)?.source === added.source);
  return [...sameSource, id].slice(-2);
}

export interface CompareEnds {
  readonly from: string;
  readonly to: string;
}

/**
 * What the selection compares: two picks go older to newer (the list is newest first, so the later list position is older); one pick goes to `current`, the
 * live state; none is null.
 */
export function compareEnds(selected: readonly string[], versions: readonly SaveSphereHistoryVersion[]): CompareEnds | null {
  const index = (id: string): number => versions.findIndex((version) => version.id === id);
  if (selected.length === 1) return { from: selected[0], to: 'current' };
  if (selected.length === 2) {
    const [a, b] = selected;
    return index(a) >= index(b) ? { from: a, to: b } : { from: b, to: a };
  }
  return null;
}

// ---- The line diff -------------------------------------------------------------------------------------------------------------------------------------

/** Unchanged lines kept on each side of a change before a long run folds into a gap row. */
export const DIFF_CONTEXT_LINES = 3;

export interface DiffRowModel {
  readonly key: string;
  readonly kind: 'add' | 'remove' | 'same' | 'gap';
  /** `+`, `−` (a real minus sign), or a space; the visible cue beside the color. */
  readonly marker: string;
  readonly text: string;
  /** What a screen reader says before the text: `Added`, `Removed`, `Unchanged`, or the gap sentence. */
  readonly spoken: string;
}

/** Folds runs of unchanged lines longer than twice the context into one gap row ("12 unchanged lines"). */
export function toDiffRows(lines: readonly SaveSphereHistoryDiffLine[], context = DIFF_CONTEXT_LINES): readonly DiffRowModel[] {
  const rows: DiffRowModel[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (line.op !== 'same') {
      rows.push({ key: `l${index}`, kind: line.op, marker: line.op === 'add' ? '+' : '−', text: line.text, spoken: line.op === 'add' ? 'Added' : 'Removed' });
      index++;
      continue;
    }
    let end = index;
    while (end < lines.length && lines[end].op === 'same') end++;
    const atStart = index === 0;
    const atEnd = end === lines.length;
    // Context is kept only next to a change: the head of the file keeps its last lines, the tail its first, the middle both.
    const keepHead = atStart ? 0 : context;
    const keepTail = atEnd ? 0 : context;
    const run = end - index;
    if (run <= keepHead + keepTail + 1) {
      for (let i = index; i < end; i++) rows.push({ key: `l${i}`, kind: 'same', marker: ' ', text: lines[i].text, spoken: 'Unchanged' });
    } else {
      for (let i = index; i < index + keepHead; i++) rows.push({ key: `l${i}`, kind: 'same', marker: ' ', text: lines[i].text, spoken: 'Unchanged' });
      const hidden = run - keepHead - keepTail;
      const sentence = `${hidden} unchanged ${hidden === 1 ? 'line' : 'lines'}`;
      rows.push({ key: `g${index + keepHead}`, kind: 'gap', marker: '…', text: sentence, spoken: sentence });
      for (let i = end - keepTail; i < end; i++) rows.push({ key: `l${i}`, kind: 'same', marker: ' ', text: lines[i].text, spoken: 'Unchanged' });
    }
    index = end;
  }
  return rows;
}

/** The sentence over a comparison: the counts, and the two caveats (a text cut at its cap, a change too large to match line by line). */
export function describeComparison(result: Pick<SaveSphereHistoryCompareResponse, 'added' | 'removed' | 'approximate'> & { from: { truncated: boolean }; to: { truncated: boolean } }): string {
  const parts: string[] = [];
  if (result.added === 0 && result.removed === 0) parts.push('No differences between these two versions.');
  else parts.push(`${result.added} ${result.added === 1 ? 'line' : 'lines'} added, ${result.removed} ${result.removed === 1 ? 'line' : 'lines'} removed.`);
  if (result.approximate) parts.push('The changed part is too large to match line by line, so it is shown as one replacement.');
  if (result.from.truncated || result.to.truncated) parts.push('One of the texts is longer than the comparison limit and was cut, so lines past it are not shown.');
  return parts.join(' ');
}

/** What one end of a comparison is called over the diff: `Current`, or the kind and clock time (with the owner's label of a manual snapshot). */
export function describeEnd(end: { readonly kind: SaveSphereHistoryVersion['kind'] | 'current'; readonly label: string | null; readonly createdAt: string | null }, timeZone?: string): string {
  if (end.kind === 'current') return 'Current';
  const when = end.createdAt === null ? null : new Date(end.createdAt);
  const stamp = when === null || Number.isNaN(when.getTime()) ? '' : `, ${headingOf(when, timeZone)} ${timeOf(when, timeZone)}`;
  const label = end.label !== null && end.label.trim() !== '' ? ` "${end.label}"` : '';
  return `${HISTORY_KIND_LABELS[end.kind]}${label}${stamp}`;
}

// ---- Restore -------------------------------------------------------------------------------------------------------------------------------------------

/** The outcome in words, for a polite live region. Never built from item text. */
export function describeRestore(row: Pick<HistoryVersionRow, 'source' | 'kindLabel' | 'time'>, response: Pick<SaveSphereHistoryRestoreResponse, 'changed'>): string {
  if (!response.changed) return 'Nothing changed: the item already matches that version.';
  if (row.source === 'metadata') return `Restored the title, pin and archive state from the ${row.kindLabel.toLowerCase()} at ${row.time}. The state it replaced is kept as a version.`;
  return `Restored the ${row.kindLabel.toLowerCase()} from ${row.time}. Your previous text was kept as a pre-restore version, so you can restore that to undo this.`;
}

// ---- Settings ------------------------------------------------------------------------------------------------------------------------------------------

export interface HistoryDaysDraft {
  readonly keepAllDays: string;
  readonly dailyUntilDays: string;
}

export type HistoryDaysCheck = { readonly ok: true; readonly keepAllDays: number; readonly dailyUntilDays: number } | { readonly ok: false; readonly errors: readonly string[] };

export const draftOf = (settings: Pick<SaveSphereHistorySettings, 'tiers'>): HistoryDaysDraft => ({
  keepAllDays: String(settings.tiers.keepAllDays), dailyUntilDays: String(settings.tiers.dailyUntilDays),
});

/**
 * The same floors the Hub enforces (it sends them as `limits`), checked here first so a plainly wrong value never needs a round trip. The Hub stays the authority:
 * anything it refuses anyway comes back as its own sentence.
 */
export function checkHistoryDays(draft: HistoryDaysDraft, limits: SaveSphereHistorySettings['limits']): HistoryDaysCheck {
  const errors: string[] = [];
  const parse = (raw: string, name: string): number | null => {
    const text = raw.trim();
    if (!/^[0-9]{1,5}$/.test(text)) {
      errors.push(`${name} must be a whole number of days.`);
      return null;
    }
    return Number(text);
  };
  const keepAll = parse(draft.keepAllDays, 'Keep every version');
  const daily = parse(draft.dailyUntilDays, 'Keep one per day');
  if (keepAll !== null && (keepAll < limits.keepAllDays.min || keepAll > limits.keepAllDays.max)) errors.push(`Keep every version must be ${limits.keepAllDays.min} to ${limits.keepAllDays.max} days.`);
  if (daily !== null && (daily < limits.dailyUntilDays.min || daily > limits.dailyUntilDays.max)) errors.push(`Keep one per day must be ${limits.dailyUntilDays.min} to ${limits.dailyUntilDays.max} days.`);
  if (errors.length === 0 && keepAll !== null && daily !== null && daily < keepAll + limits.minDailySpanDays) {
    errors.push(`Keep one per day must reach at least ${limits.minDailySpanDays} days past keeping every version.`);
  }
  return errors.length > 0 || keepAll === null || daily === null ? { ok: false, errors } : { ok: true, keepAllDays: keepAll, dailyUntilDays: daily };
}
