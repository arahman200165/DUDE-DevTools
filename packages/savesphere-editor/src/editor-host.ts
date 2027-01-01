import { Editor } from '@tiptap/core';
import * as Y from 'yjs';
import {
  DOC_STATE_CEILING_BYTES,
  DOC_UPDATE_CEILING_BYTES,
  checkStateCeiling,
  checkUpdateCeiling,
  IMAGE_NODE_NAME,
  INK_BLOCK_NODE_NAME,
  BLOCK_ID_ATTR,
  createNoteDoc,
  extractFromDoc,
  inkMapName,
  repairDuplicateBlockIds,
} from '@dude-devtools/savesphere-doc';
import { InkLimitError, InkStore, packStrokeData, unpackStrokeData, type InkPoint } from '@dude-devtools/savesphere-ink';
import {
  BRIDGE_INK_STROKE_MAX_BYTES,
  BRIDGE_NOTICE_MAX_CHARS,
  BRIDGE_PROTOCOL_VERSION,
  bytesOf,
  bytesToBase64,
  encodeToNative,
  parseToEditor,
  snapshotMessage,
  updateMessage,
  type BridgeErrorCode,
  type BridgeInkCancelReason,
  type BridgeSaveState,
  type ToEditorMessage,
  type ToNativeMessage,
} from './bridge.js';
import { createEditorCommands } from './commands.js';
import { editorCompatibility } from './compatibility.js';
import { createSaveSphereExtensions } from './extensions.js';
import { InkAuthoringRegistry, InkToolState, type InkCommitResult } from './ink-authoring/index.js';
import { otherInkBytesOf } from './ink-block.js';
import { InkRectReporter } from './ink-rect-reporter.js';
import { revealBlock } from './reveal-block.js';
import { createImageLoader, type ImageLoader } from './image-loader.js';
import type { InkRecognitionExtensionOptions } from './ink-recognition-extension.js';
import type { InkRecognitionScheduler } from './ink-recognition.js';

const NATIVE_ORIGIN = 'native';

export interface EditorHostOptions {
  element: HTMLElement;
  /** Deliver one frame to native (`ReactNativeWebView.postMessage` in the WebView). */
  post: (frame: string) => void;
  /** Delay before local edits are flushed as one merged update. */
  flushDelayMs?: number;
  /** Delay before the derived passages and links are reported after remote content was applied. */
  derivedDelayMs?: number;
  onSaveState?: (state: BridgeSaveState) => void;
  /** How an `image` node gets its bytes (PD-223): the host turns a SHA-256 into a `blob:` or `data:image/` URL. */
  resolveImageSrc?: (sha256: string) => string | Promise<string> | undefined;
  /**
   * Take the bytes of `image` nodes from native over the bridge (`image-request`, answered by `image-data` frames; Milestone 972): the Android WebView, which has no network. Ignored when
   * `resolveImageSrc` is given. The loader seams are for specs.
   */
  /**
   * THE HOOK FOR WRITE-TIME HANDWRITING RECOGNITION IN THE WEBVIEW (Milestone 973, PD-224). Give it an `InkRecognizer` and the editor recognizes ink after the pen has been idle (see
   * `InkRecognitionScheduler`) and writes the record into the document; the record leaves as an ordinary `update` frame. The Android adapter (Part C) supplies a recognizer that asks native
   * for ML Kit through bridge messages (`available()` maps to the consent and model state, `recognize()` to a request and reply pair); until then this stays unset and nothing is recognized here.
   */
  inkRecognition?: InkRecognitionExtensionOptions;
  /** Receives the `recognize-result` and `recognizer-status` frames native sends (Milestone 973): the Android bridge recognizer's `receive`. Without it those frames are ignored. */
  onRecognizerMessage?: (message: Extract<ToEditorMessage, { type: 'recognize-result' | 'recognizer-status' }>) => void;
  nativeImages?: boolean | { createObjectURL?: (blob: Blob) => string; revokeObjectURL?: (url: string) => void; timeoutMs?: number; retryDelaysMs?: readonly number[] };
}

/** The last `ink-tool` message native sent (PD-222). It is fed into the shared `InkToolState`, so the eraser and the lasso run in the WebView on the tool the palette chose. */
export type NativeInkToolMessage = Extract<ToEditorMessage, { type: 'ink-tool' }>;

