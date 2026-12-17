import type {
  SaveSphereAcceptProposalRequest, SaveSphereAcceptProposalResponse, SaveSphereOrganizeFieldKind, SaveSphereOrganizeProposal, SaveSphereOrganizeRequestResponse, SaveSphereNearDuplicate,
  SaveSphereNearDuplicatesResponse, SaveSphereMergeHint, SaveSphereProposalEdits, SaveSpherePinField, SaveSpherePins, SaveSpherePinsRequest, SaveSphereRejectProposalRequest,
  SaveSphereRejectProposalResponse, SaveSphereUndoProposalResponse,
} from '@dude-devtools/contracts/hub';

/**
 * The pure half of the organization suggestions UI (32-SS5, Milestone 1032, PD-257): how a stored proposal becomes the rows the owner reads (one per field kind, each value with its confidence and reason), how a
 * confidence is worded and metered (always as text as well as a bar, so color is never the only cue), which payloads the Accept, Edit, Reject, pin and organize actions send, and the plain words for each outcome.
 * Nothing here touches a port or the DOM: the component owns the requests, and every string a proposal carries is only ever returned as text (the template renders it with interpolation, never as HTML).
 */

type Kind = SaveSphereOrganizeFieldKind;

/** The order the fields are shown in. */
export const FIELD_ORDER: readonly Kind[] = ['title', 'type_id', 'tags', 'notebook', 'links', 'properties'];

export const FIELD_LABELS: Readonly<Record<Kind, string>> = {
  title: 'Title', type_id: 'Type', tags: 'Tags', notebook: 'Notebook', links: 'Links', properties: 'Properties',
};

/** The pin that guards each field kind (links and properties are not pinnable: they only ever add). */
export const PIN_FOR_FIELD: Readonly<Partial<Record<Kind, SaveSpherePinField>>> = { title: 'title', type_id: 'type', tags: 'tags', notebook: 'destination' };

export const PIN_FIELDS_ORDER: readonly SaveSpherePinField[] = ['title', 'type', 'tags', 'destination'];
export const PIN_LABELS: Readonly<Record<SaveSpherePinField, string>> = { title: 'Title', type: 'Type', tags: 'Tags', destination: 'Notebook' };
export const PIN_EXPLANATION = 'AI will not change this.';
export const PIN_PERMANENT_NOTE = 'A pin is permanent: it stays until the item is deleted, so the AI never overwrites what you chose.';

/** The most tags an edit may name and the longest one (the Hub's `SAVESPHERE_ORGANIZE_LIMITS`). */
export const EDIT_TAGS_MAX = 12;
export const EDIT_TAG_CHARS = 64;
/** The most "never suggest" tags one rejection may name. */
export const NEVER_TAGS_MAX = 20;

// ---- Confidence --------------------------------------------------------------------------------------------------------------------------------------

export type ConfidenceBand = 'high' | 'medium' | 'low';

export const clampConfidence = (value: number): number => (Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0);

/** `87%`. */
export const formatConfidence = (value: number): string => `${Math.round(clampConfidence(value) * 100)}%`;

export const confidenceBand = (value: number): ConfidenceBand => {
  const c = clampConfidence(value);
  return c >= 0.85 ? 'high' : c >= 0.6 ? 'medium' : 'low';
};

const BAND_LABELS: Readonly<Record<ConfidenceBand, string>> = { high: 'High', medium: 'Medium', low: 'Low' };

/** `High confidence, 92%`: the words beside every meter and its accessible name. */
export const confidenceText = (value: number): string => `${BAND_LABELS[confidenceBand(value)]} confidence, ${formatConfidence(value)}`;

/** The width of a meter's filled part, `0` to `100`. */
export const meterPercent = (value: number): number => Math.round(clampConfidence(value) * 100);

// ---- Rows --------------------------------------------------------------------------------------------------------------------------------------------

export interface SuggestionEntry {
  readonly key: string;
  /** The proposed value as plain text. */
  readonly text: string;
  /** A tag or notebook that does not exist yet (the accept would create it, which is marked so it is never a surprise). */
  readonly isNew: boolean;
  /** The tag's name, for the "never suggest this tag" choice. */
  readonly tagName: string | null;
  readonly confidence: number;
  readonly reason: string;
}

