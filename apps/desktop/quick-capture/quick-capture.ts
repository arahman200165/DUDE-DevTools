import { BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, screen } from 'electron';
import type { IpcMainEvent, IpcMainInvokeEvent } from 'electron';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CAPTURE_DRAFT_TEXT_MAX_CHARS } from '@dude-devtools/contracts';
import type { CaptureQueueEntry, CaptureStatus, CaptureSubmitResult } from '@dude-devtools/contracts';
import { loadNativeAppearance } from '../appearance-bridge';
import { loadDoc, saveDoc } from '../device-store/device-docs';
import { DeviceStoreError } from '../device-store/agent-host';
import type { DeviceStoreHost } from '../device-store/agent-host';
import { getDeviceStoreHost } from '../device-store/store-client';
import { createGrantStore } from './quick-capture-grants';
import type { GrantStore } from './quick-capture-grants';
import {
  QUICK_CAPTURE_CHANNELS, QUICK_CAPTURE_DEFAULT_ACCELERATOR, QUICK_CAPTURE_RECENT_MAX, parseAttachPaths, parseCaptureKey, parseGrantId, parseHotkeyArgs, parseQuickSubmit,
} from './quick-capture-contract';
import type { QuickCaptureAttachResult, QuickCaptureRecent, QuickCaptureResult, QuickCaptureSaved, QuickCaptureShown } from './quick-capture-contract';

/**
 * The quick-capture window (32-SS3, Milestone 901, PD-188): a small frameless, always-on-top, taskbar-less window that is created hidden, shown by the global hotkey
 * (default `Control+Alt+N`), the tray's "Quick capture" and the main window's palette command, and hidden again by Esc, by losing focus or by a successful save. It takes typed text, a
 * pasted link or dropped and picked files, and saves them to the inbox through the Device Agent's capture queue (channel `quick`) without asking for a destination.
 *
 * Security: the same `webPreferences` as the main window (`contextIsolation`, no `nodeIntegration`, `sandbox`) with its OWN preload that exposes only the `QuickCaptureApi`; the page is a
 * local file (`quick-capture.html`, no remote content, a strict meta CSP) and its navigation, new windows and webviews are all denied. Every IPC call is accepted only from this
 * window's top frame at that page, takes an exact arity, is parsed by `quick-capture-contract.ts` and never carries a path (files are opaque, single-use, ten-minute grants).
 * The clipboard text is OFFERED to the page when it is summoned and is never sent without the owner pressing Enter.
 *
 * The window is not a second app window: `BrowserWindow.getAllWindows()[0]` stays the main window (this one is created after it and destroyed when it closes).
 */

export const QUICK_CAPTURE_HOTKEY_DOC = 'quick-capture-hotkey';
const WIDTH = 560;
const HEIGHT = 480;

export interface QuickCaptureHotkeyStatus {
  readonly accelerator: string | null;
  readonly registered: boolean;
  readonly error: 'registration-failed' | 'invalid-accelerator' | null;
}

/** Legacy-style decoder for the persisted binding: `{ accelerator: string | null }`. */
export function decodeQuickCaptureBinding(raw: unknown): { accelerator: string | null } | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = (raw as { accelerator?: unknown }).accelerator;
  return value === null || typeof value === 'string' ? { accelerator: value } : null;
}

let win: BrowserWindow | null = null;
let creating: Promise<BrowserWindow> | null = null;
let rendererReady = false;
let pendingShown: QuickCaptureShown | null = null;
let suppressBlur = false;
let mainWindowRef: BrowserWindow | null = null;
let hostRef: () => DeviceStoreHost | null = getDeviceStoreHost;
let openInboxRef: (() => void) | null = null;
let handlersRegistered = false;
let hotkey: QuickCaptureHotkeyStatus = { accelerator: null, registered: false, error: null };
const grants: GrantStore = createGrantStore();

/** The page the window loads. `__dirname` is `dist/electron` (esbuild's outdir); the build script puts the page next to the preload in `quick-capture/`. */
export const quickCapturePagePath = (): string => join(__dirname, 'quick-capture', 'quick-capture.html');
const quickCapturePreloadPath = (): string => join(__dirname, 'quick-capture', 'quick-capture-preload.js');

