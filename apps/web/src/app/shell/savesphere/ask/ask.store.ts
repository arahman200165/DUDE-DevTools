import { Injectable, computed, inject, signal } from '@angular/core';
import type { SaveSphereAiSettings, SaveSphereCopilotPreviewResponse, SaveSphereCopilotThreadSummary } from '@dude-devtools/contracts/hub';
import { downloadFile } from '../../../shared/utils/download-file';
import { HubAdminError } from '../../../core/hub/hub-admin.port';
import { HUB_ADMIN } from '../../../core/hub/hub-admin.token';
import {
  ASK_LIMITS, EMPTY_SCOPE, askPayload, copilotReadiness, disclosureView, errorView, isRefusalReason, liveTurnView, previewPayload, questionProblem, refusalView, requestKey, scopeProblem, storedTurnView, threadFileName, threadMarkdown, threadRows,
} from './ask-view';
import type { AskScopeFilters, AskTurnView, DisclosureView, RefusalView } from './ask-view';

/**
 * The state of the Ask panel (32-SS5, Milestone 1036, PD-258), provided by the page (and by the item panel) so its small components read one copy: the question, the scope filters, the preview of what would be sent, the
 * open thread's turns and the thread list. Every call goes through `HUB_ADMIN` (the Hub web adapter; the desktop adapter has no Copilot members, so `available` is false there and the page explains why).
 *
 * THE SEND RULE: a question is sent only through `submit()`. It always previews first (a retrieval and a prompt, never a provider call). A LOCAL provider then answers at once (the preview stays on screen with the
 * passage count). A CLOUD provider stops with the disclosure on screen: the owner reads which items and how many passages will be sent and the estimated cost, and `submit()` sends only when the owner presses Send for
 * THAT preview (`previewKey` equals the request's key: a changed question, filter or thread invalidates it). Nothing here sends on its own, retries a send, or sends a stale preview.
 */
@Injectable()
export class AskStore {
  private readonly admin = inject(HUB_ADMIN);

  /** The Hub web adapter has every member; the desktop adapter has none (its owner session lives in the main process), so the page shows "needs the Hub" there. */
  readonly available =
    this.admin.askCopilot !== undefined && this.admin.previewCopilot !== undefined && this.admin.listCopilotThreads !== undefined && this.admin.getCopilotThread !== undefined
    && this.admin.deleteCopilotThread !== undefined && this.admin.deleteAllCopilotThreads !== undefined;

  readonly question = signal('');
  readonly filters = signal<AskScopeFilters>(EMPTY_SCOPE);
  readonly allowGeneralKnowledge = signal(false);

  readonly threads = signal<readonly SaveSphereCopilotThreadSummary[]>([]);
  readonly threadsLoaded = signal(false);
  readonly threadId = signal<string | null>(null);
  readonly threadTitle = signal('');
  readonly turns = signal<readonly AskTurnView[]>([]);

  readonly preview = signal<SaveSphereCopilotPreviewResponse | null>(null);
  /** The request key the shown preview was made for; a send needs it to equal the current request's key. */
  readonly previewKey = signal<string | null>(null);
  readonly working = signal<'idle' | 'previewing' | 'sending'>('idle');
  readonly refusal = signal<RefusalView | null>(null);
  readonly error = signal('');
  readonly notice = signal('');
  /** The AI settings as far as they could be read (null when not): decides the "set up a provider" banner. */
  readonly settings = signal<SaveSphereAiSettings | null>(null);
  /** The thread being deleted (first click done, the second confirms) and whether "delete all" is armed. */
  readonly confirmingDelete = signal<string | null>(null);
  readonly confirmingDeleteAll = signal(false);
  /** Incremented on every answer, so the answer area can move focus to it. */
  readonly answerSerial = signal(0);

  private sequence = 0;
  /** The items of the last preview the owner saw: an answer may link to these. */
  private retrieved: readonly string[] = [];

