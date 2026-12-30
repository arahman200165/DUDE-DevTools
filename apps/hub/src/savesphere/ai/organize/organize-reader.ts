import { itemTypeRowId, isItemBaseKind } from '@dude-devtools/savesphere';
import type { FieldKind, ItemSnapshot, OrganizePolicy, OrganizePrior, Proposal, PropertyDefRef, TypeProps } from '@dude-devtools/savesphere';
import type { Db } from '@dude-devtools/sqlite-store';
import type { OrganizePromptInput } from '@dude-devtools/savesphere-ai';
import type { SaveSphereContext } from '../../context.js';
import { isOwnerEdited, readPins } from '../../item-pins.js';
import type { NotesServices } from '../../index.js';
import { ANNOTATION_ORDINAL_BASE } from '../../processing/derived-passages.js';
import { aiAllows, namesForAi, titleForAi } from '../../sharing/ai-eligibility.js';
import { contentHashOfItem } from '../pipeline/source.js';

/**
 * What the organization processor and the apply service read of the Hub (32-SS5, Milestone 1032, PD-257), in ONE place: the item snapshot the portable apply layer takes, the policy it runs under (the tags, notebooks,
 * items and types that exist, the owner's blocked tags) and the prompt context. Every read is of an item the caller already checked is live and not a vault item (a vault item has no `items` row at all).
 */
export type OrganizeNotes = Pick<NotesServices, 'items' | 'tags' | 'collections' | 'links' | 'structure'>;

/** At most this many characters of an item's text are read for the prompt (it is cut to the 12,000-token cap again, on a block boundary, by the prompt builder). */
export const ORGANIZE_TEXT_READ_MAX_CHARS = 120_000;

/**
 * The text of an item for the organization prompt: the owner's own blocks, then the text a processor EXTRACTED from the original (a bookmark's readable text, an OCR page; passages in the derived range). The passages
 * of an AI summary (`s.<artifact>`) and of a transcript (`t<start>-<end>.<artifact>`) are never read: an AI result does not feed an AI prompt (PD-254). Guest-written passages are read only under `full` (PD-280).
 */
export function organizeText(db: Db, itemId: string): string {
  const rows = db.prepare(`SELECT text, block_id FROM doc_blocks WHERE item_id = ? AND ordinal < ? AND ${aiAllows('derive')} ORDER BY ordinal`).all(itemId, ANNOTATION_ORDINAL_BASE) as unknown as Array<{ text: string; block_id: string }>;
  const parts: string[] = [];
  let length = 0;
  for (const row of rows) {
    if (/^s\./u.test(row.block_id) || /^t\d/u.test(row.block_id)) continue;
    if (row.text.trim().length === 0) continue;
    parts.push(row.text);
    length += row.text.length + 2;
    if (length >= ORGANIZE_TEXT_READ_MAX_CHARS) break;
  }
  return parts.join('\n\n').slice(0, ORGANIZE_TEXT_READ_MAX_CHARS);
}

/** The source URL of a bookmark item (its original URL), or null. */
export function sourceUrlOf(db: Db, itemId: string): string | null {
  const row = db.prepare('SELECT url FROM bookmarks WHERE item_id = ?').get(itemId) as { url: string } | undefined;
  return row?.url ?? null;
}

export interface PolicyOptions {
  mode: 'suggest' | 'auto';
  acceptFields: readonly FieldKind[] | 'all';
  threshold?: number;
  /** The proposal the policy will run on: it names the items and types the policy must know about. */
  proposal: Proposal;
  prior: OrganizePrior;
  /** A reviewed accept may create what the model named (a new tag, a new notebook); an automatic apply never does. */
  allowNew: boolean;
}

export interface OrganizeReader {
  /** The item's current state as the apply layer sees it; undefined for an unknown item. */
  snapshot(itemId: string): ItemSnapshot | undefined;
  policy(itemId: string, options: PolicyOptions): OrganizePolicy;
  /** The prompt's context for an item (everything but the delimiter and the token cap). */
  promptInput(itemId: string): Omit<OrganizePromptInput, 'delimiter' | 'maxInputTokens'> | undefined;
}

