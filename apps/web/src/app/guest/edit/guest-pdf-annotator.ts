import { ChangeDetectionStrategy, Component, DOCUMENT, DestroyRef, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import * as Y from 'yjs';
import { INK_LOCAL_ORIGIN, InkToolState, createPdfInkSurfaceFactory } from '@dude-devtools/savesphere-editor';
import { AnnotationLayer } from '@dude-devtools/savesphere-pdf/annotations';
import { ANNOTATION_LOCAL_ORIGIN, AnnotationToolState, AnnotationTools, type PdfViewer } from '@dude-devtools/savesphere-pdf/viewer';
import type { AnnotationAvailability } from '../../core/savesphere/pdf/savesphere-pdf-annotation-session';
import { SaveSphereAnnotationBar, inkToolFor } from '../../shell/savesphere/savesphere-pdf-reader/savesphere-pdf-annotation-bar';
import { GuestDocBinding, GuestDocStatus } from './guest-doc-binding';
import { GuestWriteApi } from './guest-write-api';

const newId = (): string => globalThis.crypto.randomUUID();

/**
 * Annotating a shared PDF (32-SS6, Milestone 1071, PD-274): the PDF package's annotation tools and ink over the layer's document on the guest socket. Opening an existing layer writes nothing; a PDF
 * without one gets it only when the guest asks. The tool bar is the owner reader's (it holds no store).
 */
@Component({
  selector: 'guest-pdf-annotator',
  imports: [GuestDocStatus, SaveSphereAnnotationBar],
  template: `
    @if (layerId() === null) {
      <div class="flex flex-wrap items-center gap-2 text-xs">
        <button type="button" class="dude-chip dude-chip-off" [disabled]="busy()" (click)="createLayer()">Annotate this PDF</button>
        <span class="text-text-muted">There are no notes on this PDF yet.</span>
      </div>
      @if (failure(); as message) {
        <p role="alert" class="mt-1 text-sm text-error">{{ message }}</p>
      }
    } @else {
      <guest-doc-status [binding]="link" reloadLabel="Reload notes" (reload)="reload()" />
      @if (tools(); as current) {
        <app-savesphere-annotation-bar [tools]="current" [inkTools]="inkTools" [availability]="availability" [notice]="notice()" />
        <p class="px-2 text-xs text-text-muted">Changes are sent as you make them. Nothing is kept on this device: changes not yet saved are lost if you leave or reload this page.</p>
      }
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(window:beforeunload)': 'link.warnUnload($event)' },
})
export class GuestPdfAnnotator {
  private readonly api = inject(GuestWriteApi);
  private readonly document = inject(DOCUMENT);

  readonly viewer = input.required<PdfViewer>();
  readonly itemId = input.required<string>();
  readonly attachmentId = input.required<string>();
  /** The layer's document, or null while the PDF has none. */
  readonly docId = input.required<string | null>();
  /** The tools on screen (the reader's Notes panel jumps with them), or null. */
  readonly toolsChange = output<AnnotationTools | null>();
  readonly accessChanged = output<void>();

  private readonly created = signal<string | null>(null);
  protected readonly layerId = computed(() => this.created() ?? this.docId());
  protected readonly link = new GuestDocBinding({ noun: 'annotation layer', torndown: () => this.ended(), accessChanged: () => this.accessChanged.emit() });
  protected readonly tools = signal<AnnotationTools | null>(null);
  protected readonly notice = signal<string | null>(null);
  protected readonly failure = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly availability: AnnotationAvailability = { kind: 'ready' };
  protected readonly inkTools = new InkToolState();
  private readonly generation = signal(0);
  private teardowns: (() => void)[] = [];

  constructor() {
    effect((onCleanup) => {
      const docId = this.layerId();
      this.viewer();
      this.generation();
      if (docId === null) return;
      untracked(() => this.start(docId));
      onCleanup(() => untracked(() => this.stop()));
    });
    // The layer is writable only while the Hub link is live.
    effect(() => {
      const writable = this.link.writable();
      this.tools()?.state.dispatch({ type: 'writable', writable });
    });
    inject(DestroyRef).onDestroy(() => this.stop());
  }

  protected reload(): void {
    this.link.end.set(null);
    this.generation.update((value) => value + 1);
  }

  protected async createLayer(): Promise<void> {
    this.busy.set(true);
    this.failure.set(null);
    try {
      this.created.set((await this.api.annotationLayer(this.itemId(), this.attachmentId())).docId);
    } catch (error) {
      this.failure.set(this.api.failed(error));
    } finally {
      this.busy.set(false);
    }
  }

  private start(docId: string): void {
    const doc = new Y.Doc();
    this.link.open({ itemId: this.itemId(), docId, doc });
    const toolState = this.inkTools;
    const detachPen = toolState.penTracker.attach(this.document);
    const state = new AnnotationToolState({ penSeen: toolState.get().penDetected, fingerOrMouse: toolState.get().drawWithFingerOrMouse, writable: this.link.writable() });
    const tools = new AnnotationTools({
      viewer: this.viewer(),
      layer: new AnnotationLayer(doc, { origin: ANNOTATION_LOCAL_ORIGIN, newId }),
      inkLayer: new AnnotationLayer(doc, { origin: INK_LOCAL_ORIGIN, newId }),
      inkFactory: createPdfInkSurfaceFactory({ toolState, onError: () => this.notice.set('That ink change could not be saved.'), onLimit: () => this.notice.set('This page reached its ink limit.') }),
      inkOrigins: [INK_LOCAL_ORIGIN],
      state,
      onNotice: (message) => this.notice.set(message),
    });
    // The ink tool state owns pen detection and the finger toggle; the tool state follows it and chooses its ink tool.
    const offInk = toolState.subscribe((next, previous) => {
      if (next.penDetected && !previous.penDetected) state.dispatch({ type: 'pen-seen' });
      if (next.drawWithFingerOrMouse !== previous.drawWithFingerOrMouse) state.dispatch({ type: 'finger-or-mouse', on: next.drawWithFingerOrMouse });
      tools.refreshInk();
    });
    const offTool = state.subscribe((next, previous) => {
      if (next.tool === previous.tool) return;
      const ink = inkToolFor(next.tool);
      if (ink !== null) toolState.setTool(ink);
      this.notice.set(null);
    });
    this.tools.set(tools);
    this.toolsChange.emit(tools);
    this.teardowns = [offInk, offTool, detachPen, () => tools.destroy(), () => this.link.close(), () => doc.destroy()];
  }

  private ended(): void {
    this.stop();
    this.toolsChange.emit(null);
  }

  /** Also runs as the component is destroyed, when nothing may be emitted any more (the reader forgets the tools itself). */
  private stop(): void {
    for (const teardown of this.teardowns.splice(0)) teardown();
    this.tools.set(null);
  }
}
