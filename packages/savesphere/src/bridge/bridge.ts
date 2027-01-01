import { base64Length, base64ToBytes, bytesToBase64 } from './base64.js';
import { PASSAGE_FIELD_KINDS, type DerivedLink, type PassageFieldKind } from '../item.js';
import { RECOGNITION_LIMITS, RECOGNIZER_AVAILABILITIES, type InkRecognizerAvailability } from '../ink-recognition.js';
import { SAVE_STATES, type SaveState } from '../save-state.js';

export { base64Length, base64ToBytes, bytesToBase64 } from './base64.js';

/**
 * Document ceilings the bridge enforces (PD-161). They repeat `BRIDGE_STATE_CEILING_BYTES` and `BRIDGE_UPDATE_CEILING_BYTES` of `@dude-devtools/savesphere-doc`
 * because this module is dependency-free (no Yjs, no `Buffer`: Hermes runs it on Android); the editor package's spec asserts they are equal.
 */
export const BRIDGE_STATE_CEILING_BYTES = 4 * 1024 * 1024;
export const BRIDGE_UPDATE_CEILING_BYTES = 256 * 1024;
/** Most updates one `remote-updates` frame may carry. */
export const BRIDGE_MAX_BATCH_UPDATES = 4096;

/** One searchable text block as the editor derives it (structurally the document package's `Passage`). */
export interface BridgePassage {
  blockId: string;
  fieldKind: PassageFieldKind;
  text: string;
}
/** A wikilink in a block (structurally the document package's `WikilinkRef`). */
export type BridgeLink = DerivedLink;
export interface BridgeDerived {
  passages: BridgePassage[];
  links: BridgeLink[];
}

/**
 * The Android WebView bridge protocol (PD-173): versioned JSON frames, one per `postMessage`, between the editor running
 * in the bundled WebView and native storage. Updates and states travel as base64 Yjs bytes; derived passages and links
 * travel beside them because the writer, not the reader, derives them (PD-158). The module is pure (no globals, no Yjs), so the
 * editor host in the WebView and the Android host controller in Hermes share this one definition (it moved here from `@dude-devtools/savesphere-editor` at
 * Milestone 881, which re-exports it).
 */
export const BRIDGE_PROTOCOL_VERSION = 2;
// Milestone 992 part B added the four `canvas-ink-*` messages to version 2 WITHOUT a bump: they are new strict types (an older peer refuses them as `unknown-type`, nothing old changes meaning) and the
// bundle ships inside the app, so page and app never disagree; protocol 2 has not shipped. The protocol version and `EDITOR_SCHEMA_VERSION` are bumped only for a change to an existing message's meaning or
// required fields, or to what a document may contain; the "Update DUDE to edit this note." fallback (`update-required`, `editorCompatibility`) is therefore unchanged.
// Version 2 (Milestone 969, PD-222, PD-223; Milestone 972 added the image messages) adds the ink messages, the image messages and `update-required`, and is bumped together with the editor schema version
// (`EDITOR_SCHEMA_VERSION` of `@dude-devtools/savesphere-doc`): a page and an app that disagree on either refuse each other at `ready`.

/** Room for the derived passages and links that travel beside an update or snapshot. */
export const BRIDGE_DERIVED_ALLOWANCE_BYTES = 1024 * 1024;

/** A frame carrying one incremental update (base64 of the ceiling, plus derived data and the envelope). */
export const MAX_UPDATE_FRAME_CHARS = base64Length(BRIDGE_UPDATE_CEILING_BYTES) + BRIDGE_DERIVED_ALLOWANCE_BYTES;
/** A frame carrying a full state (init or snapshot). It is the largest frame, so it is the guard run before any parse. */
export const MAX_STATE_FRAME_CHARS = base64Length(BRIDGE_STATE_CEILING_BYTES) + BRIDGE_DERIVED_ALLOWANCE_BYTES;
/** Frames that carry no bytes (ready, ack, errors, attachment requests). */
export const MAX_CONTROL_FRAME_CHARS = 8 * 1024;

/**
 * The most bytes one committed stroke (`packStrokeData` of `@dude-devtools/savesphere-ink`: header plus codec blob) may carry over the bridge. A stroke has at most
 * 12,000 points at about 3 bytes each, so 128 KiB leaves room for the worst case of the codec.
 */
export const BRIDGE_INK_STROKE_MAX_BYTES = 128 * 1024;
/** A frame carrying one committed stroke. */
export const MAX_INK_FRAME_CHARS = base64Length(BRIDGE_INK_STROKE_MAX_BYTES) + 4 * 1024;
/** The most points one `ink-stroke-columns` stroke carries (`INK_LIMITS.maxPointsPerStroke` of the ink package; native splits a longer pen run). */
export const BRIDGE_INK_MAX_POINTS = 12_000;
/** A frame carrying one stroke as raw columns: six columns of at most 12,000 numbers (the sender rounds them; a full-precision float is about 20 characters). */
export const MAX_INK_COLUMNS_FRAME_CHARS = 2 * 1024 * 1024;
/** The most samples one forwarded eraser or lasso gesture message carries (a `MotionEvent`'s history plus its last sample). */
export const BRIDGE_INK_MAX_POINTER_SAMPLES = 512;
/** The longest gap between two samples of one stroke. */
export const BRIDGE_INK_MAX_SAMPLE_GAP_MS = 600_000;
/** A frame carrying forwarded pointer samples. */
export const MAX_INK_POINTER_FRAME_CHARS = 64 * 1024;

/** Ink tools of the tool-state message; the brush families mirror `BRUSH_FAMILIES` of the ink package (the bridge has no dependencies, the editor spec pins them equal). */
export const BRIDGE_INK_TOOLS = ['pen', 'highlighter', 'eraser', 'lasso'] as const;
export type BridgeInkTool = (typeof BRIDGE_INK_TOOLS)[number];
export const BRIDGE_INK_BRUSHES = ['pressure-pen', 'marker', 'highlighter'] as const;
export type BridgeInkBrush = (typeof BRIDGE_INK_BRUSHES)[number];
/** Paper backgrounds of the `set-paper` command (mirrors `INK_PAPERS` of the document package; the editor spec pins them equal). */
export const BRIDGE_INK_PAPERS = ['none', 'ruled', 'grid', 'dotted'] as const;
export type BridgeInkPaper = (typeof BRIDGE_INK_PAPERS)[number];
/** The ink palette's actions that are not tool state: they run in the editor, on the active ink block. */
export const BRIDGE_INK_COMMANDS = ['undo', 'redo', 'insert-block', 'set-paper', 'delete-selection', 'convert-to-text'] as const;
export type BridgeInkCommand = (typeof BRIDGE_INK_COMMANDS)[number];
/** The phases of a forwarded eraser gesture (the native module's `onEraserGesture` phases). */
export const BRIDGE_INK_POINTER_PHASES = ['down', 'move', 'up', 'cancel'] as const;
export type BridgeInkPointerPhase = (typeof BRIDGE_INK_POINTER_PHASES)[number];
/**
 * Ink on the infinite canvas (Milestone 992 part B, PD-222, PD-233). The canvas is a mode of the same WebView bundle, so its wet-layer messages live in this protocol beside the note's, with their own
 * names (`canvas-ink-*`) because a canvas has no ink block to name and the stroke needs the viewport: the page reports the canvas view's rect AND its camera (`canvas-ink-rect`), native draws the wet
 * stroke at screen scale (the brush is `size * zoom` CSS pixels) and, at pen-up, sends the stroke as columns in SCREEN space (CSS pixels from the rect's top-left corner) together with the rect, camera and
 * pixel ratio it drew with, captured at pen-down (`canvas-ink-stroke`). The page converts through `canvasWetLayerMapping` of `@dude-devtools/savesphere-canvas` (one rounding rule for every platform), so Hermes
 * and Kotlin never hold a canvas coordinate that is committed. The rule: a stroke uses the viewport captured at pen-down, and a gesture that changes the viewport cancels the wet stroke (native drops it when
 * a new camera arrives mid-stroke, the page refuses a stroke whose snapshot is not its current camera with `canvas-ink-cancel` reason `gesture`). Two-finger gestures never reach the pen overlay: native palm
 * rejection hands every finger to the WebView, and a finger while a stylus is down is dropped.
 */