export interface EditorHost {
  /** Feed one frame received from native. Never throws. */
  receive(frame: unknown): void;
  /** The current editor, once `init` has been applied. */
  editor(): Editor | null;
  /** The last `ink-tool` message native sent, or null. */
  inkTool(): NativeInkToolMessage | null;
  /** The recognition scheduler of the open note, or null (no recognizer, or no writable note is open). A host calls `rescan()` after consent or a model download finished. */
  inkRecognition(): InkRecognitionScheduler | null;
  /** Flush pending local edits now. */
  flush(): void;
  destroy(): void;
}

/**
 * The editor side of the Android bridge (PD-173): speaks the versioned frames of `bridge.ts`, edits a Y.Doc through the
 * SaveSphere extensions, and posts every local change as a base64 update with the derived passages and links. It never
 * touches storage or the network; native owns durability and acknowledges each update.
 */
export function createEditorHost(options: EditorHostOptions): EditorHost {
  const flushDelay = options.flushDelayMs ?? 120;
  const derivedDelay = options.derivedDelayMs ?? 200;
  let doc: Y.Doc | null = null;
  let editor: Editor | null = null;
  let seq = 0;
  let pending: Uint8Array[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  let derivedTimer: ReturnType<typeof setTimeout> | null = null;
  /** Set when the merged state went over the ceiling: the note stays read-only until it is reopened. */
  let locked = false;
  /** Set when the document was written by a newer editor schema (PD-223): the note stays read-only and untouched, and native shows "Update DUDE". */
  let incompatible = false;
  let inkTool: NativeInkToolMessage | null = null;
  /** Android's wet layer is native (PD-222): the controllers run with `authoring: 'off'`, so they never start a pen stroke here. */
  const inkToolState = new InkToolState();
  const inkRegistry = new InkAuthoringRegistry();
  /** The palette's ink mode (the `active` of the last `ink-tool`): off, the ink blocks take no pointer and native gets no rect. */
  let inkActive = false;
  let rectReporter: InkRectReporter | null = null;
  let recognitionScheduler: InkRecognitionScheduler | null = null;

  const send = (message: ToNativeMessage): void => {
    const encoded = encodeToNative(message);
    if (encoded.ok) options.post(encoded.frame);
    else if (message.type !== 'error') fail('malformed-frame', `could not encode ${message.type}: ${encoded.detail}`);
  };
  /** The pictures of `image` nodes come from native (the WebView has no network): one request per SHA-256, two at a time, and every URL is revoked when a note closes. */
  /** Link titles come from native (a link stores only the item ID, PD-273): one request per item while unanswered. */
  const titleWaits = new Map<string, { itemId: string; answer: (title: string | null) => void }>();
  const titlesAsked = new Map<string, Promise<string | null>>();
  let titleRequests = 0;
  const resolveTitle = (itemId: string): Promise<string | null> => {
    let asked = titlesAsked.get(itemId);
    if (asked === undefined) {
      const requestId = `title-${++titleRequests}`;
      asked = new Promise<string | null>(answer => titleWaits.set(requestId, { itemId, answer }));
      titlesAsked.set(itemId, asked);
      send({ type: 'title-request', requestId, itemId });
    }
    return asked;
  };
  const answerTitle = (message: Extract<ToEditorMessage, { type: 'title-response' }>): void => {
    const waiting = titleWaits.get(message.requestId);
    if (waiting === undefined || waiting.itemId !== message.itemId) return;
    titleWaits.delete(message.requestId);
    // Asked again the next time a link is drawn, so a rename that arrived by sync shows.
    titlesAsked.delete(message.itemId);
    waiting.answer(message.title ?? null);
  };
  const imageLoader: ImageLoader | null = options.nativeImages && options.resolveImageSrc === undefined ? createImageLoader({ request: message => send(message), ...(typeof options.nativeImages === 'object' ? options.nativeImages : {}) }) : null;
  const resolveImageSrc = options.resolveImageSrc ?? (imageLoader ? (sha256: string): Promise<string> => imageLoader.resolve(sha256) : undefined);
  const fail = (code: BridgeErrorCode, message: string): void => {
    const encoded = encodeToNative({ type: 'error', code, message: message.slice(0, 512) });
    if (encoded.ok) options.post(encoded.frame);
  };

  const emit = (update: Uint8Array): void => {
    const verdict = checkUpdateCeiling(update, DOC_UPDATE_CEILING_BYTES);
    if (!verdict.ok) return fail('update-too-large', `an update of ${update.byteLength} bytes is over the ${DOC_UPDATE_CEILING_BYTES}-byte ceiling`);
    if (!doc) return;
    send(updateMessage(++seq, update, extractFromDoc(doc)));
  };

  const flush = (): void => {
    if (timer) clearTimeout(timer);
    timer = null;
    const batch = pending;
    pending = [];
    if (!batch.length) return;
    const merged = batch.length === 1 ? batch[0]! : Y.mergeUpdates(batch);
    // A merged batch over the frame ceiling falls back to the transactions it was made of.
    if (merged.byteLength <= DOC_UPDATE_CEILING_BYTES) emit(merged);
    else for (const update of batch) emit(update);
  };

  /**
   * Remote content changed the text without an edit here, so no `update` frame carries the passages and links: report them once things settle, so native can
   * clear its stale-derived mark (a local edit's own `update` frame already carries them).
   */
  const scheduleDerived = (): void => {
    if (derivedTimer) clearTimeout(derivedTimer);
    derivedTimer = setTimeout(() => {
      derivedTimer = null;
      if (doc) send({ type: 'derived', ...extractFromDoc(doc) });
    }, derivedDelay);
  };

  /** A wikilink to another item opens it in native; every other link (external, unresolved) does nothing here: the WebView never navigates. */
  const onClick = (event: Event): void => {
    const anchor = (event.target as Element | null)?.closest?.('a');
    if (!anchor) return;
    event.preventDefault();
    const targetItemId = anchor.getAttribute('data-target-item-id');
    if (anchor.hasAttribute('data-wikilink') && targetItemId) {
      const targetBlockId = anchor.getAttribute('data-target-block-id');
      send({ type: 'open-link', targetItemId, ...(targetBlockId ? { targetBlockId } : {}) });
    }
  };
  options.element.addEventListener('click', onClick);

  const teardown = (): void => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (derivedTimer) clearTimeout(derivedTimer);
    derivedTimer = null;
    pending = [];
    rectReporter?.destroy();
    rectReporter = null;
    editor?.destroy();
    // The pictures belong to the note that was open: another note must ask for its own.
    imageLoader?.reset();
    titleWaits.clear();
    titlesAsked.clear();
    doc?.destroy();
    editor = null;
    doc = null;
    seq = 0;
    locked = false;
    incompatible = false;
    inkTool = null;
    inkActive = false;
    recognitionScheduler = null;
  };

  /** Reads the document's recorded schema version; when it is newer than this editor reads, goes read-only and tells native once. */
  const checkCompatibility = (): boolean => {
    if (!doc) return true;
    const compat = editorCompatibility(doc);
    if (compat.writable || incompatible) return compat.writable;
    incompatible = true;
    editor?.setEditable(false);
    send({ type: 'update-required', documentVersion: compat.documentVersion ?? 0, supportedVersion: compat.supportedVersion });
    return false;
  };

  /** The `inkRecognition` extension option, when a recognizer was given: the scheduler is remembered so `EditorHost.inkRecognition()` can hand it out. */
  const recognitionOptions = (): { inkRecognition?: InkRecognitionExtensionOptions } => {
    const given = options.inkRecognition;
    if (!given) return {};
    return {
      inkRecognition: {
        ...given,
        onScheduler: (scheduler) => {
          recognitionScheduler = scheduler;
          given.onScheduler?.(scheduler);
        },
      },
    };
  };

  const open = (itemId: string, readOnly: boolean, stateBase64: string): void => {
    teardown();
    const next = createNoteDoc();
    try {
      if (stateBase64) Y.applyUpdate(next, bytesOf(stateBase64), NATIVE_ORIGIN);
    } catch (error) {
      next.destroy();
      return fail('init-failed', error instanceof Error ? error.message : 'the state could not be applied');
    }
    const size = checkStateCeiling(Y.encodeStateAsUpdate(next).byteLength, DOC_STATE_CEILING_BYTES);
    if (!size.ok) {
      next.destroy();
      return fail('doc-too-large', `a state of ${size.bytes} bytes is over the ${size.limit}-byte ceiling`);
    }
    const compat = editorCompatibility(next);
    // Duplicate block IDs that survived concurrent edits are repaired deterministically on open (never regenerated at random). A document of a newer schema is never written to.
    if (compat.writable) repairDuplicateBlockIds(next, NATIVE_ORIGIN);
    doc = next;
    next.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === NATIVE_ORIGIN) return;
      pending.push(update);
      if (!timer) timer = setTimeout(flush, flushDelay);
    });
    // A document of a newer schema may hold nodes this editor does not know, and a bound editor would delete what it cannot build: it gets an unbound, empty, read-only
    // editor instead and the document stays exactly as it was. Native shows its own read-only text and the "Update DUDE" notice.
    editor = new Editor({
      element: options.element,
      extensions: createSaveSphereExtensions(compat.writable ? { document: next, resolveImageSrc, wikilinks: { resolveTitle }, inkAuthoring: { authoring: 'off', toolState: inkToolState, registry: inkRegistry, isActive: () => inkActive }, ...recognitionOptions() } : {}),
      editable: !readOnly && compat.writable,
    });
    if (compat.writable) {
      rectReporter = new InkRectReporter({
        root: options.element,
        report: message => send(message),
        isActive: () => inkActive && !!editor?.isEditable && !incompatible && !locked,
        preferredBlockId: () => inkRegistry.active()?.blockId ?? null,
      });
    }
    options.element.dataset.itemId = itemId;
    if (!compat.writable) checkCompatibility();
    if (stateBase64) scheduleDerived();
  };

  /** Applies bytes native sent (no echo). Returns false, after reporting it, when one could not be applied. */
  const applyRemote = (updates: readonly string[]): boolean => {
    if (!doc) {
      fail('apply-failed', 'a remote update arrived before init');
      return false;
    }
    for (const text of updates) {
      try {
        Y.applyUpdate(doc, bytesOf(text), NATIVE_ORIGIN);
      } catch (error) {
        fail('apply-failed', error instanceof Error ? error.message : 'the update could not be applied');
        return false;
      }
    }
    scheduleDerived();
    checkCompatibility();
    return true;
  };

  const cancelInk = (blockId: string, strokeId: string, reason: BridgeInkCancelReason): void => send({ type: 'ink-cancel', blockId, strokeId, reason });

  /** Whether the document has an `inkBlock` (or an `image`, whose overlay is an ink container) with this block ID. */
  const hasInkContainer = (blockId: string): boolean => {
    let found = false;
    editor?.state.doc.descendants(node => {
      if (found) return false;
      if ((node.type.name === INK_BLOCK_NODE_NAME || node.type.name === IMAGE_NODE_NAME) && node.attrs[BLOCK_ID_ATTR] === blockId) found = true;
      return !found;
    });
    return found;
  };

  /** Feeds the palette's tool into the shared tool state, so the eraser and the lasso gestures (which run here) use it, and switches ink mode. */
  const applyInkTool = (message: NativeInkToolMessage): void => {
    inkTool = message;
    inkActive = message.active;
    inkToolState.setTool(message.tool);
    // The palette is the proof that a pen is in play: eraser and lasso blocks take `touch-action: none` so a pen drag is not a pan.
    if (message.active) inkToolState.setPenDetected(true);
    if (message.tool === 'pen' || message.tool === 'highlighter') {
      if (message.tool === 'pen') inkToolState.setBrush('pen', message.brush);
      inkToolState.setSize(message.tool, message.size);
      inkToolState.setColor(message.tool, message.color);
    }
    inkRegistry.refreshAll();
    rectReporter?.invalidate();
  };

  /**
   * Commit a stroke from the native wet layer (PD-222) to `ink:<blockId>` and acknowledge after two animation frames (the first is before the frame that holds the pixels), so native removes its
   * wet copy only once the dry stroke is on screen. A stroke the document cannot take is cancelled with the reason. The block's authoring controller writes it when there is one (the stroke is then
   * one undo step of its history); a container without a controller is written directly. The wet layer works in CSS pixels of the rect the page reported (`columns`), so a stroke over an image
   * is converted to the picture's own pixel space first (`commitInkColumns`).
   */
  const commitInkStroke = (blockId: string, strokeId: string, dataBase64: string, color: string | undefined): void => {
    if (!doc || !editor || incompatible || locked || !editor.isEditable) return cancelInk(blockId, strokeId, 'read-only');
    if (!hasInkContainer(blockId)) return cancelInk(blockId, strokeId, 'missing-block');
    let result: InkCommitResult = 'ok';
    try {
      const data = unpackStrokeData(bytesOf(dataBase64));
      const stroke = { id: strokeId, ...data, color: color ?? 'auto' };
      const controller = inkRegistry.find(blockId);
      if (controller) result = controller.commitStroke(stroke);
      else new InkStore(doc, { container: inkMapName(blockId), otherInkBytes: () => (doc ? otherInkBytesOf(doc, blockId) : 0) }).add(stroke);
    } catch (error) {
      return cancelInk(blockId, strokeId, error instanceof InkLimitError ? 'limit' : 'invalid');
    }
    if (result !== 'ok') return cancelInk(blockId, strokeId, result);
    const frame = (callback: () => void): void => {
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => callback());
      else setTimeout(callback, 16);
    };
    frame(() => frame(() => send({ type: 'ink-ack', blockId, strokeId })));
    rectReporter?.invalidate();
  };

  /** A stroke as raw columns: pack it with the portable codec here (Hermes cannot import the ink package), then commit it exactly as an `ink-stroke`. */
  const commitInkColumns = (message: Extract<ToEditorMessage, { type: 'ink-stroke-columns' }>): void => {
    const { blockId, strokeId } = message;
    let bytes: Uint8Array;
    try {
      // The rect native was given is the container's RENDERED rect. An ink block renders at its own size (scale 1); an image overlay is laid out at the picture's natural size and scaled down, so
      // a stroke over it is multiplied by natural over rendered to land in picture pixels, and its width with it, which keeps the dry stroke as wide on screen as the wet one was.
      const scale = inkRegistry.find(blockId)?.containerScale() ?? { x: 1, y: 1 };
      const sx = Number.isFinite(scale.x) && scale.x > 0 ? scale.x : 1;
      const sy = Number.isFinite(scale.y) && scale.y > 0 ? scale.y : 1;
      const size = Math.min(256, Math.max(0.1, message.size * Math.sqrt(sx * sy)));
      const points: InkPoint[] = [];
      for (let i = 0; i < message.count; i++) {
        points.push({
          x: message.x[i]! * sx,
          y: message.y[i]! * sy,
          t: message.t[i]!,
          pressure: message.pressure[i]!,
          // Native clamps in float32, which can exceed the exact bounds by a hair.
          tilt: Math.min(Math.PI / 2, message.tilt[i]!),
          orientation: Math.min(2 * Math.PI, message.orientation[i]!),
        });
      }
      bytes = packStrokeData({ tool: message.tool, brush: message.brush, size, startTime: message.startTime, points });
    } catch {
      return cancelInk(blockId, strokeId, 'invalid');
    }
    if (bytes.byteLength > BRIDGE_INK_STROKE_MAX_BYTES) return cancelInk(blockId, strokeId, 'invalid');
    commitInkStroke(blockId, strokeId, bytesToBase64(bytes), message.color);
  };

  /** The ink block at or before the caret (a block just inserted sits right before it), else the first one: the target of a palette action when no block was touched yet. */
  const nearestInkBlockId = (): string | undefined => {
    const caret = editor?.state.selection.from ?? 0;
    let before: string | undefined;
    let first: string | undefined;
    editor?.state.doc.descendants((node, pos) => {
      if (node.type.name !== INK_BLOCK_NODE_NAME) return true;
      const id = (node.attrs[BLOCK_ID_ATTR] as string | null) ?? undefined;
      first = first ?? id;
      if (pos < caret) before = id;
      return false;
    });
    return before ?? first;
  };

  let converting = false;
  const notice = (message: string): void => send({ type: 'notice', message: message.slice(0, BRIDGE_NOTICE_MAX_CHARS) });

  /** "Convert to text" for the lasso selection (Milestone 974's rules), run because the owner pressed it. A selection not read yet is recognized first. */
  const convertInkToText = async (): Promise<void> => {
    if (converting) return;
    converting = true;
    const owner = editor;
    try {
      let plan = inkRegistry.convertToTextPlan('ready');
      const blockId = inkRegistry.active()?.blockId;
      const recognized = plan.waitable && !!blockId;
      if (recognized) {
        const recognizer = options.inkRecognition?.recognizer;
        const availability = recognizer === undefined ? 'none' : await Promise.resolve(recognizer.available()).catch(() => 'unavailable' as const);
        if (availability !== 'ready') return notice(inkRegistry.convertToTextPlan(availability).message);
        await recognitionScheduler?.recognizeNow(blockId);
        if (editor !== owner) return;
        plan = inkRegistry.convertToTextPlan('ready');
      }
      if (!editor?.isEditable || incompatible || locked) return;
      const result = inkRegistry.convertSelectionToText('ready');
      notice(result.ok ? 'Converted to text. Undo restores the ink.' : recognized && plan.waitable ? 'The selected handwriting could not be read. Nothing was changed.' : result.message);
      rectReporter?.invalidate();
    } finally {
      converting = false;
    }
  };

  /** A palette action for the active ink block. Nothing runs in a read-only note. */
  const runInkCommand = (message: Extract<ToEditorMessage, { type: 'ink-command' }>): void => {
    if (!editor || !editor.isEditable || incompatible || locked) return;
    const commands = createEditorCommands(editor);
    switch (message.command) {
      case 'undo':
        // The ink history of the block last written in first, then the text history.
        if (!(inkRegistry.state().canUndo && inkRegistry.undo())) commands.undo();
        break;
      case 'redo':
        if (!(inkRegistry.state().canRedo && inkRegistry.redo())) commands.redo();
        break;
      case 'insert-block':
        commands.insertInkBlock();
        break;
      case 'set-paper':
        if (message.paper) commands.setInkBlockPaper(message.paper, rectReporter?.currentBlockId() ?? inkRegistry.active()?.blockId ?? nearestInkBlockId());
        break;
      case 'delete-selection':
        inkRegistry.deleteSelection();
        break;
      case 'convert-to-text':
        void convertInkToText();
        break;
    }
    rectReporter?.invalidate();
  };

  return {
    receive(frame) {
      const parsed = parseToEditor(frame);
      if (!parsed.ok) return fail(parsed.reason === 'unsupported-version' ? 'unsupported-version' : 'malformed-frame', parsed.detail);
      const message = parsed.message;
      switch (message.type) {
        case 'init':
          // A canvas has its own page (Milestone 994 part B: `canvas-host.ts`, its own bundle); this one edits notes
          if (message.mode === 'canvas') return fail('init-failed', 'this page edits notes; a canvas opens in the canvas page');
          return open(message.itemId, message.readOnly, message.stateBase64);
        case 'remote-update':
          applyRemote([message.updateBase64]);
          return;
        case 'remote-updates':
        case 'remote-state': {
          if (!applyRemote(message.type === 'remote-updates' ? message.updates : [message.stateBase64])) return;
          // A batch or a rebase can push the merged state over the ceiling: refuse further edits and say why.
          const size = checkStateCeiling(Y.encodeStateAsUpdate(doc!).byteLength, DOC_STATE_CEILING_BYTES);
          if (!size.ok) {
            locked = true;
            editor?.setEditable(false);
            fail('doc-too-large', `a state of ${size.bytes} bytes is over the ${size.limit}-byte ceiling`);
          }
          return;
        }
        case 'set-read-only':
          editor?.setEditable(!message.readOnly && !locked && !incompatible);
          inkRegistry.refreshAll();
          rectReporter?.invalidate();
          return;
        case 'ink-tool':
          return applyInkTool(message);
        case 'ink-stroke':
          return commitInkStroke(message.blockId, message.strokeId, message.dataBase64, message.color);
        case 'ink-stroke-columns':
          return commitInkColumns(message);
        case 'ink-pointer':
          inkRegistry.find(message.blockId)?.nativeEraser(message.phase, message.x.map((x, i) => [x, message.y[i]!] as [number, number]));
          return;
        case 'ink-command':
          return runInkCommand(message);
        case 'title-response':
          return answerTitle(message);
        case 'image-data':
        case 'image-error':
          imageLoader?.receive(message);
          return;
        case 'insert-image':
          if (editor && editor.isEditable && !incompatible && !locked) createEditorCommands(editor).insertImage({ sha256: message.sha256, ...(message.alt === undefined ? {} : { alt: message.alt }) });
          return;
        case 'scroll-to-block':
          if (editor) revealBlock(editor, message.blockId);
          return;
        case 'ink-cancel':
          // Native dropped a stroke before it committed: the editor stages nothing for a stroke until it arrives whole, so there is nothing to undo.
          return;
        case 'request-snapshot':
          if (!doc) return;
          flush();
          return send(snapshotMessage(Y.encodeStateAsUpdate(doc), extractFromDoc(doc)));
        case 'save-state':
          options.onSaveState?.(message.state);
          return;
        case 'recognize-result':
        case 'recognizer-status':
          options.onRecognizerMessage?.(message);
          return;
        case 'ack':
        case 'attachment-result':
          return;
      }
    },
    editor: () => editor,
    inkTool: () => inkTool,
    inkRecognition: () => recognitionScheduler,
    flush,
    destroy() {
      options.element.removeEventListener('click', onClick);
      teardown();
      imageLoader?.destroy();
    },
  };
}

/** The first frame a freshly loaded editor posts, so native knows it may send `init`. */
export function readyFrame(): string {
  const encoded = encodeToNative({ type: 'ready', protocol: BRIDGE_PROTOCOL_VERSION });
  if (!encoded.ok) throw new Error(encoded.detail);
  return encoded.frame;
}