const normalizeUrl = (value: string): string | null => {
  try { return decodeURIComponent(new URL(value).pathname).toLowerCase(); } catch { return null; }
};
/** True for the quick-capture page itself (a `file:` URL whose path is the page, compared case-insensitively because Windows drive letters differ). */
export function isQuickCapturePage(url: string): boolean {
  try {
    if (new URL(url).protocol !== 'file:') return false;
  } catch { return false; }
  const a = normalizeUrl(url);
  return a !== null && a === normalizeUrl(pathToFileURL(quickCapturePagePath()).href);
}

const fail = (code: string, message: string): QuickCaptureResult<never> => ({ ok: false, error: { code, message } });

// ---- The window --------------------------------------------------------------------------------------------------------------------------------

function positionWindow(window: BrowserWindow): void {
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const area = display.workArea;
  const width = Math.min(WIDTH, area.width);
  const height = Math.min(HEIGHT, area.height);
  window.setBounds({ x: area.x + Math.floor((area.width - width) / 2), y: area.y + Math.max(0, Math.floor((area.height - height) / 3)), width, height });
}

function flushShown(): void {
  if (win === null || win.isDestroyed() || !rendererReady || pendingShown === null) return;
  win.webContents.send(QUICK_CAPTURE_CHANNELS.shown, pendingShown);
  pendingShown = null;
}

async function createWindow(): Promise<BrowserWindow> {
  const appearance = await loadNativeAppearance();
  const window = new BrowserWindow({
    width: WIDTH,
    height: HEIGHT,
    show: false,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    title: 'DUDE-DevTools Quick Capture',
    backgroundColor: appearance.background,
    webPreferences: {
      preload: quickCapturePreloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  window.setMenuBarVisibility?.(false);
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  // A file dropped on the page would otherwise navigate the window to it; the page is the only document this window ever shows.
  window.webContents.on('will-navigate', (event) => { event.preventDefault(); });
  window.webContents.on('will-attach-webview', (event) => { event.preventDefault(); });
  window.webContents.on('did-start-loading', () => { rendererReady = false; });
  // Esc hides even if the page's own script failed to load.
  window.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'Escape') { event.preventDefault(); hideQuickCapture(); }
  });
  window.on('blur', () => { if (!suppressBlur) hideQuickCapture(); });
  window.on('closed', () => {
    if (win === window) win = null;
    rendererReady = false;
    pendingShown = null;
    grants.clear();
  });
  await window.loadFile(quickCapturePagePath());
  return window;
}

async function ensureWindow(): Promise<BrowserWindow> {
  if (win !== null && !win.isDestroyed()) return win;
  creating ??= createWindow().then((created) => { win = created; return created; }).finally(() => { creating = null; });
  return creating;
}

/** Creates the window hidden ahead of the first hotkey press, so the press shows it at once. Never throws. */
export async function prewarmQuickCapture(): Promise<void> {
  try { await ensureWindow(); } catch { /* it is created again on the first summon */ }
}

async function statusOrNull(): Promise<CaptureStatus | null> {
  try { return (await hostRef()?.call('capture.status', {}, { timeoutMs: 2_000 })) ?? null; } catch { return null; }
}

/** Shows the window, focused, with the clipboard text offered. Safe to call while it is already visible. */
export async function summonQuickCapture(): Promise<void> {
  let window: BrowserWindow;
  try { window = await ensureWindow(); } catch { return; }
  if (window.isDestroyed()) return;
  grants.clear();
  let clipboardText: string | null = null;
  try {
    const text = await clipboard.readText();
    clipboardText = text.trim() !== '' && text.length <= CAPTURE_DRAFT_TEXT_MAX_CHARS ? text : null;
  } catch { clipboardText = null; }
  let appearance: Readonly<Record<string, string>> | undefined;
  try { appearance = (await loadNativeAppearance()).attributes; } catch { appearance = undefined; }
  pendingShown = { clipboardText, status: await statusOrNull(), hotkeyProblem: hotkey.accelerator !== null && !hotkey.registered, ...(appearance ? { appearance } : {}) };
  positionWindow(window);
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
  flushShown();
}

export function hideQuickCapture(): void {
  grants.clear();
  pendingShown = null;
  if (win !== null && !win.isDestroyed() && win.isVisible()) win.hide();
}

/** Destroys the window (the main window closed, or the app is quitting). */
export function destroyQuickCapture(): void {
  const window = win;
  win = null;
  rendererReady = false;
  pendingShown = null;
  grants.clear();
  if (window !== null && !window.isDestroyed()) window.destroy();
}

