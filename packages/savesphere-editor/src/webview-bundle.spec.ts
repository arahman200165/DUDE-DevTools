import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { JSDOM } from 'jsdom';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { META_FIELD, SCHEMA_VERSION_META_KEY, contentFragment, createNoteDoc, updateToBase64 } from '@dude-devtools/savesphere-doc';
import { packStrokeData, type InkPoint } from '@dude-devtools/savesphere-ink';
import { buildWebviewHtml } from '../build-webview.mjs';
import { BRIDGE_PROTOCOL_VERSION, bytesToBase64, encodeToEditor, parseToNative, type ToEditorMessage, type ToNativeMessage } from './bridge.js';

const assetPath = path.resolve(import.meta.dirname, '..', '..', '..', 'apps', 'mobile', 'assets', 'savesphere-editor', 'index.html');

/** Recorded at Milestone 862 (1.17 MB raw, 0.51 MB gzip: the KaTeX woff2 fonts, KaTeX and the Tiptap/ProseMirror/Yjs stack). */
const RAW_BUDGET_BYTES = 1.4 * 1024 * 1024;
const GZIP_BUDGET_BYTES = 0.65 * 1024 * 1024;

// Namespace URIs and two strings inside library error messages; none is fetched.
const INERT_URLS = new Set(['http://www.w3.org/2000/svg', 'http://www.w3.org/1998/Math/MathML', 'https://prosemirror.net/docs/guide/', 'https://github.com/yjs/yjs/issues/438']);

let html = '';

beforeAll(async () => {
  html = await buildWebviewHtml();
}, 60000);

interface Page {
  dom: JSDOM;
  /** Frames the page posted to native, parsed. */
  posted: ToNativeMessage[];
  send(message: ToEditorMessage): void;
}

const pages: Page[] = [];

