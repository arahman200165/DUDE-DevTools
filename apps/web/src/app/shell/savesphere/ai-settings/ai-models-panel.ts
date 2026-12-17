import { Component, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { SaveSphereEmbeddingModelStatus, SaveSphereEmbeddingsStatus } from '@dude-devtools/contracts/hub';
import { HUB_ADMIN } from '../../../core/hub/hub-admin.token';
import { describeHubError } from '../../hub/hub-utils';
import { formatBytes, modelStateLabel } from '../ai-processing/ai-processing-labels';

/**
 * The local models (32-SS5, Milestone 1033). The embedding model (semantic search, runs on the Hub, nothing leaves it) is shown and installed HERE: its state, size and the vectors stored, and an opt-in download (two clicks;
 * the Hub asks for your password). The transcription models are installed in ONE place, the Processing page, which this links to rather than repeating.
 */
@Component({
  selector: 'app-ai-models-panel',
  imports: [RouterLink],
  template: `
    @if (available) {
      <section class="flex flex-col gap-1 rounded-sm border border-border bg-panel px-2 py-1.5 text-ui" aria-labelledby="ai-models-h" data-testid="ai-models">
        <h2 id="ai-models-h" class="text-ui-sm font-semibold uppercase tracking-wider text-text-muted">Models on this Hub</h2>
        @if (error()) { <p class="text-error" role="alert" data-testid="ai-models-error">{{ error() }}</p> }
        <div role="status" aria-live="polite" class="min-h-4 text-text" data-testid="ai-models-notice">{{ notice() }}</div>
        @if (model(); as m) {
          <div class="flex flex-col gap-1" data-testid="ai-embedding-model">
            <h3 class="font-semibold text-text">Embedding model (semantic search)</h3>
            <p class="text-ui-xs text-text-muted">{{ m.notice }}</p>
            <p class="flex flex-wrap items-center gap-2 text-text">
              <span class="font-mono">{{ m.modelId }}</span>
              <span class="rounded-sm border border-border px-1.5 text-ui-xs" data-testid="ai-embedding-state">{{ state(m.state) }}</span>
              <span class="font-mono text-ui-xs text-text-muted">{{ bytes(m.totalBytes) }}</span>
              @if (m.lastError) { <span class="text-ui-xs text-text">Install failed: {{ m.lastError }}</span> }
            </p>
            @if (status(); as e) {
              <p class="font-mono text-ui-xs text-text-muted" data-testid="ai-embedding-counts">{{ e.vectors }} vectors for {{ e.vectorItems }} items; {{ e.passages }} passages; {{ e.queuedJobs }} queued</p>
            }
            @if (m.state === 'not-installed' || m.state === 'corrupt') {
              @if (armed()) {
                <div class="flex flex-wrap items-center gap-2" role="group" aria-label="Confirm the download">
                  <button type="button" class="rounded-sm border border-border px-2 py-0.5 text-text hover:bg-panel-elevated focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-50" [disabled]="working()" data-testid="ai-embedding-install-apply" (click)="install()">Download {{ bytes(m.totalBytes) }}</button>
                  <button type="button" class="rounded-sm border border-border px-2 py-0.5 text-text hover:bg-panel-elevated focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent" (click)="armed.set(false)">Not now</button>
                </div>
              } @else {
                <div><button type="button" class="rounded-sm border border-border px-2 py-0.5 text-text hover:bg-panel-elevated focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-50" [disabled]="working()" data-testid="ai-embedding-install-start" (click)="armed.set(true)">Install…</button></div>
              }
            }
          </div>
        }
        <p class="text-text" data-testid="ai-transcription-link">Transcription models are installed on the <a routerLink="/savesphere/processing" fragment="transcription" class="text-accent underline">Processing page</a>.</p>
      </section>
    }
  `,
})
export class AiModelsPanel {
  private readonly admin = inject(HUB_ADMIN);
  protected readonly available = this.admin.getEmbeddingModel !== undefined;
  protected readonly model = signal<SaveSphereEmbeddingModelStatus | null>(null);
  protected readonly status = signal<SaveSphereEmbeddingsStatus | null>(null);
  protected readonly error = signal('');
  protected readonly notice = signal('');
  protected readonly working = signal(false);
  protected readonly armed = signal(false);
  protected readonly state = modelStateLabel;
  protected readonly bytes = formatBytes;

  constructor() {
    if (this.available) void this.load();
  }

  private async load(): Promise<void> {
    try {
      this.model.set(await this.admin.getEmbeddingModel!());
      this.status.set((await this.admin.getEmbeddingsStatus?.()) ?? null);
    } catch (e) {
      this.error.set(describeHubError(e).message);
    }
  }

  protected async install(): Promise<void> {
    this.working.set(true);
    this.error.set('');
    try {
      this.model.set(await this.admin.installEmbeddingModel!());
      this.armed.set(false);
      this.notice.set('The embedding model download started on the Hub.');
    } catch (e) {
      this.error.set(describeHubError(e).message);
    } finally {
      this.working.set(false);
    }
  }
}
