/**
 * Resurfacing model (32-SS5, Milestone 1038, PD-259): the closed rule list, the owner's settings with their bounds, and the per-item `resurface` attribute (dismiss, snooze, never) with its strict reader and its merge.
 *
 * The attribute follows the pins pattern (`organize/pins.ts`): an optional item attribute, omitted when empty, read strictly from untrusted input, merged WITHOUT a clock so the result never depends on who wrote last.
 * `dismissedAt` and `snoozedUntil` merge to the LATER instant and `never` to a logical OR, which is commutative, associative and idempotent. Clearing the attribute (undo) is the Hub's act on its own row; a union cannot
 * express a clear across replicas, so a replica that still holds an older value can bring it back on a later merge (recorded as a limit in the milestone entry).
 */

/** The five rules, in PRIORITY order: an item that matches several shows once, under the first. */
export const RESURFACE_RULES = ['reminders', 'cards', 'linked', 'on-this-day', 'stale'] as const;
export type ResurfaceRule = (typeof RESURFACE_RULES)[number];

export const isResurfaceRule = (value: unknown): value is ResurfaceRule => typeof value === 'string' && (RESURFACE_RULES as readonly string[]).includes(value);

/** The camelCase name each rule has inside a setting key: `savesphere.resurface:{name}Enabled` and `savesphere.resurface:{name}Cap`. */
export const RESURFACE_RULE_SETTING_NAME: Readonly<Record<ResurfaceRule, string>> = {
  reminders: 'reminders',
  cards: 'cards',
  linked: 'linked',
  'on-this-day': 'onThisDay',
  stale: 'stale',
};

export const RESURFACE_RULE_LABELS: Readonly<Record<ResurfaceRule, string>> = {
  reminders: 'Reminders due',
  cards: 'Flashcards due',
  linked: 'Linked from today',
  'on-this-day': 'On this day',
  stale: 'Not opened for a while',
};

/** The closed reasons an empty answer gives. */
export const RESURFACE_EMPTY_REASONS = ['all-rules-off', 'nothing-due', 'all-dismissed', 'no-data'] as const;
export type ResurfaceEmptyReason = (typeof RESURFACE_EMPTY_REASONS)[number];

export const RESURFACE_STALE_DAYS = { min: 7, max: 3650, default: 30 } as const;
export const RESURFACE_CAP_MAX = 50;
export const RESURFACE_DEFAULT_CAPS: Readonly<Record<ResurfaceRule, number>> = { reminders: 10, cards: 10, linked: 5, 'on-this-day': 5, stale: 5 };

/** A dismissal hides an item from resurfacing for this many days; a snooze hides it until its own instant; `never` hides it for good. */
export const RESURFACE_DISMISS_DAYS = 30;

export interface ResurfaceRuleSetting { enabled: boolean; cap: number }
export interface ResurfaceSettings {
  staleDays: number;
  rules: Record<ResurfaceRule, ResurfaceRuleSetting>;
}

export function defaultResurfaceSettings(): ResurfaceSettings {
  return {
    staleDays: RESURFACE_STALE_DAYS.default,
    rules: Object.fromEntries(RESURFACE_RULES.map((rule) => [rule, { enabled: true, cap: RESURFACE_DEFAULT_CAPS[rule] }])) as Record<ResurfaceRule, ResurfaceRuleSetting>,
  };
}

/** The flat setting names (`remindersEnabled`, `remindersCap`, ..., `staleDays`), the keys of the Hub's `resurface` row and the suffixes of `savesphere.resurface:*`. */
export const RESURFACE_SETTING_NAMES: readonly string[] = [
  ...RESURFACE_RULES.flatMap((rule) => [`${RESURFACE_RULE_SETTING_NAME[rule]}Enabled`, `${RESURFACE_RULE_SETTING_NAME[rule]}Cap`]),
  'staleDays',
];

const isCap = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= RESURFACE_CAP_MAX;
const isStaleDays = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= RESURFACE_STALE_DAYS.min && value <= RESURFACE_STALE_DAYS.max;

