import { createAttachmentsService } from './attachments-service.js';
import type { AttachmentsService } from './attachments-service.js';
import { createCollectionsService } from './collections-service.js';
import type { CollectionsService } from './collections-service.js';
import { createSaveSphereContext } from './context.js';
import type { SaveSphereContext, SaveSphereContextOptions } from './context.js';
import { createGraphService } from './graph/graph-service.js';
import type { GraphService } from './graph/graph-service.js';
import { createInboxService } from './inbox-service.js';
import type { InboxService } from './inbox-service.js';
import { createItemsService } from './items-service.js';
import type { ItemDocs, ItemsService } from './items-service.js';
import { createLinksService } from './links-service.js';
import type { LinksService } from './links-service.js';
import { createMetadataOpApplier } from './metadata-ops.js';
import type { MetadataOpApplier } from './metadata-ops.js';
import { createSearchService } from './search-service.js';
import type { SearchService } from './search-service.js';
import { createStructureServices, recurrenceAdvanceDue } from './structure/index.js';
import type { StructureServices } from './structure/index.js';
import { createTagsService } from './tags-service.js';
import type { TagsService } from './tags-service.js';

export * from './attachments-service.js';
export * from './change-feed.js';
export * from './collections-service.js';
export * from './context.js';
export * from './graph/graph-service.js';
export * from './inbox-service.js';
export * from './items-service.js';
export * from './links-service.js';
export * from './metadata-ops.js';
export * from './structure-ops.js';
export * from './search-service.js';
export * from './structure/index.js';
export * from './tags-service.js';

export interface NotesServices {
  ctx: SaveSphereContext;
  items: ItemsService;
  collections: CollectionsService;
  tags: TagsService;
  links: LinksService;
  /** The inbox (Milestone 898, PD-183): the list, the count and the triage, composed from the services above. */
  inbox: InboxService;
  attachments: AttachmentsService;
  search: SearchService;
  ops: MetadataOpApplier;
  /** Types, property definitions and item property values (32-SS5, Milestone 1007). */
  structure: StructureServices;
  /** The graph read model: the local neighborhood of an item and the filtered global graph (Milestone 1020, PD-251). Reads only. */
  graph: GraphService;
  /** Binds the document store once it exists (it needs `links` and `ctx` to be built): new notes then get their body and conflict copies a copy of it. */
  bindDocs(docs: ItemDocs): void;
}

/** The notes-core services over one open `savesphere.db`, sharing a clock, an id source and the audit drain (32-SS2, Milestone 865). */
export function createNotesServices(options: SaveSphereContextOptions): NotesServices {
  const ctx = createSaveSphereContext(options);
  let docs: ItemDocs | undefined;
  const items = createItemsService(ctx, { docs: () => docs });
  const collections = createCollectionsService(ctx);
  const tags = createTagsService(ctx);
  const links = createLinksService(ctx);
  const structure = createStructureServices(ctx, { items, collections, tasks: { advanceDue: recurrenceAdvanceDue } });
  return {
    ctx, items, collections, tags, links,
    inbox: createInboxService(ctx, { items, collections, tags }),
    attachments: createAttachmentsService(ctx, { items }),
    search: createSearchService(ctx, { items }),
    ops: createMetadataOpApplier(ctx, { items, collections, tags, links, structure }),
    structure,
    graph: createGraphService(ctx),
    bindDocs: (bound) => { docs = bound; },
  };
}
