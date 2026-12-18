import { Injectable, computed, inject, signal } from '@angular/core';
import type { SaveSphereSummary, SaveSphereSummaryPreviewResponse, SaveSphereSummaryTarget } from '@dude-devtools/contracts/hub';
import { HubAdminError } from '../../../core/hub/hub-admin.port';
import { HUB_ADMIN } from '../../../core/hub/hub-admin.token';
import type { RefusalView } from '../ask/ask-view';
import { isSummaryRefusalReason, summaryDisclosureView, summaryErrorView, summaryRefusalView, summaryView, targetKey } from './summary-view';
import type { SummaryDisclosureView, SummaryView } from './summary-view';

/**
 * The state of one summary panel (32-SS5, Milestone 1037, PD-258), provided by the panel: the target's stored summary, the preview of what would be sent and the working state. Every call goes through `HUB_ADMIN` (the Hub
 * web adapter; the desktop adapter has no summary members, so `available` is false there and the panel says "Summaries need your Hub" without calling anything).
 *
 * THE SEND RULE (the same as the Ask panel's `AskStore.submit`): a summary is made only through `request()`, for both Generate and Regenerate. It always previews first (a retrieval and a prompt, never a provider call).
 * A LOCAL provider then summarizes at once. A CLOUD provider stops with the disclosure on screen (which items and how many passages go to which provider, the estimated cost and the cap): `request()` sends only when
 * the owner presses "Send to <provider>" for THAT target's preview (`previewKey` equals the target's key). Nothing here sends on its own, retries a send or sends a stale preview.
 */
@Injectable()
export class SummaryStore {
  private readonly admin = inject(HUB_ADMIN);

  /** The Hub web adapter has every member; the desktop adapter has none. */
  readonly available =
    this.admin.summarize !== undefined && this.admin.previewSummary !== undefined && this.admin.getSummary !== undefined && this.admin.deleteSummary !== undefined;

  readonly target = signal<SaveSphereSummaryTarget | null>(null);
  readonly current = signal<SaveSphereSummary | null>(null);
  readonly loaded = signal(false);
  readonly loading = signal(false);

  readonly preview = signal<SaveSphereSummaryPreviewResponse | null>(null);
  /** The target key the shown preview was made for; a send needs it to equal the current target's key. */
  readonly previewKey = signal<string | null>(null);
  readonly working = signal<'idle' | 'previewing' | 'sending' | 'deleting'>('idle');
  readonly refusal = signal<RefusalView | null>(null);
  readonly error = signal('');
  readonly notice = signal('');
  /** The delete is inline and two-step: the first press asks, "Delete summary" confirms, "Keep" cancels. */
  readonly confirmingDelete = signal(false);

  private sequence = 0;

  readonly view = computed<SummaryView | null>(() => {
    const summary = this.current();
    return summary === null ? null : summaryView(summary);
  });
  readonly busy = computed(() => this.working() !== 'idle' || this.loading());
  readonly disclosure = computed<SummaryDisclosureView | null>(() => {
    const preview = this.preview();
    return preview === null ? null : summaryDisclosureView(preview);
  });
  readonly previewCurrent = computed(() => {
    const target = this.target();
    return this.preview() !== null && target !== null && this.previewKey() === targetKey(target);
  });
  /** A cloud preview for this very target is on screen and nothing blocks it: the next press sends. */
  readonly readyToSend = computed(() => {
    const view = this.disclosure();
    return this.previewCurrent() && view !== null && view.needsExplicitSend && view.canSend;
  });
  readonly canRequest = computed(() => this.available && this.target() !== null && !this.busy());

  /** Points the store at a target (the page component is reused when the next item or collection opens): everything about the earlier target is dropped. */
  setTarget(target: SaveSphereSummaryTarget): void {
    const now = this.target();
    if (now !== null && targetKey(now) === targetKey(target)) return;
    ++this.sequence;
    this.target.set(target);
    this.current.set(null);
    this.loaded.set(false);
    this.loading.set(false);
    this.working.set('idle');
    this.preview.set(null);
    this.previewKey.set(null);
    this.refusal.set(null);
    this.error.set('');
    this.notice.set('');
    this.confirmingDelete.set(false);
  }

