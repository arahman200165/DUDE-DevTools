import type { Db } from '@dude-devtools/sqlite-store';
import type { BlobStore } from '../../../blobs/blob-store.js';
import type { SaveSphereContext } from '../../context.js';
import type { HubAi } from '../index.js';
import type { AiPipeline } from '../pipeline/pipeline.js';
import { createOrganizeApplyService } from './apply-service.js';
import type { OrganizeApplyService } from './apply-service.js';
import { createNearDuplicateFinder } from './near-duplicates.js';
import type { NearDuplicateFinder, NearDuplicateStore } from './near-duplicates.js';
import { createOrganizeProcessor } from './organize-processor.js';
import { createOrganizeReader } from './organize-reader.js';
import type { OrganizeNotes } from './organize-reader.js';
import { createOrganizeService } from './organize-service.js';
import type { OrganizeService } from './organize-service.js';
import { createPriorStore } from './prior-store.js';
import { createProposalStore } from './proposal-store.js';

export * from './apply-service.js';
export * from './near-duplicates.js';
export * from './organize-processor.js';
export * from './organize-reader.js';
export * from './organize-service.js';
export * from './prior-store.js';
export * from './proposal-store.js';

/** Confidence-gated organization (32-SS5, Milestone 1032, PD-257): the stores, the apply service, the near-duplicate finder, the service behind the routes, and the real `ai.organize` processor registered in the pipeline. */
export interface HubOrganize {
  service: OrganizeService;
  apply: OrganizeApplyService;
  nearDuplicates: NearDuplicateFinder;
}

/** A vector store that is never available: a Hub without the vector library still organizes, and near-duplicates answer "vectors unavailable". */
const NO_VECTORS: NearDuplicateStore = {
  available: () => false, open: () => false, modelMeta: () => null, entriesOfItem: () => [], vectorOf: () => undefined, knnBatch: async (queries) => queries.map(() => []),
};

export interface HubOrganizeDeps {
  ctx: SaveSphereContext;
  notes: OrganizeNotes;
  ai: HubAi;
  pipeline: AiPipeline;
  blobs?: Pick<BlobStore, 'open'> | undefined;
  vectors?: NearDuplicateStore | undefined;
}

export function createHubOrganize(deps: HubOrganizeDeps): HubOrganize {
  const { ctx, notes, ai, pipeline } = deps;
  const db: Db = ctx.db;
  const reader = createOrganizeReader(ctx, notes);
  const store = createProposalStore(ctx, deps.blobs === undefined ? {} : { blobs: deps.blobs });
  const prior = createPriorStore(ctx);
  const apply = createOrganizeApplyService({
    ctx, notes, store, prior, reader,
    settings: () => { const settings = ai.settings.get(); return { organizeAutoFields: settings.organizeAutoFields ?? [], autoApplyThreshold: settings.autoApplyThreshold }; },
  });
  const nearDuplicates = createNearDuplicateFinder({ db, store: deps.vectors ?? NO_VECTORS, tagsOf: (itemId) => notes.tags.forItem(itemId) });
  pipeline.registerAiProcessor(createOrganizeProcessor({ ctx, reader, store, prior, apply, nearDuplicates }));
  const service = createOrganizeService({
    ctx, notes, store, apply, nearDuplicates, pipeline,
    settings: () => { const settings = ai.settings.get(); return { organizationEnabled: settings.tasks.organization.enabled, paused: settings.paused }; },
  });
  return { service, apply, nearDuplicates };
}
