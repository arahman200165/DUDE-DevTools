import type { ThemeColors } from '@dude-devtools/savesphere-canvas/engine';

/** The design tokens the canvas draws with, read from the document root (each is a CSS custom property of the active theme). A missing token falls back to the system text colour, never a literal. */
const TOKENS = { fg: '--color-text', muted: '--color-text-muted', accent: '--color-accent', bg: '--color-bg', surface: '--color-panel-elevated', border: '--color-border' } as const;

export function readCanvasColors(root: HTMLElement = document.documentElement): ThemeColors {
  const styles = getComputedStyle(root);
  const read = (name: string): string => styles.getPropertyValue(name).trim() || 'CanvasText';
  return { fg: read(TOKENS.fg), muted: read(TOKENS.muted), accent: read(TOKENS.accent), bg: read(TOKENS.bg), surface: read(TOKENS.surface), border: read(TOKENS.border) };
}

/** The theme foreground as `#rrggbb`, for the wet stroke (an `auto` ink colour follows the theme, and the 2D context needs a parseable colour: a token may be `oklch()`). */
export function inkAutoColor(fg: string, doc: Document = document): string {
  try {
    const ctx = doc.createElement('canvas').getContext('2d');
    if (ctx === null) return '#000000';
    ctx.fillStyle = '#000000';
    ctx.fillStyle = fg;
    const v = String(ctx.fillStyle);
    if (/^#[0-9a-f]{6}$/i.test(v)) return v;
    const m = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(v);
    return m ? '#' + [m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, '0')).join('') : '#000000';
  } catch {
    return '#000000';
  }
}
