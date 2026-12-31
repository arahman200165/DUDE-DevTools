import type { Db } from '@dude-devtools/sqlite-store';
import type { CitationEmbedderDeps } from '../ai/embeddings/citation-similarity.js';
import type { SaveSphereContext } from '../context.js';
import type { HubAi } from '../ai/index.js';
import type { NearDuplicateStore } from '../ai/organize/near-duplicates.js';
import { createRelatedService } from './related-service.js';
import type { RelatedService } from './related-service.js';
import { createSummaryService } from './summary-service.js';
import type { SummaryService } from './summary-service.js';
import { createSummarySources } from './summary-sources.js';
import { createSummaryStore } from './summary-store.js';

export * from './summary-service.js';
export * from './summary-sources.js';
export * from './summary-store.js';
export * from './related-service.js';

export interface HubSummariesDeps extends CitationEmbedderDeps {
  ctx: SaveSphereContext;
  ai: Pick<HubAi, 'broker' | 'settings' | 'providers' | 'usage'>;
  /** The vector store (the near-duplicate finder's); absent means related items are links only. */
  vectors?: NearDuplicateStore | undefined;
  delimiter?: (() => string) | undefined;
}

export interface HubSummaries { summaries: SummaryService; related: RelatedService }

/** Summaries (stored, cited, with a stale marker) and related items (links plus vector neighbours, no model call): 32-SS5 Milestone 1037, PD-258. */
export function createHubSummaries(deps: HubSummariesDeps): HubSummaries {
  const db: Db = deps.ctx.db;
  const sources = createSummarySources(db);
  const store = createSummaryStore(db);
  return {
    summaries: createSummaryService({ ctx: deps.ctx, ai: deps.ai, sources, store, ...(deps.embedder === undefined ? {} : { embedder: deps.embedder }), ...(deps.embeddingsReady === undefined ? {} : { embeddingsReady: deps.embeddingsReady }), ...(deps.delimiter === undefined ? {} : { delimiter: deps.delimiter }) }),
    related: createRelatedService({ db, store: deps.vectors }),
  };
}
