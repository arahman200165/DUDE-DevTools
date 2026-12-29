// Floor measurement: the existing lazy pdf.js runtime loader (already owner-free) and the portable viewer.
import { Component, DestroyRef, ElementRef, afterNextRender, inject, viewChild } from '@angular/core';
import { loadPdfRuntime } from '../../../../../../apps/web/src/app/core/savesphere/pdf/savesphere-pdf-runtime';
import { PDF_BYTES } from './seed.generated';

@Component({ selector: 'thin-pdf', template: '<div #frame style="position: relative; height: 80vh"></div>' })
export default class ThinPdf {
  private readonly frame = viewChild.required<ElementRef<HTMLElement>>('frame');
  constructor() {
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => void loadPdfRuntime().then(async (runtime) => {
      const { viewer, dispose } = runtime.createViewer({ container: this.frame().nativeElement, label: 'PDF' });
      destroyRef.onDestroy(() => (viewer.destroy(), dispose()));
      await viewer.load({ bytes: Uint8Array.from(atob(PDF_BYTES), (c) => c.charCodeAt(0)) });
    }));
  }
}
