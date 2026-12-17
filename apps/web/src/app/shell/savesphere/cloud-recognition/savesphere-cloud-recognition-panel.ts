import { Component, computed, inject, input, signal } from '@angular/core';
import type { SaveSphereRecognizeCloudResponse } from '@dude-devtools/contracts/hub';
import { HubAdminError } from '../../../core/hub/hub-admin.port';
import { HUB_ADMIN } from '../../../core/hub/hub-admin.token';
import { describeHubError } from '../../hub/hub-utils';
import { cloudRefusalLabel } from '../ai-processing/ai-processing-labels';

type Mode = 'vision-ocr' | 'handwriting';
type Plan = { type: 'idle' } | { type: 'working' } | { type: 'confirm'; plan: SaveSphereRecognizeCloudResponse };

/** `3 pages`, `1 page`. */
export const pagesWord = (n: number): string => `${n} ${n === 1 ? 'page' : 'pages'}`;

/**
 * "Recognize with cloud" on one item (32-SS5, Milestone 1031; PD-253, PD-254). Hub-served web only, owner session; mounted lazily by the detail page for an item with an image or a PDF. It asks the Hub for a DRY RUN
 * on load (counts only; nothing is queued or sent), and renders nothing at all when the Hub says there is no provider (cloud recognition is not set up: it is then in Settings > SaveSphere > Text recognition) or has
 * no such service. The button reads "Recognize with cloud (sends page images to <provider>)"; pressing it shows the provider's disclosure and the page count first, and only "Send N pages" queues them (the Hub
 * sends each page later, through the AI broker, and checks the vault, the item's "never send to cloud" flag, the page limit and the spend cap again at that moment). Pages the Hub refuses up front are listed with
 * their closed reason. The per-item "never send to cloud" flag lives here too and takes effect on jobs already queued.
 */
@Component({
  selector: 'app-savesphere-cloud-recognition-panel',
  template: `
    @if (visible()) {
      <section class="flex flex-col gap-2 rounded-sm border border-border bg-panel p-2" data-testid="savesphere-cloud-recognition" aria-labelledby="savesphere-cloud-recognition-h">
        <h3 id="savesphere-cloud-recognition-h" class="text-ui-sm font-semibold text-text">Cloud text recognition</h3>
        @if (notice()) { <p class="text-ui text-success" role="status" data-testid="savesphere-cloud-notice">{{ notice() }}</p> }
        @if (error()) { <p class="text-ui text-error" role="alert" data-testid="savesphere-cloud-error">{{ error() }}</p> }
        @if (summary(); as s) {
          <label class="flex items-center gap-2 text-ui text-text" for="savesphere-cloud-never">
            <input id="savesphere-cloud-never" type="checkbox" [checked]="s.neverCloud" [disabled]="busy()" data-testid="savesphere-cloud-never" (change)="setNever($any($event.target).checked)" />
            Never send this item to the cloud
          </label>
          <label class="flex items-center gap-2 text-ui text-text" for="savesphere-cloud-handwriting">
            <input id="savesphere-cloud-handwriting" type="checkbox" [checked]="mode() === 'handwriting'" [disabled]="busy()" data-testid="savesphere-cloud-handwriting" (change)="chooseMode($any($event.target).checked)" />
            The pages are handwriting
          </label>
          @if (confirming(); as c) {
            <div role="alertdialog" aria-label="Confirm sending page images to the cloud" class="flex flex-col gap-2 rounded-sm border border-warning bg-bg p-2" data-testid="savesphere-cloud-confirm">
              <p class="text-ui text-text" data-testid="savesphere-cloud-disclosure">{{ c.plan.disclosure }}</p>
              <p class="text-ui text-text" data-testid="savesphere-cloud-count">{{ pages(c.plan.queued) }} will be sent to {{ c.plan.providerLabel }}. This month {{ c.plan.pagesThisMonth }} of {{ c.plan.pageCap }} pages have been sent.</p>
              <div class="flex flex-wrap items-center gap-2">
                <button type="button" class="rounded-sm border border-warning px-3 py-1 text-ui font-semibold text-warning disabled:opacity-50" data-testid="savesphere-cloud-send" [disabled]="busy()" (click)="send()">Send {{ pages(c.plan.queued) }}</button>
                <button type="button" class="rounded-sm border border-border px-2 py-0.5 text-ui text-text" data-testid="savesphere-cloud-cancel" (click)="cancel()">Cancel</button>
              </div>
            </div>
          } @else {
            <div>
              <button type="button" class="rounded-sm border border-border px-2 py-0.5 text-ui text-text hover:bg-panel-elevated disabled:opacity-50" data-testid="savesphere-cloud-start"
                [disabled]="busy() || s.queued === 0 || s.neverCloud" (click)="start()">Recognize with cloud (sends page images to {{ s.providerLabel }})</button>
            </div>
          }
          @for (r of s.refused; track r.code) {
            <p class="text-ui-xs text-text-muted" data-testid="savesphere-cloud-refused">{{ pages(r.pages) }} not sent: {{ refusal(r.code) }}</p>
          }
          @if (s.alreadyDone > 0) { <p class="text-ui-xs text-text-muted" data-testid="savesphere-cloud-done">{{ pages(s.alreadyDone) }} already read by the cloud.</p> }
        }
      </section>
    }
  `,
})
export class SaveSphereCloudRecognitionPanel {
  private readonly admin = inject(HUB_ADMIN);