  readonly rows = computed(() => threadRows(this.threads()));
  readonly readiness = computed(() => copilotReadiness(this.settings()));
  readonly busy = computed(() => this.working() !== 'idle');
  readonly threadFull = computed(() => this.turns().length >= ASK_LIMITS.maxTurns);
  readonly disclosure = computed<DisclosureView | null>(() => {
    const preview = this.preview();
    return preview === null ? null : disclosureView(preview);
  });
  readonly scopeProblem = computed(() => scopeProblem(this.filters()));
  readonly problem = computed(() => (this.question().trim() === '' ? null : questionProblem(this.question())) ?? this.scopeProblem());
  /** True when the shown preview is for the request as it stands now. */
  readonly previewCurrent = computed(() => this.preview() !== null && this.previewKey() === this.keyNow());
  /** A cloud preview for this very request is on screen and nothing blocks it: the next press sends. */
  readonly readyToSend = computed(() => {
    const view = this.disclosure();
    return this.previewCurrent() && view !== null && view.needsExplicitSend && view.canSend;
  });
  readonly canSubmit = computed(() => this.available && !this.busy() && !this.threadFull() && this.question().trim() !== '' && this.problem() === null);

  // ---- Setup ----------------------------------------------------------------------------------------------------------------------------------

  /** Reads the thread list and the AI settings (for the "set up a provider" banner). A failed read of either only leaves its part empty; the preview still decides. */
  async init(options: { readonly threads?: boolean } = {}): Promise<void> {
    if (!this.available) return;
    await Promise.all([
      options.threads === false ? undefined : this.refreshThreads(),
      this.admin.getAiSettings?.().then((s) => this.settings.set(s), () => undefined),
    ]);
  }

  async refreshThreads(): Promise<void> {
    try {
      this.threads.set((await this.admin.listCopilotThreads!()).threads);
      this.threadsLoaded.set(true);
    } catch (e) {
      this.fail(e);
    }
  }

  setQuestion(text: string): void {
    this.question.set(text);
  }

  setFilters(patch: Partial<AskScopeFilters>): void {
    this.filters.update((f) => ({ ...f, ...patch }));
  }

  setAllowGeneralKnowledge(on: boolean): void {
    this.allowGeneralKnowledge.set(on);
  }

  /** A notebook and a collection are separate filters but a collection implies its notebook's tree, so choosing one clears nothing; the pickers are plain selects. */
  clearFilters(keepItem: boolean): void {
    this.filters.update((f) => ({ ...EMPTY_SCOPE, onlyItemId: keepItem ? f.onlyItemId : '' }));
  }

  // ---- Asking ---------------------------------------------------------------------------------------------------------------------------------

  private keyNow(): string {
    return requestKey({ question: this.question(), threadId: this.threadId(), filters: this.filters(), allowGeneralKnowledge: this.allowGeneralKnowledge() });
  }

  private input() {
    return { question: this.question(), threadId: this.threadId(), filters: this.filters(), allowGeneralKnowledge: this.allowGeneralKnowledge() };
  }

  /** Ctrl/Cmd+Enter and the Ask button. Previews; sends at once only for a local provider, or for a cloud one when the owner already saw THIS request's preview. */
  async submit(): Promise<void> {
    if (!this.canSubmit()) return;
    this.refusal.set(null);
    this.error.set('');
    this.notice.set('');
    if (this.readyToSend()) {
      await this.send();
      return;
    }
    await this.runPreview(true);
  }

  /** Runs the preview only (no send). Used by "Check what will be sent". */
  async checkOnly(): Promise<void> {
    if (!this.canSubmit()) return;
    this.refusal.set(null);
    this.error.set('');
    await this.runPreview(false);
  }

  private async runPreview(sendIfLocal: boolean): Promise<void> {
    const ticket = ++this.sequence;
    const key = this.keyNow();
    const body = previewPayload(this.input());
    this.working.set('previewing');
    this.preview.set(null);
    this.previewKey.set(null);
    let preview: SaveSphereCopilotPreviewResponse;
    try {
      preview = await this.admin.previewCopilot!(body);
    } catch (e) {
      if (ticket === this.sequence) this.working.set('idle');
      this.fail(e);
      return;
    }
    if (ticket !== this.sequence) return; // another request started meanwhile; its result wins
    this.working.set('idle');
    this.preview.set(preview);
    this.previewKey.set(key);
    this.retrieved = preview.items.map((item) => item.itemId);
    const view = disclosureView(preview);
    if (view.refusal !== null) {
      this.refusal.set(view.refusal);
      return;
    }
    if (sendIfLocal && view.egress === 'local' && view.canSend) await this.send();
  }

