import { Component, computed, inject, signal } from '@angular/core';
import type { SaveSphereRecognitionRerunPreview, SaveSphereRecognitionStatus } from '@dude-devtools/contracts/hub';
import { HubAdminError } from '../../../../core/hub/hub-admin.port';
import { HUB_ADMIN } from '../../../../core/hub/hub-admin.token';
import { describeHubError } from '../../../hub/hub-utils';

/** The bounds the Hub enforces (`@dude-devtools/persistence` recognition settings); the Hub refuses anything outside them. */
const THRESHOLD_MIN = 0.1;
const THRESHOLD_MAX = 0.95;
const PAGE_CAP_MAX = 100_000;

type RerunState = { type: 'idle' } | { type: 'working' } | { type: 'preview'; preview: SaveSphereRecognitionRerunPreview };

/**
 * Settings > SaveSphere > Text recognition (32-SS4, Milestone 983; PD-229, PD-235). Hub-served web only, owner session. It reports which recognition engines this Hub has (each row shows the Hub's own sentence: "In use. English, tessdata_fast, ..." for Tesseract, the default engine since Milestone 985, and the Windows ink recognizer's startup-check result since Milestone 984; an engine that is
 * not registered reads "Not installed yet"), which engine is in use and why, the recognition language, the confidence threshold (pages below it are marked "low confidence"), the cloud-provider slot (always "none":
 * nothing leaves the Hub) with its monthly page cap, and "Re-run recognition". The re-run is two-step like every destructive Hub action: "Re-run recognition..." asks the Hub for a preview (which needs the
 * password; the adapter prompts and retries) that changes nothing and shows how many items and pages hold text from another engine; only "Re-run" with that preview's single-use token queues the run. A new engine
 * never re-runs anything by itself.
 */
