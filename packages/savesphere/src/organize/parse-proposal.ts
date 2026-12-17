import { isCollectionId, isItemId, isSha256Hex } from '../ids.js';
import { isItemTypeId, isPropertyDefId } from '../structure.js';
import type { ItemPropertyValue } from '../structure.js';
import { ORGANIZE_LINK_KINDS, PROPOSAL_LIMITS, isConfidence, ownValue, sanitizeReason } from './proposal.js';
import type { LinkSuggestion, NearDuplicateDiff, NearDuplicateSuggestion, NotebookSuggestion, Proposal, ProposalFields, ProposalMeta, PropertySuggestion, TagSuggestionEntry } from './proposal.js';

/**
 * The strict response parser (32-SS5, Milestone 1032, PD-257). It takes UNTRUSTED output of a model (text, or a value already parsed) and returns a `Proposal` or a closed code. It never repairs: a response that does not fit is
 * dropped whole, and the pipeline never asks a second prompt (which would see more content) to fix it.
 *
 * - `not-json`: text that is not JSON. `schema`: JSON of the wrong shape, a missing required key, an unusable ID, a wrong type. `too-large`: more bytes, nodes, nesting or list entries than the limits, or a string over its bound.
 * - `bad-confidence`: a `confidence` that is not a finite number in [0, 1]. `unknown-field`: any key the schema does not name, at any depth (`body`, `doc`, `deleted`, `id` and the prototype keys `__proto__`, `constructor`
 *   and `prototype` among them). A proposal has NO field for body text, so a model cannot even express a body edit.
 * - The only transformation is the `reason` sanitising the model of PD-257 specifies (control characters become spaces, 200 characters). Everything else is checked as it is.
 */
export const PROPOSAL_PARSE_CODES = ['not-json', 'schema', 'too-large', 'bad-confidence', 'unknown-field'] as const;
export type ProposalParseCode = (typeof PROPOSAL_PARSE_CODES)[number];

export type ProposalParseResult = { ok: true; proposal: Proposal } | { ok: false; code: ProposalParseCode };

export interface ParseProposalOptions {
  /** Accept (and validate) `nearDuplicates`, for a proposal read back from the Hub's own store. The model's response never carries them: by default the key is `unknown-field`. */
  allowNearDuplicates?: boolean;
}

class Refuse extends Error {
  constructor(readonly code: ProposalParseCode) {
    super(code);
  }
}
const refuse = (code: ProposalParseCode): never => {
  throw new Refuse(code);
};

const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

/** A plain object (a literal or `JSON.parse` result): prototype `Object.prototype` or null, no symbol keys. Anything else is the wrong shape. */
function plainObject(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return refuse('schema');
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return refuse('schema');
  if (Object.getOwnPropertySymbols(value).length > 0) return refuse('unknown-field');
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key) || !allowed.includes(key)) return refuse('unknown-field');
  }
  return value as Record<string, unknown>;
}

const present = (object: Record<string, unknown>, key: string): boolean => Object.prototype.hasOwnProperty.call(object, key) && object[key] !== undefined;

function required(object: Record<string, unknown>, key: string): unknown {
  if (!present(object, key)) return refuse('schema');
  return ownValue(object, key);
}

function str(value: unknown, max: number): string {
  if (typeof value !== 'string') return refuse('schema');
  return value.length > max ? refuse('too-large') : value;
}

function list(value: unknown, max: number): unknown[] {
  if (!Array.isArray(value)) return refuse('schema');
  return value.length > max ? refuse('too-large') : value;
}

function confidenceOf(object: Record<string, unknown>): number {
  if (!present(object, 'confidence')) return refuse('schema');
  const value = ownValue(object, 'confidence');
  return isConfidence(value) ? value : refuse('bad-confidence');
}

function reasonOf(object: Record<string, unknown>): string {
  return sanitizeReason(str(required(object, 'reason'), PROPOSAL_LIMITS.reasonInputChars));
}