export const BRIDGE_CANVAS_ZOOM_MIN = 0.1;
export const BRIDGE_CANVAS_ZOOM_MAX = 8;
/** The pixel ratio range of a canvas wet view (`MAX_WET_PIXEL_RATIO` of the canvas package; the editor spec pins them equal). */
export const BRIDGE_CANVAS_MAX_PIXEL_RATIO = 8;
/** The brush size range in canvas units (`MIN_CANVAS_BRUSH`, `MAX_CANVAS_BRUSH` of the canvas package; the editor spec pins them equal). */
export const BRIDGE_CANVAS_BRUSH_MIN = 0.05;
export const BRIDGE_CANVAS_BRUSH_MAX = 640;
/** The largest camera translation, in CSS pixels (a damaged report is refused rather than turned into a canvas coordinate). */
export const BRIDGE_CANVAS_MAX_TRANSLATION = 1e7;
/** A canvas ink frame carries the columns of one stroke and eight snapshot numbers. */
export const MAX_CANVAS_INK_FRAME_CHARS = MAX_INK_COLUMNS_FRAME_CHARS;

/**
 * The canvas page's mode and its commands (Milestone 994 part B, PD-233). The canvas is its own bundled page (`assets/savesphere-canvas`, the PDF page's pattern: the Tiptap, KaTeX and canvas stacks together would
 * pass the editor bundle's size budget), and the host says which page it expects in `init`: `mode: 'canvas'` (absent means a note, as before). A page that was loaded for the other mode refuses `init`
 * with `init-failed`. The native toolbar drives the page with `canvas-command` (a tool, or an action of the interaction controller) and the page reports what the toolbar needs to show with `canvas-state`
 * (the current tool, whether undo and redo have anything, how many elements are selected and the zoom). Both are additive strict types: protocol 2 is unchanged.
 */
export const BRIDGE_INIT_MODES = ['note', 'canvas'] as const;
export type BridgeInitMode = (typeof BRIDGE_INIT_MODES)[number];
/** The tools of the canvas controller the toolbar can choose (the controller's `ToolId`s that a native button reaches; `ink` is the canvas ink tool). */
export const BRIDGE_CANVAS_TOOLS = ['select', 'hand', 'rectangle', 'ellipse', 'diamond', 'triangle', 'line', 'connector', 'frame', 'text', 'ink'] as const;
export type BridgeCanvasTool = (typeof BRIDGE_CANVAS_TOOLS)[number];
/** What `canvas-command` may ask: choose a tool, or act (undo, redo, delete or duplicate the selection, fit the whole canvas, zoom one step). */
export const BRIDGE_CANVAS_COMMANDS = [...BRIDGE_CANVAS_TOOLS.map(tool => `tool-${tool}` as const), 'undo', 'redo', 'delete', 'duplicate', 'fit', 'zoom-in', 'zoom-out', 'convert-to-text'] as const;
export type BridgeCanvasCommand = (typeof BRIDGE_CANVAS_COMMANDS)[number];
/** The most elements a `canvas-state` report may claim to have selected (the canvas holds at most 10,000). */
export const BRIDGE_CANVAS_MAX_SELECTION = 10_000;

/** Why a stroke was dropped before or after it reached the document. */
export const BRIDGE_INK_CANCEL_REASONS = ['palm', 'gesture', 'limit', 'missing-block', 'invalid', 'read-only'] as const;
export type BridgeInkCancelReason = (typeof BRIDGE_INK_CANCEL_REASONS)[number];

/**
 * Image bytes for an `image` node (Milestone 972, PD-223, PD-236). The WebView keeps `connect-src 'none'`, so native reads the attachment's blob and hands the bytes over this bridge: one
 * `image-request` (an attachment of the open note, by SHA-256) is answered by `image-data` frames (the bytes in order, in chunks, because the largest image PD-236 allows, 50 MiB, does not
 * fit one frame) or by one `image-error`. The raster types are the only ones served: SVG can carry script and is never sent.
 */
export const BRIDGE_IMAGE_MAX_BYTES = 50 * 1024 * 1024;
/** The bytes one `image-data` frame carries (the last frame of an image carries what is left). */
export const BRIDGE_IMAGE_CHUNK_BYTES = 512 * 1024;
/** The most frames one image takes. */
export const BRIDGE_IMAGE_MAX_CHUNKS = Math.ceil(BRIDGE_IMAGE_MAX_BYTES / BRIDGE_IMAGE_CHUNK_BYTES);
/** A frame carrying one chunk of an image. */
export const MAX_IMAGE_FRAME_CHARS = base64Length(BRIDGE_IMAGE_CHUNK_BYTES) + 4 * 1024;
export const BRIDGE_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;
export type BridgeImageType = (typeof BRIDGE_IMAGE_TYPES)[number];
/** Why native could not give the bytes: not an attachment of this note, not on this device (and not fetchable now), over the PD-236 size, not a served raster type, or any other failure. */
export const BRIDGE_IMAGE_ERRORS = ['not-attached', 'not-cached', 'too-large', 'type', 'unavailable'] as const;
export type BridgeImageError = (typeof BRIDGE_IMAGE_ERRORS)[number];

/**
 * Handwriting recognition over the bridge (Milestone 973, PD-224). The WebView holds the strokes (in the note's own document) and asks native for ML Kit's reading: one `recognize-request` carries
 * the strokes of ONE ink container as plain columns in container coordinates (no pressure: the engine does not use it) and is answered by one `recognize-result` (lines of text, or a closed
 * error word) with the same `requestId`. `recognizer-status-request` asks whether native can recognize now and is answered by `recognizer-status`, which native also sends unasked when the
 * state changes (the owner consented, the model finished downloading), so the editor re-checks its containers. Native enforces the consent (nothing is recognized or downloaded before the owner
 * accepted); the page only ever sees the four availability words of `InkRecognizerAvailability`.
 */