  readonly itemId = input.required<string>();

  protected readonly summary = signal<SaveSphereRecognizeCloudResponse | null>(null);
  protected readonly mode = signal<Mode>('vision-ocr');
  protected readonly state = signal<Plan>({ type: 'idle' });
  protected readonly notice = signal('');
  protected readonly error = signal('');
  protected readonly pages = pagesWord;
  protected readonly refusal = cloudRefusalLabel;

  protected readonly busy = computed(() => this.state().type === 'working');
  protected readonly confirming = computed(() => { const s = this.state(); return s.type === 'confirm' ? s : null; });
  /** Hidden when the Hub has no cloud recognition, or says there is no provider (the owner sets one up in Settings). */
  protected readonly visible = computed(() => {
    const s = this.summary();
    return s !== null && !(s.queued === 0 && s.alreadyDone === 0 && s.refused.length > 0 && s.refused.every((r) => r.code === 'no-provider'));
  });

  constructor() {
    queueMicrotask(() => void this.load());
  }

  private async load(): Promise<void> {
    if (this.admin.recognizeItemCloud === undefined) return;
    try {
      this.summary.set(await this.admin.recognizeItemCloud(this.itemId(), { mode: this.mode(), dryRun: true }));
    } catch {
      this.summary.set(null); // no service, no item or a Hub that cannot be reached: the panel stays out of the way
    }
  }

  protected async chooseMode(handwriting: boolean): Promise<void> {
    this.mode.set(handwriting ? 'handwriting' : 'vision-ocr');
    this.notice.set('');
    await this.load();
  }

  protected async setNever(value: boolean): Promise<void> {
    if (this.admin.setItemNeverCloud === undefined) return;
    this.state.set({ type: 'working' });
    this.error.set('');
    this.notice.set('');
    try {
      await this.admin.setItemNeverCloud(this.itemId(), value);
      this.notice.set(value ? 'Marked: this item is never sent to the cloud, and pages already waiting are stopped.' : 'This item may be sent to the cloud again when you ask.');
    } catch (e) {
      this.error.set(describeHubError(e).message);
    }
    this.state.set({ type: 'idle' });
    await this.load();
  }

  /** Step one: the Hub counts (a dry run) and the panel shows the disclosure and the number. Nothing is queued or sent. */
  protected async start(): Promise<void> {
    if (this.admin.recognizeItemCloud === undefined || this.busy()) return;
    this.state.set({ type: 'working' });
    this.error.set('');
    this.notice.set('');
    try {
      const plan = await this.admin.recognizeItemCloud(this.itemId(), { mode: this.mode(), dryRun: true });
      this.summary.set(plan);
      this.state.set(plan.queued > 0 ? { type: 'confirm', plan } : { type: 'idle' });
      if (plan.queued === 0) this.error.set(plan.refused[0] === undefined ? 'There is nothing to send.' : cloudRefusalLabel(plan.refused[0].code));
    } catch (e) {
      this.error.set(describeHubError(e).message);
      this.state.set({ type: 'idle' });
    }
  }

  protected cancel(): void {
    this.state.set({ type: 'idle' });
  }

  /** Step two: queue the pages (the Hub sends each one later, through the AI broker, after checking again). */
  protected async send(): Promise<void> {
    const state = this.state();
    if (state.type !== 'confirm' || this.admin.recognizeItemCloud === undefined) return;
    this.state.set({ type: 'working' });
    try {
      const result = await this.admin.recognizeItemCloud(this.itemId(), { mode: this.mode() });
      this.summary.set(result);
      this.notice.set(result.queued > 0 ? `${pagesWord(result.queued)} queued. They are sent in the background; the text appears in the item's search when each is read.` : 'Nothing was queued.');
    } catch (e) {
      const code = e instanceof HubAdminError ? e.code : '';
      this.error.set(code === 'unavailable' || code === 'conflict' ? 'Cloud recognition is not available on this Hub.' : describeHubError(e).message);
    }
    this.state.set({ type: 'idle' });
  }
}
