import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { BLOCK_ID_ATTR, contentFragment, createNoteDoc } from '@dude-devtools/savesphere-doc';
import { textFromMarkdown, textFromNoteState, textFromPassages } from './card-note-text';

describe('card note text (Milestone 993)', () => {
  it('joins passages into lines and cuts at 300 characters', () => {
    expect(textFromPassages([{ text: ' First  line ' }, { text: '' }, { text: 'Second' }])).toBe('First line\nSecond');
    expect(textFromPassages([{ text: 'x'.repeat(1000) }]).length).toBeLessThanOrEqual(300);
    expect(textFromPassages([])).toBe('');
  });

  it('turns Markdown into plain lines: markers dropped, link labels kept, fences skipped', () => {
    const md = '# Title\n\n- [x] done item\n> quoted\n1. numbered\n---\nSee [the docs](https://example.com) and **bold** `code`\n```\n';
    expect(textFromMarkdown(md)).toBe('Title\ndone item\nquoted\nnumbered\nSee the docs and bold code');
    expect(textFromMarkdown('x'.repeat(10_000)).length).toBeLessThanOrEqual(300);
  });

  it('reads the first lines out of a note state (Hub merged document)', async () => {
    const doc = createNoteDoc();
    const paragraph = new Y.XmlElement('paragraph');
    contentFragment(doc).insert(0, [paragraph]);
    paragraph.setAttribute(BLOCK_ID_ATTR, 'b1');
    const run = new Y.XmlText();
    paragraph.insert(0, [run]);
    run.insert(0, 'Hello card');
    const text = await textFromNoteState(Y.encodeStateAsUpdate(doc));
    expect(text).toBe('Hello card');
  });

  it('a hostile state is a rejection, never a throw into the caller\'s render', async () => {
    await expect(textFromNoteState(new Uint8Array([255, 255, 255, 1, 2, 3]))).rejects.toBeDefined();
  });
});

describe('card note text with links by ID (PD-273)', () => {
  it('writes the title the owner sees for a link that stores none, and nothing without one', async () => {
    const doc = createNoteDoc();
    const paragraph = new Y.XmlElement('paragraph');
    contentFragment(doc).insert(0, [paragraph]);
    paragraph.setAttribute(BLOCK_ID_ATTR, 'b1');
    const run = new Y.XmlText();
    paragraph.insert(0, [run]);
    run.insert(0, 'See ');
    const link = new Y.XmlElement('wikilink');
    paragraph.insert(1, [link]);
    link.setAttribute('targetItemId', 'item-1');
    const state = Y.encodeStateAsUpdate(doc);
    expect(await textFromNoteState(state, async () => 'Roadmap')).toBe('See Roadmap');
    expect(await textFromNoteState(state)).toBe('See');
  });
});
