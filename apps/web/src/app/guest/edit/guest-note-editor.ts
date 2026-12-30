import { ChangeDetectionStrategy, Component, DOCUMENT, DestroyRef, ElementRef, Injector, ViewEncapsulation, computed, effect, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import { Router } from '@angular/router';
import { Editor } from '@tiptap/core';
import type * as Y from 'yjs';
import { createNoteDoc } from '@dude-devtools/savesphere-doc';
import { createEditorCommands, readToolbarState, type EditorCommands, type EditorToolbarState } from '@dude-devtools/savesphere-editor/commands';
import { InkAuthoringRegistry, InkToolState } from '@dude-devtools/savesphere-editor';
import { editorCompatibility } from '@dude-devtools/savesphere-editor/compatibility';
import { createSaveSphereExtensions } from '@dude-devtools/savesphere-editor/extensions';
import { revealBlock } from '@dude-devtools/savesphere-editor/reveal-block';
import { nextToolbarIndex, toolbarView, type ToolbarButtonView, type ToolbarEmphasis } from '@dude-devtools/savesphere-editor/toolbar';
import { PRIVATE_ITEM_PLACEHOLDER } from '@dude-devtools/savesphere-editor/wikilink';
import { ensureKatexStylesheet } from '../../shell/savesphere/editor/katex-styles';
import { GUEST_BYTES } from '../guest-api';
import { GUEST_CONTENT } from '../guest-content';
import { GuestNoteImages } from '../readers/guest-note-images';
import { GuestDocBinding, GuestDocStatus } from './guest-doc-binding';
import { GuestInkToolbar } from './guest-ink-toolbar';
import { bindNoteComments } from '../../shared/components/item-comments/bind-note-comments';
import type { ItemCommentsState } from '../../shared/components/item-comments/item-comments.state';

const IDLE_TOOLBAR: EditorToolbarState = {
  bold: false, italic: false, strike: false, code: false, link: false, heading: null, bulletList: false, orderedList: false, taskList: false, blockquote: false, codeBlock: false, mathBlock: false, table: false,
  canUndo: false, canRedo: false,
};
const EMPHASIS: Readonly<Record<ToolbarEmphasis, string>> = { bold: 'font-bold', italic: 'italic', strike: 'line-through', mono: 'font-mono' };

/**
 * A shared note a guest may edit (32-SS6, Milestone 1071, PD-274): the editor package over a document that the owner's `SaveSphereDocSession` keeps in step with the Hub through the guest socket. Opening
 * writes nothing (no block ID repair, no `meta` seed). The text is editable only while the link is live. Changes the Hub has not confirmed are held in this tab's memory alone and sent when the connection
 * returns; reloading, leaving, a refusal or ended access drops them. Ink blocks are drawn on with the ink tools (never recognized: a guest writes no recognition records), and a typed `[[Title]]` stays an
 * unresolved text link.
 */
@Component({
  selector: 'guest-note-editor',
  imports: [GuestDocStatus, GuestInkToolbar],
  template: `
    <section aria-label="Note editor">
      <h2 class="text-sm font-semibold">Note</h2>
      <guest-doc-status [binding]="link" testId="guest-note-state" reloadLabel="Reload note" (reload)="reload()" />
      @if (unreadable()) {
        <p class="mt-2 text-sm text-text-muted">This note cannot be edited here. It was written by a newer version of DUDE.</p>
      }
      @if (ready()) {
        <div #toolbar role="toolbar" aria-label="Formatting" class="mt-2 flex flex-wrap items-center gap-1" (keydown)="onToolbarKey($event)">
          @for (view of buttons(); track view.item.id; let index = $index) {
            @if (view.groupStart) {
              <span class="mx-0.5 h-4 w-px bg-border" aria-hidden="true"></span>
            }
            <button
              type="button"
              data-toolbar-button
              class="dude-chip"
              [class]="view.pressed ? 'dude-chip-on' : 'dude-chip-off'"
              [class.opacity-50]="!view.available || !editable()"
              [attr.aria-pressed]="view.pressed"
              [attr.aria-disabled]="!view.available || !editable() ? 'true' : null"
              [attr.aria-label]="view.item.label"
              [attr.title]="view.item.label"
              [attr.tabindex]="index === activeButton() ? 0 : -1"
              (mousedown)="$event.preventDefault()"
              (focus)="activeButton.set(index)"
              (click)="press(view)"
            >
              <span [class]="view.item.emphasis ? emphasis[view.item.emphasis] : ''">{{ view.item.text }}</span>
            </button>
          }
        </div>
        @if (hasInk()) {
          <guest-ink-toolbar class="mt-1 block" [toolState]="inkTools" [registry]="inkRegistry" [editable]="editable()" />
        }
        @if (inkNotice(); as notice) {
          <p class="mt-1 text-xs text-text" role="alert">{{ notice }}</p>
        }
      }
      <div class="dude-prose-frame mt-2 rounded-sm border border-border bg-panel" [hidden]="!ready()">
        <div #host></div>
      </div>
      @if (ready()) {
        <p class="mt-1 text-xs text-text-muted">Changes are sent as you type. Nothing is kept on this device: changes not yet saved are lost if you leave or reload this page.</p>
      }
    </section>
  `,
  styleUrl: '../../shell/savesphere/editor/savesphere-editor.css',
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(window:beforeunload)': 'link.warnUnload($event)' },
})
export class GuestNoteEditor {
  private readonly content = inject(GUEST_CONTENT);
  private readonly bytes = inject(GUEST_BYTES);
  private readonly router = inject(Router);
  private readonly document = inject(DOCUMENT);
  private readonly host = viewChild.required<ElementRef<HTMLElement>>('host');
  private readonly toolbarElement = viewChild<ElementRef<HTMLElement>>('toolbar');

  readonly itemId = input.required<string>();
  /** The item's viewable images: attachment id by SHA-256. */
  readonly images = input<ReadonlyMap<string, string>>(new Map());
  readonly resolveTitle = input<(targetItemId: string) => string | null | Promise<string | null>>(() => null);
  /** A block to scroll to and outline. */
  readonly blockId = input<string | undefined>(undefined);
  /** The item's comments, to highlight their text and offer the selection. */
  readonly comments = input<ItemCommentsState | null>(null);
  private readonly injector = inject(Injector);
  /** What the guest may do here ended or changed: the page reads the item again. */
  readonly accessChanged = output<void>();

  protected readonly emphasis = EMPHASIS;
  private readonly generation = signal(0);
  protected readonly link = new GuestDocBinding({ noun: 'note', torndown: () => this.stop(), accessChanged: () => this.accessChanged.emit() });
  private readonly editor = signal<Editor | null>(null);
  protected readonly inkTools = new InkToolState();
  protected readonly inkRegistry = new InkAuthoringRegistry();
  /** The note has ink to draw on (an ink block or an image). */
  protected readonly hasInk = signal(false);
  protected readonly inkNotice = signal<string | null>(null);
  protected readonly unreadable = signal(false);
  protected readonly toolbarState = signal<EditorToolbarState>(IDLE_TOOLBAR);
  protected readonly activeButton = signal(0);
  protected readonly buttons = computed(() => toolbarView(this.toolbarState()));
  protected readonly ready = computed(() => this.editor() !== null);
  protected readonly editable = this.link.writable;
  private doc: Y.Doc | null = null;
  private commands: EditorCommands | null = null;
  private noteImages: GuestNoteImages | null = null;

  constructor() {
    effect((onCleanup) => {
      const itemId = this.itemId();
      this.generation();
      untracked(() => this.start(itemId));
      onCleanup(() => untracked(() => this.stop()));
    });
    effect(() => {
      const session = this.link.docSession();
      if (session === null || !session.synced()) return;
      const element = this.host().nativeElement;
      untracked(() => {
        if (this.editor() === null) this.build(element);
      });
    });
    effect(() => {
      const editor = this.editor();
      const editable = this.editable();
      if (editor === null || editor.isDestroyed) return;
      editor.setEditable(editable, false);
      this.inkRegistry.refreshAll();
    });
    effect(() => {
      const blockId = this.blockId();
      const editor = this.editor();
      if (blockId && editor) untracked(() => revealBlock(editor, blockId));
    });
    effect((onCleanup) => {
      const editor = this.editor();
      const comments = this.comments();
      if (editor && comments) onCleanup(untracked(() => bindNoteComments(editor, comments, this.injector)));
    });
    inject(DestroyRef).onDestroy(() => this.stop());
  }

  /** Drops this copy, unsent changes with it, and opens the note again from the Hub. */
  protected reload(): void {
    this.link.end.set(null);
    this.generation.update((value) => value + 1);
  }

  protected press(view: ToolbarButtonView): void {
    if (view.available && this.editable() && this.commands !== null) view.item.run(this.commands);
  }

  protected onToolbarKey(event: KeyboardEvent): void {
    const buttons = this.toolbarElement()?.nativeElement.querySelectorAll<HTMLElement>('[data-toolbar-button]');
    if (!buttons) return;
    const next = nextToolbarIndex(event.key, this.activeButton(), buttons.length);
    if (next === null) return;
    event.preventDefault();
    this.activeButton.set(next);
    buttons[next]?.focus();
  }

  private start(itemId: string): void {
    const doc = createNoteDoc();
    this.doc = doc;
    this.unreadable.set(false);
    this.link.open({ itemId, doc });
  }

  private stop(): void {
    this.editor()?.destroy();
    this.editor.set(null);
    this.commands = null;
    this.link.close();
    this.doc?.destroy();
    this.doc = null;
    this.noteImages?.close();
    this.noteImages = null;
    this.toolbarState.set(IDLE_TOOLBAR);
    this.hasInk.set(false);
    this.inkNotice.set(null);
  }

  private build(element: HTMLElement): void {
    const doc = this.doc;
    if (doc === null) return;
    if (!editorCompatibility(doc).writable) {
      this.unreadable.set(true);
      return;
    }
    ensureKatexStylesheet(this.document);
    const itemId = this.itemId();
    const noteImages = new GuestNoteImages(this.bytes, (sha256) => {
      const attachmentId = this.images().get(sha256);
      return attachmentId === undefined ? undefined : this.content.viewUrl(itemId, attachmentId);
    });
    this.noteImages = noteImages;
    element.replaceChildren();
    element.onclick = (event) => this.follow(event);
    const editor = new Editor({
      element,
      editable: this.editable(),
      extensions: createSaveSphereExtensions({
        document: doc,
        // Opening writes nothing: no paragraph is added after a heading, table or ink block at the end.
        trailingNode: false,
        wikilinks: { resolveTitle: (id) => this.resolveTitle()(id), placeholder: PRIVATE_ITEM_PLACEHOLDER },
        resolveImageSrc: noteImages.resolve,
        inkAuthoring: {
          authoring: 'pointer',
          toolState: this.inkTools,
          registry: this.inkRegistry,
          onLimit: (event) => this.inkNotice.set(event.status.strokesRemaining <= 0 ? 'This ink block is full. Add a new ink block to keep writing.' : 'This note has reached its ink limit. Erase some ink to make room.'),
          onError: () => this.inkNotice.set('That ink change could not be saved.'),
        },
      }),
      editorProps: { attributes: { class: 'dude-prose', 'aria-label': 'Note body', 'aria-multiline': 'true' } },
    });
    const refresh = (): void => {
      this.toolbarState.set(readToolbarState(editor));
      let ink = false;
      editor.state.doc.descendants((node) => !(ink ||= node.type.name === 'inkBlock' || node.type.name === 'image'));
      this.hasInk.set(ink);
    };
    editor.on('transaction', refresh);
    editor.on('selectionUpdate', refresh);
    this.commands = createEditorCommands(editor);
    this.editor.set(editor);
    refresh();
  }

  /** A link to a shared item opens it here; a private or unresolved one does nothing. */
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
}
