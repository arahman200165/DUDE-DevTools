import { Component, DestroyRef, ElementRef, Injector, afterNextRender, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { CanvasView, type ThemeColors } from '@dude-devtools/savesphere-canvas/engine';
import { AppearanceService } from '../../../core/appearance/appearance.service';
import { SaveSphereCanvasSession, canvasConnectionNotice } from '../../../core/savesphere/canvas/savesphere-canvas-session';
import type { SaveSphereDocConnection } from '../../../core/savesphere/doc-session';
import { SAVESPHERE_DOC_TRANSPORT } from '../../../core/savesphere/savesphere-doc.token';

/** The design tokens the canvas draws with, read from the document root (each is a CSS custom property of the active theme). A missing token falls back to the system text colour, never a literal. */
const TOKENS = { fg: '--color-text', muted: '--color-text-muted', accent: '--color-accent', bg: '--color-bg', surface: '--color-panel-elevated', border: '--color-border' } as const;

export function readCanvasColors(root: HTMLElement = document.documentElement): ThemeColors {
  const styles = getComputedStyle(root);
  const read = (name: string): string => styles.getPropertyValue(name).trim() || 'CanvasText';
  return { fg: read(TOKENS.fg), muted: read(TOKENS.muted), accent: read(TOKENS.accent), bg: read(TOKENS.bg), surface: read(TOKENS.surface), border: read(TOKENS.border) };
}

/**
 * The read-only canvas of a SaveSphere canvas item (32-SS4, Milestone 991 part A, PD-233): a toolbar (zoom, fit) over the framework-free `CanvasView` of `@dude-devtools/savesphere-canvas/engine`. It opens the item's
 * `canvas:<id>` document over the document socket, renders what arrives and offers pan and zoom only; there is no selection or editing yet (part B). The engine loads lazily with this component, so it is its own chunk.
 * The canvas redraws in the active theme when `AppearanceService.revision()` ticks, and does not fling when the app's motion setting is Reduce.
 */
@Component({
  selector: 'app-savesphere-canvas-view',
  templateUrl: './savesphere-canvas-view.html',
})
export class SaveSphereCanvasViewComponent {
  readonly itemId = input.required<string>();

  private readonly transport = inject(SAVESPHERE_DOC_TRANSPORT);
  private readonly appearance = inject(AppearanceService);
  private readonly injector = inject(Injector);
  private readonly host = viewChild<ElementRef<HTMLElement>>('host');

  private session: SaveSphereCanvasSession | null = null;
  private view: CanvasView | null = null;
  private stopCamera: (() => void) | null = null;

  protected readonly zoomPercent = signal(100);
  protected readonly started = signal(false);
  protected readonly elementCount = signal(0);
  private readonly connectionState = signal<SaveSphereDocConnection | null>(null);
  protected readonly notice = computed(() => {
    const c = this.connectionState();
    return c === null || c === 'live' ? null : canvasConnectionNotice(c);
  });
  protected readonly empty = computed(() => this.started() && this.elementCount() === 0 && this.connectionState() === 'live');

  constructor() {
    afterNextRender(() => this.start(), { injector: this.injector });
    // A theme change re-reads the tokens: the tiles are redrawn and the DOM nodes restyled.
    effect(() => {
      this.appearance.revision();
      untracked(() => this.view?.refreshColors());
    });
    inject(DestroyRef).onDestroy(() => this.teardown());
  }

  private start(): void {
    const host = this.host()?.nativeElement;
    if (host === undefined) return;
    const session = new SaveSphereCanvasSession({ itemId: this.itemId(), transport: this.transport });
    this.session = session;
    const view = new CanvasView({
      store: session.store,
      colors: () => readCanvasColors(),
      oneFingerPan: true,
      ports: { prefersReducedMotion: () => document.documentElement.getAttribute('data-motion') === 'reduce' },
    });
    this.view = view;
    view.mount(host);
    this.stopCamera = view.onCameraChange((cam) => this.zoomPercent.set(Math.round(cam.zoom * 100)));
    this.started.set(true);
    // The Hub's state arrives after the socket opens: show the connection, and fit the first time the document has been applied.
    const unsubscribe = session.store.onChange(() => this.elementCount.set(session.store.size));
    let fitted = false;
    const watch = effect(
      () => {
        const connection = session.connection();
        const synced = session.synced();
        untracked(() => {
          this.connectionState.set(connection);
          this.elementCount.set(session.store.size);
          if (synced && !fitted) {
            fitted = true;
            view.fit();
          }
        });
      },
      { injector: this.injector },
    );
    const previous = this.stopCamera;
    this.stopCamera = () => {
      previous?.();
      unsubscribe();
      watch.destroy();
    };
  }

  protected zoomIn(): void {
    this.view?.zoomTo(this.view.camera.zoom * 1.25);
  }

  protected zoomOut(): void {
    this.view?.zoomTo(this.view.camera.zoom / 1.25);
  }

  protected actualSize(): void {
    this.view?.zoomTo(1);
  }

  protected fit(): void {
    this.view?.fit();
  }

  private teardown(): void {
    this.stopCamera?.();
    this.stopCamera = null;
    this.view?.destroy();
    this.view = null;
    this.session?.destroy();
    this.session = null;
  }
}
