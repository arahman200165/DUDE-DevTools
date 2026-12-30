import { ChangeDetectionStrategy, Component, DOCUMENT, DestroyRef, ElementRef, ViewEncapsulation, computed, effect, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import { Router } from '@angular/router';
import { Editor } from '@tiptap/core';
import type * as Y from 'yjs';
import { HubApiError } from '@dude-devtools/api-client/errors';
import { createNoteDoc } from '@dude-devtools/savesphere-doc';
import { createEditorCommands, readToolbarState, type EditorCommands, type EditorToolbarState } from '@dude-devtools/savesphere-editor/commands';
import { editorCompatibility } from '@dude-devtools/savesphere-editor/compatibility';
import { createSaveSphereExtensions } from '@dude-devtools/savesphere-editor/extensions';
import { revealBlock } from '@dude-devtools/savesphere-editor/reveal-block';
import { nextToolbarIndex, toolbarView, type ToolbarButtonView, type ToolbarEmphasis } from '@dude-devtools/savesphere-editor/toolbar';
import { PRIVATE_ITEM_PLACEHOLDER } from '@dude-devtools/savesphere-editor/wikilink';
import { SaveSphereDocSession } from '../../core/savesphere/doc-session';
import { ensureKatexStylesheet } from '../../shell/savesphere/editor/katex-styles';
import { GUEST_BYTES, GuestApi } from '../guest-api';
import { GUEST_CONTENT } from '../guest-content';
import { GuestSession } from '../guest-session.service';
import { GuestNoteImages } from '../readers/guest-note-images';
import { GUEST_DOC_SOCKET, createGuestDocTransport, type GuestDocEnd } from './guest-doc-link';

const IDLE_TOOLBAR: EditorToolbarState = {
  bold: false, italic: false, strike: false, code: false, link: false, heading: null, bulletList: false, orderedList: false, taskList: false, blockquote: false, codeBlock: false, mathBlock: false, table: false,
  canUndo: false, canRedo: false,
};
const EMPHASIS: Readonly<Record<ToolbarEmphasis, string>> = { bold: 'font-bold', italic: 'italic', strike: 'line-through', mono: 'font-mono' };

const NOT_SAVED = 'Your last change was not saved.';
const REFUSALS: Readonly<Record<string, string>> = {
  'too-large': 'It would make the note larger than the Hub accepts.',
  reference: 'It refers to something that is not shared with you.',
  'link-title': 'A link in it carried the title of another item.',
  'read-only': 'You may only view this note.',
};

/**
 * A shared note a guest may edit (32-SS6, Milestone 1071, PD-274): the editor package over a document that the owner's `SaveSphereDocSession` keeps in step with the Hub through the guest socket. Opening
 * writes nothing (no block ID repair, no `meta` seed). The text is editable only while the link is live. Changes the Hub has not confirmed are held in this tab's memory alone and sent when the connection
 * returns; reloading, leaving, a refusal or ended access drops them. Ink is drawn but not edited here, and a typed `[[Title]]` stays an unresolved text link.
 */
@Component({
  selector: 'guest-note-editor',
  template: `
    <section aria-label="Note editor">
      <div class="flex flex-wrap items-baseline gap-2">
        <h2 class="text-sm font-semibold">Note</h2>
        <p role="status" class="text-xs text-text-muted" data-testid="guest-note-state">{{ state() }}</p>
      </div>
      @if (problem(); as current) {
        <div role="alert" class="mt-2 rounded-sm border border-border bg-panel p-3 text-sm">
          <p class="text-error">{{ current.message }}</p>
          @if (current.action; as action) {
            <button type="button" class="mt-2 dude-chip dude-chip-off" (click)="action === 'retry' ? retry() : reload()">{{ action === 'retry' ? 'Try again' : 'Reload note' }}</button>
          }
        </div>
      }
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
  host: { '(window:beforeunload)': 'warnUnload($event)' },
})
export class GuestNoteEditor {
  private readonly openSocket = inject(GUEST_DOC_SOCKET);
  private readonly api = inject(GuestApi);
  private readonly guests = inject(GuestSession);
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
  /** What the guest may do here ended or changed: the page reads the item again. */
  readonly accessChanged = output<void>();

  protected readonly emphasis = EMPHASIS;
  private readonly generation = signal(0);
  protected readonly docSession = signal<SaveSphereDocSession | null>(null);
  private readonly editor = signal<Editor | null>(null);
  protected readonly end = signal<GuestDocEnd | null>(null);
  protected readonly unreadable = signal(false);
  protected readonly toolbarState = signal<EditorToolbarState>(IDLE_TOOLBAR);
  protected readonly activeButton = signal(0);
  protected readonly buttons = computed(() => toolbarView(this.toolbarState()).filter((view) => view.item.id !== 'ink-block'));
  protected readonly ready = computed(() => this.editor() !== null);
  protected readonly editable = computed(() => this.docSession()?.writable() ?? false);
  private doc: Y.Doc | null = null;
  private commands: EditorCommands | null = null;
  private noteImages: GuestNoteImages | null = null;

  protected readonly state = computed(() => {
    const session = this.docSession();
    if (session === null) return '';
    const unsaved = session.outstanding() > 0;
    switch (session.connection()) {
      case 'connecting':
        return 'Connecting…';
      case 'syncing':
        return 'Opening…';
      case 'reconnecting':
        return unsaved
          ? 'Offline. Read only. Unsaved changes are held in this tab and sent when the connection returns.'
          : 'Reconnecting. Read only until the connection is back.';
      case 'live':
        return session.saveStatus().state === 'failed' ? 'Not saved' : unsaved ? 'Saving…' : 'Saved';
      default:
        return '';
    }
  });

  protected readonly problem = computed<{ message: string; action?: 'retry' | 'reload' } | null>(() => {
    const end = this.end();
    if (end !== null) {
      if (end.kind === 'refused') return { message: `${NOT_SAVED} ${REFUSALS[end.reason ?? ''] ?? 'The Hub did not accept it.'} Reload to carry on from what the Hub has.`, action: 'reload' };
      if (end.kind === 'read-only') return { message: 'You can view this note but not change it.', action: 'reload' };
      if (end.kind === 'unavailable') return { message: 'Editing is not available right now.', action: 'reload' };
      return null;
    }
    const session = this.docSession();
    const issue = session?.issue();
    if (session === null || !issue || session.connection() === 'reconnecting' || session.connection() === 'connecting') return null;
    if (session.blocked()) return { message: `${NOT_SAVED} It is larger than the Hub accepts. Reload to carry on.`, action: 'reload' };
    if (issue.error.reason === 'not-found' || issue.error.reason === 'unsupported-type') return { message: 'This note is not shared with you, or is no longer shared.' };
    return { message: 'The Hub cannot open this note right now.', action: 'retry' };
  });

  constructor() {
    effect((onCleanup) => {
      const itemId = this.itemId();
      this.generation();
      untracked(() => this.start(itemId));
      onCleanup(() => untracked(() => this.stop()));
    });
    effect(() => {
      const session = this.docSession();
      if (session === null || !session.synced()) return;
      const element = this.host().nativeElement;
      untracked(() => {
        if (this.editor() === null) this.build(element);
      });
    });
    effect(() => {
      const editor = this.editor();
      const editable = this.editable();
      if (editor !== null && !editor.isDestroyed) editor.setEditable(editable, false);
    });
    effect(() => {
      const blockId = this.blockId();
      const editor = this.editor();
      if (blockId && editor) untracked(() => revealBlock(editor, blockId));
    });
    inject(DestroyRef).onDestroy(() => this.stop());
  }

  protected retry(): void {
    this.docSession()?.retry();
  }

  /** Drops this copy, unsent changes with it, and opens the note again from the Hub. */
  protected reload(): void {
    this.end.set(null);
    this.generation.update((value) => value + 1);
  }

  protected warnUnload(event: Event): void {
    if ((this.docSession()?.outstanding() ?? 0) > 0) event.preventDefault();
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
    const transport = createGuestDocTransport(this.openSocket, { ended: (end) => this.ended(end), dropped: () => this.checkSession() });
    this.docSession.set(new SaveSphereDocSession({ itemId, doc, transport }));
  }

  private stop(): void {
    this.editor()?.destroy();
    this.editor.set(null);
    this.commands = null;
    this.docSession()?.destroy();
    this.docSession.set(null);
    this.doc?.destroy();
    this.doc = null;
    this.noteImages?.close();
    this.noteImages = null;
    this.toolbarState.set(IDLE_TOOLBAR);
  }

  private ended(end: GuestDocEnd): void {
    // Nothing of the note stays on screen: what was refused or no longer shared goes with it.
    this.stop();
    this.end.set(end);
    if (end.kind !== 'ended') return;
    if (end.ending === 'access-ended' || end.ending === 'access-changed') this.accessChanged.emit();
    else this.checkSession();
  }

  /** Only an ended session or switched-off sharing changes the page: being offline must not drop what is held here. */
  private checkSession(): void {
    this.api.session().catch((error: unknown) => {
      if (error instanceof HubApiError && (error.status === 401 || error.status === 403)) this.guests.failed(error);
    });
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
      }),
      editorProps: { attributes: { class: 'dude-prose', 'aria-label': 'Note body', 'aria-multiline': 'true' } },
    });
    const refresh = (): void => this.toolbarState.set(readToolbarState(editor));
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