/** Reads stored or synced settings. Total: an unknown, mistyped or out-of-range value reads as the default, never as something more permissive. */
export function decodeResurfaceSettings(raw: unknown): ResurfaceSettings {
  const out = defaultResurfaceSettings();
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return out;
  const record = raw as Record<string, unknown>;
  const read = (name: string): unknown => (Object.prototype.hasOwnProperty.call(record, name) ? record[name] : undefined);
  for (const rule of RESURFACE_RULES) {
    const name = RESURFACE_RULE_SETTING_NAME[rule];
    const enabled = read(`${name}Enabled`);
    const cap = read(`${name}Cap`);
    if (typeof enabled === 'boolean') out.rules[rule].enabled = enabled;
    if (isCap(cap)) out.rules[rule].cap = cap;
  }
  const days = read('staleDays');
  if (isStaleDays(days)) out.staleDays = days;
  return out;
}

/** The flat object form of settings (the stored row and the wire shape). */
export function encodeResurfaceSettings(settings: ResurfaceSettings): Record<string, boolean | number> {
  const out: Record<string, boolean | number> = {};
  for (const rule of RESURFACE_RULES) {
    const name = RESURFACE_RULE_SETTING_NAME[rule];
    out[`${name}Enabled`] = settings.rules[rule].enabled;
    out[`${name}Cap`] = settings.rules[rule].cap;
  }
  out['staleDays'] = settings.staleDays;
  return out;
}

export type ResurfacePatchError = 'not-object' | 'empty' | 'unknown-setting' | 'invalid-value';

/** A strict update: every named setting must be valid exactly as sent, else nothing applies. */
export function applyResurfacePatch(current: ResurfaceSettings, patch: unknown): { ok: true; settings: ResurfaceSettings; changed: string[] } | { ok: false; error: ResurfacePatchError } {
  if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) return { ok: false, error: 'not-object' };
  const names = Object.keys(patch);
  if (names.length === 0) return { ok: false, error: 'empty' };
  const flat = encodeResurfaceSettings(current);
  const record = patch as Record<string, unknown>;
  for (const name of names) {
    if (!RESURFACE_SETTING_NAMES.includes(name)) return { ok: false, error: 'unknown-setting' };
    const value = record[name];
    const valid = name === 'staleDays' ? isStaleDays(value) : name.endsWith('Enabled') ? typeof value === 'boolean' : isCap(value);
    if (!valid) return { ok: false, error: 'invalid-value' };
    flat[name] = value as boolean | number;
  }
  return { ok: true, settings: decodeResurfaceSettings(flat), changed: names };
}

// ---- The per-item attribute -----------------------------------------------------------------------------------------------------------------------

/** What the owner decided about resurfacing one item. Instants are canonical ISO-8601 UTC text. Omitted keys mean "not set". */
export interface ResurfaceAttr {
  dismissedAt?: string;
  snoozedUntil?: string;
  never?: true;
}

export const RESURFACE_ACTIONS = ['dismiss', 'snooze', 'never'] as const;
export type ResurfaceAction = (typeof RESURFACE_ACTIONS)[number];

const INSTANT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

function canonicalInstant(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 30 || !INSTANT_RE.test(value)) return undefined;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? undefined : new Date(ms).toISOString();
}

/** Reads an untrusted attribute (a stored value, a synced one): only the three known keys, valid instants, `never` only when `true`. Everything else, `__proto__` included, is dropped. A fresh object in canonical key order. */
export function parseResurface(value: unknown): ResurfaceAttr {
  const out: ResurfaceAttr = {};
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return out;
  const record = value as Record<string, unknown>;
  const has = (key: string): boolean => Object.prototype.hasOwnProperty.call(record, key);
  const dismissedAt = has('dismissedAt') ? canonicalInstant(record['dismissedAt']) : undefined;
  const snoozedUntil = has('snoozedUntil') ? canonicalInstant(record['snoozedUntil']) : undefined;
  if (dismissedAt !== undefined) out.dismissedAt = dismissedAt;
  if (snoozedUntil !== undefined) out.snoozedUntil = snoozedUntil;
  if (has('never') && record['never'] === true) out.never = true;
  return out;
}

