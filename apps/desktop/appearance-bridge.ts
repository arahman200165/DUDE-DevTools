import { ipcMain, nativeTheme, type BrowserWindow } from 'electron';
import { loadDoc, saveDoc } from './device-store/device-docs';
import tokens from "../web/src/styles/theme/theme-tokens.json";

export type NativeAppearanceMode = 'dark' | 'light';
export interface NativeAppearance {
  readonly mode: NativeAppearanceMode;
  readonly background: string;
  /** The resolved appearance axes (`data-*` attribute to value), which the quick-capture page applies to itself (Milestone 1106). */
  readonly attributes?: Readonly<Record<string, string>>;
}
export type AppearanceSetResult = { readonly ok: true } | { readonly ok: false; readonly error: string };

/** Default window background before the renderer reports one: `bases.dark.standard.bg` in theme-tokens.json. */
export const DEFAULT_NATIVE_APPEARANCE: NativeAppearance = {
  mode: 'dark',
  background: (tokens as { bases: { dark: { standard: { bg: string } } } }).bases.dark.standard.bg,
};

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

const AXIS_VALUES = new Map<string, readonly string[]>(
  Object.values((tokens as unknown as { axes: Record<string, { attr: string; values: string[] }> }).axes).map((axis) => [axis.attr, axis.values]),
);

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

/** Strict validation: a plain object with `mode`, `background` and optionally `attributes` (only known axes and values). Anything else is null. */
export function parseNativeAppearance(value: unknown): NativeAppearance | null {
  if (!isPlainObject(value)) return null;
  const keys = Object.keys(value);
  const hasAttributes = keys.includes('attributes');
  if (keys.length !== (hasAttributes ? 3 : 2) || !keys.includes('mode') || !keys.includes('background')) return null;
  const { mode, background, attributes } = value;
  if (mode !== 'dark' && mode !== 'light') return null;
  if (typeof background !== 'string' || !HEX_COLOR.test(background)) return null;
  if (!hasAttributes) return { mode, background };
  if (!isPlainObject(attributes)) return null;
  const known = Object.entries(attributes).every(([name, entry]) => typeof entry === 'string' && AXIS_VALUES.get(name)?.includes(entry) === true);
  return known ? { mode, background, attributes: { ...(attributes as Record<string, string>) } } : null;
}

interface ThemeTarget { themeSource: 'system' | 'light' | 'dark' }

export interface AppearanceBridgeDeps {
  readonly nativeTheme?: ThemeTarget;
  readonly persist?: (appearance: NativeAppearance) => void | Promise<void>;
}

/** Last good appearance from the device store (or the dark default). Call before creating the window. */
export async function loadNativeAppearance(): Promise<NativeAppearance> {
  return loadDoc('native-appearance', parseNativeAppearance, DEFAULT_NATIVE_APPEARANCE);
}

/** Applies the native theme source before any window paints, so there is no light/dark flash. */
export function applyNativeThemeSource(appearance: NativeAppearance, target: ThemeTarget = nativeTheme): void {
  target.themeSource = appearance.mode;
}

async function persistToDisk(appearance: NativeAppearance): Promise<void> {
  await saveDoc('native-appearance', appearance);
}

/**
 * `dude:appearance:set` -- syncs Electron's native theme (title bar, menus, scrollbars) and the
 * window background with the renderer's resolved appearance. Main validates the payload and only
 * accepts requests from this window's own webContents. The last good pair is persisted so the next
 * launch creates the window with the right background before the renderer loads.
 */
export function registerAppearanceBridge(window: BrowserWindow, deps: AppearanceBridgeDeps = {}): void {
  const theme = deps.nativeTheme ?? nativeTheme;
  const persist = deps.persist ?? persistToDisk;
  ipcMain.handle('dude:appearance:set', async (event, payload: unknown): Promise<AppearanceSetResult> => {
    if (event.sender !== window.webContents) return { ok: false, error: 'Request rejected.' };
    const appearance = parseNativeAppearance(payload);
    if (!appearance) return { ok: false, error: 'invalid appearance' };
    theme.themeSource = appearance.mode;
    window.setBackgroundColor(appearance.background);
    try { await persist(appearance); } catch { /* Persistence is best-effort; the live sync already applied. */ }
    return { ok: true };
  });
}