export const BRIDGE_RECOGNIZE_MAX_STROKES = 4_000;
/** The most points over all strokes of one request (the ink package allows 12,000 per stroke and 4,000 strokes; one frame cannot carry all of that, and a larger container is left to the Hub's fallback). */
export const BRIDGE_RECOGNIZE_MAX_TOTAL_POINTS = 200_000;
/** A frame carrying a recognition request (rounded columns of at most 200,000 points: about 25 characters a point). It stays under the state frame, the guard run before any parse. */
export const MAX_RECOGNIZE_FRAME_CHARS = 6 * 1024 * 1024;
/** A frame carrying a recognition result: at most 200 lines of 1,000 characters, 16,000 characters together, with JSON escapes, plus the stroke IDs of up to 4,000 strokes. */
export const MAX_RECOGNIZE_RESULT_FRAME_CHARS = 384 * 1024;
/** Why native could not give a reading. Closed words, never an exception text. */
export const BRIDGE_RECOGNIZE_ERRORS = ['needs-consent', 'declined', 'not-ready', 'invalid', 'too-large', 'empty', 'failed', 'timeout', 'busy', 'unavailable'] as const;
export type BridgeRecognizeError = (typeof BRIDGE_RECOGNIZE_ERRORS)[number];
/** One stroke of a recognition request: columns in container coordinates, `t` whole milliseconds since the stroke's first sample (never decreasing), `startTime` on the writing session's clock. */
export interface BridgeRecognitionStroke {
  id: string;
  x: number[];
  y: number[];
  t: number[];
  startTime: number;
}
export interface BridgeRecognizedLine {
  text: string;
  /** The strokes the line covers, when native can say. "Convert to text" needs them to know which text a selection stands for. */
  strokeIds?: string[];
}
/** The longest sentence a `notice` frame carries. */
export const BRIDGE_NOTICE_MAX_CHARS = 256;

/** The PD-164 vocabulary is `SAVE_STATES` of `save-state.ts`; the bridge carries it unchanged. */
export type BridgeSaveState = SaveState;

export const BRIDGE_ERROR_CODES = ['init-failed', 'apply-failed', 'update-too-large', 'doc-too-large', 'malformed-frame', 'unsupported-version'] as const;
export type BridgeErrorCode = (typeof BRIDGE_ERROR_CODES)[number];

/**
 * Item cards on the canvas (Milestone 993, PD-234): the canvas WebView keeps `connect-src 'none'`, so a card's preview is asked of native (`card-preview-request`, by item ID) and answered by
 * `card-preview-response`. The answer is BOUNDED data, never a document: a title of at most 200 characters, at most three tags of at most 64, the first lines of a note (at most 300 characters) OR a thumbnail
 * reference (the attachment's SHA-256, whose bytes the page then asks for with `image-request`). The states are the closed set `BRIDGE_CARD_STATES`; there is deliberately no vault state, because native never
 * answers for a vault item (the replica has none): a card the page marks as a vault card is never asked at all.
 */
export const BRIDGE_CARD_STATES = ['ready', 'trashed', 'tombstone', 'unavailable'] as const;
export type BridgeCardState = (typeof BRIDGE_CARD_STATES)[number];
/** The nine item base kinds a card can show (Milestone 1021 added the five 32-SS5 kinds, which cards had read as notes). The vault types are never a card type. */
/** The most characters of a linked item's title a `title-response` carries (native cuts a longer one). */
export const BRIDGE_LINK_TITLE_MAX_CHARS = 1024;
export const BRIDGE_CARD_TYPES = ['note', 'file', 'bookmark', 'canvas', 'task', 'journal', 'flashcard', 'person', 'event'] as const;
export type BridgeCardType = (typeof BRIDGE_CARD_TYPES)[number];
export const BRIDGE_CARD_THUMB_KINDS = ['image', 'pdf-page'] as const;
export type BridgeCardThumbKind = (typeof BRIDGE_CARD_THUMB_KINDS)[number];
export const BRIDGE_CARD_LIMITS = { titleChars: 200, maxTags: 3, tagChars: 64, textChars: 300 } as const;


