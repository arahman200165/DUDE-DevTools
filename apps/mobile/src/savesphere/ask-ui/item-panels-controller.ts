import type { SaveSphereRelatedResponse, SaveSphereSummary, SaveSphereSummaryTarget } from '@dude-devtools/contracts/hub';
import { createStore, type Store } from '../sharing-ui/owner-actions';
import type { CopilotPort } from './copilot-port';
import { describeCopilotError, disclosureOf, type Disclosure } from './copilot-words';

/**
 * The summary of one item, notebook or collection and the related items of one item (32-SS6, Milestone 1107). A summary follows the Ask send rule: preview first, a cloud provider only on a second press.
 * Nothing is read until the owner presses.
 */
export interface PanelsState {
  readonly working: 'idle' | 'busy';
  /** Undefined until read; null when there is no stored summary. */
  readonly summary: SaveSphereSummary | null | undefined;
  readonly preview: Disclosure | null;
  readonly confirmingDelete: boolean;
  readonly related: SaveSphereRelatedResponse | null;
  readonly error: string | null;
}

export interface PanelsController extends Pick<Store<PanelsState>, 'subscribe'> {
  state(): PanelsState;
  /** Reads the stored summary (no provider is involved). */
  load(): Promise<void>;
  /** Generate and Regenerate. */
  generate(): Promise<void>;
  dismiss(): void;
  /** The first press asks, the second deletes. */
  remove(): Promise<void>;
  keep(): void;
  showRelated(): Promise<void>;
}

export function createPanelsController(port: CopilotPort, target: SaveSphereSummaryTarget): PanelsController {
  const store = createStore<PanelsState>({ working: 'idle', summary: undefined, preview: null, confirmingDelete: false, related: null, error: null });
  const guarded = async (work: () => Promise<void>): Promise<void> => {
    if (store.get().working !== 'idle') return;
    store.merge({ working: 'busy', error: null });
    try { await work(); } catch (error) { store.merge({ preview: null, error: describeCopilotError(error) }); } finally { store.merge({ working: 'idle' }); }
  };
  const send = async (): Promise<void> => { store.merge({ summary: (await port.summarize(target)).summary, preview: null }); };

  return {
    state: store.get,
    subscribe: store.subscribe,
    load: () => guarded(async () => { store.merge({ summary: await port.summary(target) }); }),
    generate: () => guarded(async () => {
      const { preview } = store.get();
      store.merge({ confirmingDelete: false });
      if (preview !== null && preview.needsExplicitSend && preview.canSend) return send();
      store.merge({ preview: null });
      const next = disclosureOf(await port.previewSummary(target));
      store.merge({ preview: next });
      if (next.canSend && !next.needsExplicitSend) await send();
    }),
    dismiss: () => store.merge({ preview: null }),
    remove: () => {
      const { summary, confirmingDelete, working } = store.get();
      if (!summary || working !== 'idle') return Promise.resolve();
      if (!confirmingDelete) { store.merge({ confirmingDelete: true }); return Promise.resolve(); }
      return guarded(async () => {
        store.merge({ confirmingDelete: false });
        await port.deleteSummary(summary.id);
        store.merge({ summary: null });
      });
    },
    keep: () => store.merge({ confirmingDelete: false }),
    showRelated: () => guarded(async () => { if (target.kind === 'item') store.merge({ related: await port.related(target.id) }); }),
  };
}
