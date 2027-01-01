import { ChangeDetectionStrategy, Component, ElementRef, Injector, ViewEncapsulation, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { Editor } from '@tiptap/core';
import type * as Y from 'yjs';
import { BLOCK_ID_ATTR, IMAGE_NODE_NAME, INK_BLOCK_NODE_NAME, WIKILINK_NODE_NAME, createNoteDoc, repairDuplicateBlockIds, type InkPaper } from '@dude-devtools/savesphere-doc';
import {
  IMAGE_FILE_ACCEPT, InkAuthoringRegistry, UNRESOLVED_REASON_LABELS, createEditorCommands, createSaveSphereExtensions, describeLinkedImageScan, editorCompatibility, nextToolbarIndex, normalizeLinkHref,
  readToolbarState, revealBlock, recordSchemaVersion, rewriteLinkedImages, scanLinkedImages, toolbarView, wikilinkPickerControls,
} from '@dude-devtools/savesphere-editor';
import type { ConvertToTextEngine, EditorCommands, EditorToolbarState, InkLimitEvent, InkRecognitionScheduler, InkToolState, LinkedImageScan, PickerAnchor, PickerView, ToolbarButtonView } from '@dude-devtools/savesphere-editor';
import { SaveSphereDocSession } from '../../../core/savesphere/doc-session';
import { blockIdFromUrl } from '../../../core/savesphere/savesphere-search';
import { SaveSphereInkSettings } from '../../../core/savesphere/savesphere-ink-settings.service';
import type { ImageUrlCache } from '../../../core/savesphere/savesphere-image-cache';
import { SaveSphereImages } from '../../../core/savesphere/savesphere-images.service';
import { HubWebPresence } from '../../../core/hub-web/hub-web-presence';
import { ItemPresenceIndicator } from '../../../shared/components/item-presence/item-presence';
import { SAVESPHERE_DOC_TRANSPORT } from '../../../core/savesphere/savesphere-doc.token';
import { SAVESPHERE_INK_RECOGNIZER } from '../../../core/savesphere/savesphere-ink-recognizer.token';
import { SaveSphereCaptureStore } from '../../../core/savesphere/savesphere-capture.store';
import { SaveSphereStore } from '../../../core/savesphere/savesphere.store';
import { PlatformService } from '../../../core/platform/platform.service';
import { StatusGlyph } from '../../../shared/components/status-glyph/status-glyph';
import { SaveSphereStateChip } from '../savesphere-state-chip/savesphere-state-chip';
import { SaveSphereConvertTask } from '../tasks/convert/savesphere-convert-task';
import { SaveSphereInkToolbar } from './ink-toolbar/ink-toolbar';
import { createInkToolState } from './ink-tool-state.factory';
import { bindNoteComments } from '../../../shared/components/item-comments/bind-note-comments';
import type { ItemCommentsState } from '../../../shared/components/item-comments/item-comments.state';
import { ensureKatexStylesheet } from './katex-styles';

const IDLE_TOOLBAR: EditorToolbarState = {
  bold: false, italic: false, strike: false, code: false, link: false, heading: null, bulletList: false, orderedList: false, taskList: false,
  blockquote: false, codeBlock: false, mathBlock: false, table: false, canUndo: false, canRedo: false,
};

const PICKER_LIST_ID = 'savesphere-wikilink-list';
const ITEM_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The `[[` popup's state and where the caret was when it was last reported (viewport coordinates, null when there is no layout). */
interface PickerState {
  readonly view: PickerView;
  readonly anchor: PickerAnchor | null;
}

const POPUP_WIDTH = 288;

/** The ink tool state and registry of one editor instance (Milestone 970), and what the editor does when a stroke hits a limit. */
interface InkTools {
  readonly toolState: InkToolState;
  readonly registry: InkAuthoringRegistry;
}

/** A shown ink notice: a limit that stopped a stroke or paste, with "Continue in a new ink block" only where a new block helps (the block's own stroke limit). */
interface InkNotice {
  readonly message: string;
  readonly continueInNewBlock: (() => boolean) | null;
}

/** A line under the toolbar about an image being added (a paste, a drop or the picker) or the linked-image upgrade. */
interface ImageNotice {
  readonly kind: 'info' | 'error';
  readonly message: string;
}

/** The "Show linked images inline" preview: what the scan found, shown before anything changes. */
interface LinkedPreview {
  readonly scan: LinkedImageScan;
  readonly summary: string;
  readonly resolvedNames: readonly string[];
  readonly staying: ReadonlyArray<{ readonly name: string; readonly why: string }>;
}

const EMPHASIS: Readonly<Record<string, string>> = { bold: 'font-bold', italic: 'italic', strike: 'line-through', mono: 'font-mono' };

/**
 * The note body: a Tiptap editor bound to a Yjs document that syncs live over the Hub document socket (Milestone 871, PD-157, PD-163, PD-164). Loaded lazily
 * (`@defer` in the detail shell), so Tiptap, ProseMirror, Yjs and KaTeX are never in the main bundle; KaTeX itself is a further lazy chunk fetched when a
 * note holds math, and its stylesheet is a lazy asset linked on demand when the editor opens (`katex-styles.ts`; never a root `*.css`, and too big for a component style). Document and socket live in `SaveSphereDocSession`
 * (`core/savesphere/doc-session.ts`), which owns the save state of the body.
 *
 * The editor is built once the Hub's state has been applied (an empty document is never shown for a note that has content), repairs duplicate block IDs
 * in a local-origin transaction on open (PD-162; skipped when read-only, so a trashed note is never touched), and is editable only while the socket is live
 * and nothing the Hub refused is waiting to be discarded (Hub web writes are online-only, PD-053). The save-state chip is labelled "Body" so it is never
 * confused with the details chip above it.
 */
@Component({
  selector: 'app-savesphere-editor',
  imports: [StatusGlyph, SaveSphereStateChip, RouterLink, SaveSphereInkToolbar, SaveSphereConvertTask, ItemPresenceIndicator],
  templateUrl: './savesphere-editor.html',
  styleUrl: './savesphere-editor.css',
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SaveSphereEditor {
  private readonly transport = inject(SAVESPHERE_DOC_TRANSPORT);
  private readonly router = inject(Router);
  private readonly store = inject(SaveSphereStore);
  private readonly presence = inject(HubWebPresence);
  /** Guests who have this note open (PD-275). */
  protected readonly othersHere = computed(() => this.presence.peopleOn(this.itemId()));
  private readonly inkSettings = inject(SaveSphereInkSettings);
  private readonly images = inject(SaveSphereImages);
  /** The host's handwriting engine, or null (Hub web in a browser: the Hub fills the record). */
  private readonly inkRecognizer = inject(SAVESPHERE_INK_RECOGNIZER);
  private inkRecognition: InkRecognitionScheduler | null = null;
  /** This device's handwriting engine as "Convert to text" needs to know it (`none` without an engine: the Hub recognizes). */
  protected readonly recognizerEngine = signal<ConvertToTextEngine>(this.inkRecognizer === null ? 'none' : 'unavailable');

  /** The note to edit. */
  readonly itemId = input.required<string>();
  /** A trashed note: the body is shown but never edited, never repaired and never uploaded. */
  readonly readOnly = input(false);
  /** The note's comments (PD-276), to highlight their text and offer the selection; null where the host has none. */
  readonly comments = input<ItemCommentsState | null>(null);
  private readonly injector = inject(Injector);

  private readonly surface = viewChild<ElementRef<HTMLElement>>('surface');
  private readonly toolbarEl = viewChild<ElementRef<HTMLElement>>('toolbar');
  private readonly linkInput = viewChild<ElementRef<HTMLInputElement>>('linkInput');
  private readonly imageInput = viewChild<ElementRef<HTMLInputElement>>('imageInput');

  /** Bumped by "Discard unsaved changes and reload": a fresh document and session for the same note. */
  private readonly generation = signal(0);
  protected readonly session = signal<SaveSphereDocSession | null>(null);
  private readonly editor = signal<Editor | null>(null);
  /** Convert to task (Milestone 1015, PD-247) is offered on Hub web and (Milestone 1102) a desktop; its UI is a deferred, lazy chunk. */
  protected readonly canConvertTasks = inject(SaveSphereCaptureStore).available || inject(PlatformService).hostKind === 'desktop';
  protected readonly taskEditor = computed(() => this.editor());
  private doc: Y.Doc | null = null;
  private commands: EditorCommands | null = null;
  private disposeInk: (() => void) | null = null;
  private urlCache: ImageUrlCache | null = null;
  private pickAt = 0;

  protected readonly toolbarState = signal<EditorToolbarState>(IDLE_TOOLBAR);
  protected readonly buttons = computed<readonly ToolbarButtonView[]>(() => toolbarView(this.toolbarState()));
  protected readonly activeButton = signal(0);
  protected readonly linkOpen = signal(false);
  protected readonly linkDraft = signal('');
  protected readonly linkError = signal<string | null>(null);

  protected readonly synced = computed(() => this.session()?.synced() ?? false);
  protected readonly issue = computed(() => this.session()?.issue() ?? null);
  protected readonly connection = computed(() => this.session()?.connection() ?? 'connecting');
  /** The note was written by a newer editor schema (PD-223): shown read-only and untouched, with an "Update DUDE" notice. */
  protected readonly updateRequired = signal(false);
  protected readonly editable = computed(() => !this.readOnly() && !this.updateRequired() && (this.session()?.writable() ?? false));
  protected readonly canRetry = computed(() => {
    const session = this.session();
    if (session === null || session.blocked()) return false;
    const connection = session.connection();
    return connection === 'reconnecting' || connection === 'connecting' || connection === 'refused' || session.saveStatus().state === 'failed';
  });
  protected readonly needsSignIn = computed(() => this.issue()?.error.kind === 'unauthorized');
  protected readonly emphasis = EMPHASIS;

  /** Ink authoring (Milestone 970, PD-221): one tool state and registry per editor; the ink toolbar shows while the caret or the last pointer is in an ink block. */
  protected readonly commandsView = signal<EditorCommands | null>(null);
  protected readonly ink = signal<InkTools | null>(null);
  protected readonly inkFocus = signal(false);
  protected readonly inkSelected = signal(false);
  protected readonly inkBlockId = signal<string | null>(null);
  protected readonly inkPaper = signal<InkPaper>('none');
  protected readonly inkNotice = signal<InkNotice | null>(null);
  /** The caret or last pointer is on an image's ink overlay, not an ink block: the paper selector does not apply. */
  protected readonly inkOnImage = signal(false);

  /** Images (Milestone 972, PD-223): add by paste, drop or the picker; show linked images inline after a preview. */
  protected readonly imageAccept = IMAGE_FILE_ACCEPT;
  protected readonly imageNotice = signal<ImageNotice | null>(null);
  protected readonly imageBusy = signal(0);
  protected readonly linkedPreview = signal<LinkedPreview | null>(null);
  protected readonly linkedBusy = signal(false);
  protected readonly canAddImages = computed(() => this.images.canAdd && this.editable());
  protected readonly inkToolbarVisible = computed(() => this.ink() !== null && !this.updateRequired() && !this.readOnly() && (this.inkFocus() || this.inkSelected()));
  protected readonly surfaceHost = computed(() => this.surface()?.nativeElement ?? null);

  /** The `[[` wikilink popup (Milestone 872): the editor owns the keys, this component draws the list with theme tokens and listbox roles. */
  protected readonly picker = signal<PickerState | null>(null);
  protected readonly pickerLeft = computed(() => {
    const anchor = this.picker()?.anchor;
    return anchor === null || anchor === undefined ? null : Math.max(8, Math.min(anchor.left, window.innerWidth - POPUP_WIDTH - 8));
  });
  protected readonly pickerTop = computed(() => {
    const anchor = this.picker()?.anchor;
    return anchor === null || anchor === undefined ? null : anchor.bottom + 4;
  });
  protected readonly pickerActiveId = computed(() => {
    const state = this.picker();
    return state !== null && state.view.selected >= 0 ? this.pickerOptionId(state.view.selected) : null;
  });
  protected readonly pickerStatus = computed(() => {
    const view = this.picker()?.view;
    if (view === undefined) return '';
    if (view.message !== null) return view.message;
    if (view.status === 'error') return 'Could not search your notes. You can still create the note.';
    if (view.status === 'loading' && view.entries.length === 0) return 'Searching…';
    if (view.status === 'ready' && !view.entries.some((entry) => entry.kind === 'item')) return view.query.trim() === '' ? 'Type a title to find a note.' : 'No note has that title.';
    return '';
  });

  constructor() {
    effect((onCleanup) => {
      const itemId = this.itemId();
      this.generation();
      untracked(() => this.start(itemId));
      onCleanup(() => untracked(() => this.stop()));
    });
    effect(() => {
      const session = this.session();
      const surface = this.surface();
      if (session === null || surface === undefined || !session.synced()) return;
      untracked(() => {
        if (this.editor() === null) this.build(session, surface.nativeElement);
      });
    });
    effect(() => {
      const editor = this.editor();
      const editable = this.editable();
      if (editor === null || editor.isDestroyed) return;
      editor.setEditable(editable, false);
      // Ink blocks read editability for `touch-action` and the drawing hooks, and their node views are not rebuilt when it changes.
      untracked(() => {
        this.ink()?.registry.refreshAll();
        // A note that just became editable (the socket went live) gets its stale ink recognized.
        if (editable) this.inkRecognition?.rescan();
      });
    });
    effect((onCleanup) => {
      const editor = this.editor();
      const comments = this.comments();
      // A note of a newer schema is not bound to its document, so nothing in it can be pointed at.
      if (editor && comments && !this.updateRequired()) onCleanup(untracked(() => bindNoteComments(editor, comments, this.injector)));
    });
    // The editing surface is the combobox: it names the popup and the highlighted option while the popup is open.
    effect(() => {
      const editor = this.editor();
      const activeId = this.pickerActiveId();
      const open = this.picker() !== null;
      if (editor === null || editor.isDestroyed) return;
      const dom = editor.view.dom;
      dom.setAttribute('aria-haspopup', 'listbox');
      dom.setAttribute('aria-expanded', String(open));
      if (open) dom.setAttribute('aria-controls', PICKER_LIST_ID);
      else dom.removeAttribute('aria-controls');
      if (activeId !== null) dom.setAttribute('aria-activedescendant', activeId);
      else dom.removeAttribute('aria-activedescendant');
    });
    // The popup is placed in viewport coordinates, so it follows the caret when anything scrolls.
    effect((onCleanup) => {
      if (this.picker() === null) return;
      const follow = (): void => this.reanchor();
      document.addEventListener('scroll', follow, true);
      window.addEventListener('resize', follow);
      onCleanup(() => {
        document.removeEventListener('scroll', follow, true);
        window.removeEventListener('resize', follow);
      });
    });
  }

  /**
   * Appends a bullet list of links to these items at the end of the body, skipping the ones the body already links. Returns how many were added, or null when the note is not editable now.
   */
  appendItemLinks(itemIds: readonly string[]): number | null {
    const editor = this.editor();
    if (editor === null || editor.isDestroyed || !this.editable()) return null;
    const linked = new Set<unknown>();
    editor.state.doc.descendants((node) => {
      if (node.type.name === WIKILINK_NODE_NAME) linked.add(node.attrs['targetItemId']);
    });
    const missing = itemIds.filter((id) => !linked.has(id));
    if (missing.length === 0) return 0;
    const content = missing.map((targetItemId) => ({ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: WIKILINK_NODE_NAME, attrs: { targetItemId } }] }] }));
    return editor.commands.insertContentAt(editor.state.doc.content.size, { type: 'bulletList', content }) ? missing.length : null;
  }

  // ---- Lifecycle ---------------------------------------------------------------------------------------------------------------------------------------

  private start(itemId: string): void {
    const doc = createNoteDoc();
    this.doc = doc;
    this.session.set(new SaveSphereDocSession({ itemId, doc, transport: this.transport }));
  }

  private stop(): void {
    this.editor()?.destroy();
    this.editor.set(null);
    this.inkRecognition = null;
    this.commands = null;
    this.commandsView.set(null);
    this.session()?.destroy();
    this.session.set(null);
    this.doc?.destroy();
    this.doc = null;
    this.toolbarState.set(IDLE_TOOLBAR);
    this.stopInk();
    this.urlCache?.destroy();
    this.urlCache = null;
    this.imageNotice.set(null);
    this.imageBusy.set(0);
    this.linkedPreview.set(null);
    this.updateRequired.set(false);
    this.linkOpen.set(false);
    this.picker.set(null);
  }

  private build(session: SaveSphereDocSession, element: HTMLElement): void {
    const doc = this.doc;
    if (doc === null) return;
    ensureKatexStylesheet(document);
    // PD-162: duplicate block IDs left by concurrent splits are repaired when the note is opened, in a local-origin transaction with derived IDs.
    // A read-only (trashed) note is not touched: the Hub repairs its own copy when it opens the document.
    const compatibility = editorCompatibility(doc);
    this.updateRequired.set(!compatibility.writable);
    if (!this.readOnly() && compatibility.writable) repairDuplicateBlockIds(doc);
    const ink = compatibility.writable ? this.startInk(element) : null;
    if (ink !== null) void this.refreshRecognizerEngine();
    // One cache per open editor: object URLs for the bytes of this note's attachments, revoked when the editor closes.
    const cache = this.images.createUrlCache(this.itemId());
    this.urlCache = cache;
    const editor = new Editor({
      element,
      extensions: createSaveSphereExtensions({
        resolveImageSrc: (sha256) => cache.resolve(sha256),
        imageFiles: { onFiles: (files, at) => this.onImageFiles(files, at) },
        // A link by ID stores no title (PD-273): the owner's title is asked for when the link is drawn.
        wikilinks: { resolveTitle: (id) => this.store.itemTitle(id) },
        // A note of a newer schema may hold nodes this editor cannot build, and a bound editor would delete them: it gets an unbound, empty editor and the document is left as it was.
        ...(compatibility.writable ? { document: doc } : {}),
        // Ink blocks are writable from Pointer Events on the web and in Electron (the same code); a read-only, locked or incompatible note never starts a stroke because the blocks ask the editor whether it is editable.
        ...(ink !== null ? { inkAuthoring: { authoring: 'pointer' as const, toolState: ink.toolState, registry: ink.registry, onLimit: (event: InkLimitEvent & { continueInNewBlock: () => boolean }) => this.onInkLimit(event), onError: () => this.inkNotice.set({ message: 'That ink change could not be applied. Your note is unchanged.', continueInNewBlock: null }) } } : {}),
        // Handwriting is recognized on this device only when the host registered an engine (Milestone 973); the scheduler never runs on a read-only or incompatible note.
        ...(compatibility.writable && this.inkRecognizer !== null ? { inkRecognition: { recognizer: this.inkRecognizer, onScheduler: (scheduler: InkRecognitionScheduler) => (this.inkRecognition = scheduler) } } : {}),
        wikilinkPicker: {
          searchItems: (query) => this.store.findItems(query, this.itemId()),
          createNote: async (title) => {
            const created = await this.store.createNote(title);
            return created === null ? null : { id: created.id, title: created.title === '' ? title : created.title };
          },
          onView: (view, anchor) => this.picker.set(view === null ? null : { view, anchor }),
        },
      }),
      editable: !this.readOnly() && compatibility.writable && session.writable(),
      editorProps: { attributes: { class: 'dude-prose', 'aria-label': 'Note body', 'aria-multiline': 'true' } },
    });
    const refresh = (): void => {
      this.toolbarState.set(readToolbarState(editor));
      this.readInk(editor);
    };
    editor.on('transaction', refresh);
    editor.on('selectionUpdate', refresh);
    this.commands = createEditorCommands(editor);
    this.commandsView.set(this.commands);
    this.editor.set(editor);
    refresh();
    this.revealLinkedBlock(editor);
  }

  /** A search result (or a link) that names a block opens the note at that block: scrolled into view and marked for a moment. A block that is gone leaves the note at the top. */
  private revealLinkedBlock(editor: Editor): void {
    const blockId = blockIdFromUrl(this.router.url);
    if (blockId === null) return;
    // After the first layout, so the block has its height (an ink block or an image) before it is scrolled to.
    requestAnimationFrame(() => { revealBlock(editor, blockId); });
  }

  // ---- Wikilink popup ----------------------------------------------------------------------------------------------------------------------------------

  protected readonly pickerListId = PICKER_LIST_ID;

  protected pickerOptionId(index: number): string {
    return `savesphere-wikilink-option-${index}`;
  }

  /** A click on an entry: the editor keeps focus (the popup swallows mousedown) and inserts the link. */
  protected pickEntry(index: number): void {
    const editor = this.editor();
    if (editor !== null) wikilinkPickerControls(editor)?.choose(index);
  }

  protected hoverEntry(index: number): void {
    const editor = this.editor();
    if (editor !== null) wikilinkPickerControls(editor)?.hover(index);
  }

  /** Reads the caret's viewport position again (the page or an inner scroller moved). */
  private reanchor(): void {
    const editor = this.editor();
    const state = this.picker();
    if (editor === null || editor.isDestroyed || state === null) return;
    try {
      const box = editor.view.coordsAtPos(editor.state.selection.from);
      this.picker.set({ view: state.view, anchor: { left: box.left, top: box.top, bottom: box.bottom } });
    } catch {
      // no layout: keep the last position
    }
  }

  // ---- Toolbar -----------------------------------------------------------------------------------------------------------------------------------------

  protected press(view: ToolbarButtonView): void {
    if (!view.available || !this.editable() || this.commands === null) return;
    const done = view.item.run(this.commands);
    // A new ink block has no pointer history yet: the ink toolbar opens for it so the tools are at hand.
    if (done && view.item.id === 'ink-block') {
      this.inkFocus.set(true);
      const editor = this.editor();
      if (editor !== null) this.readInk(editor);
    }
  }

  // ---- Ink ---------------------------------------------------------------------------------------------------------------------------------------------

  /** Ask the engine what it can do now (it answers quickly and never throws); without an engine the state stays `none`. */
  private async refreshRecognizerEngine(): Promise<void> {
    const recognizer = this.inkRecognizer;
    if (recognizer === null) return;
    try {
      this.recognizerEngine.set(await recognizer.available());
    } catch {
      this.recognizerEngine.set('unavailable');
    }
  }

  /** "Convert to text" on a selection nobody recognized yet: re-read the engine state and have the scheduler arm every stale container (the toolbar converts when the text arrives). */
  protected requestRecognition(): void {
    void this.refreshRecognizerEngine().then(() => this.inkRecognition?.rescan());
  }

  /** One tool state (seeded from the stored preferences) and registry for this editor, and the pointer listener that says whether the last pointer went down in an ink block. */
  private startInk(element: HTMLElement): InkTools {
    const { toolState, dispose } = createInkToolState(this.inkSettings);
    const registry = new InkAuthoringRegistry();
    const onPointerDown = (event: Event): void => this.inkFocus.set((event.target as Element | null)?.closest('[data-ink-block], [data-image-ink]') != null);
    element.addEventListener('pointerdown', onPointerDown, true);
    this.disposeInk = () => {
      element.removeEventListener('pointerdown', onPointerDown, true);
      dispose();
    };
    const tools: InkTools = { toolState, registry };
    this.ink.set(tools);
    return tools;
  }

  private stopInk(): void {
    this.disposeInk?.();
    this.disposeInk = null;
    this.ink.set(null);
    this.inkFocus.set(false);
    this.inkSelected.set(false);
    this.inkBlockId.set(null);
    this.inkPaper.set('none');
    this.inkOnImage.set(false);
    this.inkNotice.set(null);
  }

  /** The ink block the toolbar acts on: the one drawn in, else the selected one, else the one just before the caret while the ink toolbar is open. */
  private readInk(editor: Editor): void {
    const tools = this.ink();
    if (tools === null) return;
    const selectedImage = editor.isActive(IMAGE_NODE_NAME);
    const selected = editor.isActive(INK_BLOCK_NODE_NAME) || selectedImage;
    this.inkSelected.set(selected);
    // The caret left the ink for text: the block last drawn in is no longer the target of undo and the lasso actions.
    if (!selected && !this.inkFocus()) tools.registry.setActive(null);
    let blockId: string | null = tools.registry.active()?.container.getAttribute('data-block-id') ?? null;
    if (blockId === null && selected) blockId = (editor.getAttributes(selectedImage ? IMAGE_NODE_NAME : INK_BLOCK_NODE_NAME)[BLOCK_ID_ATTR] as string | null | undefined) ?? null;
    if (blockId === null && this.inkFocus()) {
      const before = editor.state.selection.$from.nodeBefore;
      if (before?.type.name === INK_BLOCK_NODE_NAME) blockId = (before.attrs[BLOCK_ID_ATTR] as string | null | undefined) ?? null;
    }
    let paper: InkPaper = 'none';
    let onInkBlock = false;
    if (blockId !== null) {
      editor.state.doc.descendants((node) => {
        if (node.type.name === INK_BLOCK_NODE_NAME && node.attrs[BLOCK_ID_ATTR] === blockId) {
          paper = node.attrs['paper'] as InkPaper;
          onInkBlock = true;
          return false;
        }
        return true;
      });
    }
    this.inkBlockId.set(blockId);
    this.inkPaper.set(paper);
    this.inkOnImage.set(blockId !== null && !onInkBlock);
  }

  private onInkLimit(event: InkLimitEvent & { continueInNewBlock: () => boolean }): void {
    const blockFull = event.status.strokesRemaining <= 0;
    this.inkNotice.set({
      message: blockFull
        ? 'This ink block has reached its stroke limit. Continue in a new ink block to keep writing.'
        : 'This note has reached its ink size limit. Erase some ink to make room.',
      continueInNewBlock: blockFull ? event.continueInNewBlock : null,
    });
  }

  protected continueInkInNewBlock(): void {
    const notice = this.inkNotice();
    if (notice?.continueInNewBlock?.() === true) this.inkNotice.set(null);
  }

  protected dismissInkNotice(): void {
    this.inkNotice.set(null);
  }

  // ---- Images ------------------------------------------------------------------------------------------------------------------------------------------

  /** A paste or drop of image files: taken here (the default is cancelled) whether or not they can be added, so a browser never inserts a raw image into the body. */
  private onImageFiles(files: readonly File[], at: number): boolean {
    if (!this.editable()) return true;
    if (!this.images.canAdd) {
      this.imageNotice.set({ kind: 'error', message: 'Adding an image needs your Hub. This copy of the note can show images but not add them.' });
      return true;
    }
    void this.addImages(files, at);
    return true;
  }

  /**
   * Validates, uploads and inserts the files one after the other. Each image becomes an `image` node at the caret (or drop point) in ONE transaction, after its upload finished, so a refusal or a
   * failure leaves nothing half-inserted. The position follows the edits made meanwhile.
   */
  private async addImages(files: readonly File[], at: number): Promise<void> {
    const editor = this.editor();
    const commands = this.commands;
    if (editor === null || commands === null || editor.isDestroyed) return;
    let position = at;
    const follow = ({ transaction }: { transaction: { docChanged: boolean; mapping: { map: (pos: number) => number } } }): void => {
      if (transaction.docChanged) position = transaction.mapping.map(position);
    };
    editor.on('transaction', follow);
    this.imageBusy.update((n) => n + 1);
    const itemId = this.itemId();
    let added = 0;
    try {
      for (const file of files) {
        this.imageNotice.set({ kind: 'info', message: `Adding ${file.name === '' ? 'the image' : file.name}…` });
        let result;
        try {
          result = await this.images.addImage(itemId, file);
        } catch (error) {
          this.imageNotice.set({ kind: 'error', message: error instanceof Error ? error.message : 'That image could not be added.' });
          return;
        }
        if (this.editor() !== editor || editor.isDestroyed || !editor.isEditable) {
          this.imageNotice.set({ kind: 'error', message: 'The note changed before the image finished uploading. It is attached to the note, but not placed in the text.' });
          return;
        }
        if (!commands.insertImage({ sha256: result.attachment.sha256, alt: result.alt, at: position })) {
          this.imageNotice.set({ kind: 'error', message: 'The image was uploaded to the note but could not be placed in the text here.' });
          return;
        }
        position = editor.state.selection.from;
        added++;
      }
      this.imageNotice.set({ kind: 'info', message: added === 1 ? 'Image added.' : `${added} images added.` });
    } finally {
      editor.off('transaction', follow);
      this.imageBusy.update((n) => Math.max(0, n - 1));
    }
  }

  protected openImagePicker(): void {
    const editor = this.editor();
    if (!this.editable() || editor === null) return;
    if (!this.images.canAdd) {
      this.imageNotice.set({ kind: 'error', message: 'Adding an image needs your Hub. This copy of the note can show images but not add them.' });
      return;
    }
    this.pickAt = editor.state.selection.from;
    this.imageInput()?.nativeElement.click();
  }

  protected onImagePicked(event: Event): void {
    const input = event.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = '';
    if (files.length > 0 && this.editable()) void this.addImages(files.slice(0, 10), this.pickAt);
  }

  protected dismissImageNotice(): void {
    this.imageNotice.set(null);
  }

  /** "Show linked images inline": reads the note's attachments and scans the body, then shows the preview. Nothing changes until Confirm. */
  protected async previewLinkedImages(): Promise<void> {
    const editor = this.editor();
    if (editor === null || !this.editable() || this.linkedBusy()) return;
    this.linkedBusy.set(true);
    this.imageNotice.set(null);
    try {
      const attachments = await this.images.attachmentsOf(this.itemId());
      const scan = scanLinkedImages(editor.state.doc, attachments);
      this.linkedPreview.set({
        scan,
        summary: describeLinkedImageScan(scan),
        resolvedNames: scan.resolved.map((candidate) => candidate.name),
        staying: scan.unresolved.map((entry) => ({ name: entry.name, why: UNRESOLVED_REASON_LABELS[entry.reason] })),
      });
    } catch (error) {
      this.imageNotice.set({ kind: 'error', message: error instanceof Error ? error.message : 'The note\'s files could not be read.' });
    } finally {
      this.linkedBusy.set(false);
    }
  }

  /** Confirm: the body is scanned again (it may have changed since the preview) and every link that still resolves becomes an image in one undoable transaction. */
  protected async confirmLinkedImages(): Promise<void> {
    const editor = this.editor();
    const doc = this.doc;
    if (editor === null || doc === null || !this.editable() || this.linkedBusy()) return;
    this.linkedBusy.set(true);
    try {
      const attachments = await this.images.attachmentsOf(this.itemId());
      if (this.editor() !== editor || editor.isDestroyed || !editor.isEditable) return;
      const scan = scanLinkedImages(editor.state.doc, attachments);
      const tr = editor.state.tr;
      const count = rewriteLinkedImages(tr, scan);
      if (count > 0) {
        editor.view.dispatch(tr);
        recordSchemaVersion(doc);
        this.images.reportLinkedImagesShown(count);
      }
      this.linkedPreview.set(null);
      this.imageNotice.set({ kind: 'info', message: count === 0 ? 'No linked image could be shown inline.' : `${count} linked ${count === 1 ? 'image is' : 'images are'} now shown inline. Undo brings the links back.` });
    } catch (error) {
      this.imageNotice.set({ kind: 'error', message: error instanceof Error ? error.message : 'The linked images could not be shown inline.' });
    } finally {
      this.linkedBusy.set(false);
    }
  }

  protected cancelLinkedImages(): void {
    this.linkedPreview.set(null);
  }

  protected onToolbarKeydown(event: KeyboardEvent): void {
    const toolbar = this.toolbarEl()?.nativeElement;
    if (toolbar === undefined) return;
    const buttons = [...toolbar.querySelectorAll<HTMLButtonElement>('button[data-toolbar-button]')];
    const from = buttons.indexOf(event.target as HTMLButtonElement);
    const next = nextToolbarIndex(event.key, from < 0 ? 0 : from, buttons.length);
    if (next === null) return;
    event.preventDefault();
    this.activeButton.set(next);
    buttons[next]?.focus();
  }

  protected toggleLink(): void {
    if (this.linkOpen()) {
      this.closeLink();
      return;
    }
    const editor = this.editor();
    const current = editor === null ? '' : String((editor.getAttributes('link') as { href?: unknown }).href ?? '');
    this.linkDraft.set(current);
    this.linkError.set(null);
    this.linkOpen.set(true);
    queueMicrotask(() => this.linkInput()?.nativeElement.focus());
  }

  protected onLinkInput(event: Event): void {
    this.linkDraft.set((event.target as HTMLInputElement).value);
    this.linkError.set(null);
  }

  protected applyLink(): void {
    const href = normalizeLinkHref(this.linkDraft());
    if (href === null) {
      this.linkError.set('Enter a web or mail address (https://, http:// or mailto:).');
      return;
    }
    if (this.commands?.setLink(href)) this.closeLink();
    else this.linkError.set('That link could not be applied here.');
  }

  protected removeLink(): void {
    this.commands?.unsetLink();
    this.closeLink();
  }

  protected closeLink(): void {
    this.linkOpen.set(false);
    this.linkError.set(null);
    this.editor()?.commands.focus();
  }

  // ---- Surface -----------------------------------------------------------------------------------------------------------------------------------------

  /**
   * Links never navigate on their own while editing (a click places the caret): Ctrl or Cmd plus click opens a web link in a new tab, and a wikilink to a
   * known item opens that item; in a read-only body a plain click does the same.
   */
  protected onSurfaceClick(event: MouseEvent): void {
    const target = event.target as HTMLElement | null;
    const follow = !this.editable() || event.ctrlKey || event.metaKey;
    if (!follow || target === null) return;
    const wikilink = target.closest<HTMLElement>('a[data-wikilink]');
    if (wikilink) {
      const id = wikilink.getAttribute('data-target-item-id') ?? '';
      if (ITEM_ID.test(id)) {
        event.preventDefault();
        void this.router.navigate(['/savesphere', id]);
      }
      return;
    }
    const anchor = target.closest<HTMLAnchorElement>('a[href]');
    const href = anchor?.getAttribute('href') ?? null;
    if (href !== null && /^(https?:|mailto:)/i.test(href)) {
      event.preventDefault();
      window.open(href, '_blank', 'noopener,noreferrer');
    }
  }

  // ---- Banner actions ----------------------------------------------------------------------------------------------------------------------------------

  protected retry(): void {
    this.session()?.retry();
  }

  /** The Hub refused a change this copy holds: drop it, reload the saved note and carry on. */
  protected discard(): void {
    this.generation.update((value) => value + 1);
  }
}
