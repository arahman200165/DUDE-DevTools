// Floor measurement: the portable canvas renderer, no interaction, no cards, no ink tool.
import { Component, DestroyRef, ElementRef, afterNextRender, inject, viewChild } from '@angular/core';
import * as Y from 'yjs';
import { CanvasStore } from '@dude-devtools/savesphere-canvas';
import { CanvasView, DEFAULT_RENDERERS } from '@dude-devtools/savesphere-canvas/engine';
import { CANVAS_STATE } from './seed.generated';

@Component({ selector: 'thin-canvas', template: '<div #host style="position: relative; height: 80vh"></div>' })
export default class ThinCanvas {
  private readonly host = viewChild.required<ElementRef<HTMLElement>>('host');
  constructor() {
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => {
      const doc = new Y.Doc();
      Y.applyUpdate(doc, Uint8Array.from(atob(CANVAS_STATE), (c) => c.charCodeAt(0)));
      const css = getComputedStyle(document.documentElement);
      const c = (n: string) => css.getPropertyValue(n).trim() || 'CanvasText';
      const view = new CanvasView({ store: new CanvasStore(doc), colors: () => ({ fg: c('--color-text'), muted: c('--color-text-muted'), accent: c('--color-accent'), bg: c('--color-bg'), surface: c('--color-panel-elevated'), border: c('--color-border') }), domRenderers: DEFAULT_RENDERERS });
      view.mount(this.host().nativeElement);
      view.fit();
      destroyRef.onDestroy(() => (view.destroy(), doc.destroy()));
    });
  }
}
