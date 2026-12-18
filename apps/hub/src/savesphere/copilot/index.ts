import type { SaveSphereContext } from '../context.js';
import type { PassageEmbedder } from '../ai/embeddings/embed-core.js';
import type { HybridSearchService } from '../ai/hybrid/hybrid-search.js';
import type { HubAi } from '../ai/index.js';
import type { SearchService } from '../search-service.js';
import { createCopilotService } from './copilot-service.js';
import type { CopilotService } from './copilot-service.js';
import { createRetriever } from './retrieval.js';
import { createThreadStore } from './thread-store.js';

export * from './copilot-service.js';
export * from './retrieval.js';
export * from './thread-store.js';

export interface HubCopilotDeps {
  ctx: SaveSphereContext;
  ai: Pick<HubAi, 'broker' | 'settings' | 'providers' | 'usage'>;
  hybrid: Pick<HybridSearchService, 'search'>;
  search: Pick<SearchService, 'allowedItemIds'>;
  embedder?: PassageEmbedder | undefined;
  embeddingsReady?: (() => boolean) | undefined;
  delimiter?: (() => string) | undefined;
}

export interface HubCopilot { service: CopilotService }

/** The Copilot (32-SS5, Milestone 1035, PD-258): retrieval over the hybrid search, the fixed prompt, the broker call, the verified citations and the threads, behind one service for the routes. */
export function createHubCopilot(deps: HubCopilotDeps): HubCopilot {
  const retriever = createRetriever({ db: deps.ctx.db, hybrid: deps.hybrid, search: deps.search });
  const threads = createThreadStore(deps.ctx.db);
  return {
    service: createCopilotService({
      ctx: deps.ctx, ai: deps.ai, retriever, threads,
      ...(deps.embedder === undefined ? {} : { embedder: deps.embedder }), ...(deps.embeddingsReady === undefined ? {} : { embeddingsReady: deps.embeddingsReady }), ...(deps.delimiter === undefined ? {} : { delimiter: deps.delimiter }),
    }),
  };
}