export interface SuggestionFieldRow {
  readonly kind: Kind;
  readonly label: string;
  readonly entries: readonly SuggestionEntry[];
  /** The lowest confidence of the entries: the field is only as sure as its least sure part. */
  readonly confidence: number;
  /** The pin that guards this field when the owner pinned it; null when it is not pinned (or cannot be). */
  readonly pinned: SaveSpherePinField | null;
  /** Whether the Edit action exists for the field: a title, tags and a notebook (a type is chosen on the item itself). */
  readonly editable: boolean;
}

const propertyValueText = (value: unknown): string => {
  if (Array.isArray(value)) return value.map(String).join(', ');
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  return String(value);
};

function entriesOf(proposal: SaveSphereOrganizeProposal, kind: Kind): readonly SuggestionEntry[] {
  const f = proposal.fields;
  switch (kind) {
    case 'title':
      return f.title === undefined ? [] : [{ key: 'title', text: f.title.value, isNew: false, tagName: null, confidence: f.title.confidence, reason: f.title.reason }];
    case 'type_id':
      return f.typeId === undefined ? [] : [{ key: 'type', text: f.typeId.label ?? 'Another type', isNew: false, tagName: null, confidence: f.typeId.confidence, reason: f.typeId.reason }];
    case 'tags':
      return (f.tags?.values ?? []).map((tag) => ({ key: `tag:${tag.name}`, text: tag.name, isNew: tag.isNew, tagName: tag.name, confidence: tag.confidence, reason: tag.reason }));
    case 'notebook': {
      const nb = f.notebook;
      if (nb === undefined) return [];
      const isNew = nb.collectionId === undefined && nb.newName !== undefined;
      return [{ key: 'notebook', text: nb.label ?? nb.newName ?? 'A notebook', isNew, tagName: null, confidence: nb.confidence, reason: nb.reason }];
    }
    case 'links':
      return (f.links ?? []).map((link) => ({
        key: `link:${link.targetItemId}`, text: `${link.kind === 'source' ? 'Source' : 'Related'}: ${link.label ?? 'another item'}`, isNew: false, tagName: null, confidence: link.confidence, reason: link.reason,
      }));
    case 'properties':
      return (f.properties ?? []).map((p) => ({
        key: `property:${p.propertyId}`, text: `${p.label ?? p.propertyId}: ${propertyValueText(p.value)}`, isNew: false, tagName: null, confidence: p.confidence, reason: p.reason,
      }));
  }
}

/** The rows of a proposal in display order. A field kind that was already decided (accepted or rejected) or has nothing suggested is left out. */
export function buildFieldRows(proposal: SaveSphereOrganizeProposal): readonly SuggestionFieldRow[] {
  const decided = new Set<Kind>(proposal.decidedFields);
  const rows: SuggestionFieldRow[] = [];
  for (const kind of FIELD_ORDER) {
    if (decided.has(kind)) continue;
    const entries = entriesOf(proposal, kind);
    if (entries.length === 0) continue;
    const pinField = PIN_FOR_FIELD[kind];
    rows.push({
      kind,
      label: FIELD_LABELS[kind],
      entries,
      confidence: Math.min(...entries.map((entry) => clampConfidence(entry.confidence))),
      pinned: pinField !== undefined && proposal.pins[pinField] === true ? pinField : null,
      editable: kind === 'title' || kind === 'tags' || kind === 'notebook',
    });
  }
  return rows;
}

/** The field kinds Accept all applies: every shown row that is not pinned (a pinned field cannot be accepted). */
export const acceptableKinds = (rows: readonly SuggestionFieldRow[]): readonly Kind[] => rows.filter((row) => row.pinned === null).map((row) => row.kind);

// ---- Payloads ----------------------------------------------------------------------------------------------------------------------------------------

