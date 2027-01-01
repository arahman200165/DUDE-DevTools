import { SAVESPHERE_COPILOT_LIMITS, type SaveSphereCopilotClaim, type SaveSphereCopilotScope, type SaveSphereCopilotThreadSummary } from '@dude-devtools/contracts/hub';
import { createStore, type Store } from '../sharing-ui/owner-actions';
import type { CopilotPort } from './copilot-port';
import { count, describeCopilotError, disclosureOf, type Disclosure } from './copilot-words';

/**
 * The state of the Android Ask panel and its saved threads (32-SS6, Milestone 1107), held in memory only.
 * THE SEND RULE (as on Hub web): a question is sent only through `submit()`, which previews first. A local provider then answers at once; a cloud one stops with the disclosure shown, and only a second
 * press for the SAME question and scope sends. Nothing retries a send on its own.
 */
export interface Turn {
  readonly id: string;
  readonly question: string;
  /** The model's text, shown as plain text: never rendered as markup, never a link. */
  readonly answer: string;
  readonly claims: readonly SaveSphereCopilotClaim[];
  readonly origin: string;
  readonly sent: string;
}

export interface AskState {
  readonly question: string;
  readonly general: boolean;
  readonly scope: SaveSphereCopilotScope | undefined;
  readonly working: 'idle' | 'previewing' | 'sending' | 'busy';
  /** The preview of the request as it stands now, or null. */
  readonly preview: Disclosure | null;
  readonly threadId: string | null;
  readonly turns: readonly Turn[];
  readonly threads: readonly SaveSphereCopilotThreadSummary[] | null;
  /** The thread id (or `all`) whose delete was pressed once. */
  readonly confirming: string | null;
  readonly error: string | null;
}

const originOf = (turn: { readonly source: 'notes' | 'general-knowledge'; readonly mixed: boolean }): string =>
  turn.source === 'general-knowledge' ? 'From general knowledge, not from your notes' : turn.mixed ? 'Partly from general knowledge' : 'From your notes';

export interface AskController extends Pick<Store<AskState>, 'subscribe'> {
  state(): AskState;
  setQuestion(text: string): void;
  setGeneral(on: boolean): void;
  setScope(scope: SaveSphereCopilotScope | undefined): void;
  submit(): Promise<void>;
  newThread(): void;
  loadThreads(): Promise<void>;
  openThread(id: string): Promise<void>;
  /** The first press asks, the second deletes. `all` is every thread. */
  remove(id: string): Promise<void>;
  keep(): void;
}

export function createAskController(port: CopilotPort, initialScope?: SaveSphereCopilotScope): AskController {
  const store = createStore<AskState>({ question: '', general: false, scope: initialScope, working: 'idle', preview: null, threadId: null, turns: [], threads: null, confirming: null, error: null });
  const idle = (): boolean => store.get().working === 'idle';
  /** A change to what would be asked voids the preview: it authorizes a send of the same request only. */
  const edit = (patch: Partial<AskState>): void => { if (idle()) store.merge({ ...patch, preview: null, error: null, confirming: null }); };

  const guarded = async (working: AskState['working'], work: () => Promise<void>): Promise<void> => {
    if (!idle()) return;
    store.merge({ working, error: null });
    try { await work(); } catch (error) { store.merge({ preview: null, error: describeCopilotError(error) }); } finally { store.merge({ working: 'idle' }); }
  };
  const request = () => {
    const { question, threadId, scope } = store.get();
    return { question: question.trim(), ...(threadId === null ? {} : { threadId }), ...(scope === undefined ? {} : { scope }) };
  };
  const send = async (): Promise<void> => {
    const body = request();
    store.merge({ working: 'sending' });
    const response = await port.ask({ ...body, ...(store.get().general ? { allowGeneralKnowledge: true } : {}) });
    const { providerId, passageCount, itemCount, egress } = response.disclosure;
    store.merge({
      question: '', preview: null, threadId: response.threadId,
      turns: [...store.get().turns, {
        id: response.messageId, question: body.question, answer: response.answer, claims: response.claims, origin: originOf(response),
        sent: `${count(passageCount, 'passage')} from ${count(itemCount, 'item')} went to ${egress === 'local' ? 'your local provider ' : ''}${providerId}.`,
      }],
    });
  };
  const readThreads = async (): Promise<void> => { store.merge({ threads: await port.threads() }); };
  const clear = { threadId: null, turns: [], preview: null } as const;

  return {
    state: store.get,
    subscribe: store.subscribe,
    setQuestion: (question) => edit({ question: question.slice(0, SAVESPHERE_COPILOT_LIMITS.questionChars) }),
    setGeneral: (general) => edit({ general }),
    setScope: (scope) => edit({ scope }),
    submit: () => {
      const { question, preview, turns } = store.get();
      if (question.trim() === '' || turns.length >= SAVESPHERE_COPILOT_LIMITS.maxTurns) return Promise.resolve();
      return guarded('previewing', async () => {
        if (preview !== null && preview.needsExplicitSend && preview.canSend) return send();
        store.merge({ preview: null });
        const next = disclosureOf(await port.preview(request()));
        store.merge({ preview: next });
        if (next.canSend && !next.needsExplicitSend) await send();
      });
    },
    newThread: () => edit({ ...clear }),
    loadThreads: () => guarded('busy', readThreads),
    openThread: (id) => guarded('busy', async () => {
      const thread = await port.thread(id);
      store.merge({
        threadId: thread.id, preview: null, confirming: null,
        turns: thread.messages.map((turn) => ({ id: turn.id, question: turn.question, answer: turn.answer, claims: turn.claims, origin: originOf(turn), sent: `${count(turn.passageCount, 'passage')} from ${count(turn.itemCount, 'item')} were used.` })),
      });
    }),
    remove: (id) => {
      if (!idle()) return Promise.resolve();
      if (store.get().confirming !== id) { store.merge({ confirming: id }); return Promise.resolve(); }
      return guarded('busy', async () => {
        store.merge({ confirming: null });
        if (id === 'all') await port.deleteAllThreads();
        else await port.deleteThread(id);
        if (id === 'all' || store.get().threadId === id) store.merge({ ...clear });
        await readThreads();
      });
    },
    keep: () => store.merge({ confirming: null }),
  };
}
