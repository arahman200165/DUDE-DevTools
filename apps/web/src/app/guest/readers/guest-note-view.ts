import { ChangeDetectionStrategy, Component, DOCUMENT, DestroyRef, ElementRef, Injector, ViewEncapsulation, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { Router } from '@angular/router';
import { Editor } from '@tiptap/core';
import * as Y from 'yjs';
import { createNoteDoc } from '@dude-devtools/savesphere-doc';
import { editorCompatibility } from '@dude-devtools/savesphere-editor/compatibility';
import { createSaveSphereExtensions } from '@dude-devtools/savesphere-editor/extensions';
import { revealBlock } from '@dude-devtools/savesphere-editor/reveal-block';
import { PRIVATE_ITEM_PLACEHOLDER } from '@dude-devtools/savesphere-editor/wikilink';
import { ensureKatexStylesheet } from '../../shell/savesphere/editor/katex-styles';
import { GUEST_BYTES } from '../guest-api';
import { GUEST_CONTENT } from '../guest-content';
import { GuestNoteImages } from './guest-note-images';
import { bindNoteComments } from '../../shared/components/item-comments/bind-note-comments';
import type { ItemCommentsState } from '../../shared/components/item-comments/item-comments.state';

/**
 * A note body, read only (32-SS6, Milestone 1064, PD-278): the editor package's own extensions over a local document built from what the Hub answered. There is no document session, so nothing this
 * editor changes is ever sent. A link shows the title the guest may see, else "Private item". An image is drawn from the item's own attachments by hash; anything else shows its alt text.
 */
@Component({
  selector: 'guest-note-view',
  template: `
    @if (unreadable()) {
      <p class="text-sm text-text-muted">This note cannot be shown here. It was written by a newer version of DUDE.</p>
    }
    <div class="dude-prose-frame rounded-sm border border-border bg-panel" [hidden]="unreadable()">
      <div #host></div>
    </div>
  `,
  styleUrl: '../../shell/savesphere/editor/savesphere-editor.css',
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GuestNoteView {
  private readonly router = inject(Router);
  private readonly bytes = inject(GUEST_BYTES);
  private readonly content = inject(GUEST_CONTENT);
  private readonly document = inject(DOCUMENT);
  private readonly host = viewChild.required<ElementRef<HTMLElement>>('host');

  readonly itemId = input.required<string>();
  /** A Yjs update that rebuilds the document. */
  readonly state = input.required<Uint8Array>();
  /** The item's viewable images: attachment id by SHA-256. */
  readonly images = input<ReadonlyMap<string, string>>(new Map());
  /** The title of a linked item as this guest may see it, or null. */
  readonly resolveTitle = input<(targetItemId: string) => string | null | Promise<string | null>>(() => null);
  /** A block to scroll to and outline. */
  readonly blockId = input<string | undefined>(undefined);
  /** The item's comments, to highlight their text and offer the selection. */
  readonly comments = input<ItemCommentsState | null>(null);

  protected readonly unreadable = signal(false);
  private readonly opened = signal<Editor | null>(null);
  private readonly injector = inject(Injector);
  private editor: Editor | null = null;
  private doc: Y.Doc | null = null;
  private noteImages: GuestNoteImages | null = null;

  constructor() {
    effect(() => {
      const state = this.state();
      const element = this.host().nativeElement;
      untracked(() => this.open(element, state));
    });
    effect(() => {
      const blockId = this.blockId();
      this.state();
      untracked(() => {
        if (blockId && this.editor) revealBlock(this.editor, blockId);
      });
    });
    effect((onCleanup) => {
      const editor = this.opened();
      const comments = this.comments();
      if (editor && comments) onCleanup(untracked(() => bindNoteComments(editor, comments, this.injector)));
    });
    inject(DestroyRef).onDestroy(() => this.close());
  }

  private open(element: HTMLElement, state: Uint8Array): void {
    this.close();
    const doc = createNoteDoc();
    Y.applyUpdate(doc, state);
    this.doc = doc;
    const readable = editorCompatibility(doc).writable;
    this.unreadable.set(!readable);
    // A newer document may hold nodes this build would drop, so it is not bound at all.
    if (!readable) return;
    element.replaceChildren();
    element.onclick = (event) => this.follow(event);
    const images = this.images();
    const itemId = this.itemId();
    const resolveTitle = this.resolveTitle();
    const noteImages = new GuestNoteImages(this.bytes, (sha256) => {
      const attachmentId = images.get(sha256);
      return attachmentId === undefined ? undefined : this.content.viewUrl(itemId, attachmentId);
    });
    this.noteImages = noteImages;
    this.editor = new Editor({
      element,
      editable: false,
      extensions: createSaveSphereExtensions({
        document: doc,
        // No paragraph of this copy's own: a comment's position must be one the Hub's document has.
        trailingNode: false,
        wikilinks: { resolveTitle, placeholder: PRIVATE_ITEM_PLACEHOLDER },
        resolveImageSrc: noteImages.resolve,
      }),
      editorProps: { attributes: { class: 'dude-prose', role: 'region', 'aria-label': 'Note body' } },
    });
    let math = false;
    this.editor.state.doc.descendants((node) => {
      math ||= node.type.name === 'mathBlock' || (node.isText === true && node.text!.includes('$'));
      return !math;
    });
    if (math) ensureKatexStylesheet(this.document);
    this.opened.set(this.editor);
  }

  /** A link to a shared item opens it here; a private or unresolved one does nothing. External links keep the browser's own behavior. */
  private follow(event: Event): void {
    const anchor = (event.target as Element | null)?.closest?.('a[data-wikilink]');
    if (!anchor) return;
    event.preventDefault();
    const target = anchor.getAttribute('data-target-item-id');
    if (!target) return;
    const block = anchor.getAttribute('data-target-block-id') || undefined;
    void Promise.resolve(this.resolveTitle()(target)).then((title) => {
      if (title !== null) void this.router.navigate(this.content.itemLink(target), { queryParams: { block } });
    });
  }

  private close(): void {
    untracked(() => this.opened.set(null));
    this.editor?.destroy();
    this.editor = null;
    this.doc?.destroy();
    this.doc = null;
    this.noteImages?.close();
    this.noteImages = null;
  }
}