export const isResurfaceEmpty = (attr: ResurfaceAttr | null | undefined): boolean => Object.keys(parseResurface(attr)).length === 0;

const later = (a: string | undefined, b: string | undefined): string | undefined => (a === undefined ? b : b === undefined ? a : Date.parse(a) >= Date.parse(b) ? a : b);

/** The merge of two attributes: later `dismissedAt`, later `snoozedUntil`, `never` if either. Commutative, associative and idempotent; no clock, no writer order. */
export function resurfaceMerge(a: ResurfaceAttr | null | undefined, b: ResurfaceAttr | null | undefined): ResurfaceAttr {
  const left = parseResurface(a);
  const right = parseResurface(b);
  const out: ResurfaceAttr = {};
  const dismissedAt = later(left.dismissedAt, right.dismissedAt);
  const snoozedUntil = later(left.snoozedUntil, right.snoozedUntil);
  if (dismissedAt !== undefined) out.dismissedAt = dismissedAt;
  if (snoozedUntil !== undefined) out.snoozedUntil = snoozedUntil;
  if (left.never === true || right.never === true) out.never = true;
  return out;
}

export function resurfaceEqual(a: ResurfaceAttr | null | undefined, b: ResurfaceAttr | null | undefined): boolean {
  const left = parseResurface(a);
  const right = parseResurface(b);
  return left.dismissedAt === right.dismissedAt && left.snoozedUntil === right.snoozedUntil && (left.never === true) === (right.never === true);
}

/** Why an attribute hides an item at `now`, or null when it does not. `never` wins over a snooze, a snooze over a dismissal. */
export function resurfaceSuppression(attr: ResurfaceAttr | null | undefined, now: string): 'never' | 'snoozed' | 'dismissed' | null {
  const parsed = parseResurface(attr);
  const nowMs = Date.parse(now);
  if (parsed.never === true) return 'never';
  if (parsed.snoozedUntil !== undefined && Date.parse(parsed.snoozedUntil) > nowMs) return 'snoozed';
  if (parsed.dismissedAt !== undefined && Date.parse(parsed.dismissedAt) + RESURFACE_DISMISS_DAYS * 86_400_000 > nowMs) return 'dismissed';
  return null;
}

/** The longest snooze the owner can choose: a year. */
export const RESURFACE_SNOOZE_MAX_DAYS = 366;

/**
 * What an owner action does to an attribute. A newer decision SUPERSEDES an older, weaker one: a dismissal replaces a snooze, a snooze replaces a dismissal, and `never` keeps everything and adds the flag (it
 * cannot be weakened by a later dismiss or snooze, which leave it set). `snooze` needs a valid future `until` within a year.
 */
export function applyResurfaceAction(
  current: ResurfaceAttr | null | undefined,
  input: { action: ResurfaceAction; until?: string | undefined },
  now: string,
): { ok: true; attr: ResurfaceAttr } | { ok: false; error: 'invalid-until' } {
  const nowMs = Date.parse(now);
  const parsed = parseResurface(current);
  const keepNever: ResurfaceAttr = parsed.never === true ? { never: true } : {};
  if (input.action === 'never') return { ok: true, attr: parseResurface({ ...parsed, never: true }) };
  if (input.action === 'dismiss') return { ok: true, attr: parseResurface({ dismissedAt: new Date(nowMs).toISOString(), ...keepNever }) };
  const until = canonicalInstant(input.until);
  if (until === undefined || Date.parse(until) <= nowMs || Date.parse(until) > nowMs + RESURFACE_SNOOZE_MAX_DAYS * 86_400_000) return { ok: false, error: 'invalid-until' };
  return { ok: true, attr: parseResurface({ snoozedUntil: until, ...keepNever }) };
}