export type ToEditorMessage =
  /** Open a note. `stateBase64` is the full Yjs state, or empty for a new note. */
  | { type: 'init'; itemId: string; readOnly: boolean; stateBase64: string; mode?: BridgeInitMode }
  /** A remote update (sync) the editor applies without echoing it back. */
  | { type: 'remote-update'; updateBase64: string }
  /** An ordered batch of updates (the numbered log, then the unsent local ones) applied without echo: how native, which cannot merge Yjs bytes, hands over a document. */
  | { type: 'remote-updates'; updates: string[] }
  /** A full state (a Hub rebase snapshot beyond what this editor holds) merged without echo. */
  | { type: 'remote-state'; stateBase64: string }
  /** Native has durably stored every update up to and including `seq`. */
  | { type: 'ack'; seq: number }
  | { type: 'save-state'; state: BridgeSaveState }
  | { type: 'set-read-only'; readOnly: boolean }
  /** Native asks for the full state (before the app backgrounds); the editor answers with `snapshot`. */
  | { type: 'request-snapshot' }
  | { type: 'attachment-result'; requestId: string; ok: true; url: string }
  | { type: 'attachment-result'; requestId: string; ok: false; reason: string }
  /** The active ink tool (PD-222): the native tool palette owns it; the editor needs it for the eraser and lasso gestures and to know when a pen stroke belongs to native. `color` is `auto` or `#rrggbb[aa]`. */
  | { type: 'ink-tool'; active: boolean; tool: BridgeInkTool; brush: BridgeInkBrush; size: number; color: string }
  /** A finished stroke from the wet layer: `dataBase64` is `packStrokeData` (header and codec blob). The editor commits it to `ink:<blockId>`, renders it dry and answers `ink-ack`. */
  | { type: 'ink-stroke'; blockId: string; strokeId: string; dataBase64: string; color?: string }
  /** Native dropped a stroke it had started (palm, a scroll gesture took over): the editor discards anything it staged for it. */
  | { type: 'ink-cancel'; blockId: string; strokeId: string; reason: BridgeInkCancelReason }
  /**
   * A finished stroke from the wet layer as the raw portable columns (Milestone 971): Hermes cannot import the ink package (it needs Yjs), so the WebView packs them with `packStrokeData`
   * and then commits exactly as for `ink-stroke` (same limits, same acknowledgement). Every column has `count` entries: x and y in container CSS pixels, `t` whole milliseconds since the first
   * sample (never decreasing), pressure 0 to 1, tilt 0 to PI/2 and orientation 0 to 2 PI (radians). `startTime` is epoch milliseconds. `color` is absent for `auto`.
   */
  | {
      type: 'ink-stroke-columns';
      blockId: string;
      strokeId: string;
      tool: 'pen' | 'highlighter';
      brush: BridgeInkBrush;
      size: number;
      color?: string;
      startTime: number;
      count: number;
      truncated?: boolean;
      x: number[];
      y: number[];
      t: number[];
      pressure: number[];
      tilt: number[];
      orientation: number[];
    }
  /** Eraser or lasso samples native forwards (the stylus side button held over the wet layer): container CSS pixels, relative to the ink block. The editor runs a temporary stroke eraser on them. */
  | { type: 'ink-pointer'; blockId: string; phase: BridgeInkPointerPhase; x: number[]; y: number[] }
  /** A palette action for the active ink block: undo and redo (ink history first, then text), insert an ink block, set its paper (`paper` is required then and only then), delete the lasso selection. */
  | { type: 'ink-command'; command: BridgeInkCommand; paper?: BridgeInkPaper }
  /**
   * A finished wet stroke on the canvas (Milestone 992 part B): columns exactly as `ink-stroke-columns`, but x and y are SCREEN CSS pixels from the top-left corner of the rect native drew in, `size` is the brush
   * size in canvas units, and the snapshot (`viewLeft`, `viewTop`, `viewWidth`, `viewHeight` = that rect in WebView CSS pixels; `pixelRatio`; `tx`, `ty`, `zoom` = the camera) is what native had at pen-down.
   * The page converts with `canvasWetLayerMapping` and commits ONE ink element through the canvas ink tool's commit path, then answers `canvas-ink-ack` after two animation frames or `canvas-ink-cancel`.
   */
  | {
      type: 'canvas-ink-stroke';
      strokeId: string;
      tool: 'pen' | 'highlighter';
      brush: BridgeInkBrush;
      size: number;
      color?: string;
      startTime: number;
      count: number;
      truncated?: boolean;
      x: number[];
      y: number[];
      t: number[];
      pressure: number[];
      tilt: number[];
      orientation: number[];
      viewLeft: number;
      viewTop: number;
      viewWidth: number;
      viewHeight: number;
      pixelRatio: number;
      tx: number;
      ty: number;
      zoom: number;
    }
  /** One chunk of an image's bytes (see `BRIDGE_IMAGE_CHUNK_BYTES`), answering an `image-request`. Chunks arrive in order; every chunk but the last holds exactly the chunk size, and `totalBytes` is the whole image. */
  | { type: 'image-data'; requestId: string; sha256: string; mime: BridgeImageType; index: number; count: number; totalBytes: number; dataBase64: string }
  /**
   * The bounded preview of one item for a canvas card, answering a `card-preview-request` with the same `requestId` and `itemId` (Milestone 993). `title`, `type`, `tags`, `text` and the thumbnail pair are
   * present only for `ready` (and `title`, `type`, `tags` for `trashed`); `tombstone` and `unavailable` carry none. `text` and a thumbnail never come together. A vault item is never answered.
   */
  | {
      type: 'card-preview-response';
      requestId: string;
      itemId: string;
      state: BridgeCardState;
      title?: string;
      itemType?: BridgeCardType;
      tags?: string[];
      text?: string;
      thumbKind?: BridgeCardThumbKind;
      thumbSha256?: string;
    }
  /** A toolbar action for the canvas page (Milestone 994 part B): choose a tool, undo, redo, delete or duplicate the selection, fit the canvas or zoom a step. Nothing writes while the canvas is read-only. */
  | { type: 'canvas-command'; command: BridgeCanvasCommand }
  /** The title of a linked item, answering a `title-request` with the same `requestId` and `itemId` (PD-273: a link stores no title). `title` is absent when this device cannot tell it. */
  | { type: 'title-response'; requestId: string; itemId: string; title?: string }
  /** Native cannot give the bytes of an image. */
  | { type: 'image-error'; requestId: string; reason: BridgeImageError }
  /** Insert an `image` node for an attachment that now belongs to the open note (the Add image action, after the upload): at the caret, as one undoable step. `alt` is plain text. */
  | { type: 'insert-image'; sha256: string; alt?: string }
  /** Scroll to the block with this ID and mark it for a moment (a search result for handwriting, PD-232). A block the note does not have is ignored: the note stays where it is. */
  | { type: 'scroll-to-block'; blockId: string }
  /** The reading of a `recognize-request`: lines of text, or an error word (exactly one of `lines` and `error`). */
  | { type: 'recognize-result'; requestId: string; lines?: BridgeRecognizedLine[]; error?: BridgeRecognizeError }
  /** What native can do now; answers `recognizer-status-request` and is also sent unasked when the state changes. `modelBytes` is present only when the engine reports the model's size. */
  | { type: 'recognizer-status'; state: InkRecognizerAvailability; modelBytes?: number };

export type ToNativeMessage =
  | { type: 'ready'; protocol: number }
  | { type: 'update'; seq: number; updateBase64: string; passages: BridgePassage[]; links: BridgeLink[] }
  | { type: 'snapshot'; stateBase64: string; passages: BridgePassage[]; links: BridgeLink[] }
  /** The passages and links the editor derived after it applied remote content (no edit happened, so no `update` carries them). */
  | { type: 'derived'; passages: BridgePassage[]; links: BridgeLink[] }
  | { type: 'request-attachment'; requestId: string; attachmentId: string }
  | { type: 'open-link'; targetItemId: string; targetBlockId?: string }
  | { type: 'error'; code: BridgeErrorCode; message: string }
  /** The outcome of an action the owner asked for (Convert to text): a fixed sentence native shows. It never pauses editing. */
  | { type: 'notice'; message: string }
  /** The rect of an ink container in WebView CSS pixels, reported on every scroll, zoom and layout change; `scale` is the device pixel ratio. `visible: false` means no container is under the pen. */
  | { type: 'ink-rect'; blockId: string; visible: boolean; x: number; y: number; width: number; height: number; scale: number }
  /** The stroke is committed and painted dry (two animation frames after the commit): native may remove its wet copy. */
  | { type: 'ink-ack'; blockId: string; strokeId: string }
  /** The editor refused a committed stroke (a limit, a deleted block, a read-only note): native removes the wet copy. */
  | { type: 'ink-cancel'; blockId: string; strokeId: string; reason: BridgeInkCancelReason }
  /** The canvas view's rect in WebView CSS pixels and its camera (a canvas point is at `canvas * zoom + (tx, ty)` from the rect's top-left corner), reported on every pan, zoom, scroll and layout change, rAF-throttled and only when the mapping changed. `scale` is the pixel ratio the wet view works in (device pixel ratio times page zoom). `visible: false` means the canvas is not under the pen or ink is off. */
  | { type: 'canvas-ink-rect'; visible: boolean; x: number; y: number; width: number; height: number; scale: number; tx: number; ty: number; zoom: number }
  /** The canvas stroke is committed and painted dry (two animation frames after the commit): native may remove its wet copy. */
  | { type: 'canvas-ink-ack'; strokeId: string }
  /** The page refused a canvas stroke (a limit, a read-only canvas, a camera that moved, a damaged snapshot): native removes the wet copy. */
  | { type: 'canvas-ink-cancel'; strokeId: string; reason: BridgeInkCancelReason }
  /** The document was written by a newer editor schema than this one reads (PD-223): the page opened it read-only and left it untouched. */
  | { type: 'update-required'; documentVersion: number; supportedVersion: number }
  /** An `image` node needs the bytes of an attachment of the open note (answered by `image-data` frames or an `image-error` with the same `requestId`). */
  | { type: 'image-request'; requestId: string; sha256: string }
  /** Read the handwriting of one ink container (answered by a `recognize-result` with the same `requestId`). */
  | { type: 'recognize-request'; requestId: string; blockId: string; strokes: BridgeRecognitionStroke[]; width: number; height: number }
  /** Ask whether native can recognize handwriting now (answered by a `recognizer-status`). */
  | { type: 'recognizer-status-request' }
  /** What the canvas toolbar shows (Milestone 994 part B): the current tool, whether undo and redo have anything to do, how many elements are selected and the zoom. Sent when any of them changes. */
  | { type: 'canvas-state'; tool: BridgeCanvasTool; canUndo: boolean; canRedo: boolean; selection: number; zoom: number }
  /** A canvas card needs the preview of an item (answered by a `card-preview-response` with the same `requestId`). Never sent for a vault card. */
  | { type: 'card-preview-request'; requestId: string; itemId: string }
  /** A wikilink needs the title of the item it points at (answered by a `title-response` with the same `requestId`). */
  | { type: 'title-request'; requestId: string; itemId: string };