// ---- The global hotkey -----------------------------------------------------------------------------------------------------------------------

function tryRegister(accelerator: string): QuickCaptureHotkeyStatus {
  try {
    if (globalShortcut.register(accelerator, () => { void summonQuickCapture(); })) return { accelerator, registered: true, error: null };
    return { accelerator, registered: false, error: 'registration-failed' };
  } catch {
    return { accelerator, registered: false, error: 'invalid-accelerator' };
  }
}

export const getQuickCaptureHotkey = (): QuickCaptureHotkeyStatus => hotkey;

/**
 * Registers the persisted hotkey (default `Control+Alt+N`) before any window exists. A conflict (another app owns the shortcut) or an unusable stored value does NOT throw and is not
 * dropped from disk: the status says `registered: false` with the reason, the window's "hotkey problem" flag is raised and Settings lets the owner choose another. The binding is
 * unregistered at quit by main's `unregisterAllHotkeys` (and by `destroyQuickCapture`'s caller).
 */
export async function registerQuickCaptureHotkey(): Promise<QuickCaptureHotkeyStatus> {
  const stored = await loadDoc(QUICK_CAPTURE_HOTKEY_DOC, decodeQuickCaptureBinding, { accelerator: QUICK_CAPTURE_DEFAULT_ACCELERATOR });
  hotkey = stored.accelerator === null ? { accelerator: null, registered: false, error: null } : tryRegister(stored.accelerator);
  if (hotkey.accelerator !== null && !hotkey.registered) console.warn('[quick-capture] The global shortcut could not be registered; another application may own it.');
  return hotkey;
}

/**
 * Changes the hotkey. The new shortcut is registered BEFORE the old one is released, so a conflict keeps the previous binding and answers `registration-failed`. `null` turns it off.
 * Returns the resulting status or a refusal code.
 */
export async function setQuickCaptureHotkey(next: string | null): Promise<{ ok: true } | { ok: false; error: 'registration-failed' | 'invalid-accelerator' | 'persistence-failed' }> {
  if (next !== null && hotkey.registered && hotkey.accelerator === next) return { ok: true };
  const previous = hotkey;
  let candidate: QuickCaptureHotkeyStatus = { accelerator: null, registered: false, error: null };
  if (next !== null) {
    candidate = tryRegister(next);
    if (!candidate.registered) return { ok: false, error: candidate.error ?? 'registration-failed' };
  }
  try {
    await saveDoc(QUICK_CAPTURE_HOTKEY_DOC, { accelerator: next });
  } catch {
    if (next !== null) globalShortcut.unregister(next);
    return { ok: false, error: 'persistence-failed' };
  }
  if (previous.registered && previous.accelerator !== null && previous.accelerator !== next) globalShortcut.unregister(previous.accelerator);
  hotkey = candidate;
  return { ok: true };
}

/** Releases the hotkey. */
export function unregisterQuickCaptureHotkey(): void {
  if (hotkey.registered && hotkey.accelerator !== null) { try { globalShortcut.unregister(hotkey.accelerator); } catch { /* quitting */ } }
  hotkey = { ...hotkey, registered: false };
}

// ---- IPC -------------------------------------------------------------------------------------------------------------------------------------

type Event = IpcMainEvent | IpcMainInvokeEvent;

/** The sender is this window's top frame, and that frame is the capture page. */
function fromQuickWindow(event: Event): boolean {
  if (win === null || win.isDestroyed() || event.sender !== win.webContents) return false;
  const frame = (event as { senderFrame?: { url?: string } | null }).senderFrame;
  return frame === undefined || frame === null || (typeof frame.url === 'string' && isQuickCapturePage(frame.url));
}

const fromMainWindow = (event: Event): boolean => mainWindowRef !== null && !mainWindowRef.isDestroyed() && event.sender === mainWindowRef.webContents;

async function describeAttachments(paths: readonly string[]): Promise<QuickCaptureAttachResult> {
  const attachments = [];
  let skipped = 0;
  for (const p of paths) {
    const granted = await grants.add(p);
    if (granted === null) skipped += 1;
    else attachments.push(granted);
  }
  return { attachments, skipped };
}

