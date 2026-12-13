// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { Editor } from '@tiptap/core';
import * as Y from 'yjs';
import {
  EDITOR_SCHEMA_VERSION,
  IMAGE_NODE_NAME,
  INK_BLOCK_NODE_NAME,
  META_FIELD,
  SCHEMA_VERSION_META_KEY,
  blockIdOf,
  collectBlocks,
  contentFragment,
  createNoteDoc,
  extractFromDoc,
  inkMapName,
} from '@dude-devtools/savesphere-doc';
import { InkStore, type InkPoint, type PlacedStroke } from '@dude-devtools/savesphere-ink';
import { createEditorCommands } from './commands.js';
import { createSaveSphereExtensions, type SaveSphereExtensionsOptions } from './extensions.js';
import { documentSchemaVersion, editorCompatibility, recordSchemaVersion } from './compatibility.js';
import { clampImageWidth, safeImageSrc } from './image.js';

const editors: Editor[] = [];
const tick = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

function makeEditor(doc?: Y.Doc, extra: Partial<SaveSphereExtensionsOptions> = {}): Editor {
  const element = document.createElement('div');
  document.body.appendChild(element);
  const editor = new Editor({ element, extensions: createSaveSphereExtensions({ ...(doc ? { document: doc } : {}), ...extra }) });
  editors.push(editor);
  return editor;
}

afterEach(() => {
  while (editors.length) editors.pop()!.destroy();
  document.body.innerHTML = '';
});

const SHA = 'a'.repeat(64);
const META_VERSION = (doc: Y.Doc): unknown => doc.getMap(META_FIELD).get(SCHEMA_VERSION_META_KEY);

function stroke(id: string, color = 'auto'): PlacedStroke {
  const points: InkPoint[] = Array.from({ length: 12 }, (_, i) => ({ x: 10 + i * 6, y: 40 + Math.sin(i / 2) * 8, t: i * 8, pressure: 0.5, tilt: 0, orientation: 0 }));
  return { id, tool: 'pen', brush: 'pressure-pen', size: 2.4, color, startTime: 1000, points };
}