  /** Reads the target's stored summary (no provider is involved). */
  async load(): Promise<void> {
    const target = this.target();
    if (!this.available || target === null) return;
    const ticket = ++this.sequence;
    this.loading.set(true);
    this.error.set('');
    try {
      const response = await this.admin.getSummary!(target);
      if (ticket !== this.sequence) return;
      this.current.set(response.summary);
      this.loaded.set(true);
    } catch (e) {
      if (ticket !== this.sequence) return;
      this.fail(e);
    } finally {
      if (ticket === this.sequence) this.loading.set(false);
    }
  }

  /** Generate and Regenerate. Previews; sends at once only for a local provider, or for a cloud one when the owner already saw THIS target's preview. */
  async request(): Promise<void> {
    if (!this.canRequest()) return;
    this.refusal.set(null);
    this.error.set('');
    this.notice.set('');
    this.confirmingDelete.set(false);
    if (this.readyToSend()) {
      await this.send();
      return;
    }
    await this.runPreview();
  }

  /** Puts the cloud preview away without sending anything. */
  dismissPreview(): void {
    this.preview.set(null);
    this.previewKey.set(null);
    this.notice.set('Nothing was sent.');
  }

  private async runPreview(): Promise<void> {
    const target = this.target()!;
    const ticket = ++this.sequence;
    const key = targetKey(target);
    this.working.set('previewing');
    this.preview.set(null);
    this.previewKey.set(null);
    let preview: SaveSphereSummaryPreviewResponse;
    try {
      preview = await this.admin.previewSummary!(target);
    } catch (e) {
      if (ticket === this.sequence) this.working.set('idle');
      this.fail(e);
      return;
    }
    if (ticket !== this.sequence) return; // the target changed meanwhile; its state wins
    this.working.set('idle');
    this.preview.set(preview);
    this.previewKey.set(key);
    const view = summaryDisclosureView(preview);
    if (view.refusal !== null) {
      this.refusal.set(view.refusal);
      return;
    }
    if (view.egress === 'local' && view.canSend) await this.send();
  }

  /** The one place a summary is requested from the provider. Needs a preview of THIS target; a cloud send also needs the owner's press (`request` gets here only for that). */
  private async send(): Promise<void> {
    if (this.working() !== 'idle' || !this.previewCurrent()) return;
    const view = this.disclosure();
    const target = this.target();
    if (view === null || !view.canSend || target === null) return;
    const ticket = ++this.sequence;
    this.working.set('sending');
    try {
      const response = await this.admin.summarize!(target);
      if (ticket !== this.sequence) return;
      this.current.set(response.summary);
      this.loaded.set(true);
      this.preview.set(null);
      this.previewKey.set(null);
      this.notice.set('Summary ready.');
      this.working.set('idle');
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
    if (isSummaryRefusalReason(code)) this.refusal.set(summaryRefusalView(code));
    else this.error.set(summaryErrorView(code).text);
  }

  // ---- Delete ---------------------------------------------------------------------------------------------------------------------------------

  /** The first press asks ("Delete this summary?"); `confirmDelete` removes it; `keep` cancels. */
  askDelete(): void {
    if (this.current() !== null && !this.busy()) this.confirmingDelete.set(true);
  }

  keep(): void {
    this.confirmingDelete.set(false);
  }

  async confirmDelete(): Promise<void> {
    const summary = this.current();
    if (summary === null || !this.confirmingDelete() || this.busy()) return;
    this.confirmingDelete.set(false);
    this.working.set('deleting');
    const ticket = ++this.sequence;
    try {
      await this.admin.deleteSummary!(summary.id);
      if (ticket !== this.sequence) return;
      this.current.set(null);
      this.notice.set('Summary deleted.');
    } catch (e) {
      if (ticket !== this.sequence) return;
      this.fail(e);
    } finally {
      if (ticket === this.sequence) this.working.set('idle');
    }
  }
}
