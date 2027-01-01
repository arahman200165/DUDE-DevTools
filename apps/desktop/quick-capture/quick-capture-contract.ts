import { CAPTURE_DRAFT_FILES_MAX, CAPTURE_KEY_RE, CAPTURE_DRAFT_REMARK_MAX, CAPTURE_DRAFT_TEXT_MAX_CHARS, isCaptureSourcePath, isCaptureUrl } from '@dude-devtools/contracts';
import type { CaptureQueueState, CaptureStatus } from '@dude-devtools/contracts';

/**
 * The quick-capture window's IPC contract (32-SS3, Milestone 901, PD-188): channel names, payload types and the strict parsers main applies to everything the window's renderer
 * sends. Pure (no `electron` import), so the sandboxed preload, main and the specs share one definition, and a renderer built later (the capture page) types against it.
 *
 * Trust model. The page in the window is the least trusted code in the app: it renders the owner's clipboard and typed text, and it is a drop target for files. It can call
 * ONLY the functions `quick-capture-preload.ts` exposes as `window.quickCapture`; it never holds `ipcRenderer`. It cannot name a file: a path reaches main only
 * (a) from the preload's `webUtils.getPathForFile` on a real dropped `File`, or (b) from a native file dialog opened by main. Main turns either into an opaque, single-use,
 * ten-minute GRANT bound to this window, and `submit` takes grant ids, never paths. A hostile page that guesses an id, replays an old one, or sends a path gets a refusal.
 */

export const QUICK_CAPTURE_CHANNELS = {
  /** renderer -> main (send): the page has loaded and can receive `shown`. */
  ready: 'dude:quickCapture:ready',
  /** renderer -> main (invoke): `{ draft, grants }` -> a save result. */
  submit: 'dude:quickCapture:submit',
  /** renderer -> main (invoke): hide the window (Esc and blur do the same in main). */
  hide: 'dude:quickCapture:hide',
  /** renderer -> main (invoke): `paths` the preload resolved from dropped `File`s -> grants. */
  attach: 'dude:quickCapture:attach',
  /** renderer -> main (invoke): open the native file dialog -> grants. */
  pick: 'dude:quickCapture:pick',
  /** renderer -> main (invoke): forget a grant (the owner removed an attachment). */
  release: 'dude:quickCapture:release',
  /** renderer -> main (invoke): the capture queue's status (blocked reason, counts). */
  status: 'dude:quickCapture:status',
  /** renderer -> main (invoke): the last few captures with their save state (the "Recent captures" list). */
  recent: 'dude:quickCapture:recent',
  /** renderer -> main (invoke): the owner's Retry on a failed capture. */
  retry: 'dude:quickCapture:retry',
  /** renderer -> main (invoke): show DUDE-DevTools at the SaveSphere inbox. */
  openInbox: 'dude:quickCapture:openInbox',
  /** main -> renderer: the window was summoned; carries the clipboard text as an OFFER. */
  shown: 'dude:quickCapture:shown',
  /** main -> renderer: the queue's status changed. */
  statusChanged: 'dude:quickCapture:statusChanged',
  /** main window -> main (invoke): summon the window (the palette command). */
  open: 'dude:quickCapture:open',
  /** main window -> main (invoke): the hotkey binding and whether it registered. */
  getHotkey: 'dude:quickCapture:getHotkey',
  /** main window -> main (invoke): change the hotkey (`null` turns it off). */
  setHotkey: 'dude:quickCapture:setHotkey',
} as const;

export const QUICK_CAPTURE_DEFAULT_ACCELERATOR = 'Control+Alt+N';
/** Grants live this long and are single use. */
export const QUICK_CAPTURE_GRANT_TTL_MS = 10 * 60_000;
export const QUICK_CAPTURE_GRANTS_MAX = 50;
export const QUICK_CAPTURE_GRANT_RE = /^[A-Za-z0-9_-]{16,64}$/;

export type QuickCaptureResult<T> = { readonly ok: true; readonly result: T } | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } };

/** One file the owner attached (dropped or picked): the opaque grant plus what the window may show. Never a path. */
export interface QuickCaptureAttachment { readonly grantId: string; readonly name: string; readonly size: number }

export interface QuickCaptureAttachResult { readonly attachments: readonly QuickCaptureAttachment[]; /** Folders, missing files and anything that is not a regular file. */ readonly skipped: number }

/** What the window shows when it is summoned. `clipboardText` is an offer ("Paste from clipboard"), never sent by itself; null when the clipboard holds no text or too much. */
export interface QuickCaptureShown {
  readonly clipboardText: string | null;
  readonly status: CaptureStatus | null;
  /** True when the global hotkey is not registered (a conflict): the page may say so. */
  readonly hotkeyProblem: boolean;
  /** The app's resolved appearance axes (`data-*` attribute to value: accent, density, sizes, ...); absent until the app has reported them. */
  readonly appearance?: Readonly<Record<string, string>>;
}

/** How many captures the window lists. */
export const QUICK_CAPTURE_RECENT_MAX = 5;

/** One row of the window's "Recent captures" list: what the owner may see about a capture (a short preview, never a staged path). */
export interface QuickCaptureRecent {
  readonly key: string;
  readonly state: CaptureQueueState;
  /** A closed code while the capture is failing or failed (`refused`, `too-large`, ...). */
  readonly errorCode: string | null;
  readonly createdAt: string;
  readonly title: string | null;
  readonly textPreview: string | null;
  readonly url: string | null;
  readonly fileCount: number;
}

export interface QuickCaptureSubmitRequest {
  readonly draft: { readonly text?: string; readonly url?: string; readonly remark?: string };
  readonly grants: readonly string[];
}

/** The save result the window gets: the capture is `locally-saved` already. `message` says why it is not uploading yet, when it is not. */
export interface QuickCaptureSaved { readonly key: string; readonly state: 'locally-saved'; readonly ackMs: number; readonly fileCount: number; readonly message: string | null }

/** The API the capture page sees as `window.quickCapture` (exposed by `quick-capture-preload.ts`). */
export interface QuickCaptureApi {
  ready(): void;
  submit(request: QuickCaptureSubmitRequest): Promise<QuickCaptureResult<QuickCaptureSaved>>;
  /** Pass the dropped `File` objects: the preload resolves their paths itself. */
  attachDropped(files: readonly unknown[]): Promise<QuickCaptureResult<QuickCaptureAttachResult>>;
  pickFiles(): Promise<QuickCaptureResult<QuickCaptureAttachResult>>;
  release(grantId: string): Promise<QuickCaptureResult<{ readonly released: boolean }>>;
  hide(): Promise<QuickCaptureResult<{ readonly hidden: true }>>;
  status(): Promise<QuickCaptureResult<CaptureStatus>>;
  /** The newest few captures with their save state (`QUICK_CAPTURE_RECENT_MAX`), saved ones included. */
  recent(): Promise<QuickCaptureResult<readonly QuickCaptureRecent[]>>;
  /** Retry a failed capture (its key comes from `recent()`). */
  retry(key: string): Promise<QuickCaptureResult<{ readonly retried: boolean }>>;
  /** Show the DUDE-DevTools window at the SaveSphere inbox. */
  openInbox(): Promise<QuickCaptureResult<{ readonly opened: boolean }>>;
  onShown(callback: (shown: QuickCaptureShown) => void): () => void;
  onStatusChanged(callback: (status: CaptureStatus) => void): () => void;
}

// ---- Strict parsers (main side) -----------------------------------------------------------------------------------------------------------

export type Parsed<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly message: string };
const bad = (message: string): { ok: false; message: string } => ({ ok: false, message });
const isPlain = (v: unknown): v is Record<string, unknown> => {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};
const closed = (v: unknown, keys: readonly string[]): Record<string, unknown> | null => (isPlain(v) && Object.keys(v).every((k) => keys.includes(k)) ? v : null);