export type BridgeMessage = ToEditorMessage | ToNativeMessage;

export type BridgeFailureReason = 'frame-too-large' | 'malformed' | 'unsupported-version' | 'unknown-type' | 'invalid-field' | 'payload-too-large';

export type BridgeParse<T> = { ok: true; message: T } | { ok: false; reason: BridgeFailureReason; detail: string };
export type BridgeEncode = { ok: true; frame: string } | { ok: false; reason: BridgeFailureReason; detail: string };

const fail = (reason: BridgeFailureReason, detail: string): { ok: false; reason: BridgeFailureReason; detail: string } => ({ ok: false, reason, detail });

type Fields = Record<string, unknown>;
type Problem = string | { oversize: string };
type Check = (value: unknown) => Problem | null;

const isRecord = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);
const isId = (value: unknown, max = 128): value is string => typeof value === 'string' && value.length > 0 && value.length <= max;

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/** Decoded size of a base64 string without decoding it, or null when it is not canonical-length base64. */
function decodedBytes(text: string): number | null {
  if (text.length % 4 !== 0 || !BASE64.test(text)) return null;
  const padding = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0;
  return (text.length / 4) * 3 - padding;
}

const bytesField = (limit: number, allowEmpty: boolean): Check => value => {
  if (typeof value !== 'string') return 'must be a base64 string';
  const size = decodedBytes(value);
  if (size === null) return 'is not valid base64';
  if (size === 0 && !allowEmpty) return 'must not be empty';
  return size > limit ? { oversize: `decodes to ${size} bytes, over the ${limit}-byte ceiling` } : null;
};

const stringField = (max: number, allowEmpty = false): Check => value =>
  typeof value === 'string' && value.length <= max && (allowEmpty || value.length > 0) ? null : `must be a string of at most ${max} characters`;