async function submit(args: unknown[]): Promise<QuickCaptureResult<QuickCaptureSaved>> {
  const parsed = parseQuickSubmit(args);
  if (!parsed.ok) return fail('bad-request', parsed.message);
  const { draft, grants: ids } = parsed.value;
  const paths = grants.resolve(ids);
  if (paths === null) return fail('stale-attachment', 'An attached file is no longer available. Attach it again.');
  const host = hostRef();
  if (!host) return fail('unavailable', 'The device agent is not running.');
  try {
    const result: CaptureSubmitResult = await host.call('capture.submit', { channel: 'quick', ...draft, ...(paths.length > 0 ? { paths } : {}) }, { timeoutMs: 10 * 60_000 });
    grants.consume(ids);
    return { ok: true, result: { key: result.key, state: result.state, ackMs: result.ackMs, fileCount: result.fileCount, message: result.message } };
  } catch (error) {
    if (error instanceof DeviceStoreError) return fail(error.code, error.message);
    return fail('internal', 'The capture could not be saved.');
  }
}

/** What the "Recent captures" list may show of one queue entry: a short preview and a state, never a staged path or an id of an item. */
export function toQuickRecent(entry: CaptureQueueEntry): QuickCaptureRecent {
  return {
    key: entry.key, state: entry.state, errorCode: entry.errorCode, createdAt: entry.createdAt, title: entry.title, textPreview: entry.textPreview, url: entry.url, fileCount: entry.files.length,
  };
}

async function recent(): Promise<QuickCaptureResult<QuickCaptureRecent[]>> {
  const h = hostRef();
  if (!h) return fail('unavailable', 'The device agent is not running.');
  try {
    const entries = await h.call('capture.list', { states: ['locally-saved', 'pending-upload', 'saved-to-hub', 'failed'], limit: QUICK_CAPTURE_RECENT_MAX }, { timeoutMs: 5_000 });
    return { ok: true, result: entries.slice(0, QUICK_CAPTURE_RECENT_MAX).map(toQuickRecent) };
  } catch (error) {
    return error instanceof DeviceStoreError ? fail(error.code, error.message) : fail('internal', 'The recent captures are not available.');
  }
}

async function retry(args: unknown[]): Promise<QuickCaptureResult<{ retried: boolean }>> {
  const parsed = parseCaptureKey(args);
  if (!parsed.ok) return fail('bad-request', parsed.message);
  const h = hostRef();
  if (!h) return fail('unavailable', 'The device agent is not running.');
  try { return { ok: true, result: await h.call('capture.retry', { key: parsed.value }, { timeoutMs: 5_000 }) }; } catch (error) {
    return error instanceof DeviceStoreError ? fail(error.code, error.message) : fail('internal', 'The capture could not be retried.');
  }
}

/**
 * Registers the window's IPC (once) and ties its life to the main window. The handlers are installed for the app's lifetime and look the window up on each call, so the window
 * can be created, hidden and recreated freely.
 */
