/** jsdom globals for the real Tiptap editor. Must be the first import of a probe that mounts one. */
// Node 22.12 has no zstd in zlib; jsdom's undici binds it at load. Stub it: nothing here fetches.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const zlib = require('node:zlib') as Record<string, unknown>;
zlib['createZstdDecompress'] ??= () => undefined;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { JSDOM } = require('jsdom') as typeof import('jsdom');
const dom = new JSDOM('<!doctype html><body></body>', { pretendToBeVisual: true });
for (const key of ['window', 'document', 'navigator', 'Node', 'Element', 'HTMLElement', 'HTMLAnchorElement', 'DocumentFragment', 'MutationObserver', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'DOMParser', 'Text', 'Range', 'Event', 'KeyboardEvent', 'MouseEvent']) {
  const value = (dom.window as unknown as Record<string, unknown>)[key];
  if (value !== undefined) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
}
export {};