@Component({
  selector: 'app-savesphere-recognition-panel',
  template: `
    @if (supported) {
      <section data-setting class="flex flex-col gap-2" data-testid="recognition" aria-labelledby="recognition-h">
        <h3 id="recognition-h" class="text-ui-sm font-semibold text-text">Text recognition</h3>
        <p class="text-ui text-text-muted">
          Recognition turns scanned pages, photos and handwriting into searchable text on your own Hub. Vault items are never recognized. A new recognition engine never re-runs anything by itself.
        </p>
        @if (notice()) { <p class="text-ui text-success" role="status" data-testid="recognition-notice">{{ notice() }}</p> }
        @if (error()) { <p class="text-ui text-error" role="alert" data-testid="recognition-error">{{ error() }}</p> }
        @if (status(); as s) {
          <ul class="flex flex-col gap-1" data-testid="recognition-engines" aria-label="Recognition engines">
            @for (engine of s.engines; track engine.id) {
              <li class="flex flex-wrap items-baseline gap-2 rounded-sm border border-border bg-panel px-2 py-1 text-ui" data-testid="recognition-engine">
                <span class="font-semibold text-text">{{ engine.label }}</span>
                <span class="text-text-muted" data-testid="recognition-engine-state">{{ engine.reason }}</span>
                @if (engine.version) { <span class="font-mono text-ui-sm text-text-muted">{{ engine.version }}</span> }
                @if (engine.active) { <span class="text-ui-sm text-success" data-testid="recognition-engine-active">In use</span> }
              </li>
            }
          </ul>
          <p class="text-ui text-text-muted" data-testid="recognition-active-ocr">Text from images and pages: {{ s.activeReason.ocr }}</p>
          <p class="text-ui text-text-muted" data-testid="recognition-active-ink">Handwriting: {{ s.activeReason.ink }}</p>
          @if (s.awaitingItems > 0) { <p class="text-ui text-text-muted" data-testid="recognition-awaiting">{{ s.awaitingItems }} {{ s.awaitingItems === 1 ? 'item is' : 'items are' }} waiting for text recognition.</p> }

          <form class="flex flex-col gap-2" data-testid="recognition-form" (submit)="$event.preventDefault(); saveSettings()">
            <label class="flex flex-col gap-1 text-ui text-text" for="recognition-language">Recognition language
              <select id="recognition-language" class="rounded-sm border border-border bg-bg px-2 py-1 text-text" data-testid="recognition-language" disabled>
                <option value="en" selected>English</option>
              </select>
            </label>
            <label class="flex flex-col gap-1 text-ui text-text" for="recognition-threshold">Low-confidence threshold (between {{ min }} and {{ max }})
              <input id="recognition-threshold" type="number" step="0.05" [min]="min" [max]="max" class="w-32 rounded-sm border border-border bg-bg px-2 py-1 font-mono text-text" data-testid="recognition-threshold"
                [attr.aria-invalid]="thresholdProblem() ? 'true' : null" [attr.aria-describedby]="thresholdProblem() ? 'recognition-threshold-problem' : null"
                [value]="threshold()" (input)="threshold.set($any($event.target).value)" />
            </label>
            @if (thresholdProblem(); as problem) { <p id="recognition-threshold-problem" class="text-ui-sm text-error" role="alert" data-testid="recognition-threshold-problem">{{ problem }}</p> }
            <p class="text-ui text-text-muted" data-testid="recognition-cloud">{{ s.cloud.disclosure }}</p>
            <label class="flex flex-col gap-1 text-ui text-text" for="recognition-cap">Monthly cloud page limit (0 sends nothing)
              <input id="recognition-cap" type="number" step="1" min="0" [max]="capMax" class="w-32 rounded-sm border border-border bg-bg px-2 py-1 font-mono text-text" data-testid="recognition-cap"
                [attr.aria-invalid]="capProblem() ? 'true' : null" [attr.aria-describedby]="capProblem() ? 'recognition-cap-problem' : null"
                [value]="cap()" (input)="cap.set($any($event.target).value)" />
            </label>
            @if (capProblem(); as problem) { <p id="recognition-cap-problem" class="text-ui-sm text-error" role="alert" data-testid="recognition-cap-problem">{{ problem }}</p> }
            <div>
              <button type="submit" class="rounded-sm border border-accent px-3 py-1 text-ui text-accent hover:bg-accent/10 disabled:opacity-50" data-testid="recognition-save"
                [disabled]="!dirty() || thresholdProblem() !== null || capProblem() !== null || saving()">{{ saving() ? 'Saving…' : 'Save settings' }}</button>
            </div>
          </form>

          <div class="flex flex-col gap-2" data-testid="recognition-rerun">
            <h4 class="text-ui font-semibold text-text">Re-run recognition</h4>
            <p class="text-ui text-text-muted">Recognize again, with the engine in use now, everything whose text came from another engine or version. Text already stored stays until a new result replaces it. Asks for your password first.</p>
            @if (previewState(); as state) {
              <div role="alertdialog" aria-label="Confirm re-running recognition" class="flex flex-col gap-2 rounded-sm border border-warning bg-panel p-2" data-testid="recognition-rerun-confirm">
                <p class="text-ui text-text" data-testid="recognition-rerun-summary">
                  Re-run with {{ state.preview.summary.engine }}: {{ state.preview.summary.items }} {{ state.preview.summary.items === 1 ? 'item' : 'items' }}
                  ({{ state.preview.summary.pages }} {{ state.preview.summary.pages === 1 ? 'page' : 'pages' }}) hold text from another engine, and {{ state.preview.summary.awaitingItems }}
                  {{ state.preview.summary.awaitingItems === 1 ? 'item is' : 'items are' }} still waiting. The work runs in the background.
                </p>
                <div class="flex flex-wrap items-center gap-2">
                  <button type="button" class="rounded-sm border border-warning px-3 py-1 text-ui font-semibold text-warning disabled:opacity-50" data-testid="recognition-rerun-apply" [disabled]="rerun().type === 'working'" (click)="confirmRerun()">Re-run</button>
                  <button type="button" class="rounded-sm border border-border px-2 py-0.5 text-ui text-text" data-testid="recognition-rerun-cancel" (click)="cancelRerun()">Cancel</button>
                </div>
              </div>
            } @else {
              <div>
                <button type="button" class="rounded-sm border border-border px-2 py-0.5 text-ui text-text hover:bg-panel-elevated disabled:opacity-50" data-testid="recognition-rerun-start"
                  [disabled]="rerun().type === 'working' || !hasEngine()" (click)="startRerun()">Re-run recognition…</button>
                @if (!hasEngine()) { <span class="ml-2 text-ui-sm text-text-muted" data-testid="recognition-rerun-none">No recognition engine is installed yet.</span> }
              </div>
            }
          </div>
        }
      </section>
    }
  `,
})
export class SaveSphereRecognitionPanel {
  private readonly admin = inject(HUB_ADMIN);

  protected readonly supported = this.admin.getRecognitionStatus !== undefined;
  protected readonly min = THRESHOLD_MIN;
  protected readonly max = THRESHOLD_MAX;
  protected readonly capMax = PAGE_CAP_MAX;
  protected readonly status = signal<SaveSphereRecognitionStatus | null>(null);
  protected readonly threshold = signal('');
  protected readonly cap = signal('');
  protected readonly notice = signal('');
  protected readonly error = signal('');
  protected readonly saving = signal(false);
  protected readonly rerun = signal<RerunState>({ type: 'idle' });