export function registerQuickCaptureHandlers(mainWindow: BrowserWindow, host: () => DeviceStoreHost | null = getDeviceStoreHost, openInbox: (() => void) | null = null): void {
  mainWindowRef = mainWindow;
  hostRef = host;
  openInboxRef = openInbox;
  mainWindow.on('closed', () => { mainWindowRef = null; destroyQuickCapture(); });

  host()?.onEvent?.((frame) => {
    if (frame.event !== 'capture.changed') return;
    if (win !== null && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(QUICK_CAPTURE_CHANNELS.statusChanged, frame.status);
  });

  if (handlersRegistered) return;
  handlersRegistered = true;

  ipcMain.on(QUICK_CAPTURE_CHANNELS.ready, (event) => {
    if (!fromQuickWindow(event)) return;
    rendererReady = true;
    flushShown();
  });
  ipcMain.handle(QUICK_CAPTURE_CHANNELS.submit, async (event, ...args: unknown[]) => (fromQuickWindow(event) ? submit(args) : fail('forbidden', 'forbidden')));
  ipcMain.handle(QUICK_CAPTURE_CHANNELS.hide, (event, ...args: unknown[]) => {
    if (!fromQuickWindow(event)) return fail('forbidden', 'forbidden');
    if (args.length !== 0) return fail('bad-request', 'Invalid request.');
    hideQuickCapture();
    return { ok: true, result: { hidden: true } };
  });
  ipcMain.handle(QUICK_CAPTURE_CHANNELS.attach, async (event, ...args: unknown[]) => {
    if (!fromQuickWindow(event)) return fail('forbidden', 'forbidden');
    const parsed = parseAttachPaths(args);
    if (!parsed.ok) return fail('bad-request', parsed.message);
    return { ok: true, result: await describeAttachments(parsed.value) };
  });
  ipcMain.handle(QUICK_CAPTURE_CHANNELS.pick, async (event, ...args: unknown[]) => {
    if (!fromQuickWindow(event)) return fail('forbidden', 'forbidden');
    if (args.length !== 0) return fail('bad-request', 'Invalid request.');
    const window = win;
    if (window === null || window.isDestroyed()) return fail('unavailable', 'The window is closed.');
    // The dialog takes the focus; without this the blur handler would hide the window under it.
    suppressBlur = true;
    try {
      const picked = await dialog.showOpenDialog(window, { properties: ['openFile', 'multiSelections'] });
      if (picked.canceled) return { ok: true, result: { attachments: [], skipped: 0 } };
      return { ok: true, result: await describeAttachments(picked.filePaths) };
    } finally {
      suppressBlur = false;
      if (!window.isDestroyed()) window.focus();
    }
  });
  ipcMain.handle(QUICK_CAPTURE_CHANNELS.release, (event, ...args: unknown[]) => {
    if (!fromQuickWindow(event)) return fail('forbidden', 'forbidden');
    const parsed = parseGrantId(args);
    return parsed.ok ? { ok: true, result: { released: grants.release(parsed.value) } } : fail('bad-request', parsed.message);
  });
  ipcMain.handle(QUICK_CAPTURE_CHANNELS.status, async (event, ...args: unknown[]) => {
    if (!fromQuickWindow(event)) return fail('forbidden', 'forbidden');
    if (args.length !== 0) return fail('bad-request', 'Invalid request.');
    const h = hostRef();
    if (!h) return fail('unavailable', 'The device agent is not running.');
    try { return { ok: true, result: await h.call('capture.status', {}, { timeoutMs: 5_000 }) }; } catch (error) {
      return error instanceof DeviceStoreError ? fail(error.code, error.message) : fail('internal', 'The status is not available.');
    }
  });

  ipcMain.handle(QUICK_CAPTURE_CHANNELS.recent, async (event, ...args: unknown[]) => {
    if (!fromQuickWindow(event)) return fail('forbidden', 'forbidden');
    return args.length === 0 ? recent() : fail('bad-request', 'Invalid request.');
  });
  ipcMain.handle(QUICK_CAPTURE_CHANNELS.retry, async (event, ...args: unknown[]) => (fromQuickWindow(event) ? retry(args) : fail('forbidden', 'forbidden')));
  ipcMain.handle(QUICK_CAPTURE_CHANNELS.openInbox, (event, ...args: unknown[]) => {
    if (!fromQuickWindow(event)) return fail('forbidden', 'forbidden');
    if (args.length !== 0) return fail('bad-request', 'Invalid request.');
    if (openInboxRef === null) return { ok: true, result: { opened: false } };
    hideQuickCapture();
    openInboxRef();
    return { ok: true, result: { opened: true } };
  });

  // The DUDE-DevTools window's own surface: the palette command and Settings. Sender-checked against the main window.
  ipcMain.handle(QUICK_CAPTURE_CHANNELS.open, async (event, ...args: unknown[]) => {
    if (!fromMainWindow(event)) return { ok: false, error: 'unauthorized' };
    if (args.length !== 0) return { ok: false, error: 'bad-request' };
    await summonQuickCapture();
    return { ok: true };
  });
  ipcMain.handle(QUICK_CAPTURE_CHANNELS.getHotkey, (event) => (fromMainWindow(event) ? hotkey : { accelerator: null, registered: false, error: null }));
  ipcMain.handle(QUICK_CAPTURE_CHANNELS.setHotkey, async (event, ...args: unknown[]) => {
    if (!fromMainWindow(event)) return { ok: false, error: 'unauthorized' };
    const parsed = parseHotkeyArgs(args);
    if (!parsed.ok) return { ok: false, error: 'invalid-accelerator' };
    return setQuickCaptureHotkey(parsed.value);
  });
}

/** Specs only: forgets module state so a spec starts clean. */
export function resetQuickCaptureForTesting(): void {
  win = null; creating = null; rendererReady = false; pendingShown = null; suppressBlur = false; mainWindowRef = null; hostRef = getDeviceStoreHost; openInboxRef = null; handlersRegistered = false;
  hotkey = { accelerator: null, registered: false, error: null };
  grants.clear();
}