const idField: Check = value => (isId(value) ? null : 'must be a non-empty id');
const boolField: Check = value => (typeof value === 'boolean' ? null : 'must be a boolean');
const seqField: Check = value => (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? null : 'must be a non-negative integer');
const enumField = (allowed: readonly string[]): Check => value => (typeof value === 'string' && allowed.includes(value) ? null : `must be one of ${allowed.join(', ')}`);
/** An ordered list of base64 updates: each at most `each` bytes and not empty, `maxCount` at most, `total` bytes at most together. */
const bytesList = (each: number, total: number, maxCount: number): Check => value => {
  if (!Array.isArray(value)) return 'must be an array of base64 strings';
  if (value.length === 0) return 'must not be empty';
  if (value.length > maxCount) return `holds more than ${maxCount} updates`;
  let sum = 0;
  for (const item of value) {
    if (typeof item !== 'string') return 'must be an array of base64 strings';
    const size = decodedBytes(item);
    if (size === null) return 'holds text that is not valid base64';
    if (size === 0) return 'holds an empty update';
    if (size > each) return { oversize: `holds an update of ${size} bytes, over the ${each}-byte ceiling` };
    sum += size;
  }
  return sum > total ? { oversize: `decodes to ${sum} bytes together, over the ${total}-byte ceiling` } : null;
};
const finiteField = (min: number, max: number): Check => value =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? null : `must be a number from ${min} to ${max}`;
const INK_COLOR = /^(auto|#[0-9a-fA-F]{6}|#[0-9a-fA-F]{8})$/;
const inkColorField: Check = value => (typeof value === 'string' && INK_COLOR.test(value) ? null : 'must be auto, #rrggbb or #rrggbbaa');
const SHA256_HEX = /^[0-9a-f]{64}$/;
const sha256Field: Check = value => (typeof value === 'string' && SHA256_HEX.test(value) ? null : 'must be 64 lower-case hexadecimal characters');
const wholeField = (min: number, max: number): Check => value =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max ? null : `must be a whole number from ${min} to ${max}`;
const optional = (check: Check): Check => value => (value === undefined ? null : check(value));

const cardTitleField: Check = stringField(BRIDGE_CARD_LIMITS.titleChars, true);
const cardTagsField: Check = value => {
  if (!Array.isArray(value)) return 'must be an array of tags';
  if (value.length > BRIDGE_CARD_LIMITS.maxTags) return `holds more than ${BRIDGE_CARD_LIMITS.maxTags} tags`;
  return value.every(tag => typeof tag === 'string' && tag.length > 0 && tag.length <= BRIDGE_CARD_LIMITS.tagChars) ? null : `must hold tags of 1 to ${BRIDGE_CARD_LIMITS.tagChars} characters`;
};
/** What each card state may carry: the words only with `ready` (title, type, tags, then one of text and thumbnail) or `trashed` (title, type, tags); a tombstone and an unavailable answer carry nothing. */
function cardPreviewRelation(json: Fields): string | null {
  const state = json.state as BridgeCardState;
  const has = (name: string): boolean => json[name] !== undefined;
  if (state === 'tombstone' || state === 'unavailable') return ['title', 'itemType', 'tags', 'text', 'thumbKind', 'thumbSha256'].some(has) ? 'a tombstone or unavailable answer carries no content' : null;
  if (!has('title') || !has('itemType')) return '`title` and `itemType` are required with ready and trashed';
  if (has('thumbKind') !== has('thumbSha256')) return '`thumbKind` and `thumbSha256` go together';
  if (state === 'trashed') return has('text') || has('thumbKind') ? 'a trashed answer carries no body or thumbnail' : null;
  return has('text') && has('thumbKind') ? 'text and a thumbnail never come together' : null;
}

const SAMPLE_LIMIT = 1e6;
/** A column of exactly `count` finite numbers within a range (and, for `whole`, integers that never decrease). Slack past PI/2 and 2 PI covers float32 clamping on the sender. */
const columnField = (min: number, max: number, mode: 'real' | 'time' = 'real'): Check => value => {
  if (!Array.isArray(value)) return 'must be an array of numbers';
  if (value.length > BRIDGE_INK_MAX_POINTS) return `holds more than ${BRIDGE_INK_MAX_POINTS} values`;
  let previous = 0;
  for (const item of value) {
    if (typeof item !== 'number' || !Number.isFinite(item) || item < min || item > max) return `must hold numbers from ${min} to ${max}`;
    if (mode === 'time') {
      if (!Number.isInteger(item) || item < previous) return 'must hold whole milliseconds that never decrease';
      // The codec's rice escape cannot take a huge gap between two samples, and no pen stays down and silent for ten minutes.
      if (item - previous > BRIDGE_INK_MAX_SAMPLE_GAP_MS) return `must not have a gap over ${BRIDGE_INK_MAX_SAMPLE_GAP_MS} ms between samples`;
      previous = item;
    }
  }
  return null;
};
const pointerColumn: Check = value => {
  if (!Array.isArray(value)) return 'must be an array of numbers';
  if (value.length > BRIDGE_INK_MAX_POINTER_SAMPLES) return `holds more than ${BRIDGE_INK_MAX_POINTER_SAMPLES} values`;
  return value.every(item => typeof item === 'number' && Number.isFinite(item) && Math.abs(item) <= SAMPLE_LIMIT) ? null : `must hold numbers within +-${SAMPLE_LIMIT}`;
};
const cameraZoomField: Check = finiteField(BRIDGE_CANVAS_ZOOM_MIN, BRIDGE_CANVAS_ZOOM_MAX);
const cameraShiftField: Check = finiteField(-BRIDGE_CANVAS_MAX_TRANSLATION, BRIDGE_CANVAS_MAX_TRANSLATION);
const canvasPixelRatioField: Check = finiteField(0.1, BRIDGE_CANVAS_MAX_PIXEL_RATIO);
const countField: Check = value => (typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= BRIDGE_INK_MAX_POINTS ? null : `must be a whole number from 1 to ${BRIDGE_INK_MAX_POINTS}`);

const RECOGNITION_STROKE_KEYS = ['id', 'x', 'y', 't', 'startTime'];
/** The strokes of a recognition request: bounded in count, points per stroke and points in total, equal columns, whole non-decreasing times. */
const recognitionStrokesField: Check = value => {
  if (!Array.isArray(value)) return 'must be an array of strokes';
  if (value.length === 0) return 'must not be empty';
  if (value.length > BRIDGE_RECOGNIZE_MAX_STROKES) return `holds more than ${BRIDGE_RECOGNIZE_MAX_STROKES} strokes`;
  const xs = columnField(-SAMPLE_LIMIT, SAMPLE_LIMIT);
  const ts = columnField(0, 2 ** 31 - 1, 'time');
  const ids = new Set<string>();
  let total = 0;
  for (const stroke of value) {
    if (!isRecord(stroke)) return 'holds a stroke that is not an object';
    for (const key of Object.keys(stroke)) if (!RECOGNITION_STROKE_KEYS.includes(key)) return 'holds a stroke with an unknown field';
    if (!isId(stroke.id, RECOGNITION_LIMITS.maxStrokeIdChars) || ids.has(stroke.id)) return 'holds a stroke without a distinct id';
    ids.add(stroke.id);
    if (typeof stroke.startTime !== 'number' || !Number.isFinite(stroke.startTime) || stroke.startTime < 0 || stroke.startTime > 1e15) return 'holds a stroke with a bad start time';
    for (const column of [xs(stroke.x), xs(stroke.y), ts(stroke.t)]) if (column !== null) return `holds a stroke whose column ${column}`;
    const n = (stroke.x as unknown[]).length;
    if (n === 0 || (stroke.y as unknown[]).length !== n || (stroke.t as unknown[]).length !== n) return 'holds a stroke whose columns are empty or unequal';
    total += n;
    if (total > BRIDGE_RECOGNIZE_MAX_TOTAL_POINTS) return `holds more than ${BRIDGE_RECOGNIZE_MAX_TOTAL_POINTS} points`;
  }
  return null;
};
const recognitionSideField: Check = value => (typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 1e6 ? null : 'must be a number above 0 and at most 1000000');
/** The lines of a recognition result: bounded by the record's own limits, plain strings only. */
const recognizedLinesField: Check = value => {
  if (!Array.isArray(value)) return 'must be an array of lines';
  if (value.length > RECOGNITION_LIMITS.maxLines) return `holds more than ${RECOGNITION_LIMITS.maxLines} lines`;
  let total = 0;
  let ids = 0;
  for (const line of value) {
    if (!isRecord(line) || Object.keys(line).some(key => key !== 'text' && key !== 'strokeIds')) return 'holds a line that is not { text, strokeIds? }';
    if (line.strokeIds !== undefined) {
      if (!Array.isArray(line.strokeIds) || (ids += line.strokeIds.length) > BRIDGE_RECOGNIZE_MAX_STROKES) return `names more than ${BRIDGE_RECOGNIZE_MAX_STROKES} strokes`;
      if (!line.strokeIds.every(id => typeof id === 'string' && id.length > 0 && id.length <= RECOGNITION_LIMITS.maxStrokeIdChars)) return 'holds a stroke id that is not text';
    }
    if (typeof line.text !== 'string' || line.text.length > RECOGNITION_LIMITS.maxLineChars) return `holds a line that is not text of at most ${RECOGNITION_LIMITS.maxLineChars} characters`;
    total += line.text.length;
  }
  return total > RECOGNITION_LIMITS.maxTotalChars ? `holds more than ${RECOGNITION_LIMITS.maxTotalChars} characters` : null;
};

/** The chunk's own size is bounded by the frame, so a chunk is checked against the whole image's size: every chunk but the last is exactly the chunk size. */
function imageChunkRelation(json: Fields): string | null {
  const count = json.count as number;
  const index = json.index as number;
  const total = json.totalBytes as number;
  if (index >= count) return '`index` must be below `count`';
  if (count !== Math.ceil(total / BRIDGE_IMAGE_CHUNK_BYTES)) return '`count` does not match `totalBytes`';
  const expected = index === count - 1 ? total - index * BRIDGE_IMAGE_CHUNK_BYTES : BRIDGE_IMAGE_CHUNK_BYTES;
  const size = decodedBytes(json.dataBase64 as string);
  return size === expected ? null : `chunk ${index} must hold ${expected} bytes, not ${size}`;
}

const PASSAGE_TEXT_MAX = BRIDGE_DERIVED_ALLOWANCE_BYTES;

function passagesCheck(value: unknown): string | null {
  if (!Array.isArray(value)) return 'must be an array';
  for (const passage of value) {
    if (!isRecord(passage) || !isId(passage.blockId) || typeof passage.text !== 'string' || passage.text.length > PASSAGE_TEXT_MAX) return 'holds an invalid passage';
    if (typeof passage.fieldKind !== 'string' || !(PASSAGE_FIELD_KINDS as readonly string[]).includes(passage.fieldKind)) return 'holds an unknown passage kind';
  }
  return null;
}

function linksCheck(value: unknown): string | null {
  if (!Array.isArray(value)) return 'must be an array';
  for (const link of value) {
    if (!isRecord(link) || !isId(link.blockId) || !isId(link.targetItemId)) return 'holds an invalid link';
    if (link.targetBlockId !== undefined && !isId(link.targetBlockId)) return 'holds an invalid link target block';
    if (link.label !== undefined && typeof link.label !== 'string') return 'holds an invalid link label';
  }
  return null;
}

interface Shape {
  fields: Record<string, Check>;
  /** Largest frame, in characters, this message type may occupy. */
  maxChars: number;
  /** Refuse a frame that carries a field the shape does not declare (the ink messages, new in protocol 2). */
  strict?: boolean;
  /** Checks that relate fields to each other, run after every field passed (column lengths, a conditional field). */
  relate?: (json: Fields) => string | null;
}

const control = (fields: Record<string, Check>): Shape => ({ fields, maxChars: MAX_CONTROL_FRAME_CHARS });
const strictControl = (fields: Record<string, Check>): Shape => ({ fields, maxChars: MAX_CONTROL_FRAME_CHARS, strict: true });
const update = (fields: Record<string, Check>): Shape => ({ fields, maxChars: MAX_UPDATE_FRAME_CHARS });
const state = (fields: Record<string, Check>): Shape => ({ fields, maxChars: MAX_STATE_FRAME_CHARS });

const TO_EDITOR: Record<string, Shape> = {
  init: state({ itemId: idField, readOnly: boolField, stateBase64: bytesField(BRIDGE_STATE_CEILING_BYTES, true), mode: optional(enumField(BRIDGE_INIT_MODES)) }),
  'remote-update': update({ updateBase64: bytesField(BRIDGE_UPDATE_CEILING_BYTES, false) }),
  'remote-updates': state({ updates: bytesList(BRIDGE_UPDATE_CEILING_BYTES, BRIDGE_STATE_CEILING_BYTES, BRIDGE_MAX_BATCH_UPDATES) }),
  'remote-state': state({ stateBase64: bytesField(BRIDGE_STATE_CEILING_BYTES, false) }),
  ack: control({ seq: seqField }),
  'save-state': control({ state: enumField(SAVE_STATES) }),
  'set-read-only': control({ readOnly: boolField }),
  'request-snapshot': control({}),
  'attachment-result': control({ requestId: idField, ok: boolField, url: stringField(2048), reason: stringField(512) }),
  'ink-tool': strictControl({ active: boolField, tool: enumField(BRIDGE_INK_TOOLS), brush: enumField(BRIDGE_INK_BRUSHES), size: finiteField(0.1, 256), color: inkColorField }),
  'ink-stroke': {
    fields: { blockId: idField, strokeId: idField, dataBase64: bytesField(BRIDGE_INK_STROKE_MAX_BYTES, false), color: optional(inkColorField) },
    maxChars: MAX_INK_FRAME_CHARS,
    strict: true,
  },
  'ink-cancel': strictControl({ blockId: idField, strokeId: idField, reason: enumField(BRIDGE_INK_CANCEL_REASONS) }),
  'ink-stroke-columns': {
    fields: {
      blockId: idField,
      strokeId: idField,
      tool: enumField(['pen', 'highlighter']),
      brush: enumField(BRIDGE_INK_BRUSHES),
      size: finiteField(0.1, 256),
      color: optional(inkColorField),
      startTime: finiteField(0, 1e15),
      count: countField,
      truncated: optional(boolField),
      x: columnField(-SAMPLE_LIMIT, SAMPLE_LIMIT),
      y: columnField(-SAMPLE_LIMIT, SAMPLE_LIMIT),
      t: columnField(0, 2 ** 31 - 1, 'time'),
      pressure: columnField(0, 1),
      tilt: columnField(0, 1.5709),
      orientation: columnField(0, 6.2833),
    },
    maxChars: MAX_INK_COLUMNS_FRAME_CHARS,
    strict: true,
    relate: json => (['x', 'y', 't', 'pressure', 'tilt', 'orientation'] as const).every(name => (json[name] as unknown[]).length === json.count) ? null : 'every column must hold exactly `count` values',
  },
  'ink-pointer': {
    fields: { blockId: idField, phase: enumField(BRIDGE_INK_POINTER_PHASES), x: pointerColumn, y: pointerColumn },
    maxChars: MAX_INK_POINTER_FRAME_CHARS,
    strict: true,
    relate: json => ((json.x as unknown[]).length === (json.y as unknown[]).length ? null : 'x and y must hold the same number of values'),
  },
  'ink-command': {
    fields: { command: enumField(BRIDGE_INK_COMMANDS), paper: optional(enumField(BRIDGE_INK_PAPERS)) },
    maxChars: MAX_CONTROL_FRAME_CHARS,
    strict: true,
    relate: json => ((json.command === 'set-paper') === (json.paper !== undefined) ? null : '`paper` is required for set-paper and for nothing else'),
  },
  'canvas-ink-stroke': {
    fields: {
      strokeId: idField,
      tool: enumField(['pen', 'highlighter']),
      brush: enumField(BRIDGE_INK_BRUSHES),
      size: finiteField(BRIDGE_CANVAS_BRUSH_MIN, BRIDGE_CANVAS_BRUSH_MAX),
      color: optional(inkColorField),
      startTime: finiteField(0, 1e15),
      count: countField,
      truncated: optional(boolField),
      x: columnField(-SAMPLE_LIMIT, SAMPLE_LIMIT),
      y: columnField(-SAMPLE_LIMIT, SAMPLE_LIMIT),
      t: columnField(0, 2 ** 31 - 1, 'time'),
      pressure: columnField(0, 1),
      tilt: columnField(0, 1.5709),
      orientation: columnField(0, 6.2833),
      viewLeft: finiteField(-1e6, 1e6),
      viewTop: finiteField(-1e6, 1e6),
      viewWidth: finiteField(1e-3, 1e6),
      viewHeight: finiteField(1e-3, 1e6),
      pixelRatio: canvasPixelRatioField,
      tx: cameraShiftField,
      ty: cameraShiftField,
      zoom: cameraZoomField,
    },
    maxChars: MAX_CANVAS_INK_FRAME_CHARS,
    strict: true,
    relate: json => (['x', 'y', 't', 'pressure', 'tilt', 'orientation'] as const).every(name => (json[name] as unknown[]).length === json.count) ? null : 'every column must hold exactly `count` values',
  },
  'image-data': {
    fields: {
      requestId: idField,
      sha256: sha256Field,
      mime: enumField(BRIDGE_IMAGE_TYPES),
      index: wholeField(0, BRIDGE_IMAGE_MAX_CHUNKS - 1),
      count: wholeField(1, BRIDGE_IMAGE_MAX_CHUNKS),
      totalBytes: wholeField(1, BRIDGE_IMAGE_MAX_BYTES),
      dataBase64: bytesField(BRIDGE_IMAGE_CHUNK_BYTES, false),
    },
    maxChars: MAX_IMAGE_FRAME_CHARS,
    strict: true,
    relate: imageChunkRelation,
  },
  'card-preview-response': {
    fields: {
      requestId: idField,
      itemId: idField,
      state: enumField(BRIDGE_CARD_STATES),
      title: optional(cardTitleField),
      itemType: optional(enumField(BRIDGE_CARD_TYPES)),
      tags: optional(cardTagsField),
      text: optional(stringField(BRIDGE_CARD_LIMITS.textChars, true)),
      thumbKind: optional(enumField(BRIDGE_CARD_THUMB_KINDS)),
      thumbSha256: optional(sha256Field),
    },
    maxChars: MAX_CONTROL_FRAME_CHARS,
    strict: true,
    relate: cardPreviewRelation,
  },
  'canvas-command': strictControl({ command: enumField(BRIDGE_CANVAS_COMMANDS) }),
  'title-response': strictControl({ requestId: idField, itemId: idField, title: optional(stringField(BRIDGE_LINK_TITLE_MAX_CHARS, true)) }),
  'image-error': strictControl({ requestId: idField, reason: enumField(BRIDGE_IMAGE_ERRORS) }),
  'insert-image': strictControl({ sha256: sha256Field, alt: optional(stringField(1000, true)) }),
  'scroll-to-block': strictControl({ blockId: idField }),
  'recognize-result': {
    fields: { requestId: idField, lines: optional(recognizedLinesField), error: optional(enumField(BRIDGE_RECOGNIZE_ERRORS)) },
    maxChars: MAX_RECOGNIZE_RESULT_FRAME_CHARS,
    strict: true,
    relate: json => ((json.lines === undefined) === (json.error === undefined) ? 'must carry exactly one of `lines` and `error`' : null),
  },
  'recognizer-status': strictControl({ state: enumField(RECOGNIZER_AVAILABILITIES), modelBytes: optional(wholeField(0, 2 ** 40)) }),
};

const TO_NATIVE: Record<string, Shape> = {
  ready: control({ protocol: seqField }),
  update: update({ seq: seqField, updateBase64: bytesField(BRIDGE_UPDATE_CEILING_BYTES, false), passages: passagesCheck, links: linksCheck }),
  snapshot: state({ stateBase64: bytesField(BRIDGE_STATE_CEILING_BYTES, false), passages: passagesCheck, links: linksCheck }),
  // Derived data of a whole document can exceed the allowance an update frame carries, so it gets the state-frame limit.
  derived: state({ passages: passagesCheck, links: linksCheck }),
  'request-attachment': control({ requestId: idField, attachmentId: idField }),
  'open-link': control({ targetItemId: idField, targetBlockId: optional(idField) }),
  error: control({ code: enumField(BRIDGE_ERROR_CODES), message: stringField(2048, true) }),
  notice: strictControl({ message: stringField(BRIDGE_NOTICE_MAX_CHARS, true) }),
  'ink-rect': strictControl({ blockId: idField, visible: boolField, x: finiteField(-1e6, 1e6), y: finiteField(-1e6, 1e6), width: finiteField(0, 1e6), height: finiteField(0, 1e6), scale: finiteField(0.1, 16) }),
  'ink-ack': strictControl({ blockId: idField, strokeId: idField }),
  'ink-cancel': strictControl({ blockId: idField, strokeId: idField, reason: enumField(BRIDGE_INK_CANCEL_REASONS) }),
  'canvas-ink-rect': strictControl({
    visible: boolField, x: finiteField(-1e6, 1e6), y: finiteField(-1e6, 1e6), width: finiteField(0, 1e6), height: finiteField(0, 1e6), scale: canvasPixelRatioField, tx: cameraShiftField, ty: cameraShiftField, zoom: cameraZoomField,
  }),
  'canvas-ink-ack': strictControl({ strokeId: idField }),
  'canvas-ink-cancel': strictControl({ strokeId: idField, reason: enumField(BRIDGE_INK_CANCEL_REASONS) }),
  'update-required': strictControl({ documentVersion: seqField, supportedVersion: seqField }),
  'image-request': strictControl({ requestId: idField, sha256: sha256Field }),
  'recognize-request': {
    fields: { requestId: idField, blockId: idField, strokes: recognitionStrokesField, width: recognitionSideField, height: recognitionSideField },
    maxChars: MAX_RECOGNIZE_FRAME_CHARS,
    strict: true,
  },
  'recognizer-status-request': strictControl({}),
  'card-preview-request': strictControl({ requestId: idField, itemId: idField }),
  'title-request': strictControl({ requestId: idField, itemId: idField }),
  'canvas-state': strictControl({ tool: enumField(BRIDGE_CANVAS_TOOLS), canUndo: boolField, canRedo: boolField, selection: wholeField(0, BRIDGE_CANVAS_MAX_SELECTION), zoom: cameraZoomField }),
};

function parseFrame<T>(raw: unknown, shapes: Record<string, Shape>): BridgeParse<T> {
  if (typeof raw !== 'string') return fail('malformed', 'a frame is a string');
  // Guard on the raw length before any parse: no frame, of any type, exceeds the full-state frame.
  if (raw.length > MAX_STATE_FRAME_CHARS) return fail('frame-too-large', `${raw.length} characters`);
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return fail('malformed', 'not JSON');
  }
  if (!isRecord(json)) return fail('malformed', 'a frame is an object');
  if (json.v !== BRIDGE_PROTOCOL_VERSION) return fail('unsupported-version', `protocol ${String(json.v)}, this build speaks ${BRIDGE_PROTOCOL_VERSION}`);
  const type = json.type;
  if (typeof type !== 'string' || !Object.prototype.hasOwnProperty.call(shapes, type)) return fail('unknown-type', String(type));
  const shape = shapes[type]!;
  if (raw.length > shape.maxChars) return fail('frame-too-large', `${type} frame of ${raw.length} characters, limit ${shape.maxChars}`);
  for (const [name, check] of Object.entries(shape.fields)) {
    // An attachment result carries `url` only when it succeeded and `reason` only when it failed.
    if (type === 'attachment-result' && ((name === 'url' && json.ok !== true) || (name === 'reason' && json.ok !== false))) continue;
    const problem = check(json[name]);
    if (problem === null) continue;
    return typeof problem === 'string' ? fail('invalid-field', `${type}.${name} ${problem}`) : fail('payload-too-large', `${type}.${name} ${problem.oversize}`);
  }
  if (shape.strict) {
    for (const key of Object.keys(json)) {
      if (key !== 'v' && key !== 'type' && !Object.prototype.hasOwnProperty.call(shape.fields, key)) return fail('invalid-field', `${type}.${key} is not a field of this message`);
    }
  }
  const related = shape.relate?.(json);
  if (related) return fail('invalid-field', `${type} ${related}`);
  const { v: _version, ...message } = json;
  return { ok: true, message: message as unknown as T };
}

