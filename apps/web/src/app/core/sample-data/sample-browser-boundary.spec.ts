import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { restrictSampleBrowser } from './sample-browser-boundary';

describe('restrictSampleBrowser', () => {
  let fakeWindow: EventTarget;
  let fakeNavigator: object;
  const original = { open: vi.fn(() => ({}) as Window), caches: {}, BroadcastChannel: class {}, showSaveFilePicker: () => undefined };

  const policy = (): HTMLMetaElement | null => document.head.querySelector('meta[http-equiv="Content-Security-Policy"]');

  /** The function replaces globals with non-configurable ones, so run it against stand-ins and leave the real window intact. */
  beforeEach(() => {
    fakeWindow = Object.assign(new EventTarget(), original);
    // Like the real Window and Navigator, these are accessors rather than writable data properties.
    Object.defineProperty(fakeWindow, 'caches', { get: () => ({}), configurable: true });
    fakeNavigator = Object.defineProperties({}, {
      serviceWorker: { get: () => ({}), configurable: true },
      storage: { get: () => ({}), configurable: true },
    });
    vi.stubGlobal('window', fakeWindow);
    vi.stubGlobal('navigator', fakeNavigator);
  });

  afterEach(() => {
    policy()?.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function click(type: 'click' | 'auxclick', path: EventTarget[], init: MouseEventInit = {}): MouseEvent {
    const event = new MouseEvent(type, { cancelable: true, ...init });
    Object.defineProperty(event, 'composedPath', { value: () => path });
    fakeWindow.dispatchEvent(event);
    return event;
  }

  function link(href: string, attributes: Record<string, string> = {}): HTMLAnchorElement {
    const anchor = document.createElement('a');
    anchor.setAttribute('href', href);
    for (const [name, value] of Object.entries(attributes)) anchor.setAttribute(name, value);
    return anchor;
  }

  describe('content security policy', () => {
    it('without a Hub only allows blob: connections, same-origin images and no remote origins', () => {
      restrictSampleBrowser();
      const meta = policy();
      expect(meta).not.toBeNull();
      const content = meta!.content;
      expect(content).toContain('connect-src blob:;');
      expect(content).toContain("img-src 'self' blob: data:;");
      expect(content).toContain("form-action 'none'");
      expect(content).toContain("object-src 'none'");
      expect(content).toContain('frame-src blob: data:');
      expect(content).toContain("script-src 'self' blob: 'wasm-unsafe-eval'");
      expect(content).toContain("worker-src 'self' blob:");
      expect(content).not.toMatch(/https?:|wss?:/);
    });

    it('with an https Hub origin allows that origin and its wss: twin, and same-origin images', () => {
      restrictSampleBrowser('https://hub.example:8443');
      const content = policy()!.content;
      expect(content).toContain('connect-src blob: https://hub.example:8443 wss://hub.example:8443;');
      expect(content).toContain("img-src 'self' blob: data:;");
    });

    it('maps an http loopback Hub origin to ws:', () => {
      restrictSampleBrowser('http://127.0.0.1:7777');
      expect(policy()!.content).toContain('connect-src blob: http://127.0.0.1:7777 ws://127.0.0.1:7777;');
    });
  });

  describe('browser API blocks', () => {
    it('makes window.open inert and removes the file picker, Cache API, BroadcastChannel, service workers and storage manager', () => {
      restrictSampleBrowser();
      const win = fakeWindow as unknown as Record<string, unknown>;
      expect((win['open'] as () => unknown)()).toBeNull();
      expect(original.open).not.toHaveBeenCalled();
      for (const name of ['showSaveFilePicker', 'caches', 'BroadcastChannel']) expect(win[name]).toBeUndefined();
      const nav = fakeNavigator as Record<string, unknown>;
      expect(nav['serviceWorker']).toBeUndefined();
      expect(nav['storage']).toBeUndefined();
    });

    it('cannot be undone by reconfiguring the properties', () => {
      restrictSampleBrowser();
      expect(() => Object.defineProperty(fakeWindow, 'caches', { value: {} })).toThrow(TypeError);
      expect(() => Object.defineProperty(fakeNavigator, 'serviceWorker', { value: {} })).toThrow(TypeError);
    });
  });

  describe('navigation guard', () => {
    beforeEach(() => restrictSampleBrowser());

    it('lets a same-document hash link through', () => {
      expect(click('click', [link('#/tools/base64')]).defaultPrevented).toBe(false);
    });

    it('lets clicks that are not on a link through', () => {
      expect(click('click', [document.createElement('button')]).defaultPrevented).toBe(false);
      expect(click('click', []).defaultPrevented).toBe(false);
    });

    it('blocks links to another page or origin, which would drop the session identity', () => {
      expect(click('click', [link('/elsewhere')]).defaultPrevented).toBe(true);
      expect(click('click', [link('https://example.com/')]).defaultPrevented).toBe(true);
    });

    it('blocks links that open a new tab or download, even to the same document', () => {
      expect(click('click', [link('#x', { target: '_blank' })]).defaultPrevented).toBe(true);
      expect(click('click', [link('#x', { download: 'a.txt' })]).defaultPrevented).toBe(true);
    });

    it('blocks middle-clicks and modifier clicks on otherwise harmless links', () => {
      const anchor = link('#/tools/base64');
      expect(click('auxclick', [anchor]).defaultPrevented).toBe(true);
      expect(click('click', [anchor], { ctrlKey: true }).defaultPrevented).toBe(true);
      expect(click('click', [anchor], { metaKey: true }).defaultPrevented).toBe(true);
      expect(click('click', [anchor], { shiftKey: true }).defaultPrevented).toBe(true);
    });

    it('finds a link through the composed path, as for clicks inside shadow roots or on nested elements', () => {
      const anchor = link('/elsewhere');
      const inner = document.createElement('span');
      expect(click('click', [inner, anchor]).defaultPrevented).toBe(true);
    });

    it('stops propagation of a blocked click so later listeners never see it', () => {
      const later = vi.fn();
      fakeWindow.addEventListener('click', later, true);
      click('click', [link('/elsewhere')]);
      expect(later).not.toHaveBeenCalled();
      click('click', [link('#ok')]);
      expect(later).toHaveBeenCalledTimes(1);
    });

    it('hides cross-tab storage events from the application', () => {
      const later = vi.fn();
      fakeWindow.addEventListener('storage', later, true);
      fakeWindow.dispatchEvent(new Event('storage'));
      expect(later).not.toHaveBeenCalled();
    });
  });
});
