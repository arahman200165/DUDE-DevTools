/** Fixed values of the canvas model (PD-233). Changing a key or a limit changes stored data or merge behaviour. */
import { INK_LIMITS } from '@dude-devtools/savesphere-ink';

/** The name of the `Y.Map` of elements in a `canvas` document. */
export const ELEMENTS_MAP = 'elements';

export const ELEMENT_KINDS = ['ink', 'text', 'shape', 'connector', 'image', 'card', 'frame'] as const;

/**
 * The keys of an element entry (a nested `Y.Map`). They are stored data: change them only additively (old replicas read the
 * same documents). Ink entries use the same `d`, `c` and `x` keys as an ink store entry.
 */
export const ENTRY_KEYS = {
  /** kind */
  kind: 'k',
  /** fractional z-index (string) */
  z: 'z',
  /** transform: two numbers (a translation) or six; absent means identity */
  transform: 'x',
  width: 'w',
  height: 'h',
  /** style object, replaced as a whole (last writer wins) */
  style: 's',
  /** data: for ink the PD-219 stroke blob (`Uint8Array`), otherwise a plain object */
  data: 'd',
  /** ink colour (`auto` when absent) */
  color: 'c',
  /** frame parent ID */
  parent: 'p',
  /** text: the `Y.XmlFragment` */
  fragment: 'f',
  /** connector start and end bindings, `{ id, a? }` or null */
  bindA: 'ba',
  bindB: 'bb',
  /** connector free end points `[x, y]`, used while an end is unbound or its target is gone */
  pointA: 'pa',
  pointB: 'pb',
  /** ink: the shape a snapped stroke was fitted to (`line`, `arrow`, `rectangle`, `ellipse`, `triangle`), as `h` in the ink store (Milestone 992, additive) */
  shapeHint: 'h',
  /** ink: the ID of the `image` element this stroke annotates (its overlay): it moves, scales and is deleted with that image (Milestone 992, additive) */
  overlay: 'o',
} as const;

export const CANVAS_LIMITS = {
  /** A hard cap on elements per canvas (PD-233: about 1.9 MiB, a 2x margin for tombstones, history and larger ink). */
  maxElements: 10_000,
  /** Elements in one transaction (a paste, an import or a duplicated frame). */
  maxElementsPerTransaction: 300,
  /** A transaction that holds only ink may carry this many elements (ink elements are small). */
  maxInkPerTransaction: 350,
  /** Encoded ink in one canvas, counted as the sum over ink elements of the blob bytes plus `inkByteOverhead` (as for notes, PD-219). */
  maxEncodedInkBytes: 3 * 1024 * 1024,
  /** Bytes counted per ink element on top of its blob. */
  inkByteOverhead: INK_LIMITS.strokeByteOverhead,
  /** The PD-161 document ceiling, kept for the `canvas` kind. */
  maxDocBytes: 4 * 1024 * 1024,
  /** A longer stroke is split into pieces, as in PD-219. */
  maxPointsPerStroke: INK_LIMITS.maxPointsPerStroke,
  /** The longest element ID. */
  maxIdLength: 128,
} as const;

/** The closed set of error codes (the editor maps each to a message and, for the limits, to "Continue in a new canvas"). */
export const CANVAS_ERROR_CODES = [
  'too-many-elements',
  'batch-too-large',
  'too-much-encoded-ink',
  'doc-too-large',
  'stroke-too-long',
  'invalid-element',
  'invalid-transform',
  'invalid-order-key',
  'duplicate-id',
  'unknown-element',
  'invalid-parent',
  'frame-cycle',
  'document-gc-off',
] as const;

/** Culling thresholds (PD-233): under 2 px on screen an element is one filled rectangle; text and cards under 36 px are placeholders. */
export const CULL_THRESHOLDS = {
  dotPx: 2,
  placeholderPx: 36,
} as const;

/** The zoom range of the infinite canvas (10 % to 800 %). */
export const ZOOM_RANGE = { min: 0.1, max: 8 } as const;
