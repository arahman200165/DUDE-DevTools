import type { SaveSphereResurfaceResponse, SaveSphereResurfaceSettings, SaveSphereResurfaceSettingsUpdate } from '@dude-devtools/contracts/hub';

/**
 * The pure model of the Resurfaced Home panel, the Review list and the resurfacing settings (32-SS5, Milestone 1038; PD-259, PD-160). No signal, no port and no clock of its own (`now` is passed), so every sentence and
 * every number is testable without a component. A title is data: it is returned as a field and shown in its own element, never put inside a sentence. Every sentence here is fixed: no Hub or item text is interpolated.
 */

export type ResurfaceRuleId = SaveSphereResurfaceResponse['candidates'][number]['rule'];
export type ResurfaceEmptyReasonId = SaveSphereResurfaceResponse['emptyReasons'][number];
export type ResurfaceRerankState = SaveSphereResurfaceResponse['rerank'];

export const RESURFACE_RULE_ORDER: readonly ResurfaceRuleId[] = ['reminders', 'cards', 'linked', 'on-this-day', 'stale'];

export const RESURFACE_RULE_TITLES: Readonly<Record<ResurfaceRuleId, string>> = {
  reminders: 'Reminders due',
  cards: 'Flashcards due',
  linked: 'Linked from today',
  'on-this-day': 'On this day',
  stale: 'Not opened for a while',
};

/** How many rows the Home panel shows, and how many the Review list shows before "N more". */
export const RESURFACE_PANEL_ROWS = 8;
export const RESURFACE_REVIEW_ROWS = 50;

export const RESURFACE_EMPTY_TEXT: Readonly<Record<ResurfaceEmptyReasonId, string>> = {
  'all-rules-off': 'Every resurfacing rule is turned off. Turn one on in the settings to see items here.',
  'nothing-due': 'Nothing to bring back today: no reminders or cards are due, and no note has gone unopened long enough.',
  'all-dismissed': 'Everything that would resurface was dismissed or snoozed.',
  'no-data': 'There is nothing to resurface yet. Notes you write will come back here when they are due.',
};
export const RESURFACE_FALLBACK_EMPTY = 'Nothing to show.';
export const RESURFACE_UNAVAILABLE = 'Resurfacing is available on the web page your Hub serves and on a desktop with SaveSphere enabled.';
export const RESURFACE_ERROR = 'Resurfaced items could not be loaded.';

export const RESURFACE_RERANK_TEXT: Readonly<Record<ResurfaceRerankState, string | null>> = {
  off: null,
  unavailable: 'Resurfacing ranking is on but there is nothing to rank by yet, so the list is in the rules\' order.',
  applied: 'Within each group, items most like what you worked on lately come first.',
};

export interface ResurfaceRow {
  readonly itemId: string;
  readonly title: string;
  readonly type: string;
  readonly reason: string;
  readonly rule: ResurfaceRuleId;
}

export interface ResurfaceGroupView {
  readonly rule: ResurfaceRuleId;
  readonly title: string;
  readonly rows: readonly ResurfaceRow[];
}

export interface ResurfaceListInput {
  readonly status: 'idle' | 'loading' | 'loaded' | 'error' | 'unavailable';
  readonly response: SaveSphereResurfaceResponse | null;
  readonly errorMessage: string | null;
}

export interface ResurfaceListView {
  readonly state: 'loading' | 'unavailable' | 'error' | 'empty' | 'rows';
  readonly message: string;
  readonly groups: readonly ResurfaceGroupView[];
  /** Items past the row limit ("N more"); the Review list shows them all by raising the limit. */
  readonly hiddenCount: number;
  /** What the daily caps cut in home mode, as a sentence, or '' (review mode and a list with nothing cut). */
  readonly cutText: string;
  readonly total: number;
  readonly rerankText: string | null;
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** The groups in the fixed rule order, showing at most `limit` rows in all; the rest are `hiddenCount`. The order within a group is the Hub's (the rules' order, or the re-rank's). */
export function groupCandidates(response: SaveSphereResurfaceResponse, limit: number): { groups: ResurfaceGroupView[]; hiddenCount: number } {
  let left = Math.max(0, limit);
  const groups: ResurfaceGroupView[] = [];
  let hidden = 0;
  for (const rule of RESURFACE_RULE_ORDER) {
    const all = response.candidates.filter((c) => c.rule === rule);
    const shown = all.slice(0, left);
    left -= shown.length;
    hidden += all.length - shown.length;
    if (shown.length > 0) groups.push({ rule, title: RESURFACE_RULE_TITLES[rule], rows: shown.map((c) => ({ itemId: c.itemId, title: c.title, type: c.type, reason: c.reason, rule })) });
  }
  return { groups, hiddenCount: hidden };
}

export function resurfaceListView(input: ResurfaceListInput, limit: number): ResurfaceListView {
  const blank = { groups: [], hiddenCount: 0, cutText: '', total: 0, rerankText: null } as const;
  if (input.status === 'unavailable') return { state: 'unavailable', message: RESURFACE_UNAVAILABLE, ...blank };
  if (input.status === 'error' && input.response === null) return { state: 'error', message: input.errorMessage ?? RESURFACE_ERROR, ...blank };
  if (input.response === null) return { state: 'loading', message: '', ...blank };
  const response = input.response;
  if (response.candidates.length === 0) return { state: 'empty', message: RESURFACE_EMPTY_TEXT[response.emptyReasons[0] ?? 'nothing-due'] ?? RESURFACE_FALLBACK_EMPTY, ...blank };
  const { groups, hiddenCount } = groupCandidates(response, limit);
  const cut = response.mode === 'home' ? RESURFACE_RULE_ORDER.reduce((sum, rule) => sum + response.counts[rule].cut, 0) : 0;
  return {
    state: 'rows', message: '', groups, hiddenCount, total: response.candidates.length,
    cutText: cut > 0 ? `${plural(cut, 'more item', 'more items')} held back by your daily limits. The Review list shows everything.` : '',
    rerankText: RESURFACE_RERANK_TEXT[response.rerank],
  };
}

// ---- Snooze ------------------------------------------------------------------------------------------------------------------------------------------

export type SnoozeChoice = 'day' | 'week' | 'custom';
const DAY_MS = 86_400_000;
export const RESURFACE_SNOOZE_MAX_DAYS = 366;

/** The instant a snooze ends: a day or a week from `now`, or 09:00 local on a chosen date. Null for a custom date that is missing, malformed, not in the future or more than a year away. */
export function snoozeUntil(choice: SnoozeChoice, now: Date, customDate?: string): string | null {
  if (choice === 'day') return new Date(now.getTime() + DAY_MS).toISOString();
  if (choice === 'week') return new Date(now.getTime() + 7 * DAY_MS).toISOString();
  const match = typeof customDate === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(customDate) : null;
  if (match === null) return null;
  const at = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 9, 0, 0, 0);
  if (Number.isNaN(at.getTime()) || at.getFullYear() !== Number(match[1]) || at.getMonth() !== Number(match[2]) - 1 || at.getDate() !== Number(match[3])) return null;
  if (at.getTime() <= now.getTime() || at.getTime() > now.getTime() + RESURFACE_SNOOZE_MAX_DAYS * DAY_MS) return null;
  return at.toISOString();
}