  protected readonly thresholdProblem = computed(() => {
    const value = Number(this.threshold());
    return this.threshold().trim() === '' || !Number.isFinite(value) || value < THRESHOLD_MIN || value > THRESHOLD_MAX ? `Enter a number from ${THRESHOLD_MIN} to ${THRESHOLD_MAX}.` : null;
  });
  protected readonly capProblem = computed(() => {
    const value = Number(this.cap());
    return this.cap().trim() === '' || !Number.isInteger(value) || value < 0 || value > PAGE_CAP_MAX ? `Enter a whole number from 0 to ${PAGE_CAP_MAX}.` : null;
  });
  protected readonly dirty = computed(() => {
    const s = this.status();
    return s !== null && (Number(this.threshold()) !== s.settings.confidenceThreshold || Number(this.cap()) !== s.settings.cloudMonthlyPageCap);
  });
  protected readonly hasEngine = computed(() => this.status()?.active.ocr != null || this.status()?.active.ink != null);
  protected readonly previewState = computed(() => {
    const state = this.rerun();
    return state.type === 'preview' ? state : null;
  });

  constructor() {
    if (this.supported) void this.load();
  }

  private async load(): Promise<void> {
    try {
      const status = await this.admin.getRecognitionStatus?.();
      if (status !== undefined) this.apply(status);
    } catch (e) {
      this.error.set(describeHubError(e).message);
    }
  }

  private apply(status: SaveSphereRecognitionStatus): void {
    this.status.set(status);
    this.threshold.set(String(status.settings.confidenceThreshold));
    this.cap.set(String(status.settings.cloudMonthlyPageCap));
  }

  protected async saveSettings(): Promise<void> {
    const s = this.status();
    if (s === null || this.saving() || !this.dirty() || this.thresholdProblem() !== null || this.capProblem() !== null || this.admin.setRecognitionSettings === undefined) return;
    const update: { confidenceThreshold?: number; cloudMonthlyPageCap?: number } = {};
    if (Number(this.threshold()) !== s.settings.confidenceThreshold) update.confidenceThreshold = Number(this.threshold());
    if (Number(this.cap()) !== s.settings.cloudMonthlyPageCap) update.cloudMonthlyPageCap = Number(this.cap());
    this.saving.set(true);
    this.error.set('');
    this.notice.set('');
    try {
      const settings = await this.admin.setRecognitionSettings(update);
      this.apply({ ...s, settings });
      this.notice.set('Saved. Pages recognized from now on use these settings; text already stored is unchanged.');
    } catch (e) {
      this.error.set(describeHubError(e).message);
    } finally {
      this.saving.set(false);
    }
  }

  protected async startRerun(): Promise<void> {
    if (this.rerun().type !== 'idle' || this.admin.previewRecognitionRerun === undefined) return;
    this.rerun.set({ type: 'working' });
    this.error.set('');
    this.notice.set('');
    try {
      this.rerun.set({ type: 'preview', preview: await this.admin.previewRecognitionRerun() });
    } catch (e) {
      const code = e instanceof HubAdminError ? e.code : '';
      this.error.set(code === 'step-up-required' ? 'Re-running needs your password. Nothing was changed.' : code === 'unavailable' || code === 'conflict' ? 'No recognition engine is installed yet, so there is nothing to re-run.' : describeHubError(e).message);
      this.rerun.set({ type: 'idle' });
    }
  }

  protected cancelRerun(): void {
    this.rerun.set({ type: 'idle' });
  }

  protected async confirmRerun(): Promise<void> {
    const state = this.rerun();
    if (state.type !== 'preview' || this.admin.confirmRecognitionRerun === undefined) return;
    this.rerun.set({ type: 'working' });
    try {
      const response = await this.admin.confirmRecognitionRerun(state.preview.confirmToken);
      this.notice.set(response.created ? 'Re-run queued. It runs in the background.' : 'A re-run for this engine is already queued.');
    } catch (e) {
      const code = e instanceof HubAdminError ? e.code : '';
      this.error.set(code === 'forbidden' || code === 'conflict' ? 'The confirmation expired or the library changed. Review and try again.' : code === 'step-up-required' ? 'Re-running needs your password. Nothing was changed.' : describeHubError(e).message);
    }
    this.rerun.set({ type: 'idle' });
  }
}
