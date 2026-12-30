import type { ThemeColors } from '@dude-devtools/savesphere-canvas/engine';

/** The design tokens the canvas draws with, read from the document root (each is a CSS custom property of the active theme). A missing token falls back to the system text colour, never a literal. */
const TOKENS = { fg: '--color-text', muted: '--color-text-muted', accent: '--color-accent', bg: '--color-bg', surface: '--color-panel-elevated', border: '--color-border' } as const;

export function readCanvasColors(root: HTMLElement = document.documentElement): ThemeColors {
  const styles = getComputedStyle(root);
  const read = (name: string): string => styles.getPropertyValue(name).trim() || 'CanvasText';
  return { fg: read(TOKENS.fg), muted: read(TOKENS.muted), accent: read(TOKENS.accent), bg: read(TOKENS.bg), surface: read(TOKENS.surface), border: read(TOKENS.border) };
}