/** `submit(request)`: exactly one plain `{ draft: { text?, url?, remark? }, grants? }`. Whether it carries anything is the Agent's decision (`empty`). */
export function parseQuickSubmit(args: readonly unknown[]): Parsed<QuickCaptureSubmitRequest> {
  if (args.length !== 1) return bad('Invalid request.');
  const o = closed(args[0], ['draft', 'grants']);
  if (o === null) return bad('Expected { draft, grants? }.');
  const d = closed(o['draft'], ['text', 'url', 'remark']);
  if (d === null) return bad('Expected a draft of { text?, url?, remark? }.');
  const draft: { text?: string; url?: string; remark?: string } = {};
  if (d['text'] !== undefined) {
    if (typeof d['text'] !== 'string' || d['text'].length > CAPTURE_DRAFT_TEXT_MAX_CHARS) return bad('The text is too long.');
    draft.text = d['text'];
  }
  if (d['url'] !== undefined) {
    if (!isCaptureUrl(d['url'])) return bad('The link must be an http or https address.');
    draft.url = d['url'];
  }
  if (d['remark'] !== undefined) {
    if (typeof d['remark'] !== 'string' || d['remark'].length > CAPTURE_DRAFT_REMARK_MAX) return bad('The remark is too long.');
    draft.remark = d['remark'];
  }
  const grants = o['grants'] ?? [];
  if (!Array.isArray(grants) || grants.length > CAPTURE_DRAFT_FILES_MAX || !grants.every((g): g is string => typeof g === 'string' && QUICK_CAPTURE_GRANT_RE.test(g))) return bad('Invalid attachments.');
  if (new Set(grants).size !== grants.length) return bad('Invalid attachments.');
  return { ok: true, value: { draft, grants: [...grants] } };
}

/** `attach(paths)`: exactly one array of at most 50 absolute local paths (shape only; main checks each is a regular file). */
export function parseAttachPaths(args: readonly unknown[]): Parsed<string[]> {
  if (args.length !== 1) return bad('Invalid request.');
  const paths = args[0];
  if (!Array.isArray(paths) || paths.length === 0 || paths.length > QUICK_CAPTURE_GRANTS_MAX || !paths.every(isCaptureSourcePath)) return bad('Invalid files.');
  return { ok: true, value: [...paths] };
}

export function parseGrantId(args: readonly unknown[]): Parsed<string> {
  if (args.length !== 1 || typeof args[0] !== 'string' || !QUICK_CAPTURE_GRANT_RE.test(args[0])) return bad('Invalid attachment.');
  return { ok: true, value: args[0] };
}

/** `retry(key)`: exactly one capture key. */
export function parseCaptureKey(args: readonly unknown[]): Parsed<string> {
  if (args.length !== 1 || typeof args[0] !== 'string' || !CAPTURE_KEY_RE.test(args[0])) return bad('Invalid capture.');
  return { ok: true, value: args[0] };
}

const MODIFIERS = new Set(['command', 'cmd', 'control', 'ctrl', 'commandorcontrol', 'cmdorctrl', 'alt', 'option', 'altgr', 'shift', 'super', 'meta']);
const KEY_RE = /^(?:[A-Z0-9]|F(?:[1-9]|1[0-9]|2[0-4])|Space|Tab|Backspace|Delete|Insert|Return|Enter|Up|Down|Left|Right|Home|End|PageUp|PageDown|Plus|[-=,./;'`[\]\\])$/i;

/** A global accelerator: one or more modifiers and one key (`Control+Alt+N`). A bare key is refused (it would steal that key from every app). At most 100 characters. */
export function isValidAccelerator(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 100) return false;
  const parts = value.split('+');
  const key = parts.pop() ?? '';
  // `Control++` has an empty last part and a '+' key: the only accepted way to bind plus is the name `Plus`.
  if (parts.length === 0 || !parts.every((m) => MODIFIERS.has(m.toLowerCase()))) return false;
  return KEY_RE.test(key);
}

export function parseHotkeyArgs(args: readonly unknown[]): Parsed<string | null> {
  if (args.length !== 1) return bad('Invalid request.');
  if (args[0] === null) return { ok: true, value: null };
  return isValidAccelerator(args[0]) ? { ok: true, value: args[0] } : bad('That is not a valid shortcut.');
}