/** Parse a frame the editor received from native. Never throws. */
export const parseToEditor = (raw: unknown): BridgeParse<ToEditorMessage> => parseFrame<ToEditorMessage>(raw, TO_EDITOR);
/** Parse a frame native received from the editor. Never throws. */
export const parseToNative = (raw: unknown): BridgeParse<ToNativeMessage> => parseFrame<ToNativeMessage>(raw, TO_NATIVE);

function encodeFrame(message: BridgeMessage, shapes: Record<string, Shape>): BridgeEncode {
  const frame = JSON.stringify({ v: BRIDGE_PROTOCOL_VERSION, ...message });
  // Encoding validates by parsing back, so a sender can never emit a frame its peer would refuse.
  const parsed = parseFrame<BridgeMessage>(frame, shapes);
  return parsed.ok ? { ok: true, frame } : parsed;
}

export const encodeToEditor = (message: ToEditorMessage): BridgeEncode => encodeFrame(message, TO_EDITOR);
export const encodeToNative = (message: ToNativeMessage): BridgeEncode => encodeFrame(message, TO_NATIVE);

export function updateMessage(seq: number, update: Uint8Array, derived: BridgeDerived): ToNativeMessage {
  return { type: 'update', seq, updateBase64: bytesToBase64(update), passages: derived.passages, links: derived.links };
}

export function snapshotMessage(state: Uint8Array, derived: BridgeDerived): ToNativeMessage {
  return { type: 'snapshot', stateBase64: bytesToBase64(state), passages: derived.passages, links: derived.links };
}

/** The bytes of a validated message field. Call only on a message that came out of a parser. */
export const bytesOf = (base64: string): Uint8Array => base64ToBytes(base64);
