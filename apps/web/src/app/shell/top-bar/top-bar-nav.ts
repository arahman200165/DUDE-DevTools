/** The slice of the Navigation API the bar needs (Chromium and Electron); absent elsewhere, where Back and Forward simply stay enabled. */
interface NavigationLike extends EventTarget {
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
}

export function navigationApi(): NavigationLike | null {
  const candidate = (globalThis as { navigation?: NavigationLike }).navigation;
  return candidate && typeof candidate.canGoBack === 'boolean' ? candidate : null;
}