/** Accepts exactly the named kinds (an empty list is never sent: the caller checks). */
export function acceptRequest(kinds: readonly Kind[], edits?: SaveSphereProposalEdits): SaveSphereAcceptProposalRequest {
  return { fields: [...new Set(kinds)], ...(edits === undefined ? {} : { edits }) };
}

/** What the owner typed in an inline editor. */
export interface EditDraft {
  readonly title?: string;
  /** Comma or line separated tag names. */
  readonly tagsText?: string;
  readonly collectionId?: string;
  readonly newCollectionName?: string;
}

/** The draft an editor opens with: the suggested value, so Edit only changes what the owner wants changed. */
export function editDraftFor(row: SuggestionFieldRow): EditDraft {
  if (row.kind === 'title') return { title: row.entries[0]?.text ?? '' };
  if (row.kind === 'tags') return { tagsText: row.entries.map((entry) => entry.text).join(', ') };
  if (row.kind === 'notebook') return { collectionId: '', newCollectionName: row.entries[0]?.isNew === true ? row.entries[0].text : '' };
  return {};
}

export function parseTagNames(text: string): readonly string[] {
  const names = text.split(/[,\n]/).map((part) => part.trim().replace(/^#+/, '').trim()).filter((part) => part !== '');
  return [...new Set(names)];
}

export type EditResult = { readonly ok: true; readonly edits: SaveSphereProposalEdits } | { readonly ok: false; readonly message: string };

/** Turns an editor's draft into the `edits` of an accept, or says in words what is wrong. Nothing is trusted: the Hub validates the same limits again through the same allowlist. */
export function buildEdits(kind: Kind, draft: EditDraft): EditResult {
  if (kind === 'title') {
    const title = (draft.title ?? '').trim();
    if (title === '') return { ok: false, message: 'A title cannot be empty.' };
    if (title.length > 300) return { ok: false, message: 'A title can be at most 300 characters.' };
    return { ok: true, edits: { title } };
  }
  if (kind === 'tags') {
    const tags = parseTagNames(draft.tagsText ?? '');
    if (tags.length === 0) return { ok: false, message: 'Name at least one tag, or use Reject.' };
    if (tags.length > EDIT_TAGS_MAX) return { ok: false, message: `Use at most ${EDIT_TAGS_MAX} tags.` };
    if (tags.some((tag) => tag.length > EDIT_TAG_CHARS)) return { ok: false, message: `A tag can be at most ${EDIT_TAG_CHARS} characters.` };
    return { ok: true, edits: { tags: [...tags] } };
  }
  if (kind === 'notebook') {
    const id = (draft.collectionId ?? '').trim();
    const name = (draft.newCollectionName ?? '').trim();
    if (id !== '') return { ok: true, edits: { collectionId: id } };
    if (name === '') return { ok: false, message: 'Choose a notebook or name a new one.' };
    if (name.length > 120) return { ok: false, message: 'A notebook name can be at most 120 characters.' };
    return { ok: true, edits: { newCollectionName: name } };
  }
  return { ok: false, message: 'This field cannot be edited here.' };
}

/** The tags the rejection blocks: only names that are in a rejected tags field, at most the Hub's limit. */
export function neverTagsFor(rows: readonly SuggestionFieldRow[], kinds: readonly Kind[], chosen: ReadonlySet<string>): readonly string[] {
  if (!kinds.includes('tags') || chosen.size === 0) return [];
  const shown = new Set(rows.find((row) => row.kind === 'tags')?.entries.map((entry) => entry.tagName) ?? []);
  return [...chosen].filter((name) => shown.has(name)).slice(0, NEVER_TAGS_MAX);
}

export function toggleNever(chosen: ReadonlySet<string>, name: string): ReadonlySet<string> {
  const next = new Set(chosen);
  if (next.has(name)) next.delete(name);
  else next.add(name);
  return next;
}

export function rejectRequest(kinds: readonly Kind[], never: readonly string[]): SaveSphereRejectProposalRequest {
  return { fields: [...new Set(kinds)], ...(never.length === 0 ? {} : { neverSuggestTags: [...never] }) };
}

// ---- Pins --------------------------------------------------------------------------------------------------------------------------------------------

export const isPinned = (pins: SaveSpherePins | undefined, field: SaveSpherePinField): boolean => pins?.[field] === true;

/**
 * The request that pins `field` in addition to the pins already set, or null when it is already pinned. A pin cannot be taken off (the Hub keeps pins as a union so two devices cannot disagree), so there is no
 * "unpin" request to build: a toggle that is on stays on.
 */
export function pinRequest(pins: SaveSpherePins | undefined, field: SaveSpherePinField): SaveSpherePinsRequest | null {
  if (isPinned(pins, field)) return null;
  return { pins: { ...(pins ?? {}), [field]: true } };
}

// ---- Words -------------------------------------------------------------------------------------------------------------------------------------------

const SKIP_LABELS: Readonly<Record<string, string>> = {
  pinned: 'pinned, so the AI leaves it alone',
  stale: 'the text changed since the suggestion',
  unchanged: 'already like that',
  duplicate: 'already there',
  'unknown-type': 'that type no longer exists',
  'type-crosses-base-kind': 'that type is for another kind of item',
  'unknown-collection': 'that notebook no longer exists',
  'unknown-item': 'that item no longer exists',
  'self-link': 'an item cannot link to itself',
  blocked: 'a tag you asked never to see',
  'already-set': 'already has a value',
  'empty-title': 'the title would be empty',
  invalid: 'the value was not valid',
  limit: 'a limit was reached',
};

export const skipLabel = (reason: string): string => SKIP_LABELS[reason] ?? 'it could not be applied';

const kindWord = (field: string): string => (FIELD_LABELS[field as Kind] ?? field).toLowerCase();

/** What an accept did, in one or two sentences. Nothing is applied without the owner's click, so this is always the answer to one. */
export function acceptOutcomeText(response: SaveSphereAcceptProposalResponse): string {
  const applied = [...new Set(response.applied.map((a) => kindWord(a.field)))];
  const skipped = response.skipped.map((s) => `${s.field === 'proposal' ? 'the suggestion' : kindWord(s.field)} (${skipLabel(s.reason)})`);
  const done = applied.length === 0 ? 'Nothing was applied.' : `Applied ${applied.join(', ')}. This is recorded as an "AI" revision in the item's history, and you can undo it.`;
  return skipped.length === 0 ? done : `${done} Left alone: ${skipped.join('; ')}.`;
}

export function rejectOutcomeText(response: SaveSphereRejectProposalResponse): string {
  const pinned = response.pinned.map((field) => PIN_LABELS[field].toLowerCase());
  const parts = [`Rejected ${response.rejected.map(kindWord).join(', ')}.`];
  if (pinned.length > 0) parts.push(`The AI will not change the ${pinned.join(', ')} of this item again.`);
  if (response.blockedTags > 0) parts.push(`${response.blockedTags} ${response.blockedTags === 1 ? 'tag' : 'tags'} will not be suggested again.`);
  return parts.join(' ');
}

export function undoOutcomeText(response: SaveSphereUndoProposalResponse): string {
  const restored = `Undone: ${response.restored} ${response.restored === 1 ? 'part' : 'parts'} put back`;
  const left = response.skipped > 0 ? `, ${response.skipped} left alone because you changed ${response.skipped === 1 ? 'it' : 'them'} since` : '';
  const pinned = response.pinned.length > 0 ? ` The AI will not change the ${response.pinned.map((field) => PIN_LABELS[field].toLowerCase()).join(', ')} of this item again.` : '';
  return `${restored}${left}.${pinned}`;
}

export interface OrganizeOutcome {
  readonly text: string;
  /** Where to go when the reason is something the owner can change. */
  readonly link: 'settings' | 'processing' | null;
}

/** What "Organize with AI" did: queued, or the plain reason nothing was. */
export function organizeOutcome(response: SaveSphereOrganizeRequestResponse): OrganizeOutcome {
  if (response.queued) return { text: 'Asked the AI to look at this item. Suggestions appear here when it is done; nothing changes until you accept.', link: null };
  switch (response.reason) {
    case 'already-queued':
      return { text: 'The AI is already working on this item. Suggestions appear here when it is done.', link: null };
    case 'task-disabled':
      return { text: 'Organization is turned off. Turn it on, with a provider, in the AI settings.', link: 'settings' };
    case 'paused':
      return { text: 'AI processing is paused. Resume it on the Processing page and try again.', link: 'processing' };
    case 'engine-missing':
      return { text: 'No provider is configured for organization yet. Set one up in the AI settings.', link: 'settings' };
    default:
      return { text: 'The AI could not be asked right now. Check the Processing page.', link: 'processing' };
  }
}

/** The words for an error code of the organization routes; `null` leaves the caller's generic wording. */
export function organizeErrorText(code: string): string | null {
  if (code === 'stale-proposal') return 'The text changed after this suggestion was made, so it was not applied. Refresh the suggestions.';
  if (code === 'proposal-decided') return 'You already decided on this suggestion. Refresh to see the current state.';
  return null;
}

export const STALE_NOTE = 'Content changed since these suggestions were made.';

/** The small field diff of a near-duplicate as words: what is the same. */
export function duplicateDiffText(duplicate: SaveSphereNearDuplicate): string {
  const same: string[] = [];
  if (duplicate.diff?.titleEqual === true) same.push('the same title');
  if (duplicate.diff?.sameTags === true) same.push('the same tags');
  if (duplicate.diff?.sameSourceUrl === true) same.push('the same source address');
  return same.length === 0 ? 'Similar text; the title, tags and source differ.' : `Has ${same.join(', ')}.`;
}

/** The "Looks like" list and the merge hint, from either the proposal or the near-duplicates route. */
export function duplicatesOf(proposal: SaveSphereOrganizeProposal | null, response: SaveSphereNearDuplicatesResponse | null): { readonly duplicates: readonly SaveSphereNearDuplicate[]; readonly hint: SaveSphereMergeHint | null } {
  if (proposal !== null && proposal.nearDuplicates.length > 0) return { duplicates: proposal.nearDuplicates, hint: proposal.mergeHint };
  if (response !== null && response.duplicates.length > 0) return { duplicates: response.duplicates, hint: response.mergeHint };
  return { duplicates: [], hint: null };
}

// ---- Quick settings: automatic organization ---------------------------------------------------------------------------------------------------------

type AutoKind = 'title' | 'type_id' | 'tags' | 'notebook' | 'properties';

/** The field kinds the owner may let the AI apply without review (the contract's `SAVESPHERE_ORGANIZE_AUTO_FIELD_KINDS`: links are never automatic), in display order. */
export const AUTO_FIELD_CHOICES: readonly { readonly kind: AutoKind; readonly label: string }[] = [
  { kind: 'title', label: 'Title' }, { kind: 'type_id', label: 'Type' }, { kind: 'tags', label: 'Tags' }, { kind: 'notebook', label: 'Notebook' }, { kind: 'properties', label: 'Properties (only empty ones)' },
];

export const AUTO_APPLY_WARNING = 'Applied only to inbox items you have not edited, above the threshold.';
export const THRESHOLD_MIN = 0.5;
export const THRESHOLD_MAX = 0.99;
export const THRESHOLD_DEFAULT = 0.85;

/** A threshold the Hub accepts: 0.5 to 0.99 in steps of 0.01 (anything else, including NaN, becomes the default). */
export function clampThreshold(value: number): number {
  if (!Number.isFinite(value)) return THRESHOLD_DEFAULT;
  return Math.round(Math.min(THRESHOLD_MAX, Math.max(THRESHOLD_MIN, value)) * 100) / 100;
}

/** The set of automatic field kinds after `kind` is switched on or off, in display order and without repeats. */
export function toggleAutoField(current: readonly string[], kind: AutoKind, on: boolean): AutoKind[] {
  const next = new Set(current);
  if (on) next.add(kind);
  else next.delete(kind);
  return AUTO_FIELD_CHOICES.map((choice) => choice.kind).filter((k) => next.has(k));
}