export function createOrganizeReader(ctx: SaveSphereContext, notes: OrganizeNotes): OrganizeReader {
  const { db } = ctx;
  const { items, tags, collections, links, structure } = notes;

  const typePropsOf = (typeId: string): TypeProps | undefined => {
    const found = structure.types.get(typeId);
    if (found === undefined) return undefined;
    const properties: PropertyDefRef[] = found.properties
      .filter((def) => def.deletedAt === null && def.conflictOf === null)
      .map((def) => ({ id: def.id, kind: def.kind, config: def.config as unknown as Record<string, unknown> }));
    return { typeId, baseKind: found.type.baseKind, properties };
  };

  return {
    snapshot(itemId) {
      const item = items.get(itemId);
      if (item === undefined || !isItemBaseKind(item.type)) return undefined;
      const values = structure.itemProperties.get(itemId).values.map((value) => ({ propertyId: value.propertyId, value: value.value }));
      return {
        id: item.id, baseKind: item.type, typeRowId: itemTypeRowId({ type: item.type, typeId: item.typeId ?? null }), title: item.title, tags: item.tags, collectionIds: item.collectionIds,
        linkedItemIds: links.listFrom(itemId).flatMap((link) => (link.toItemId === null ? [] : [link.toItemId])), properties: values, inInbox: item.inboxAt !== null, ownerEdited: isOwnerEdited(ctx, itemId), trashed: item.trashedAt !== null,
        contentHash: contentHashOfItem(db, itemId), pins: readPins(ctx, itemId),
      };
    },

    policy(itemId, options) {
      const snapshot = items.get(itemId);
      const typeIds = new Set<string>();
      if (snapshot !== undefined) { const row = itemTypeRowId({ type: snapshot.type, typeId: snapshot.typeId ?? null }); if (row !== null) typeIds.add(row); }
      if (options.proposal.fields.typeId !== undefined) typeIds.add(options.proposal.fields.typeId.value);
      const typeProps = [...typeIds].flatMap((id) => { const props = typePropsOf(id); return props === undefined ? [] : [props]; });
      const linkIds = [...new Set((options.proposal.fields.links ?? []).map((link) => link.targetItemId))].slice(0, 20);
      const knownItems = linkIds.length === 0 ? [] : (db.prepare(`SELECT id, type, type_id, trashed_at FROM items WHERE id IN (${linkIds.map(() => '?').join(', ')})`).all(...linkIds) as unknown as Array<{ id: string; type: string; type_id: string | null; trashed_at: string | null }>)
        .map((row) => ({ id: row.id, typeRowId: itemTypeRowId({ type: row.type, typeId: row.type_id }), trashed: row.trashed_at !== null }));
      return {
        mode: options.mode, acceptFields: options.acceptFields, ...(options.threshold === undefined ? {} : { threshold: options.threshold }),
        knownTags: tags.list().map((tag) => tag.name), blockedTags: options.prior.tags.filter((entry) => entry.never).map((entry) => entry.key),
        allowNewTags: options.allowNew, allowNewCollections: options.allowNew,
        knownCollections: collections.list().map((collection) => ({ id: collection.id, name: collection.name, kind: collection.kind, ...(collection.deck === true ? { deck: true } : {}), trashed: collection.trashedAt !== null })),
        knownItems, typeProps,
      };
    },

    promptInput(itemId) {
      const item = items.get(itemId);
      if (item === undefined) return undefined;
      const currentType = itemTypeRowId({ type: item.type, typeId: item.typeId ?? null });
      const typeEntries = structure.types.list().filter((type) => type.baseKind === item.type && type.deletedAt === null && type.conflictOf === null);
      const properties = currentType === null ? [] : (structure.types.get(currentType)?.properties ?? [])
        .filter((def) => def.deletedAt === null && def.conflictOf === null && def.kind !== 'formula' && def.kind !== 'rollup')
        .map((def) => {
          const options = (def.config as { options?: Array<{ id: string; name: string }> }).options;
          return { id: def.id, name: def.name, kind: def.kind, ...(Array.isArray(options) ? { options: options.map((option) => ({ id: option.id, name: option.name })) } : {}) };
        });
      const own = (id: string): string | undefined => typeEntries.find((type) => type.id === id)?.name;
      // Titles and names reach the provider too: a guest's only under `full` (PD-280).
      const tagIds = namesForAi(db, 'tags', 'derive');
      const collectionIds = namesForAi(db, 'collections', 'derive');
      return {
        item: { title: titleForAi(db, itemId, 'derive'), text: organizeText(db, itemId), sourceUrl: sourceUrlOf(db, itemId), typeName: currentType === null ? null : own(currentType) ?? null },
        tags: tags.list().filter((tag) => tagIds.has(tag.id)).map((tag) => tag.name),
        collections: collections.list().filter((collection) => collection.deck !== true && collectionIds.has(collection.id)).map((collection) => ({ id: collection.id, name: collection.name })),
        types: typeEntries.map((type) => ({ id: type.id, name: type.name })),
        properties,
        relatedCandidates: [],
      };
    },
  };
}