export const SNOOZE_CUSTOM_REFUSAL = 'Pick a date after today and within a year.';

export const RESURFACE_ACTION_NOTICE: Readonly<Record<'dismiss' | 'snooze' | 'never', string>> = {
  dismiss: 'Dismissed. It will not come back for 30 days.',
  snooze: 'Snoozed.',
  never: 'It will not be resurfaced again.',
};

// ---- Settings ------------------------------------------------------------------------------------------------------------------------------------------

export interface ResurfaceSettingRow {
  readonly rule: ResurfaceRuleId;
  readonly label: string;
  readonly enabledKey: keyof SaveSphereResurfaceSettings;
  readonly capKey: keyof SaveSphereResurfaceSettings;
}

export const RESURFACE_SETTING_ROWS: readonly ResurfaceSettingRow[] = [
  { rule: 'reminders', label: RESURFACE_RULE_TITLES.reminders, enabledKey: 'remindersEnabled', capKey: 'remindersCap' },
  { rule: 'cards', label: RESURFACE_RULE_TITLES.cards, enabledKey: 'cardsEnabled', capKey: 'cardsCap' },
  { rule: 'linked', label: RESURFACE_RULE_TITLES.linked, enabledKey: 'linkedEnabled', capKey: 'linkedCap' },
  { rule: 'on-this-day', label: RESURFACE_RULE_TITLES['on-this-day'], enabledKey: 'onThisDayEnabled', capKey: 'onThisDayCap' },
  { rule: 'stale', label: RESURFACE_RULE_TITLES.stale, enabledKey: 'staleEnabled', capKey: 'staleCap' },
];

export const RESURFACE_CAP_MAX = 50;
export const RESURFACE_STALE_DAYS = { min: 7, max: 3650 } as const;

/** What changed between two settings, or null when nothing did. Only changed keys are sent, so a save never overwrites a setting the owner did not touch. */
export function settingsPatch(current: SaveSphereResurfaceSettings, draft: SaveSphereResurfaceSettings): SaveSphereResurfaceSettingsUpdate | null {
  const patch: Record<string, boolean | number> = {};
  for (const key of Object.keys(current) as Array<keyof SaveSphereResurfaceSettings>) if (draft[key] !== current[key]) patch[key] = draft[key];
  return Object.keys(patch).length === 0 ? null : (patch as SaveSphereResurfaceSettingsUpdate);
}

/** A sentence naming what is wrong with a draft, or '' when it is valid (the Hub checks again). */
export function settingsProblem(draft: SaveSphereResurfaceSettings): string {
  for (const row of RESURFACE_SETTING_ROWS) {
    const cap = draft[row.capKey];
    if (typeof cap !== 'number' || !Number.isInteger(cap) || cap < 0 || cap > RESURFACE_CAP_MAX) return `${row.label}: the daily limit is a whole number from 0 to ${RESURFACE_CAP_MAX}.`;
  }
  const days = draft.staleDays;
  if (!Number.isInteger(days) || days < RESURFACE_STALE_DAYS.min || days > RESURFACE_STALE_DAYS.max) return `The number of days is a whole number from ${RESURFACE_STALE_DAYS.min} to ${RESURFACE_STALE_DAYS.max}.`;
  return '';
}

export const RESURFACE_STALE_NOTE = 'SaveSphere does not record when you open a note yet, so "not opened" means "not changed".';
