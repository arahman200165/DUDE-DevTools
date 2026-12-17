import { TAG_NAME_MAX_LENGTH, TITLE_MAX_LENGTH, COLLECTION_NAME_MAX_LENGTH, PROPERTY_TEXT_MAX_LENGTH } from '../limits.js';
import type { ItemPropertyValue } from '../structure.js';
import type { LinkKind } from '../item.js';

/**
 * The organization proposal model (32-SS5, Milestone 1032, PD-257). A proposal is what `ai.organize` produces for one item: suggestions with a confidence in [0, 1] and a one-line reason each. It is DATA and nothing else:
 * there is no field for body text (a body edit has no place to live), `nearDuplicates` come from the vectors and never from the model, and the strict parser (`parseProposal`) rejects every key it does not know. A proposal is
 * applied only by `applyProposal` (`apply.ts`), a pure function with a field allowlist.
 */

/** The field kinds the apply layer can write (the allowlist of PD-257). `near-duplicates` are suggestions only and have no field kind. */
export const ORGANIZE_FIELD_KINDS = ['title', 'type_id', 'tags', 'notebook', 'links', 'properties'] as const;
export type FieldKind = (typeof ORGANIZE_FIELD_KINDS)[number];

export function isFieldKind(value: unknown): value is FieldKind {
  return typeof value === 'string' && (ORGANIZE_FIELD_KINDS as readonly string[]).includes(value);
}

/** The link kinds an AI proposal may name: owner-authored kinds only. The system kinds (`wikilink`, `conflict-of`, `derived-from`, `property`) are never the AI's to write. */
export const ORGANIZE_LINK_KINDS = ['related', 'source'] as const satisfies readonly LinkKind[];
export type OrganizeLinkKind = (typeof ORGANIZE_LINK_KINDS)[number];

/** The bounds of a proposal (parser and apply layer share them). */
export const PROPOSAL_LIMITS = {
  /** Tags one proposal may suggest. */
  tags: 12,
  links: 10,
  properties: 20,
  nearDuplicates: 3,
  /** Characters a `reason` keeps after sanitising. */
  reasonChars: 200,
  /** Characters of a `reason` the parser accepts before it calls the response too large. */
  reasonInputChars: 2000,
  titleChars: TITLE_MAX_LENGTH,
  tagNameChars: TAG_NAME_MAX_LENGTH,
  collectionNameChars: COLLECTION_NAME_MAX_LENGTH,
  /** Characters of a text property value. */
  propertyTextChars: PROPERTY_TEXT_MAX_LENGTH,
  /** Entries of a list-valued property (multi-select, relation) the parser accepts. */
  propertyListEntries: 100,
  /** Characters of one entry of a list-valued property value. */
  propertyListEntryChars: 64,
  /** Characters of the raw response text the parser reads. */
  rawChars: 64 * 1024,
  /** Deepest nesting the parser accepts (the schema itself is 4 deep). */
  depth: 6,
  /** Most JSON nodes (objects, arrays and scalars) a response may hold. */
  nodes: 2000,
  processorChars: 120,
} as const;

export interface Scored {
  /** 0 to 1. */
  confidence: number;
  /** One line, at most 200 characters, no control characters. */
  reason: string;
}

export interface TitleSuggestion extends Scored { value: string }
/** The ID of an `item_types` row (`builtin:<kind>` or a UUIDv7). The apply layer refuses a row of another base kind. */
export interface TypeSuggestion extends Scored { value: string }
export interface TagSuggestionEntry extends Scored { name: string; isNew: boolean }
export interface TagsSuggestion { values: TagSuggestionEntry[] }
export interface NotebookSuggestion extends Scored {
  /** Exactly one of the two is set. */
  collectionId?: string;
  newName?: string;
}
export interface LinkSuggestion extends Scored { targetItemId: string; kind?: OrganizeLinkKind }
export interface PropertySuggestion extends Scored { propertyId: string; value: ItemPropertyValue }
export interface NearDuplicateDiff { titleEqual: boolean; sameTags: boolean; sameSourceUrl: boolean }
export interface NearDuplicateSuggestion {
  itemId: string;
  /** 0 to 1. */
  similarity: number;
  reason: string;
  diff?: NearDuplicateDiff;
}

export interface ProposalFields {
  title?: TitleSuggestion;
  typeId?: TypeSuggestion;
  tags?: TagsSuggestion;
  notebook?: NotebookSuggestion;
  links?: LinkSuggestion[];
  properties?: PropertySuggestion[];
  nearDuplicates?: NearDuplicateSuggestion[];
}

export interface Proposal {
  itemId: string;
  /** The hash of the content the proposal was made from; the apply layer refuses a proposal whose hash no longer matches the item. */
  contentHash: string;
  /** `<task>@<version>` of the processor that made it. */
  processor: string;
  /** ISO-8601 UTC. */
  createdAt: string;
  fields: ProposalFields;
}

/** The part of a proposal the caller knows (the model never supplies it). */
export interface ProposalMeta {
  itemId: string;
  contentHash: string;
  processor: string;
  createdAt: string;
}

/** A confidence: a finite number in [0, 1]. */
export function isConfidence(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g;

/** A reason as it is kept: control characters (newlines and tabs included) become one space, runs of whitespace collapse, trimmed, at most 200 characters (never splitting a surrogate pair). */
export function sanitizeReason(text: string): string {
  const flat = text.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();
  return cutChars(flat, PROPOSAL_LIMITS.reasonChars);
}

/** The first `max` UTF-16 units of `text`, backing off one unit when the cut would split a surrogate pair. */
export function cutChars(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = max;
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  return text.slice(0, end);
}

/** The own-property read the model-facing code uses: never reaches the prototype chain, so `constructor` and `__proto__` are plain absent unless an own key. */
export function ownValue(object: unknown, key: string): unknown {
  if (typeof object !== 'object' || object === null) return undefined;
  return Object.prototype.hasOwnProperty.call(object, key) ? (object as Record<string, unknown>)[key] : undefined;
}
