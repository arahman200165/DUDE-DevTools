/**
 * The edit of one canvas text element (Milestone 991 part B), shared by the web page and the Android canvas page (Milestone 994 part B). It is pure of Tiptap: the editor module is injected as `loadEditor`.
 * It lives in the editor package because the Android WebView bundle cannot import application sources.
 */
import type * as Y from 'yjs';
import type { CanvasStore, RemoteUpdateHold } from '@dude-devtools/savesphere-canvas';

/** The slice of the lazily loaded `@dude-devtools/savesphere-editor/canvas-text-editor` the editing uses. */
export interface TextEditorHandle {
  readonly dom: HTMLElement;
  focus(position?: 'start' | 'end' | 'all'): void;
  isEmpty(): boolean;
  contentHeight(): number;
  destroy(): void;
}

export interface TextEditorFactoryOptions {
  element: HTMLElement;
  fragment: Y.XmlFragment;
  label?: string;
  onEscape?: () => void;
  onBlur?: () => void;
  onChange?: () => void;
}

export type TextEditorFactory = (options: TextEditorFactoryOptions) => TextEditorHandle;

export interface TextEditingView {
  /**
   * The DOM node of the text element, mounted and sized for editing: the view scrolls the element into view and, when it is too small on screen to be a node, zooms in on it, then renders
   * synchronously. `undefined` when it cannot be mounted (the element is gone).
   */
  acquireNode(id: string): HTMLElement | undefined;
  /** Rebuild the static content of these elements (an editor closed). */
  markDomDirty(ids: Iterable<string>): void;
  /** Return keyboard focus to the canvas. */
  focusCanvas(): void;
  invalidateOverlay(): void;
}

export interface TextEditingController {
  setEditing(id: string | null): void;
  finishTextEdit(id: string, created: boolean): boolean;
}

export interface TextEditingDeps {
  store: CanvasStore;
  controller: TextEditingController;
  hold: Pick<RemoteUpdateHold, 'bindComposition' | 'cancel'>;
  view: TextEditingView;
  /** Loads the editor module (a dynamic import: Tiptap is not in the canvas chunk). */
  loadEditor: () => Promise<TextEditorFactory>;
  canWrite: () => boolean;
  /** The edited element changed (a signal for the page). */
  onChange?: (id: string | null) => void;
  /** An editor could not be opened (the module failed to load). */
  onError?: (error: unknown) => void;
}

/** The shortest a text element is when its edit ends: one line. */
export const MIN_TEXT_HEIGHT = 20;

/**
 * The edit of one text element at a time (PD-233): mounts the minimal Tiptap editor into the element's DOM node ONLY while it is edited, binds the `RemoteUpdateHold` to the editor's composition
 * events, and on the end of the edit destroys the editor, fits the element's height to its content, releases held remote updates and lets the controller drop an empty element. Everything the editor
 * module does stays behind `loadEditor`, so this class (and its spec) never imports Tiptap.
 */
export class CanvasTextEditing {
  private current: { id: string; created: boolean; handle: TextEditorHandle | null; unbind: (() => void) | null } | null = null;
  private token = 0;
  private disposed = false;

  constructor(private readonly deps: TextEditingDeps) {}

  get editingId(): string | null {
    return this.current?.id ?? null;
  }

  isEditing(id: string): boolean {
    return this.current?.id === id;
  }

  /** Start editing `id`. Refused (false) when the canvas is not writable or the element is not text. */
  async start(id: string, created: boolean): Promise<boolean> {
    const { store, controller, view } = this.deps;
    if (this.disposed || !this.deps.canWrite()) return false;
    if (store.get(id)?.kind !== 'text') return false;
    if (this.current) {
      if (this.current.id === id) return true;
      this.end();
    }
    const token = ++this.token;
    this.current = { id, created, handle: null, unbind: null };
    controller.setEditing(id);
    this.deps.onChange?.(id);
    const node = view.acquireNode(id);
    if (!node) {
      this.abandon();
      return false;
    }
    let factory: TextEditorFactory;
    try {
      factory = await this.deps.loadEditor();
    } catch (error) {
      if (token === this.token) this.abandon();
      this.deps.onError?.(error);
      return false;
    }
    // Another edit started, this one ended, or the element went away while the module loaded.
    if (token !== this.token || this.current?.id !== id || this.disposed) return false;
    const fragment = store.fragment(id);
    const live = view.acquireNode(id) ?? node;
    if (!fragment || !store.has(id)) {
      this.abandon();
      return false;
    }
    const handle = factory({
      element: live,
      fragment,
      label: 'Text element',
      onEscape: () => this.end(),
      onBlur: () => {
        // The window losing focus blurs the editor too, but it is still the active element: the edit goes on.
        if (live.ownerDocument.activeElement === handle.dom) return;
        this.end({ focusCanvas: false });
      },
      onChange: () => view.invalidateOverlay(),
    });
    this.current.handle = handle;
    this.current.unbind = this.deps.hold.bindComposition(handle.dom as unknown as Parameters<RemoteUpdateHold['bindComposition']>[0]);
    handle.focus('end');
    return true;
  }

  /** End the edit: fit the height, destroy the editor, release held remote updates, drop an empty element. */
  end(options: { focusCanvas?: boolean } = {}): void {
    const cur = this.current;
    if (!cur) return;
    this.token++;
    this.current = null;
    const { store, controller, view } = this.deps;
    let height: number | null = null;
    if (cur.handle) {
      height = cur.handle.contentHeight();
      cur.unbind?.();
      cur.handle.destroy();
    }
    this.deps.hold.cancel(); // held remote updates are applied now, not after the editor is gone
    controller.setEditing(null);
    this.deps.onChange?.(null);
    const el = store.get(cur.id);
    if (el && height !== null && typeof el.w === 'number') {
      const next = Math.max(MIN_TEXT_HEIGHT, Math.ceil(height));
      if (Math.abs(next - (el.h ?? 0)) >= 1) store.resize(cur.id, el.w, next);
    }
    const removed = el ? controller.finishTextEdit(cur.id, cur.created) : false;
    if (!removed) view.markDomDirty([cur.id]);
    view.invalidateOverlay();
    if (options.focusCanvas !== false) view.focusCanvas();
  }

  /** The element was deleted (here or on another device): close its editor without writing anything back. */
  elementRemoved(id: string): void {
    const cur = this.current;
    if (!cur || cur.id !== id) return;
    this.token++;
    this.current = null;
    cur.unbind?.();
    cur.handle?.destroy();
    this.deps.hold.cancel();
    this.deps.controller.setEditing(null);
    this.deps.onChange?.(null);
    this.deps.view.invalidateOverlay();
  }

  /** The element's DOM node is being removed (it scrolled out of the culled set): the edit ends, keeping what was typed. */
  nodeGone(id: string): void {
    if (this.current?.id === id) this.end({ focusCanvas: false });
  }

  dispose(): void {
    if (this.disposed) return;
    this.end({ focusCanvas: false });
    this.disposed = true;
  }

  private abandon(): void {
    this.current = null;
    this.deps.controller.setEditing(null);
    this.deps.onChange?.(null);
  }
}
