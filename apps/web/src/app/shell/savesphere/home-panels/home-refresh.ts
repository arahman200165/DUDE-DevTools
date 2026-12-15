import { HOME_REFRESH_MS } from './home-structure-model';

/**
 * Keeps a lazy Home panel (and the reminders bell) fresh while it is on screen: `refresh` runs when the window regains focus or the page becomes visible, and on a 60-second tick only while the page is visible. Nothing
 * runs while the page is hidden. Returns the function that stops it. The caller reads once on its own when it mounts (nothing is read before a panel exists).
 */
export function watchWhileVisible(refresh: () => void, intervalMs: number = HOME_REFRESH_MS): () => void {
  const run = (): void => {
    if (document.visibilityState === 'visible') refresh();
  };
  const timer = setInterval(run, intervalMs);
  document.addEventListener('visibilitychange', run);
  window.addEventListener('focus', run);
  return () => {
    clearInterval(timer);
    document.removeEventListener('visibilitychange', run);
    window.removeEventListener('focus', run);
  };
}