/** Load the built single-file HTML the way the WebView does: scripts run, the page may reach native only through `ReactNativeWebView`. */
function loadPage(): Page {
  const posted: ToNativeMessage[] = [];
  const dom = new JSDOM(html, {
    runScripts: 'dangerously',
    beforeParse(window) {
      Object.assign(window, { TextEncoder, TextDecoder });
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
      // Android delivers frames as a `message` event on `document`.
      dom.window.document.dispatchEvent(Object.assign(new dom.window.Event('message'), { data: encoded.frame }));
    },
  };
  pages.push(page);
  return page;
}

const tick = (ms = 0): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

afterEach(() => {
  while (pages.length) pages.pop()!.dom.window.close();
});

describe('single-file WebView bundle (spike 862)', () => {
  it('is fresh against the committed asset', () => {
    expect(readFileSync(assetPath, 'utf8')).toBe(html);
  });

  it('is one self-contained file within the recorded size', () => {
    const raw = Buffer.byteLength(html);
    expect(raw).toBeLessThan(RAW_BUDGET_BYTES);
    expect(gzipSync(html, { level: 9 }).length).toBeLessThan(GZIP_BUDGET_BYTES);
    // No external script, stylesheet, image, import or font reference; every font is a data URI.
    const markup = html.replace(/<script>[\s\S]*<\/script>/, '<script></script>');
    expect(markup).not.toMatch(/<script[^>]*\ssrc=|<link\b|<img\b|<iframe\b|@import|<base\b/i);
    expect(html).not.toMatch(/url\((?!data:)/);
    const urls = (html.match(/https?:\/\/[A-Za-z0-9./_-]+/g) ?? []).filter(url => !INERT_URLS.has(url));
    expect(urls).toEqual([]);
    expect(html).not.toMatch(/\bwindow\.fetch\b|globalThis\.fetch\b|XMLHttpRequest|new WebSocket|importScripts|sendBeacon/);
  });

  it('allows only its own inline script by hash and no network', () => {
    const csp = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)?.[1] ?? '';
    const script = /<script>([\s\S]*)<\/script>/.exec(html)?.[1] ?? '';
    const hash = createHash('sha256').update(script).digest('base64');
    expect(csp).toContain(`script-src 'sha256-${hash}'`);
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("connect-src 'none'");
    expect(csp).not.toMatch(/unsafe-eval|https?:/);
  });

  it('announces ready, then round-trips init -> update between two WebViews through the bridge', async () => {
    const a = loadPage();
    const b = loadPage();
    expect(a.posted).toEqual([{ type: 'ready', protocol: BRIDGE_PROTOCOL_VERSION }]);
    a.send({ type: 'init', itemId: 'item-1', readOnly: false, stateBase64: '' });
    b.send({ type: 'init', itemId: 'item-1', readOnly: false, stateBase64: '' });
    const hostA = (a.dom.window as unknown as { saveSphereHost: { editor(): { commands: { setContent(html: string): boolean }; getJSON(): unknown }; flush(): void } }).saveSphereHost;
    const hostB = (b.dom.window as unknown as { saveSphereHost: typeof hostA }).saveSphereHost;

    hostA.editor().commands.setContent('<h2>Plan</h2><p>First [[paragraph]]</p>');
    await tick(10);
    hostA.flush();
    const updates = a.posted.filter((message): message is Extract<ToNativeMessage, { type: 'update' }> => message.type === 'update');
    expect(updates.length).toBeGreaterThan(0);
    expect(updates.map(update => update.seq)).toEqual(updates.map((_update, index) => index + 1));
    const last = updates[updates.length - 1]!;
    expect(last.passages.map(p => p.text)).toEqual(['Plan', 'First [[paragraph]]']);
    expect(last.passages.every(p => p.blockId.length > 5)).toBe(true);

    // Native relays the updates to the other WebView; it must not echo them back as updates.
    const before = b.posted.length;
    for (const update of updates) b.send({ type: 'remote-update', updateBase64: update.updateBase64 });
    await tick(10);
    hostB.flush();
    expect(b.posted.length).toBe(before);
    expect(hostB.editor().getJSON()).toEqual(hostA.editor().getJSON());
  });

  it('refuses a canvas init (Milestone 994 part B: the canvas has its own page) and keeps working as a note editor', () => {
    const a = loadPage();
    a.send({ type: 'init', itemId: 'canvas-1', readOnly: false, stateBase64: '', mode: 'canvas' });
    expect(a.posted.at(-1)).toMatchObject({ type: 'error', code: 'init-failed' });
    const host = (a.dom.window as unknown as { saveSphereHost: { editor(): unknown } }).saveSphereHost;
    expect(host.editor()).toBeNull();
    a.send({ type: 'init', itemId: 'note-1', readOnly: false, stateBase64: '', mode: 'note' });
    expect(host.editor()).not.toBeNull();
  });

  it('opens from a stored state, answers a snapshot request, and reports bad frames as errors', async () => {
    const a = loadPage();
    a.send({ type: 'init', itemId: 'item-1', readOnly: false, stateBase64: '' });
    const hostA = (a.dom.window as unknown as { saveSphereHost: { editor(): { commands: { setContent(html: string): boolean } } } }).saveSphereHost;
    hostA.editor().commands.setContent('<p>Stored text</p>');
    a.send({ type: 'request-snapshot' });
    const snapshot = a.posted.find((message): message is Extract<ToNativeMessage, { type: 'snapshot' }> => message.type === 'snapshot');
    expect(snapshot?.passages.map(p => p.text)).toEqual(['Stored text']);

    const b = loadPage();
    b.send({ type: 'init', itemId: 'item-1', readOnly: true, stateBase64: snapshot!.stateBase64 });
    const hostB = (b.dom.window as unknown as { saveSphereHost: { editor(): { getText(): string; isEditable: boolean } } }).saveSphereHost;
    expect(hostB.editor().getText()).toBe('Stored text');
    expect(hostB.editor().isEditable).toBe(false);

    b.dom.window.document.dispatchEvent(Object.assign(new b.dom.window.Event('message'), { data: '{"v":9,"type":"init"}' }));
    b.dom.window.document.dispatchEvent(Object.assign(new b.dom.window.Event('message'), { data: 'garbage' }));
    b.send({ type: 'init', itemId: 'item-2', readOnly: false, stateBase64: updateToBase64(new Uint8Array([255, 255, 255, 255])) });
    const errors = b.posted.filter((message): message is Extract<ToNativeMessage, { type: 'error' }> => message.type === 'error');
    expect(errors.map(error => error.code)).toEqual(['unsupported-version', 'malformed-frame', 'init-failed']);
  });

  it('applies a remote-updates batch and a remote-state without echo, then reports derived data once', async () => {
    const a = loadPage();
    a.send({ type: 'init', itemId: 'item-1', readOnly: false, stateBase64: '' });
    const hostA = (a.dom.window as unknown as { saveSphereHost: { editor(): { commands: { setContent(html: string): boolean }; getText(): string }; flush(): void } }).saveSphereHost;
    hostA.editor().commands.setContent('<p>Batch text</p>');
    await tick(10);
    hostA.flush();
    const updates = a.posted.filter((message): message is Extract<ToNativeMessage, { type: 'update' }> => message.type === 'update');
    const snapshotFrame = (() => {
      a.send({ type: 'request-snapshot' });
      return a.posted.find((message): message is Extract<ToNativeMessage, { type: 'snapshot' }> => message.type === 'snapshot')!;
    })();

    const b = loadPage();
    b.send({ type: 'init', itemId: 'item-1', readOnly: false, stateBase64: '' });
    const hostB = (b.dom.window as unknown as { saveSphereHost: typeof hostA }).saveSphereHost;
    const before = b.posted.length;
    b.send({ type: 'remote-updates', updates: updates.map(update => update.updateBase64) });
    expect(hostB.editor().getText()).toBe('Batch text');
    await tick(260);
    hostB.flush();
    // No echo as an update; one `derived` frame carries the passages so native can clear its stale mark.
    const after = b.posted.slice(before);
    expect(after.map(message => message.type)).toEqual(['derived']);
    expect(after[0]).toMatchObject({ type: 'derived', passages: [{ fieldKind: 'paragraph', text: 'Batch text' }] });

    const c = loadPage();
    c.send({ type: 'init', itemId: 'item-1', readOnly: false, stateBase64: '' });
    const hostC = (c.dom.window as unknown as { saveSphereHost: typeof hostA }).saveSphereHost;
    c.send({ type: 'remote-state', stateBase64: snapshotFrame.stateBase64 });
    expect(hostC.editor().getText()).toBe('Batch text');
    await tick(260);
    expect(c.posted.filter(message => message.type === 'update')).toEqual([]);
    expect(c.posted.at(-1)?.type).toBe('derived');
  });

  it('turns a tap on a wikilink into open-link and swallows every other link', async () => {
    const a = loadPage();
    a.send({ type: 'init', itemId: 'item-1', readOnly: true, stateBase64: '' });
    const host = (a.dom.window as unknown as { saveSphereHost: { editor(): { commands: { setContent(html: string): boolean } } } }).saveSphereHost;
    host.editor().commands.setContent(
      '<p>See <a data-wikilink="" data-target-item-id="item-2" data-target-block-id="b9">Two</a>, <a data-wikilink="" data-target-text="Nowhere">Nowhere</a> and <a href="https://example.com/x">site</a></p>',
    );
    const anchors = Array.from(a.dom.window.document.querySelectorAll('.ProseMirror a'));
    expect(anchors).toHaveLength(3);
    const taps = anchors.map(anchor => {
      const event = new a.dom.window.MouseEvent('click', { bubbles: true, cancelable: true });
      anchor.dispatchEvent(event);
      return event.defaultPrevented;
    });
    expect(taps).toEqual([true, true, true]);
    expect(a.posted.filter(message => message.type !== 'ready')).toEqual([{ type: 'title-request', requestId: 'title-1', itemId: 'item-2' }, { type: 'open-link', targetItemId: 'item-2', targetBlockId: 'b9' }]);
    // The link stores no title (PD-273): the one native answers is what it shows.
    expect(anchors[0]!.textContent).toBe('Linked item');
    a.send({ type: 'title-response', requestId: 'title-1', itemId: 'item-2', title: 'Two' });
    await tick();
    expect(anchors[0]!.textContent).toBe('Two');
  });
});

type TestHost = { editor(): { commands: { insertInkBlock(attrs?: object): boolean; setContent(html: string): boolean }; isEditable: boolean; getText(): string }; inkTool(): unknown; flush(): void };
const hostOf = (page: Page): TestHost => (page.dom.window as unknown as { saveSphereHost: TestHost }).saveSphereHost;

function strokeData(): string {
  const points: InkPoint[] = Array.from({ length: 10 }, (_, i) => ({ x: 20 + i * 8, y: 60 + (i % 3) * 5, t: i * 8, pressure: 0.6, tilt: 0, orientation: 0 }));
  return bytesToBase64(packStrokeData({ tool: 'pen', brush: 'pressure-pen', size: 2.4, startTime: 500, points }));
}

describe('editor schema version 2 in the WebView (PD-222, PD-223)', () => {
  it('opens a document of a newer schema read-only and untouched, reports update-required once, and cannot be made editable', async () => {
    const future = createNoteDoc();
    const fragment = contentFragment(future);
    const paragraph = new Y.XmlElement('paragraph');
    paragraph.insert(0, [new Y.XmlText('Kept words')]);
    fragment.insert(0, [paragraph, new Y.XmlElement('futureNode')]);
    future.getMap(META_FIELD).set(SCHEMA_VERSION_META_KEY, 3);
    const a = loadPage();
    a.send({ type: 'init', itemId: 'item-1', readOnly: false, stateBase64: bytesToBase64(Y.encodeStateAsUpdate(future)) });
    expect(a.posted.filter(message => message.type === 'update-required')).toEqual([{ type: 'update-required', documentVersion: 3, supportedVersion: 2 }]);
    expect(hostOf(a).editor().isEditable).toBe(false);
    a.send({ type: 'set-read-only', readOnly: false });
    expect(hostOf(a).editor().isEditable).toBe(false);
    // Nothing was written: no update frame, and the stored state still holds the node this editor does not know.
    hostOf(a).flush();
    await tick(260);
    expect(a.posted.some(message => message.type === 'update')).toBe(false);
    a.send({ type: 'request-snapshot' });
    const snapshot = a.posted.find((message): message is Extract<ToNativeMessage, { type: 'snapshot' }> => message.type === 'snapshot')!;
    const restored = createNoteDoc();
    Y.applyUpdate(restored, Buffer.from(snapshot.stateBase64, 'base64'));
    expect(contentFragment(restored).toString()).toMatch(/futurenode/i);
    expect(restored.getMap(META_FIELD).get(SCHEMA_VERSION_META_KEY)).toBe(3);
    // The current schema opens normally and says nothing.
    const b = loadPage();
    b.send({ type: 'init', itemId: 'item-1', readOnly: false, stateBase64: '' });
    expect(hostOf(b).editor().isEditable).toBe(true);
    expect(b.posted.some(message => message.type === 'update-required')).toBe(false);
  });

  it('reports update-required when a remote update raises the recorded version', () => {
    const a = loadPage();
    a.send({ type: 'init', itemId: 'item-1', readOnly: false, stateBase64: '' });
    const newer = createNoteDoc();
    newer.getMap(META_FIELD).set(SCHEMA_VERSION_META_KEY, 5);
    a.send({ type: 'remote-update', updateBase64: bytesToBase64(Y.encodeStateAsUpdate(newer)) });
    expect(a.posted.filter(message => message.type === 'update-required')).toEqual([{ type: 'update-required', documentVersion: 5, supportedVersion: 2 }]);
    expect(hostOf(a).editor().isEditable).toBe(false);
  });

  it('commits a stroke from native into ink:<blockId>, paints it, acknowledges after two frames, and refuses what it cannot take', async () => {
    const a = loadPage();
    a.send({ type: 'init', itemId: 'item-1', readOnly: false, stateBase64: '' });
    const host = hostOf(a);
    a.send({ type: 'ink-tool', active: true, tool: 'pen', brush: 'pressure-pen', size: 2.4, color: 'auto' });
    expect(host.inkTool()).toMatchObject({ tool: 'pen', brush: 'pressure-pen' });
    expect(host.editor().commands.insertInkBlock({ height: 200 })).toBe(true);
    await tick(10);
    const blockId = a.dom.window.document.querySelector('[data-ink-block]')!.getAttribute('data-block-id')!;
    expect(blockId).toBeTruthy();
    const before = a.posted.length;
    a.send({ type: 'ink-stroke', blockId, strokeId: 's1', dataBase64: strokeData() });
    await tick(100);
    expect(a.posted.slice(before).filter(message => message.type === 'ink-ack')).toEqual([{ type: 'ink-ack', blockId, strokeId: 's1' }]);
    expect(a.dom.window.document.querySelectorAll('[data-ink-block] svg path')).toHaveLength(1);
    host.flush();
    expect(a.posted.some(message => message.type === 'update')).toBe(true);

    const mark = a.posted.length;
    a.send({ type: 'ink-stroke', blockId: 'no-such-block', strokeId: 's2', dataBase64: strokeData() });
    a.send({ type: 'ink-stroke', blockId, strokeId: 's3', dataBase64: 'AAAA' });
    a.send({ type: 'set-read-only', readOnly: true });
    a.send({ type: 'ink-stroke', blockId, strokeId: 's4', dataBase64: strokeData() });
    await tick(100);
    expect(a.posted.slice(mark).filter(message => message.type === 'ink-cancel' || message.type === 'ink-ack')).toEqual([
      { type: 'ink-cancel', blockId: 'no-such-block', strokeId: 's2', reason: 'missing-block' },
      { type: 'ink-cancel', blockId, strokeId: 's3', reason: 'invalid' },
      { type: 'ink-cancel', blockId, strokeId: 's4', reason: 'read-only' },
    ]);
    expect(a.dom.window.document.querySelectorAll('[data-ink-block] svg path')).toHaveLength(1);
  });
});