  /** The one place a question is sent. Needs a preview of THIS request; a cloud send also needs the owner's press (`submit` gets here only for that). */
  private async send(): Promise<void> {
    if (this.busy() || !this.previewCurrent()) return;
    const view = this.disclosure();
    if (view === null || !view.canSend) return;
    const ticket = ++this.sequence;
    const question = this.question().trim();
    const body = askPayload(this.input());
    this.working.set('sending');
    try {
      const response = await this.admin.askCopilot!(body);
      if (ticket !== this.sequence) return;
      this.threadId.set(response.threadId);
      if (this.threadTitle() === '') this.threadTitle.set(question.length > 80 ? `${question.slice(0, 79)}…` : question);
      this.turns.update((turns) => [...turns, liveTurnView(question, response, this.retrieved)]);
      this.question.set('');
      this.preview.set(null);
      this.previewKey.set(null);
      this.retrieved = [];
      this.answerSerial.update((n) => n + 1);
      this.notice.set('Answer ready.');
      this.working.set('idle');
      void this.refreshThreads();
    } catch (e) {
      if (ticket !== this.sequence) return;
      this.working.set('idle');
      // A refusal at send time (the cap moved, the task was turned off) invalidates the preview: the owner reads the new state and decides again.
      this.preview.set(null);
      this.previewKey.set(null);
      this.fail(e);
    }
  }

  /** A closed refusal is a notice with a next step; any other failure is an error line. Neither ever carries the Hub's own text. */
  private fail(e: unknown): void {
    const code = e instanceof HubAdminError ? e.code : 'unknown';
    if (isRefusalReason(code)) this.refusal.set(refusalView(code));
    else this.error.set(errorView(code).text);
  }

  // ---- Threads --------------------------------------------------------------------------------------------------------------------------------

  newThread(announce = true): void {
    ++this.sequence;
    this.working.set('idle');
    this.threadId.set(null);
    this.threadTitle.set('');
    this.turns.set([]);
    this.preview.set(null);
    this.previewKey.set(null);
    this.refusal.set(null);
    this.error.set('');
    this.notice.set(announce ? 'New thread.' : '');
  }

  async openThread(id: string): Promise<void> {
    if (this.busy()) return;
    this.refusal.set(null);
    this.error.set('');
    this.notice.set('');
    try {
      const thread = await this.admin.getCopilotThread!(id);
      ++this.sequence;
      this.threadId.set(thread.id);
      this.threadTitle.set(thread.title);
      this.turns.set(thread.messages.map(storedTurnView));
      this.preview.set(null);
      this.previewKey.set(null);
      this.notice.set(`Opened thread: ${thread.title === '' ? 'Untitled thread' : thread.title}.`);
    } catch (e) {
      this.fail(e);
    }
  }

  /** The first click asks, the second deletes. Any other action cancels the ask (`cancelDelete`). */
  /** Saves the open thread as a Markdown file, read again from the Hub so a citation to an item that has since gone is not in it. */
  async exportThread(): Promise<void> {
    const id = this.threadId();
    if (id === null || this.busy()) return;
    this.error.set('');
    try {
      const thread = await this.admin.getCopilotThread!(id);
      downloadFile(new TextEncoder().encode(threadMarkdown(thread)), threadFileName(thread.title), 'text/markdown;charset=utf-8');
      this.notice.set('Thread exported.');
    } catch (e) {
      this.fail(e);
    }
  }

  async deleteThread(id: string): Promise<void> {
    if (this.confirmingDelete() !== id) {
      this.confirmingDelete.set(id);
      this.confirmingDeleteAll.set(false);
      return;
    }
    this.confirmingDelete.set(null);
    try {
      await this.admin.deleteCopilotThread!(id);
      if (this.threadId() === id) this.newThread();
      this.notice.set('Thread deleted.');
      await this.refreshThreads();
    } catch (e) {
      this.fail(e);
    }
  }

  async deleteAllThreads(): Promise<void> {
    if (!this.confirmingDeleteAll()) {
      this.confirmingDeleteAll.set(true);
      this.confirmingDelete.set(null);
      return;
    }
    this.confirmingDeleteAll.set(false);
    try {
      const result = await this.admin.deleteAllCopilotThreads!();
      this.newThread();
      this.notice.set(`${result.deleted === 1 ? '1 thread' : `${result.deleted} threads`} deleted.`);
      await this.refreshThreads();
    } catch (e) {
      this.fail(e);
    }
  }

  cancelDelete(): void {
    this.confirmingDelete.set(null);
    this.confirmingDeleteAll.set(false);
  }
}