/** Depth and node bounds, checked before the schema walk so a nesting bomb never reaches it. Iterative: it cannot overflow the stack, and a cyclic value runs into the depth bound. */
function checkShape(root: unknown): void {
  const stack: Array<{ value: unknown; depth: number }> = [{ value: root, depth: 1 }];
  let nodes = 0;
  while (stack.length > 0) {
    const { value, depth } = stack.pop()!;
    nodes += 1;
    if (nodes > PROPOSAL_LIMITS.nodes) refuse('too-large');
    if (typeof value !== 'object' || value === null) continue;
    if (depth > PROPOSAL_LIMITS.depth) refuse('too-large');
    const children = Array.isArray(value) ? value : Object.keys(value).map((key) => (value as Record<string, unknown>)[key]);
    if (children.length > PROPOSAL_LIMITS.nodes) refuse('too-large');
    for (const child of children) stack.push({ value: child, depth: depth + 1 });
  }
}

function propertyValue(value: unknown): ItemPropertyValue {
  if (typeof value === 'string') return value.length > PROPOSAL_LIMITS.propertyTextChars ? refuse('too-large') : value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : refuse('schema');
  if (typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    if (value.length > PROPOSAL_LIMITS.propertyListEntries) return refuse('too-large');
    return value.map((entry) => str(entry, PROPOSAL_LIMITS.propertyListEntryChars));
  }
  return refuse('schema');
}

const TITLE_KEYS = ['value', 'confidence', 'reason'] as const;
const TAGS_KEYS = ['values'] as const;
const TAG_KEYS = ['name', 'isNew', 'confidence', 'reason'] as const;
const NOTEBOOK_KEYS = ['collectionId', 'newName', 'confidence', 'reason'] as const;
const LINK_KEYS = ['targetItemId', 'kind', 'confidence', 'reason'] as const;
const PROPERTY_KEYS = ['propertyId', 'value', 'confidence', 'reason'] as const;
const NEAR_KEYS = ['itemId', 'similarity', 'reason', 'diff'] as const;
const DIFF_KEYS = ['titleEqual', 'sameTags', 'sameSourceUrl'] as const;
const FIELD_KEYS = ['title', 'typeId', 'tags', 'notebook', 'links', 'properties'] as const;

