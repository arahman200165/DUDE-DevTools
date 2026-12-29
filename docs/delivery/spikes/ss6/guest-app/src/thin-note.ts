// Floor measurement: a read-only note from the PORTABLE packages only (no owner service, token or store).
import { Component, DestroyRef, ElementRef, ViewEncapsulation, afterNextRender, inject, viewChild } from '@angular/core';
import { Editor } from '@tiptap/core';
import * as Y from 'yjs';
import { createNoteDoc } from '@dude-devtools/savesphere-doc';
import { createSaveSphereExtensions } from '@dude-devtools/savesphere-editor';
import { NOTE_STATE } from './seed.generated';

@Component({ selector: 'thin-note', template: '<div #surface></div>', styleUrl: '../../../../../../apps/web/src/app/shell/savesphere/editor/savesphere-editor.css', encapsulation: ViewEncapsulation.None })
export default class ThinNote {
  private readonly surface = viewChild.required<ElementRef<HTMLElement>>('surface');
  constructor() {
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => {
      const doc = createNoteDoc();
      Y.applyUpdate(doc, Uint8Array.from(atob(NOTE_STATE), (c) => c.charCodeAt(0)));
      const editor = new Editor({ element: this.surface().nativeElement, extensions: createSaveSphereExtensions({ document: doc, resolveImageSrc: () => undefined }), editable: false, editorProps: { attributes: { class: 'dude-prose' } } });
      destroyRef.onDestroy(() => (editor.destroy(), doc.destroy()));
    });
  }
}
