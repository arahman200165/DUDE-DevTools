/** Apply before loading a sample implementation or creating any app service. */
export function restrictSampleBrowser(hubOrigin?: string): void {
  const policy = document.createElement('meta');
  policy.httpEquiv = 'Content-Security-Policy';
  const connect = hubOrigin ? `blob: ${hubOrigin} ${hubOrigin.replace(/^https:/, 'wss:').replace(/^http:/, 'ws:')}` : 'blob:';
  // Same-origin images (the brand logo, bundled assets) are the app's own files; remote origins stay blocked in both modes.
  const imageSources = "'self' blob: data:";
  policy.content = `connect-src ${connect}; form-action 'none'; object-src 'none'; frame-src blob: data:; img-src ${imageSources}; font-src 'self' data:; style-src 'self' 'unsafe-inline'; media-src blob: data:; script-src 'self' blob: 'wasm-unsafe-eval'; worker-src 'self' blob:`;
  document.head.append(policy);

  // Router links use the hash strategy in sample sessions. Block browser navigation that would drop the session identity.
  const navigation = (event: MouseEvent): void => {
    const link = event.composedPath().find((target): target is HTMLAnchorElement => target instanceof HTMLAnchorElement);
    if (!link?.href) return;
    const destination = new URL(link.href);
    const current = new URL(location.href);
    destination.hash = '';
    current.hash = '';
    if (link.hasAttribute('download') || link.target === '_blank' || destination.href !== current.href || event.type === 'auxclick' || event.ctrlKey || event.metaKey || event.shiftKey) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  };
  window.addEventListener('click', navigation, true);
  window.addEventListener('auxclick', navigation, true);
  window.addEventListener('storage', (event) => event.stopImmediatePropagation(), true);

  Object.defineProperties(window, {
    open: { value: () => null, writable: false, configurable: false },
    showSaveFilePicker: { value: undefined, writable: false, configurable: false },
    caches: { value: undefined, writable: false, configurable: false },
    BroadcastChannel: { value: undefined, writable: false, configurable: false },
  });
  Object.defineProperties(navigator, {
    serviceWorker: { value: undefined, writable: false, configurable: false },
    storage: { value: undefined, writable: false, configurable: false },
  });
}
