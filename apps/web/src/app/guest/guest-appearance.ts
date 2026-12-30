/**
 * The guest app's appearance: the system preferences only, as the theme tokens' `data-*` attributes on `<html>` (32-SS6, Milestone 1063). It reads and writes no storage: the guest app shares the owner
 * app's origin, so the owner's saved appearance is neither used nor touched.
 */
const PREFERENCES: ReadonlyArray<readonly [query: string, attribute: string, value: string]> = [
  ['(prefers-color-scheme: light)', 'data-theme', 'light'],
  ['(prefers-contrast: more)', 'data-contrast', 'high'],
  ['(prefers-reduced-motion: reduce)', 'data-motion', 'reduce'],
];

export function followSystemAppearance(win: Pick<Window, 'matchMedia' | 'document'>): void {
  if (typeof win.matchMedia !== 'function') return;
  const root = win.document.documentElement;
  for (const [query, attribute, value] of PREFERENCES) {
    const media = win.matchMedia(query);
    const apply = (): void => void (media.matches ? root.setAttribute(attribute, value) : root.removeAttribute(attribute));
    apply();
    media.addEventListener?.('change', apply);
  }
}
