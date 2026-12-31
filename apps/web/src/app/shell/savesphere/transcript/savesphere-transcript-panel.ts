import { Component, DestroyRef, ElementRef, Injector, afterNextRender, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { SaveSphereRecordingTranscript, SaveSphereTranscriptionStatus, SaveSphereTranscriptSegment } from '@dude-devtools/contracts/hub';
import { HubAdminError } from '../../../core/hub/hub-admin.port';
import { HUB_ADMIN } from '../../../core/hub/hub-admin.token';
import { AudioConvertError, convertToWav, SAVESPHERE_AUDIO_DECODER } from '../../../core/savesphere/savesphere-audio-wav';
import { saveSphereBlobHref } from '../../../core/savesphere/savesphere-view-model';
import { SaveSphereStore } from '../../../core/savesphere/savesphere.store';
import { SAVESPHERE } from '../../../core/savesphere/savesphere.token';
import { SaveSphereMediaRegistry } from '../../../core/savesphere/savesphere-media-registry';
import { activeSegmentIndex, formatTimestamp, panelStateOf, progressLine } from '../../../core/savesphere/savesphere-transcript';
import type { SeekRequest } from '../../../core/savesphere/savesphere-transcript';
import { describeHubError } from '../../hub/hub-utils';
import { errorMessage } from '../ai-processing/ai-processing-labels';

/** How often the panel reads the recordings again while one is queued or running. */
export const TRANSCRIPT_POLL_MS = 3_000;

/** Moves a player to a moment. A player that has not loaded anything yet (`preload="none"`) gets the time as soon as its metadata is there, and is asked to load it; nothing is played. */
export function seekMedia(element: HTMLMediaElement, seconds: number): void {
  const apply = (): void => {
    const limit = Number.isFinite(element.duration) && element.duration > 0 ? element.duration : seconds;
    element.currentTime = Math.min(seconds, limit);
  };
  if (element.readyState >= 1) { apply(); return; }
  element.addEventListener('loadedmetadata', apply, { once: true });
  element.currentTime = seconds;
  if (element.preload === 'none') element.preload = 'metadata';
}

/**
 * The segment list of one finished transcript (32-SS5, Milestone 1030; PD-256). Clicking a segment (or pressing Enter or Space on it) moves the recording's player to its start and plays it; the segment being played is
 * marked (bold, an accent bar and `aria-current`) and kept in view while the player runs; `seek` (from a search result's `?t=`) moves the player once and plays nothing. The player is found through
 * `SaveSphereMediaRegistry`; without one on the page the list still reads, and says how to get one.
 */
@Component({
  selector: 'app-savesphere-transcript-segments',
  template: `
    @if (!player()) {
      <p class="text-ui-xs text-text-muted" data-testid="savesphere-transcript-no-player">The player for this recording is not on the page, so a segment cannot move it. Show the file's preview in the Attachments section.</p>
    }
    <ol class="mt-1 flex max-h-96 flex-col overflow-y-auto rounded-sm border border-border bg-panel" aria-label="Transcript segments" data-testid="savesphere-transcript-segments">
      @for (segment of segments(); track $index; let i = $index) {
        <li>
          <button
            type="button"
            class="flex w-full items-baseline gap-2 border-l-2 px-2 py-0.5 text-left text-ui hover:bg-panel-elevated focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
            [class]="i === active() ? 'border-accent bg-panel-elevated font-semibold text-text' : 'border-transparent text-text'"
            [attr.aria-current]="i === active() ? 'true' : null"
            [attr.aria-label]="'Play from ' + time(segment) + ': ' + segment.text"
            [attr.data-index]="i"
            data-testid="savesphere-transcript-segment"
            (click)="play(segment)"
          >
            <span class="shrink-0 font-mono text-ui-xs text-accent">{{ time(segment) }}</span>
            <span>{{ segment.text }}@if (segment.flag) { <span class="ml-1 text-ui-xs text-text-muted">(may repeat)</span> }</span>
          </button>
        </li>
      }
    </ol>
  `,
})
export class SaveSphereTranscriptSegments {
  private readonly registry = inject(SaveSphereMediaRegistry);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  readonly segments = input.required<readonly SaveSphereTranscriptSegment[]>();
  readonly attachmentId = input.required<string>();
  /** A link's seek request, or null. Applied once per request, to this recording when it names it or names none and this is the first recording. */
  readonly seek = input<SeekRequest | null>(null);
  readonly isFirst = input(false);
  /** Said (politely) after a jump from a link. */
  readonly announced = input<(text: string) => void>(() => undefined);

  protected readonly player = computed(() => this.registry.player(this.attachmentId()));
  private readonly currentMs = signal(-1);
  protected readonly active = computed(() => (this.player() === undefined ? -1 : activeSegmentIndex(this.segments(), this.currentMs())));
  protected readonly time = (segment: SaveSphereTranscriptSegment): string => formatTimestamp(segment.startMs);
  private handled: SeekRequest | null = null;

  constructor() {
    effect((onCleanup) => {
      const element = this.player();
      if (element === undefined) { this.currentMs.set(-1); return; }
      const update = (): void => this.currentMs.set(Math.floor(element.currentTime * 1000));
      element.addEventListener('timeupdate', update);
      element.addEventListener('seeked', update);
      update();
      onCleanup(() => { element.removeEventListener('timeupdate', update); element.removeEventListener('seeked', update); });
    });
    effect(() => {
      const request = this.seek();
      const element = this.player();
      if (request === null || element === undefined || request === this.handled) return;
      if (request.attachmentId === null ? !this.isFirst() : request.attachmentId !== this.attachmentId()) return;
      untracked(() => {
        this.handled = request;
        seekMedia(element, request.seconds);
        const host = this.host.nativeElement;
        if (typeof host.scrollIntoView === 'function') host.scrollIntoView({ block: 'center' });
        this.announced()(`Moved the player to ${formatTimestamp(request.seconds * 1000)}.`);
      });
    });
    // Keeps the segment being played in view, only while the player is running (a paused player must not take the scroll from the reader).
    effect(() => {
      const index = this.active();
      const element = this.player();
      if (index < 0 || element === undefined || element.paused) return;
      untracked(() => afterNextRender(() => {
        const row = this.host.nativeElement.querySelector<HTMLElement>(`[data-index="${index}"]`);
        if (row !== null && typeof row.scrollIntoView === 'function') row.scrollIntoView({ block: 'nearest' });
      }, { injector: this.injector }));
    });
  }

  protected play(segment: SaveSphereTranscriptSegment): void {
    const element = this.player();
    if (element === undefined) return;
    seekMedia(element, segment.startMs / 1000);
    void element.play()?.catch(() => undefined);
  }
}

/**
 * The item page's Transcript panel (32-SS5, Milestone 1030; PD-256), Hub web only and lazy (the detail mounts it behind `@defer` when the item has an audio or video file). Per recording it shows where the
 * transcript stands (not transcribed, queued, transcribing with the chunk progress and the real-time factor, done, cancelled, or the closed reason it cannot be: the transcription program or model is not installed, the
 * task is off, the file needs its audio extracted (then "Convert here and transcribe": this browser decodes it to WAV and uploads that, Milestone 1091), it is too long or too large), a Transcribe button, a Cancel button for a queued or running job (the chunks already done are kept, so a later Transcribe resumes), and
 * the timestamped segments. While a job is queued or running the panel reads the Hub every 3 seconds. Nothing is shown for an item without recordings, and a failed read says so in one line.
 */
@Component({
  selector: 'app-savesphere-transcript-panel',
  imports: [RouterLink, SaveSphereTranscriptSegments],
  template: `
    @if (recordings().length > 0) {
      <section aria-labelledby="savesphere-transcript-heading" data-testid="savesphere-transcript-panel">
        <h2 id="savesphere-transcript-heading" class="text-ui-sm font-semibold uppercase tracking-wider text-text-muted">Transcript</h2>
        <p class="sr-only" role="status" aria-live="polite" data-testid="savesphere-transcript-live">{{ live() }}</p>
        @if (error()) { <p class="mt-1 text-ui-xs text-error" role="alert" data-testid="savesphere-transcript-error">{{ error() }}</p> }
        <div class="mt-1 flex flex-col gap-2">
          @for (recording of recordings(); track recording.attachmentId; let first = $first) {
            @let state = stateOf(recording);
            <div class="rounded-sm border border-border bg-panel px-2 py-1.5" data-testid="savesphere-transcript-recording" [attr.data-state]="recording.state">
              <div class="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <span class="break-all text-ui font-semibold text-text">{{ recording.name }}</span>
                <span class="text-ui-xs text-text-muted" data-testid="savesphere-transcript-status">{{ statusText(recording) }}</span>
              </div>
              <div class="mt-1 flex flex-wrap items-center gap-1">
                @if (state.kind === 'failed' && state.code === 'needs-audio-extraction') {
                  <button type="button" class="dude-chip dude-chip-on" [disabled]="working()" (click)="convert(recording)" data-testid="savesphere-transcribe-convert">Convert here and transcribe</button>
                } @else if (state.kind === 'ready' || state.kind === 'failed') {
                  <button type="button" class="dude-chip dude-chip-on" [disabled]="working()" (click)="transcribe(recording)" data-testid="savesphere-transcribe">{{ recording.code === 'cancelled' ? 'Resume transcription' : state.kind === 'failed' ? 'Try again' : 'Transcribe' }}</button>
                }
                @if (state.kind === 'queued' || state.kind === 'running') {
                  <button type="button" class="dude-chip dude-chip-off" [disabled]="working()" (click)="cancel()" data-testid="savesphere-transcribe-cancel">Cancel</button>
                }
                @if (state.kind === 'done') {
                  <button type="button" class="dude-chip dude-chip-off" [disabled]="working()" (click)="transcribe(recording)" data-testid="savesphere-transcribe-again">Transcribe again</button>
                }
              </div>
              @if (state.kind === 'no-engine') {
                <p class="mt-1 text-ui-xs text-text-muted" data-testid="savesphere-transcript-no-engine">
                  @if (state.reason === 'sidecar') { The transcription program is not installed beside this Hub, so nothing can be transcribed here. }
                  @else { The transcription model is not installed yet. <a routerLink="/savesphere/processing" fragment="transcription" class="text-accent hover:underline" data-testid="savesphere-transcript-install-link">Install it on the Processing page</a>. }
                </p>
              } @else if (state.kind === 'task-off') {
                <p class="mt-1 text-ui-xs text-text-muted" data-testid="savesphere-transcript-task-off">Transcription is turned off. Turn the Transcription task on in the <a routerLink="/settings" class="text-accent hover:underline">SaveSphere settings</a>.</p>
              }
              @if (recording.transcript; as transcript) {
                @if (transcript.segments.length === 0) {
                  <p class="mt-1 text-ui-xs text-text-muted" data-testid="savesphere-transcript-empty">No speech was found in this recording.</p>
                } @else {
                  <app-savesphere-transcript-segments [segments]="transcript.segments" [attachmentId]="recording.attachmentId" [seek]="seek()" [isFirst]="first" [announced]="announce" />
                  @if (transcript.flags.length > 0) {
                    <p class="mt-1 text-ui-xs text-text-muted" data-testid="savesphere-transcript-flagged">Some passages may repeat: the speech engine looped on them and they could not be repaired.</p>
                  }
                }
              }
            </div>
          }
        </div>
      </section>
    } @else if (error()) {
      <p class="text-ui-xs text-error" role="alert" data-testid="savesphere-transcript-error">{{ error() }}</p>
    }
  `,
})
export class SaveSphereTranscriptPanel {
  private readonly admin = inject(HUB_ADMIN);
  private readonly port = inject(SAVESPHERE);
  private readonly decoder = inject(SAVESPHERE_AUDIO_DECODER);
  private readonly store = inject(SaveSphereStore);

  readonly itemId = input.required<string>();
  /** The seek request of the page's `?t=` and `?a=`, or null. */
  readonly seek = input<SeekRequest | null>(null);

  protected readonly recordings = signal<readonly SaveSphereRecordingTranscript[]>([]);
  private readonly engine = signal<SaveSphereTranscriptionStatus | null>(null);
  protected readonly error = signal('');
  protected readonly live = signal('');
  protected readonly working = signal(false);
  protected readonly announce = (text: string): void => this.live.set(text);

  private requests = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    effect(() => {
      const id = this.itemId();
      untracked(() => { this.recordings.set([]); void this.load(id); });
    });
    inject(DestroyRef).onDestroy(() => { this.requests += 1; clearTimeout(this.timer); });
  }

  protected stateOf(recording: SaveSphereRecordingTranscript) {
    return panelStateOf(recording, this.engine());
  }

  protected statusText(recording: SaveSphereRecordingTranscript): string {
    switch (recording.state) {
      case 'done': return `Transcribed${recording.transcript === null ? '' : ` (${recording.transcript.model}, ${formatTimestamp(recording.transcript.durationMs)})`}.`;
      case 'queued': return 'Waiting in the queue.';
      case 'running': return progressLine(recording.progress, this.engine()?.rtf.last ?? null);
      case 'failed': return recording.code === 'cancelled' ? 'Cancelled. What was transcribed so far is kept, so Resume continues from there.' : errorMessage(recording.code ?? 'unknown');
      default: return 'Not transcribed.';
    }
  }

  private async load(id: string): Promise<void> {
    clearTimeout(this.timer);
    const request = ++this.requests;
    if (this.admin.getItemTranscripts === undefined) return;
    try {
      const [response, status] = await Promise.all([this.admin.getItemTranscripts(id), this.admin.getTranscriptionStatus?.().catch(() => null) ?? Promise.resolve(null)]);
      if (request !== this.requests) return;
      this.recordings.set(response.recordings);
      this.engine.set(status);
      this.error.set('');
      if (response.recordings.some((r) => r.state === 'queued' || r.state === 'running')) {
        this.timer = setTimeout(() => { if (typeof document === 'undefined' || !document.hidden) void this.load(id); else this.schedule(id); }, TRANSCRIPT_POLL_MS);
      }
    } catch (e) {
      if (request === this.requests) this.error.set(e instanceof HubAdminError && (e.code === 'unavailable' || e.code === 'conflict' || e.code === 'not-found') ? '' : describeHubError(e).message);
    }
  }

  private schedule(id: string): void {
    this.timer = setTimeout(() => void this.load(id), TRANSCRIPT_POLL_MS);
  }

  protected async transcribe(recording: SaveSphereRecordingTranscript): Promise<void> {
    if (this.working() || this.admin.transcribeItem === undefined) return;
    this.working.set(true);
    try {
      const outcome = await this.admin.transcribeItem(this.itemId(), recording.attachmentId);
      this.live.set(outcome.state === 'queued' ? 'Queued for transcription.' : SKIPPED_TEXT[outcome.reason]);
      await this.load(this.itemId());
    } catch (e) {
      this.error.set(describeHubError(e).message);
    } finally {
      this.working.set(false);
    }
  }

  /** A format the Hub cannot read (M4A, Opus): this browser decodes it, uploads the WAV and asks for the transcript of the same recording. */
  protected async convert(recording: SaveSphereRecordingTranscript): Promise<void> {
    if (this.working() || this.admin.transcribeItem === undefined) return;
    const itemId = this.itemId();
    this.working.set(true);
    this.error.set('');
    this.live.set('Converting the audio in this browser.');
    try {
      const wav = await convertToWav(await this.bytesOf(recording.attachmentId), this.decoder);
      const uploaded = await this.port.uploadFile(new File([wav], 'converted-audio.wav', { type: 'audio/wav' }));
      const outcome = await this.admin.transcribeItem(itemId, recording.attachmentId, uploaded.uploadId);
      this.live.set(outcome.state === 'queued' ? 'Queued for transcription.' : SKIPPED_TEXT[outcome.reason]);
      await this.load(itemId);
    } catch (e) {
      this.live.set('');
      this.error.set(e instanceof AudioConvertError ? e.message : describeHubError(e).message);
    } finally {
      this.working.set(false);
    }
  }

  private async bytesOf(attachmentId: string): Promise<Blob> {
    const attachment = this.store.attachments().data.find((a) => a.id === attachmentId);
    const href = attachment === undefined ? null : (this.port.blobUrl?.(attachment.sha256) ?? saveSphereBlobHref(attachment.sha256));
    const response = href === null ? null : await fetch(href, { credentials: 'same-origin' });
    if (!response?.ok) throw new AudioConvertError('The recording could not be read from the Hub.');
    return response.blob();
  }

  protected async cancel(): Promise<void> {
    if (this.working() || this.admin.cancelAiQueued === undefined) return;
    this.working.set(true);
    try {
      await this.admin.cancelAiQueued('ai.transcribe');
      this.live.set('Transcription cancelled.');
      await this.load(this.itemId());
    } catch (e) {
      this.error.set(describeHubError(e).message);
    } finally {
      this.working.set(false);
    }
  }
}

const SKIPPED_TEXT: Readonly<Record<'task-disabled' | 'not-eligible' | 'engine-missing' | 'no-recording', string>> = {
  'task-disabled': 'Transcription is turned off.',
  'not-eligible': 'This item cannot be transcribed.',
  'engine-missing': 'The transcription program or model is not installed yet.',
  'no-recording': 'This item has no recording.',
};
