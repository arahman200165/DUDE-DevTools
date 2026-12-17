import { Component, DestroyRef, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { SaveSphereAiJobKind, SaveSphereAiProcessingStatus, SaveSphereTranscriptionModelName, SaveSphereTranscriptionStatus } from '@dude-devtools/contracts/hub';
import { HubAdminError } from '../../../core/hub/hub-admin.port';
import { HUB_ADMIN } from '../../../core/hub/hub-admin.token';
import { describeHubError } from '../../hub/hub-utils';
import {
  UNAVAILABLE_MESSAGE, backfillSummary, modelStateLabel, refusalLabel, formatBytes, errorMessage, cloudRefusalLabel, formatWhen, isUnavailableCode, kindLabel, processorLabel, taskStateLabel,
} from './ai-processing-labels';

/** How often the page reads the status again while it is on screen. */
export const AI_PROCESSING_REFRESH_MS = 15_000;

/**
 * `/savesphere/processing` (32-SS5, Milestone 1027): the owner's view of the Hub's background AI work. Hub web only, lazy. It reads `HUB_ADMIN.getAiProcessing` on open, every 15 seconds while the tab is visible
 * and after each action, and shows per kind the task state, whether the engine is installed, the processor, the queue, the last closed error code and the backfill, plus the provenance summary. Pause and Resume are
 * one click (they change no data). "Cancel queued" is an inline two-step: the first click arms it, only "Cancel N queued" calls the Hub. Nothing here shows content: the Hub sends counts, ids and closed codes only.
 */
@Component({
  selector: 'app-savesphere-ai-processing-page',
  imports: [RouterLink],
  template: `
    <section class="flex h-full flex-col" aria-labelledby="savesphere-processing-title" data-testid="ai-processing-page">
      <header class="border-b-2 border-border px-3 py-2">
        <a routerLink="/savesphere" class="text-ui-xs text-text-muted hover:text-text focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent">&larr; All items</a>
        <h1 id="savesphere-processing-title" class="text-sm font-semibold tracking-wide text-text">Processing</h1>
      </header>
      <div class="min-h-0 flex-1 overflow-y-auto p-3">
        <div class="flex max-w-4xl flex-col gap-3">
          <p class="text-ui text-text-muted" data-testid="ai-processing-intro">
            AI work (embeddings, transcription, organization, summaries and ranking) runs in the background on your own Hub, one job at a time and only when the Hub is not busy.
            Nothing is sent to a cloud provider unless you turned on a cloud task and set a spending cap. Vault items are never processed.
          </p>
          <div role="status" aria-live="polite" class="min-h-4 text-ui" data-testid="ai-processing-notice">
            @if (notice()) { <p class="text-success">{{ notice() }}</p> }
          </div>
          @if (error()) { <p class="text-ui text-error" role="alert" data-testid="ai-processing-error">{{ error() }}</p> }

          @if (status(); as s) {
            <div class="flex flex-wrap items-center gap-3 rounded-sm border border-border bg-panel px-2 py-1.5" data-testid="ai-processing-summary">
              <button type="button" class="rounded-sm border border-border px-3 py-1 text-ui text-text hover:bg-panel-elevated focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-50"
                data-testid="ai-processing-pause" [disabled]="working()" (click)="togglePause()">{{ s.paused ? 'Resume processing' : 'Pause processing' }}</button>
              <span class="text-ui text-text" data-testid="ai-processing-state">{{ s.paused ? 'Paused' : 'Running' }}{{ s.hubBusy ? ' (the Hub is busy, so work waits)' : '' }}</span>
              <span class="font-mono text-ui text-text" data-testid="ai-processing-queued">{{ s.queued }} queued</span>
            </div>
            @if (s.alarm.active) {
              <p class="rounded-sm border border-warning bg-panel px-2 py-1.5 text-ui text-warning" role="status" data-testid="ai-processing-alarm">
                The queue is long: {{ s.queued }} jobs are waiting (the alert starts at {{ s.alarm.threshold }}). You can pause processing or cancel the queued jobs of a kind below.
              </p>
            }

            <ul class="flex flex-col gap-2" aria-label="AI work by kind" data-testid="ai-processing-kinds">
              @for (k of s.kinds; track k.kind) {
                <li class="flex flex-col gap-1 rounded-sm border border-border bg-panel px-2 py-1.5 text-ui" data-testid="ai-processing-kind" [attr.data-kind]="k.kind">
                  <div class="flex flex-wrap items-center gap-2">
                    <h2 class="font-semibold text-text">{{ label(k.kind) }}</h2>
                    <span class="rounded-sm border border-border px-1.5 text-ui-xs text-text" data-testid="ai-processing-task-state">{{ stateLabel(k.taskState) }}</span>
                    @if (k.engine === 'missing') { <span class="text-ui-xs text-text-muted" data-testid="ai-processing-engine">Engine not installed yet</span> }
                    <span class="font-mono text-ui-xs text-text-muted" data-testid="ai-processing-processor">{{ processor(k) }}</span>
                  </div>
                  <p class="font-mono text-ui-xs text-text-muted" data-testid="ai-processing-counts">{{ k.queued }} queued, {{ k.running }} running, {{ k.failed }} failed</p>
                  @if (k.lastError; as last) {
                    <p class="text-ui-xs text-text-muted" data-testid="ai-processing-last-error">Last error: {{ message(last.code) }} <span class="font-mono">({{ when(last.at) }})</span></p>
                  }
                  @if (k.refused; as refused) {
                    <p class="text-ui-xs text-text-muted" data-testid="ai-processing-refused">Cloud recognition refused: {{ refused.code }}. {{ cloudRefusal(refused.code) }} ({{ refused.count }} {{ refused.count === 1 ? 'page' : 'pages' }}, last {{ when(refused.at) }})</p>
                  }
                  @if (backfill(k); as line) { <p class="text-ui-xs text-text-muted" data-testid="ai-processing-backfill">Backfill {{ line }}</p> }
                  @if (k.queued > 0) {
                    @if (confirming() === k.kind) {
                      <div role="alertdialog" [attr.aria-label]="'Confirm cancelling queued ' + label(k.kind)" class="flex flex-wrap items-center gap-2 rounded-sm border border-warning bg-panel p-1.5" data-testid="ai-processing-cancel-confirm">
                        <span class="text-ui text-text">Remove the {{ k.queued }} queued {{ k.queued === 1 ? 'job' : 'jobs' }} of {{ label(k.kind) }}? Finished results stay.</span>
                        <button type="button" class="rounded-sm border border-warning px-2 py-0.5 text-ui font-semibold text-warning hover:bg-panel-elevated focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-50"
                          data-testid="ai-processing-cancel-apply" [disabled]="working()" (click)="cancelQueued(k.kind)">Cancel {{ k.queued }} queued</button>
                        <button type="button" class="rounded-sm border border-border px-2 py-0.5 text-ui text-text hover:bg-panel-elevated focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                          data-testid="ai-processing-cancel-dismiss" (click)="confirming.set(null)">Keep them</button>
                      </div>
                    } @else {
                      <div>
                        <button type="button" class="rounded-sm border border-border px-2 py-0.5 text-ui text-text hover:bg-panel-elevated focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-50"
                          data-testid="ai-processing-cancel-start" [disabled]="working()" (click)="confirming.set(k.kind)">Cancel queued…</button>
                      </div>
                    }
                  }
                </li>
              }
            </ul>

            @if (transcription(); as t) {
              <section id="transcription" class="flex flex-col gap-1 rounded-sm border border-border bg-panel px-2 py-1.5 text-ui" aria-labelledby="ai-transcription-heading" data-testid="ai-transcription">
                <h2 id="ai-transcription-heading" class="text-ui-sm font-semibold uppercase tracking-wider text-text-muted">Transcription</h2>
                <p class="text-ui-xs text-text-muted" data-testid="ai-transcription-notice">{{ t.notice }}</p>
                <p class="font-mono text-ui-xs text-text" data-testid="ai-transcription-engine">
                  {{ t.engine === 'ready' ? 'Ready' : t.sidecar === 'missing' ? 'The transcription program is not installed beside this Hub' : 'The selected model is not installed' }}
                  · model {{ t.selectedModel }}
                  · {{ t.rtf.last === null ? 'no timing yet' : t.rtf.last.toFixed(2) + '× real time (average ' + (t.rtf.average ?? t.rtf.last).toFixed(2) + ', ' + t.rtf.samples + ' ' + (t.rtf.samples === 1 ? 'run' : 'runs') + ')' }}
                </p>
                <ul class="flex flex-col gap-1" aria-label="Transcription models">
                  @for (m of t.models; track m.name) {
                    <li class="flex flex-wrap items-center gap-2" data-testid="ai-transcription-model" [attr.data-model]="m.name">
                      <span class="font-semibold text-text">{{ m.label }}</span>
                      <span class="font-mono text-ui-xs text-text-muted">{{ m.name }}, {{ bytes(m.bytes) }}</span>
                      <span class="rounded-sm border border-border px-1.5 text-ui-xs text-text">{{ modelState(m.state) }}</span>
                      @if (m.name === t.selectedModel) { <span class="text-ui-xs text-text-muted">selected</span> }
                      @if (m.lastError) { <span class="text-ui-xs text-error">install failed: {{ m.lastError }}</span> }
                      @if (m.refusal) { <span class="text-ui-xs text-text-muted">{{ refusal(m.refusal) }}</span> }
                      @else if (m.state === 'ready' && m.name !== t.selectedModel) {
                        <button type="button" class="dude-chip dude-chip-off" [disabled]="working()" (click)="chooseModel(m.name)" data-testid="ai-transcription-use">Use this model</button>
                      } @else if (m.state === 'not-installed' || m.state === 'corrupt') {
                        @if (installing() === m.name) {
                          <button type="button" class="dude-chip dude-chip-on" [disabled]="working()" (click)="installModel(m.name)" data-testid="ai-transcription-install-apply">Download {{ bytes(m.bytes) }}</button>
                          <button type="button" class="dude-chip dude-chip-off" (click)="installing.set(null)">Not now</button>
                        } @else {
                          <button type="button" class="dude-chip dude-chip-off" [disabled]="working()" (click)="installing.set(m.name)" data-testid="ai-transcription-install-start">Install…</button>
                        }
                      }
                    </li>
                  }
                </ul>
              </section>
            }

            <div class="flex flex-col gap-1">
              <h2 class="text-ui-sm font-semibold uppercase tracking-wider text-text-muted">Provenance</h2>
              @if (s.provenance.length === 0) {
                <p class="text-ui text-text-muted" data-testid="ai-processing-provenance-empty">Nothing has been produced yet.</p>
              } @else {
                <table class="w-full text-left text-ui" data-testid="ai-processing-provenance">
                  <caption class="sr-only">Results by kind, processor and version</caption>
                  <thead>
                    <tr class="border-b border-border text-ui-xs text-text-muted"><th scope="col" class="py-1 pr-2 font-semibold">Kind</th><th scope="col" class="py-1 pr-2 font-semibold">Processor</th><th scope="col" class="py-1 pr-2 font-semibold">Version</th><th scope="col" class="py-1 pr-2 text-right font-semibold">OK</th><th scope="col" class="py-1 text-right font-semibold">Failed</th></tr>
                  </thead>
                  <tbody>
                    @for (row of s.provenance; track row.kind + row.processor + row.version) {
                      <tr class="border-b border-border text-text" data-testid="ai-processing-provenance-row">
                        <td class="py-1 pr-2">{{ label(row.kind) }}</td><td class="py-1 pr-2 font-mono">{{ row.processor }}</td><td class="py-1 pr-2 font-mono">{{ row.version }}</td>
                        <td class="py-1 pr-2 text-right font-mono">{{ row.ok }}</td><td class="py-1 text-right font-mono">{{ row.failed }}</td>
                      </tr>
                    }
                  </tbody>
                </table>
              }
            </div>
          }
          <!-- The automatic organization threshold and fields moved to the AI settings page (Milestone 1033), which reuses the Milestone 1032 component. -->
          <p class="text-ui text-text-muted" data-testid="ai-processing-settings-link">Providers, keys, the monthly cap, which tasks run and the automatic organization threshold are on the <a routerLink="/savesphere/ai" class="text-accent underline" data-testid="ai-processing-ai-settings-open">AI settings page</a>.</p>
          @if (status() === null && !error()) {
            <p class="text-ui text-text-muted" role="status" data-testid="ai-processing-loading">Loading from your Hub…</p>
          }
        </div>
      </div>
    </section>
  `,
})
export class SaveSphereAiProcessingPage {
  private readonly admin = inject(HUB_ADMIN);

  protected readonly status = signal<SaveSphereAiProcessingStatus | null>(null);
  /** The transcription engine, models and real-time factor (Milestone 1030); null while unknown or on a Hub without it. */
  protected readonly transcription = signal<SaveSphereTranscriptionStatus | null>(null);
  /** The model whose "Install…" is armed (the first step of the two). */
  protected readonly installing = signal<SaveSphereTranscriptionModelName | null>(null);
  protected readonly modelState = modelStateLabel;
  protected readonly refusal = refusalLabel;
  protected readonly bytes = formatBytes;
  protected readonly error = signal('');
  protected readonly notice = signal('');
  protected readonly working = signal(false);
  /** The kind whose "Cancel queued" is armed (the first step of the two). */
  protected readonly confirming = signal<SaveSphereAiJobKind | null>(null);

  protected readonly label = kindLabel;
  protected readonly stateLabel = taskStateLabel;
  protected readonly message = errorMessage;
  protected readonly cloudRefusal = cloudRefusalLabel;
  protected readonly when = formatWhen;
  protected readonly backfill = (k: SaveSphereAiProcessingStatus['kinds'][number]): string => backfillSummary(k.backfill);
  protected readonly processor = (k: SaveSphereAiProcessingStatus['kinds'][number]): string => processorLabel(k.processor, k.engine);

  private requests = 0;

  constructor() {
    if (this.admin.getAiProcessing === undefined) {
      this.error.set(UNAVAILABLE_MESSAGE);
      return;
    }
    void this.load();
    const timer = setInterval(() => {
      if (typeof document === 'undefined' || !document.hidden) void this.load();
    }, AI_PROCESSING_REFRESH_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  private fail(e: unknown): void {
    const code = e instanceof HubAdminError ? e.code : '';
    this.error.set(isUnavailableCode(code) ? UNAVAILABLE_MESSAGE : describeHubError(e).message);
  }

  protected async load(): Promise<void> {
    const request = ++this.requests;
    try {
      const status = await this.admin.getAiProcessing?.();
      if (request !== this.requests || status === undefined) return;
      this.status.set(status);
      this.error.set('');
      if (this.admin.getTranscriptionStatus !== undefined) this.transcription.set(await this.admin.getTranscriptionStatus().catch(() => null));
      const armed = this.confirming();
      if (armed !== null && (status.kinds.find((k) => k.kind === armed)?.queued ?? 0) === 0) this.confirming.set(null);
    } catch (e) {
      if (request === this.requests) this.fail(e);
    }
  }

  protected async togglePause(): Promise<void> {
    const s = this.status();
    if (s === null || this.working()) return;
    const call = s.paused ? this.admin.resumeAiProcessing : this.admin.pauseAiProcessing;
    if (call === undefined) return;
    this.working.set(true);
    this.notice.set('');
    try {
      const result = await call.call(this.admin);
      this.notice.set(result.paused ? 'Processing is paused. Queued jobs wait until you resume.' : 'Processing resumed.');
      await this.load();
    } catch (e) {
      this.fail(e);
    } finally {
      this.working.set(false);
    }
  }

  protected async installModel(model: SaveSphereTranscriptionModelName): Promise<void> {
    if (this.working() || this.installing() !== model || this.admin.installTranscriptionModel === undefined) return;
    this.working.set(true);
    this.notice.set('');
    try {
      this.transcription.set(await this.admin.installTranscriptionModel(model));
      this.notice.set('The model is downloading in the background. This page shows when it is ready.');
      this.installing.set(null);
    } catch (e) {
      this.fail(e);
      this.installing.set(null);
    } finally {
      this.working.set(false);
    }
  }

  protected async chooseModel(model: SaveSphereTranscriptionModelName): Promise<void> {
    if (this.working() || this.admin.setTranscriptionModel === undefined) return;
    this.working.set(true);
    this.notice.set('');
    try {
      this.transcription.set(await this.admin.setTranscriptionModel(model));
      this.notice.set(`Transcription now uses ${model}. Recordings are transcribed again, in the background, with the new model; the old transcripts stay until each new one is ready.`);
    } catch (e) {
      this.fail(e);
    } finally {
      this.working.set(false);
    }
  }

  protected async cancelQueued(kind: SaveSphereAiJobKind): Promise<void> {
    if (this.working() || this.confirming() !== kind || this.admin.cancelAiQueued === undefined) return;
    this.working.set(true);
    this.notice.set('');
    try {
      const result = await this.admin.cancelAiQueued(kind);
      this.notice.set(`${result.cancelled} queued ${result.cancelled === 1 ? 'job' : 'jobs'} of ${kindLabel(kind)} cancelled.`);
      this.confirming.set(null);
      await this.load();
    } catch (e) {
      this.fail(e);
      this.confirming.set(null);
    } finally {
      this.working.set(false);
    }
  }
}