describe('inkBlock node', () => {
  it('inserts with its defaults, gets a block ID, and is a Y.XmlElement named inkBlock with the attrs', async () => {
    const doc = createNoteDoc();
    const editor = makeEditor(doc);
    editor.commands.setContent('<p>Intro</p>');
    await tick();
    expect(createEditorCommands(editor).insertInkBlock()).toBe(true);
    await tick();
    const blocks = collectBlocks(contentFragment(doc)).filter(b => b.element.nodeName === INK_BLOCK_NODE_NAME);
    expect(blocks).toHaveLength(1);
    const element = blocks[0]!.element;
    expect(element.nodeName).toBe('inkBlock');
    expect(element.getAttribute('height')).toBe(240);
    expect(element.getAttribute('paper')).toBe('none');
    expect(blockIdOf(element)).toMatch(/.{6,}/);
    const node = editor.state.doc.content.content.find(n => n.type.name === 'inkBlock')!;
    expect(node.isAtom).toBe(true);
    expect(node.attrs).toMatchObject({ height: 240, paper: 'none', blockId: blockIdOf(element) });
    // An ink block holds no text, so it adds no passages.
    expect(extractFromDoc(doc).passages.map(p => p.text)).toEqual(['Intro']);
  });

  it('records the schema version only when an ink block or image is first inserted, never on edits or open', async () => {
    const doc = createNoteDoc();
    const editor = makeEditor(doc);
    editor.commands.setContent('<p>Plain</p>');
    editor.commands.insertContent('x');
    await tick();
    expect(META_VERSION(doc)).toBeUndefined();
    const before = Y.encodeStateAsUpdate(doc);
    const commands = createEditorCommands(editor);
    expect(commands.insertInkBlock({ height: 300, paper: 'ruled' })).toBe(true);
    await tick();
    expect(META_VERSION(doc)).toBe(EDITOR_SCHEMA_VERSION);
    expect(Y.encodeStateAsUpdate(doc).byteLength).toBeGreaterThan(before.byteLength);
    // A second insert does not write the key again.
    let writes = 0;
    doc.getMap(META_FIELD).observe(() => writes++);
    expect(commands.insertImage({ sha256: SHA })).toBe(true);
    await tick();
    expect(writes).toBe(0);
    // A document with only an image records it too.
    const other = createNoteDoc();
    const second = makeEditor(other);
    createEditorCommands(second).insertImage({ sha256: SHA, alt: 'a cat' });
    expect(META_VERSION(other)).toBe(EDITOR_SCHEMA_VERSION);
  });

  it('syncs to a second document with the same name and attrs, and the strokes live in ink:<blockId>', async () => {
    const a = createNoteDoc();
    const b = createNoteDoc();
    a.on('update', (u: Uint8Array) => Y.applyUpdate(b, u, 'relay'));
    const editor = makeEditor(a);
    createEditorCommands(editor).insertInkBlock({ height: 320, paper: 'grid' });
    await tick();
    const remote = collectBlocks(contentFragment(b)).find(x => x.element.nodeName === 'inkBlock')!.element;
    expect([remote.getAttribute('height'), remote.getAttribute('paper')]).toEqual([320, 'grid']);
    const blockId = blockIdOf(remote)!;
    new InkStore(a, { container: inkMapName(blockId) }).add(stroke('stroke:1'));
    expect(Array.from(b.getMap(inkMapName(blockId)).keys())).toEqual(['stroke:1']);
    // The strokes are outside the XmlFragment, so the text fragment holds no ink data. The id has a colon: block IDs are random base36, so a plain 's1' can occur in one by chance.
    expect(contentFragment(b).toString()).not.toContain('stroke:1');
  });

  it('sets paper and height by block ID or on the selected block, and refuses bad values', async () => {
    const doc = createNoteDoc();
    const editor = makeEditor(doc);
    const commands = createEditorCommands(editor);
    commands.insertInkBlock();
    commands.insertInkBlock();
    await tick();
    const ids = collectBlocks(contentFragment(doc)).filter(x => x.element.nodeName === 'inkBlock').map(x => blockIdOf(x.element)!);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    expect(commands.setInkBlockPaper('dotted', ids[1])).toBe(true);
    expect(commands.setInkBlockHeight(100000, ids[0])).toBe(true);
    await tick();
    const attrs = (id: string) => editor.state.doc.content.content.find(n => n.attrs.blockId === id)!.attrs;
    expect(attrs(ids[1]!)).toMatchObject({ paper: 'dotted', height: 240 });
    expect(attrs(ids[0]!)).toMatchObject({ paper: 'none', height: 4000 });
    expect(commands.setInkBlockHeight(1, ids[0])).toBe(true);
    expect(attrs(ids[0]!).height).toBe(64);
    expect(commands.setInkBlockPaper('lined' as never, ids[0])).toBe(false);
    expect(commands.setInkBlockHeight(Number.NaN, ids[0])).toBe(false);
    expect(commands.setInkBlockPaper('grid', 'no-such-block')).toBe(false);
    // Unknown attribute values from a pasted or remote element fall back to the defaults.
    editor.commands.setContent('<div data-ink-block data-paper="evil" data-height="oops"></div>');
    const parsed = editor.state.doc.content.content.find(n => n.type.name === 'inkBlock');
    expect(parsed?.attrs).toMatchObject({ paper: 'none', height: 240 });
  });

  it('draws the strokes of ink:<blockId> as SVG paths that follow the text colour, and redraws on a change', async () => {
    const doc = createNoteDoc();
    const editor = makeEditor(doc);
    createEditorCommands(editor).insertInkBlock({ paper: 'ruled', height: 200 });
    await tick();
    const dom = editor.view.dom.querySelector<HTMLElement>('[data-ink-block]')!;
    expect(dom.getAttribute('data-paper')).toBe('ruled');
    expect(dom.style.getPropertyValue('--ink-height')).toBe('200px');
    expect(dom.getAttribute('aria-label')).toBe('Empty handwriting block');
    const blockId = dom.getAttribute('data-block-id')!;
    expect(blockId).toBeTruthy();
    const store = new InkStore(doc, { container: inkMapName(blockId) });
    store.add(stroke('s1'));
    await tick();
    let paths = dom.querySelectorAll('svg path');
    expect(paths).toHaveLength(1);
    expect(paths[0]!.getAttribute('fill')).toBe('currentColor');
    expect(paths[0]!.getAttribute('d')).toMatch(/^M[-\d.]+ [-\d.]+L/);
    expect(dom.getAttribute('aria-label')).toBe('Handwriting, 1 stroke');
    store.add(stroke('s2', '#ff0000'));
    await tick();
    paths = dom.querySelectorAll('svg path');
    expect(paths).toHaveLength(2);
    expect(Array.from(paths).map(p => p.getAttribute('fill')).sort()).toEqual(['#ff0000', 'currentColor']);
    store.erase(['s1', 's2']);
    await tick();
    expect(dom.querySelectorAll('svg path')).toHaveLength(0);
    expect(dom.innerHTML).not.toMatch(/#[0-9a-f]{3,8}\b(?!.*fill)/i);
  });
});

describe('image node', () => {
  it('inserts with its attrs and refuses a malformed hash', async () => {
    const doc = createNoteDoc();
    const editor = makeEditor(doc);
    const commands = createEditorCommands(editor);
    expect(commands.insertImage({ sha256: 'not-a-hash' })).toBe(false);
    expect(commands.insertImage({ sha256: SHA.toUpperCase() })).toBe(false);
    expect(commands.insertImage({ sha256: SHA, alt: 'A cat', width: 480 })).toBe(true);
    await tick();
    const element = collectBlocks(contentFragment(doc)).find(x => x.element.nodeName === IMAGE_NODE_NAME)!.element;
    expect(element.getAttribute('sha256')).toBe(SHA);
    expect(element.getAttribute('alt')).toBe('A cat');
    expect(element.getAttribute('width')).toBe(480);
    expect(blockIdOf(element)).toBeTruthy();
    expect(clampImageWidth(1)).toBe(16);
    expect(clampImageWidth(1e9)).toBe(4096);
    expect(clampImageWidth(null)).toBeNull();
    expect(clampImageWidth('x')).toBeNull();
  });

  it('shows the alt text as a placeholder when no source is available', async () => {
    const editor = makeEditor(createNoteDoc());
    createEditorCommands(editor).insertImage({ sha256: SHA, alt: 'A cat' });
    await tick();
    const figure = editor.view.dom.querySelector('figure[data-image]')!;
    expect(figure.querySelector('img')).toBeNull();
    expect(figure.querySelector('[data-image-placeholder]')?.textContent).toBe('A cat');
    expect(figure.querySelector('[data-image-placeholder]')?.getAttribute('aria-label')).toBe('A cat');
  });

  it('renders an img from a synchronous or asynchronous resolver, and only for blob and data URLs', async () => {
    const requested: string[] = [];
    const urls: Record<string, string | Promise<string> | undefined> = { [SHA]: 'blob:null/abc', ['b'.repeat(64)]: Promise.resolve('data:image/png;base64,AAAA'), ['c'.repeat(64)]: 'https://example.com/x.png', ['d'.repeat(64)]: undefined };
    const editor = makeEditor(createNoteDoc(), { resolveImageSrc: sha => (requested.push(sha), urls[sha]) });
    const commands = createEditorCommands(editor);
    for (const sha of Object.keys(urls)) commands.insertImage({ sha256: sha, alt: `img ${sha[0]}` });
    await tick();
    await tick();
    const figures = Array.from(editor.view.dom.querySelectorAll('figure[data-image]'));
    expect(figures).toHaveLength(4);
    const shown = figures.map(f => f.querySelector('img')?.getAttribute('src') ?? null);
    expect(shown).toEqual(['blob:null/abc', 'data:image/png;base64,AAAA', null, null]);
    expect(figures[0]!.querySelector('img')!.alt).toBe('img a');
    expect(figures[2]!.querySelector('[data-image-placeholder]')).not.toBeNull();
    expect(safeImageSrc('javascript:alert(1)')).toBeNull();
    expect(safeImageSrc('file:///etc/passwd')).toBeNull();
    expect(safeImageSrc('data:text/html;base64,AAAA')).toBeNull();
    expect(safeImageSrc('data:image/svg+xml;utf8,<svg/>')).not.toBeNull();
    // Every node asked once.
    expect(requested.sort()).toEqual(Object.keys(urls).sort());
  });

  it('survives a throwing or rejecting resolver with the placeholder', async () => {
    const editor = makeEditor(createNoteDoc(), {
      resolveImageSrc: sha => {
        if (sha === SHA) throw new Error('boom');
        return Promise.reject(new Error('no'));
      },
    });
    const commands = createEditorCommands(editor);
    commands.insertImage({ sha256: SHA, alt: 'one' });
    commands.insertImage({ sha256: 'e'.repeat(64), alt: 'two' });
    await tick();
    await tick();
    expect(editor.view.dom.querySelectorAll('figure[data-image] img')).toHaveLength(0);
    expect(editor.view.dom.querySelectorAll('figure[data-image] [data-image-placeholder]')).toHaveLength(2);
  });
});

describe('editorCompatibility', () => {
  const withVersion = (value: unknown): Y.Doc => {
    const doc = createNoteDoc();
    doc.getMap(META_FIELD).set(SCHEMA_VERSION_META_KEY, value);
    return doc;
  };

  it('is writable for a document that never recorded a version, and for the current or an older one', () => {
    expect(editorCompatibility(createNoteDoc())).toEqual({ writable: true, reason: null, documentVersion: null, supportedVersion: EDITOR_SCHEMA_VERSION });
    expect(editorCompatibility(withVersion(EDITOR_SCHEMA_VERSION))).toMatchObject({ writable: true, reason: null, documentVersion: EDITOR_SCHEMA_VERSION });
    expect(editorCompatibility(withVersion(1))).toMatchObject({ writable: true });
    expect(editorCompatibility(withVersion(0))).toMatchObject({ writable: true });
  });

  it('is read-only with reason update-required when the document is newer than the reader', () => {
    expect(editorCompatibility(withVersion(EDITOR_SCHEMA_VERSION + 1))).toEqual({ writable: false, reason: 'update-required', documentVersion: EDITOR_SCHEMA_VERSION + 1, supportedVersion: EDITOR_SCHEMA_VERSION });
    // A version-1 reader cannot write a version-2 document.
    expect(editorCompatibility(withVersion(2), 1)).toMatchObject({ writable: false, reason: 'update-required', documentVersion: 2, supportedVersion: 1 });
    expect(editorCompatibility(withVersion(2), 2)).toMatchObject({ writable: true });
  });

  it('never locks a note for a malformed recorded value', () => {
    for (const bad of ['3', -1, 2.5, Number.NaN, null, {}, [9], true]) expect(editorCompatibility(withVersion(bad)).writable, String(bad)).toBe(true);
    expect(documentSchemaVersion(withVersion('3'))).toBeNull();
  });

  it('records the version once, never lowers it, and leaves a newer document alone', () => {
    const doc = createNoteDoc();
    const updates: Uint8Array[] = [];
    doc.on('update', (u: Uint8Array) => updates.push(u));
    expect(recordSchemaVersion(doc)).toBe(true);
    expect(recordSchemaVersion(doc)).toBe(false);
    expect(updates).toHaveLength(1);
    expect(META_VERSION(doc)).toBe(EDITOR_SCHEMA_VERSION);
    const newer = withVersion(EDITOR_SCHEMA_VERSION + 4);
    expect(recordSchemaVersion(newer)).toBe(false);
    expect(META_VERSION(newer)).toBe(EDITOR_SCHEMA_VERSION + 4);
    const older = withVersion(1);
    expect(recordSchemaVersion(older)).toBe(true);
    expect(META_VERSION(older)).toBe(EDITOR_SCHEMA_VERSION);
  });
});