function parseFields(raw: unknown, options: ParseProposalOptions): ProposalFields {
  const allowed: readonly string[] = options.allowNearDuplicates === true ? [...FIELD_KEYS, 'nearDuplicates'] : FIELD_KEYS;
  const object = plainObject(raw, allowed);
  const fields: ProposalFields = {};

  if (present(object, 'title')) {
    const entry = plainObject(object.title, TITLE_KEYS);
    fields.title = { value: str(required(entry, 'value'), PROPOSAL_LIMITS.titleChars), confidence: confidenceOf(entry), reason: reasonOf(entry) };
  }

  if (present(object, 'typeId')) {
    const entry = plainObject(object.typeId, TITLE_KEYS);
    const value = str(required(entry, 'value'), 64);
    if (!isItemTypeId(value)) refuse('schema');
    fields.typeId = { value, confidence: confidenceOf(entry), reason: reasonOf(entry) };
  }

  if (present(object, 'tags')) {
    const entry = plainObject(object.tags, TAGS_KEYS);
    const values: TagSuggestionEntry[] = [];
    for (const raw of list(required(entry, 'values'), PROPOSAL_LIMITS.tags)) {
      const tag = plainObject(raw, TAG_KEYS);
      const isNew = required(tag, 'isNew');
      if (typeof isNew !== 'boolean') refuse('schema');
      values.push({ name: str(required(tag, 'name'), PROPOSAL_LIMITS.tagNameChars), isNew: isNew as boolean, confidence: confidenceOf(tag), reason: reasonOf(tag) });
    }
    fields.tags = { values };
  }

  if (present(object, 'notebook')) {
    const entry = plainObject(object.notebook, NOTEBOOK_KEYS);
    const hasId = present(entry, 'collectionId');
    const hasName = present(entry, 'newName');
    if (hasId === hasName) refuse('schema');
    const notebook: NotebookSuggestion = { confidence: confidenceOf(entry), reason: reasonOf(entry) };
    if (hasId) {
      const id = str(ownValue(entry, 'collectionId'), 64);
      if (!isCollectionId(id)) refuse('schema');
      notebook.collectionId = id;
    } else {
      notebook.newName = str(ownValue(entry, 'newName'), PROPOSAL_LIMITS.collectionNameChars);
    }
    fields.notebook = notebook;
  }

  if (present(object, 'links')) {
    const links: LinkSuggestion[] = [];
    for (const raw of list(object.links, PROPOSAL_LIMITS.links)) {
      const entry = plainObject(raw, LINK_KEYS);
      const target = str(required(entry, 'targetItemId'), 64);
      if (!isItemId(target)) refuse('schema');
      const link: LinkSuggestion = { targetItemId: target, confidence: confidenceOf(entry), reason: reasonOf(entry) };
      if (present(entry, 'kind')) {
        const kind = ownValue(entry, 'kind');
        if (typeof kind !== 'string' || !(ORGANIZE_LINK_KINDS as readonly string[]).includes(kind)) refuse('schema');
        link.kind = kind as LinkSuggestion['kind'];
      }
      links.push(link);
    }
    fields.links = links;
  }

  if (present(object, 'properties')) {
    const properties: PropertySuggestion[] = [];
    for (const raw of list(object.properties, PROPOSAL_LIMITS.properties)) {
      const entry = plainObject(raw, PROPERTY_KEYS);
      const id = str(required(entry, 'propertyId'), 80);
      if (!isPropertyDefId(id)) refuse('schema');
      properties.push({ propertyId: id, value: propertyValue(required(entry, 'value')), confidence: confidenceOf(entry), reason: reasonOf(entry) });
    }
    fields.properties = properties;
  }

  if (options.allowNearDuplicates === true && present(object, 'nearDuplicates')) {
    const near: NearDuplicateSuggestion[] = [];
    for (const raw of list(object.nearDuplicates, PROPOSAL_LIMITS.nearDuplicates)) {
      const entry = plainObject(raw, NEAR_KEYS);
      const id = str(required(entry, 'itemId'), 64);
      if (!isItemId(id)) refuse('schema');
      const similarity = required(entry, 'similarity');
      if (!isConfidence(similarity)) refuse('bad-confidence');
      const item: NearDuplicateSuggestion = { itemId: id, similarity: similarity as number, reason: reasonOf(entry) };
      if (present(entry, 'diff')) {
        const diff = plainObject(entry.diff, DIFF_KEYS);
        const flags = DIFF_KEYS.map((key) => required(diff, key));
        if (flags.some((flag) => typeof flag !== 'boolean')) refuse('schema');
        item.diff = { titleEqual: flags[0] as boolean, sameTags: flags[1] as boolean, sameSourceUrl: flags[2] as boolean } satisfies NearDuplicateDiff;
      }
      near.push(item);
    }
    fields.nearDuplicates = near;
  }

  return fields;
}

function checkMeta(meta: ProposalMeta): void {
  if (typeof meta !== 'object' || meta === null) return refuse('schema');
  if (!isItemId(meta.itemId) || !isSha256Hex(meta.contentHash)) return refuse('schema');
  if (typeof meta.processor !== 'string' || meta.processor.length === 0 || meta.processor.length > PROPOSAL_LIMITS.processorChars || /[\u0000-\u001f\u007f]/.test(meta.processor)) return refuse('schema');
  if (typeof meta.createdAt !== 'string' || Number.isNaN(Date.parse(meta.createdAt))) return refuse('schema');
}

/**
 * Parse one model response into a proposal for the item `meta` names. `raw` is the response text, or a value the caller already parsed. A response is the FIELDS object itself (`{ "title": {...}, "tags": {...} }`);
 * `{}` is valid and means the model had nothing to suggest.
 */
export function parseProposal(raw: unknown, meta: ProposalMeta, options: ParseProposalOptions = {}): ProposalParseResult {
  try {
    checkMeta(meta);
    let value = raw;
    if (typeof raw === 'string') {
      if (raw.length > PROPOSAL_LIMITS.rawChars) return refuse('too-large');
      try {
        value = JSON.parse(raw);
      } catch (error) {
        return refuse(error instanceof SyntaxError ? 'not-json' : 'too-large');
      }
    }
    checkShape(value);
    const fields = parseFields(value, options);
    return { ok: true, proposal: { itemId: meta.itemId, contentHash: meta.contentHash, processor: meta.processor, createdAt: meta.createdAt, fields } };
  } catch (error) {
    if (error instanceof Refuse) return { ok: false, code: error.code };
    // A hostile value (an accessor that throws, a revoked proxy) is the wrong shape, never an escaped exception.
    return { ok: false, code: 'schema' };
  }
}
