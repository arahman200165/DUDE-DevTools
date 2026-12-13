import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { JSDOM } from 'jsdom';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { CanvasStore } from '@dude-devtools/savesphere-canvas';
import { buildCanvasWebviewHtml } from '../build-canvas-webview.mjs';
import { BRIDGE_PROTOCOL_VERSION, bytesToBase64, encodeToEditor, parseToNative, type ToEditorMessage, type ToNativeMessage } from './bridge.js';

const assetPath = path.resolve(import.meta.dirname, '..', '..', '..', 'apps', 'mobile', 'assets', 'savesphere-canvas', 'index.html');
const editorAssetPath = path.resolve(import.meta.dirname, '..', '..', '..', 'apps', 'mobile', 'assets', 'savesphere-editor', 'index.html');

/**
 * Milestone 994 part B: the canvas is its own WebView bundle (the engine, the interaction layer, the ink tool and the Tiptap text editor measure 0.69 MB of script, which on top of the note editor's
 * 1.34 MB would pass the editor bundle's 1.4 MiB budget, so the editor budget is NOT raised). This bundle has its own budget, set with headroom over what it measured (0.74 MB raw, 0.24 MB gzip).
 */
const RAW_BUDGET_BYTES = 1.0 * 1024 * 1024;
const GZIP_BUDGET_BYTES = 0.4 * 1024 * 1024;
/** The editor bundle's budget (`webview-bundle.spec.ts`): the two bundles together must not be the note bundle that failed it. */
const EDITOR_RAW_BUDGET_BYTES = 1.4 * 1024 * 1024;

// Namespace URIs and strings inside library error messages; none is fetched.
const INERT_URLS = new Set(['http://www.w3.org/2000/svg', 'http://www.w3.org/1998/Math/MathML', 'https://prosemirror.net/docs/guide/', 'https://github.com/yjs/yjs/issues/438']);

let html = '';
beforeAll(async () => {
  html = await buildCanvasWebviewHtml();
}, 60000);

interface Page {
  dom: JSDOM;
  posted: ToNativeMessage[];
  send(message: ToEditorMessage): void;
}
const pages: Page[] = [];

/** Load the built single-file HTML the way the WebView does: scripts run, the page may reach native only through `ReactNativeWebView`. jsdom has no 2D context, so a no-op one stands in. */
function loadPage(): Page {
  const posted: ToNativeMessage[] = [];
  const dom = new JSDOM(html, {
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    beforeParse(window) {
      Object.assign(window, { TextEncoder, TextDecoder });
      const ctx = new Proxy({} as Record<string, unknown>, { get: (t, key: string) => (key in t ? t[key] : () => undefined), set: (t, key: string, value) => ((t[key] = value), true) });
      (window.HTMLCanvasElement.prototype as unknown as { getContext: () => unknown }).getContext = () => ctx;
      (window as unknown as { Path2D: unknown }).Path2D = class { moveTo() {} lineTo() {} closePath() {} rect() {} ellipse() {} arc() {} addPath() {} };
      (window as unknown as { ReactNativeWebView: unknown }).ReactNativeWebView = {
        postMessage: (frame: string) => {
          const parsed = parseToNative(frame);
          if (!parsed.ok) throw new Error(`the page posted an invalid frame: ${parsed.detail}`);
          posted.push(parsed.message);
        },
      };
    },
  });
  const page: Page = {
    dom,
    posted,
    send(message) {
      const encoded = encodeToEditor(message);
      if (!encoded.ok) throw new Error(encoded.detail);
      dom.window.document.dispatchEvent(Object.assign(new dom.window.Event('message'), { data: encoded.frame }));
    },
  };
  pages.push(page);
  return page;
}

afterEach(() => {
  while (pages.length) pages.pop()!.dom.window.close();
});

const tick = (ms = 0): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

describe('single-file canvas WebView bundle (Milestone 994 part B)', () => {
  it('is fresh against the committed asset', () => {
    expect(readFileSync(assetPath, 'utf8')).toBe(html);
  });

  it('is one self-contained file within its own recorded size, and the editor bundle keeps its budget', () => {
    expect(Buffer.byteLength(html)).toBeLessThan(RAW_BUDGET_BYTES);
    expect(gzipSync(html, { level: 9 }).length).toBeLessThan(GZIP_BUDGET_BYTES);
    expect(statSize(editorAssetPath)).toBeLessThan(EDITOR_RAW_BUDGET_BYTES);
    const markup = html.replace(/<script>[\s\S]*<\/script>/, '<script></script>');
    expect(markup).not.toMatch(/<script[^>]*\ssrc=|<link\b|<img\b|<iframe\b|@import|<base\b/i);
    expect(html).not.toMatch(/url\((?!data:)/);
    const urls = (html.match(/https?:\/\/[A-Za-z0-9./_-]+/g) ?? []).filter(url => !INERT_URLS.has(url));
    expect(urls).toEqual([]);
    expect(html).not.toMatch(/\bwindow\.fetch\b|globalThis\.fetch\b|XMLHttpRequest|new WebSocket|importScripts|sendBeacon|WebAssembly/);
  });

  it('allows only its own inline script by hash, no network, no eval and no WebAssembly', () => {
    const csp = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)?.[1] ?? '';
    const script = /<script>([\s\S]*)<\/script>/.exec(html)?.[1] ?? '';
    const hash = createHash('sha256').update(script).digest('base64');
    expect(csp).toContain(`script-src 'sha256-${hash}'`);
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("connect-src 'none'");
    expect(csp).toContain("form-action 'none'");
    expect(csp).not.toMatch(/unsafe-eval|wasm-unsafe-eval|worker-src|https?:/);
  });

  it('pins the page so a pinch is the canvas\'s and not the browser\'s', () => {
    expect(html).toMatch(/<meta name="viewport"[^>]*user-scalable=no/);
  });

  it('announces ready, refuses a note init, then opens a canvas and posts its state', async () => {
    const page = loadPage();
    expect(page.posted).toEqual([{ type: 'ready', protocol: BRIDGE_PROTOCOL_VERSION }]);
    page.send({ type: 'init', itemId: 'n1', readOnly: false, stateBase64: '' });
    expect(page.posted.at(-1)).toMatchObject({ type: 'error', code: 'init-failed' });

    const doc = new Y.Doc();
    const store = new CanvasStore(doc);
    store.add({ id: 'a', kind: 'shape', transform: [10, 10], w: 40, h: 30, data: { shape: 'rectangle' } } as never);
    page.send({ type: 'init', itemId: 'c1', readOnly: false, stateBase64: bytesToBase64(Y.encodeStateAsUpdate(doc)), mode: 'canvas' });
    await tick(20);
    expect(page.posted.filter(m => m.type === 'canvas-state')[0]).toMatchObject({ type: 'canvas-state', tool: 'select', canUndo: false, canRedo: false, selection: 0 });
    page.send({ type: 'canvas-command', command: 'tool-rectangle' });
    await tick(5);
    expect(page.posted.filter(m => m.type === 'canvas-state').at(-1)).toMatchObject({ tool: 'rectangle' });
    page.send({ type: 'request-snapshot' });
    expect(page.posted.find(m => m.type === 'snapshot')).toMatchObject({ type: 'snapshot', passages: [], links: [] });
  });
});

function statSize(file: string): number {
  return readFileSync(file).byteLength;
}
