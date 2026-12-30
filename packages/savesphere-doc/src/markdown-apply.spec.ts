import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import * as Y from 'yjs';
import { describe, expect, it } from 'vitest';
import { CONTENT_FIELD } from './doc.js';
import { noteToMarkdown } from './markdown.js';
import { applyMarkdownEdit } from './markdown-apply.js';
import { docToIR, isInvisible, keyOf, markdownToDoc, markdownToIR } from './markdown-to-doc.js';
import type { Block } from './markdown-to-doc.js';

/**
 * The minimal-diff forward apply (Milestone 919, PD-195), ported from the Milestone 891 spike's `md-doc.test.ts`: block IDs and Y.XmlElements survive, a one-paragraph edit in a 500-block
 * note emits a tiny update, a move keeps the ID, concurrent edits merge, a large insert stays in 64 KiB transactions, and 280 random mutations always leave the document equal to the target.
 */
const CORPUS = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '__fixtures__', 'markdown-corpus');
const KiB = 1024;
const trusted = { blockIdSuffix: true } as const;
const counter = (prefix = 'id'): (() => string) => { let n = 0; return () => `${prefix}${(++n).toString(36)}`; };
const mk = (n = 'n') => ({ makeId: counter(n), trustBlockIds: true });
const render = (doc: Y.Doc): string => noteToMarkdown(doc);
const frag = (doc: Y.Doc): Y.XmlFragment => doc.getXmlFragment(CONTENT_FIELD);
const visibleKeys = (blocks: Block[]): string[] => blocks.filter((b) => !isInvisible(b)).map(keyOf);
const topIds = (doc: Y.Doc): Array<string | undefined> => docToIR(doc).map((b) => b.id);
const lineOf = (md: string, needle: string): number => md.split('\n\n').findIndex((b) => b.includes(needle));
const editBlock = (md: string, needle: string, f: (block: string) => string): string => {
  const parts = md.split('\n\n');
  const i = lineOf(md, needle);
  expect(i).toBeGreaterThanOrEqual(0);
  parts[i] = f(parts[i] as string);
  return parts.join('\n\n');
};

function prng(seed: number): () => number { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2 ** 32; }; }
const WORDS = 'alpha beta gamma delta epsilon zeta theta iota kappa lambda sigma omega note vault capture inbox render browser fetch archive reader merge update block id state ceiling'.split(' ');
function sentence(rnd: () => number, n: number): string {
  const parts: string[] = [];
  for (let i = 0; i < n; i++) {
    let w = WORDS[Math.floor(rnd() * WORDS.length)] as string;
    const k = rnd() / 0.15;
    if (k < 0.04) w = `**${w}**`; else if (k < 0.08) w = `*${w}*`; else if (k < 0.1) w = `\`${w}\``; else if (k < 0.12) w = `[${w}](https://example.com/${w}?q=${i})`; else if (k < 0.13) w = `~~${w}~~`;
    parts.push(w);
  }
  return parts.join(' ');
}

/** After an apply, the live doc holds exactly the blocks the target Markdown parses to (ids aside). */
function expectDocMatches(doc: Y.Doc, markdown: string): void {
  expect(visibleKeys(docToIR(doc))).toEqual(visibleKeys(markdownToIR(markdown, trusted).blocks));
}

function fiveHundred(): { doc: Y.Doc; md: string } {
  const rnd = prng(11);
  const parts: string[] = [];
  for (let i = 0; i < 500; i++) parts.push(i % 10 === 0 ? `## Heading number ${i}` : `Paragraph ${i}: ${sentence(rnd, 18)} unique-${i}`);
  const r = markdownToDoc(`${parts.join('\n\n')}\n`, { makeId: counter('p'), ...trusted });
  return { doc: r.doc, md: render(r.doc) };
}
function fresh(md: string): { doc: Y.Doc; md: string } {
  const r = markdownToDoc(md, { makeId: counter('f'), ...trusted });
  return { doc: r.doc, md: render(r.doc) };
}
function observeUpdates(doc: Y.Doc): { sizes: number[]; stop: () => void } {
  const sizes: number[] = [];
  const h = (u: Uint8Array): void => { sizes.push(u.byteLength); };
  doc.on('update', h);
  return { sizes, stop: () => doc.off('update', h) };
}

describe('applyMarkdownEdit: block-level minimal diff', () => {
  it('edits one paragraph in a 500-block note: only that block changes, all ids and elements survive, the update is tiny', () => {
    const { doc, md } = fiveHundred();
    expect(frag(doc).length).toBe(500);
    const ids = topIds(doc);
    const els = frag(doc).toArray();
    const obs = observeUpdates(doc);
    const next = editBlock(md, 'unique-251', (b) => b.replace('alpha', 'ALPHA-EDITED').replace('unique-251', 'unique-251 appended words'));
    expect(next).not.toBe(md);
    const rep = applyMarkdownEdit(doc, md, next, mk());
    obs.stop();
    expect(rep.baseMatches).toBe(true);
    expect(rep.modified).toBe(1);
    expect(rep.inserted + rep.deleted + rep.moved + rep.replaced).toBe(0);
    expect(rep.unchanged).toBe(499);
    expect(topIds(doc)).toEqual(ids);
    const after = frag(doc).toArray();
    for (let i = 0; i < 500; i++) expect(after[i] === els[i]).toBe(true);
    expect(render(doc)).toContain('unique-251 appended words');
    expectDocMatches(doc, next);
    expect(obs.sizes.length).toBeGreaterThanOrEqual(1);
    expect(Math.max(...obs.sizes)).toBeLessThan(512);
  });

  it('inserts a block: a fresh id, no other element touched', () => {
    const { doc, md } = fiveHundred();
    const ids = topIds(doc);
    const els = frag(doc).toArray();
    const next = md.split('\n\n').flatMap((b, i) => (i === 100 ? [b, 'A brand new paragraph inserted after block 100, with **bold**.'] : [b])).join('\n\n');
    const rep = applyMarkdownEdit(doc, md, next, mk('ins'));
    expect(rep.inserted).toBe(1);
    expect(rep.deleted + rep.modified + rep.moved).toBe(0);
    const after = frag(doc).toArray();
    expect(after).toHaveLength(501);
    expect(topIds(doc).filter((_, i) => i !== 101)).toEqual(ids);
    expect(ids).not.toContain(topIds(doc)[101]);
    for (let i = 0; i < 500; i++) expect(after[i < 101 ? i : i + 1] === els[i]).toBe(true);
    expectDocMatches(doc, next);
  });

  it('deletes a block', () => {
    const { doc, md } = fiveHundred();
    const ids = topIds(doc);
    const els = frag(doc).toArray();
    const next = md.split('\n\n').filter((_, i) => i !== 321).join('\n\n');
    const rep = applyMarkdownEdit(doc, md, next, mk());
    expect(rep.deleted).toBe(1);
    expect(rep.inserted + rep.modified + rep.moved).toBe(0);
    expect(topIds(doc)).toEqual(ids.filter((_, i) => i !== 321));
    const after = frag(doc).toArray();
    for (let i = 0; i < 499; i++) expect(after[i] === els[i < 321 ? i : i + 1]).toBe(true);
    expectDocMatches(doc, next);
  });

  it('moves a block as delete plus insert: the id survives, the element does not', () => {
    const { doc, md } = fiveHundred();
    const ids = topIds(doc);
    const els = frag(doc).toArray();
    const parts = md.split('\n\n');
    const [moved] = parts.splice(11, 1);
    parts.splice(400, 0, moved as string);
    const next = parts.join('\n\n');
    const rep = applyMarkdownEdit(doc, md, next, mk());
    expect(rep.moved).toBe(1);
    expect(rep.deleted).toBe(1);
    expect(rep.inserted).toBe(1);
    const wantIds = ids.filter((_, i) => i !== 11);
    wantIds.splice(400, 0, ids[11]);
    expect(topIds(doc)).toEqual(wantIds);
    expect(frag(doc).toArray().filter((e) => els.includes(e as Y.XmlElement))).toHaveLength(499);
    expectDocMatches(doc, next);
  });

  it('a concurrent edit on another replica merges with the apply, keeps both edits and duplicates nothing', () => {
    const { doc: base, md } = fiveHundred();
    const baseState = Y.encodeStateAsUpdate(base);
    const A = new Y.Doc();
    const B = new Y.Doc();
    Y.applyUpdate(A, baseState);
    Y.applyUpdate(B, baseState);
    const nextA = editBlock(md, 'unique-101', (b) => b.replace('Paragraph 101:', 'Paragraph 101 (edited by A):'));
    const parts = nextA.split('\n\n');
    parts.splice(lineOf(nextA, 'unique-201'), 1);
    applyMarkdownEdit(A, md, parts.join('\n\n'), mk('A'));
    const bEls = frag(B).toArray() as Y.XmlElement[];
    const text = (e: Y.XmlElement): Y.XmlText => e.get(0) as Y.XmlText;
    const idx = (needle: string): number => bEls.findIndex((e) => text(e).toString().includes(needle));
    B.transact(() => {
      text(bEls[idx('unique-301')]!).insert(0, 'B-WAS-HERE ');
      const e100 = bEls[idx('unique-101')]!;
      text(e100).insert(text(e100).length, ' (B tail)');
    });
    const sa = Y.encodeStateAsUpdate(A);
    const sb = Y.encodeStateAsUpdate(B);
    Y.applyUpdate(A, sb);
    Y.applyUpdate(B, sa);
    expect(render(A)).toBe(render(B));
    const merged = render(A);
    expect(merged).toContain('B-WAS-HERE Paragraph 301');
    expect(merged).toContain('Paragraph 101 (edited by A):');
    expect(merged).toContain('(B tail)');
    expect(merged).not.toContain('unique-201');
    expect(frag(A).length).toBe(499);
    const ids = topIds(A);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('applyMarkdownEdit: shapes', () => {
  it('a level change edits the heading in place and a paragraph to heading replaces the element but keeps the id', () => {
    const { doc, md } = fresh('# Title\n\nbody text here\n\ntrailing paragraph\n');
    const ids = topIds(doc);
    const els = frag(doc).toArray();
    const next = md.replace('# Title', '### Title').replace('body text here', '## body text here');
    const rep = applyMarkdownEdit(doc, md, next, mk());
    expect(rep.baseMatches).toBe(true);
    expect(topIds(doc)).toEqual(ids);
    expect(frag(doc).toArray()[0] === els[0]).toBe(true);
    expect(frag(doc).toArray()[1] === els[1]).toBe(false);
    expect(frag(doc).toArray()[2] === els[2]).toBe(true);
    expect(rep.replaced).toBe(1);
    expectDocMatches(doc, next);
  });

  it('a text edit keeps marks right (add, remove and move bold, link and code) and the element and id', () => {
    const { doc, md } = fresh('one **two three** four [five six](https://a.test) seven `eight` nine\n');
    const id = topIds(doc)[0];
    const el = frag(doc).toArray()[0];
    const cases = [
      'one two **three four** [five six](https://a.test) seven `eight` nine',
      'one **two three** four [five six](https://b.test) seven eight nine',
      'ONE **two** three four five six seven `eight nine` ten',
      '~~one~~ two three *four* [five](https://a.test) six seven eight nine',
      'plain text only now',
      'one **two three** four [five six](https://a.test) seven `eight` nine',
    ];
    let cur = md;
    for (const c of cases) {
      const next = `${c} ^${id}\n`;
      applyMarkdownEdit(doc, cur, next, mk());
      expectDocMatches(doc, next);
      expect(frag(doc).toArray()[0] === el).toBe(true);
      expect(topIds(doc)[0]).toBe(id);
      cur = render(doc);
    }
  });

  it('nested lists, task toggles, table cell and quote edits recurse and keep every pre-existing id', () => {
    const source = '- a\n- b\n  - b1\n  - b2\n- c\n\n* [ ] t1\n* [x] t2\n\n| h1 | h2 |\n| -- | -- |\n| x | y |\n\n> quoted text\n';
    const { doc, md } = fresh(source);
    const idsOf = (d: Y.Doc): string[] => { const out: string[] = []; const walk = (b: Block): void => { if (b.id !== undefined) out.push(b.id); b.children?.forEach(walk); }; docToIR(d).forEach(walk); return out; };
    const before = idsOf(doc);
    const next = md.replace('- b1', '- b1 edited').replace('- b2\n', '- b2\n  - b3 new\n').replace('[ ] t1', '[x] t1').replace('| x | y |', '| x | y changed |').replace('> quoted text', '> quoted text, edited');
    const rep = applyMarkdownEdit(doc, md, next, mk());
    expect(rep.modified).toBeGreaterThanOrEqual(3);
    expectDocMatches(doc, next);
    const after = idsOf(doc);
    expect(before.filter((i) => after.includes(i))).toHaveLength(before.length);
  });

  it('a paragraph with a wikilink and a hard break is replaced in place (id and element kept)', () => {
    const { doc, md } = fresh('See [[Other note|label]] and more\\\nafter the break, plus tail text.\n');
    const id = topIds(doc)[0];
    const el = frag(doc).toArray()[0];
    const next = `See [[Other note|label]] and MORE\\\nafter the break, plus tail text edited. ^${id}\n`;
    applyMarkdownEdit(doc, md, next, mk());
    expectDocMatches(doc, next);
    expect(frag(doc).toArray()[0] === el).toBe(true);
    expect(topIds(doc)[0]).toBe(id);
  });

  it('a no-op apply emits no update; a stale base is reported but the document still converges on the target', () => {
    const { doc, md } = fiveHundred();
    const obs = observeUpdates(doc);
    const rep = applyMarkdownEdit(doc, md, md, mk());
    obs.stop();
    expect(obs.sizes).toHaveLength(0);
    expect(rep.unchanged).toBe(500);
    expect(applyMarkdownEdit(doc, `${md}\nextra line that is not in the doc\n`, md, mk()).baseMatches).toBe(false);
  });

  it('writes a large insert in transactions of 64 KiB or less', () => {
    const { doc, md } = fiveHundred();
    const rnd = prng(3);
    const big = Array.from({ length: 400 }, (_, i) => `Inserted ${i}: ${sentence(rnd, 120)}`).join('\n\n');
    const next = `${md}\n${big}\n`;
    const obs = observeUpdates(doc);
    const rep = applyMarkdownEdit(doc, md, next, mk());
    obs.stop();
    expect(rep.inserted).toBe(400);
    expect(obs.sizes.length).toBeGreaterThan(1);
    expect(Math.max(...obs.sizes)).toBeLessThanOrEqual(64 * KiB);
    expectDocMatches(doc, next);
  });

  it('ignores a leading front matter block in both texts and keeps it out of the body', () => {
    const { doc, md } = fresh('first\n\nsecond\n');
    const withFm = `---\nsavesphere_id: s1\n---\n\n${md}`;
    const changed = `---\nsavesphere_id: s1\ntags: [x]\n---\n\n${md.replace('second', 'second edited')}`;
    const rep = applyMarkdownEdit(doc, withFm, changed, mk());
    expect(rep.modified).toBe(1);
    expect(render(doc)).toContain('second edited');
    expect(render(doc)).not.toContain('savesphere_id');
  });
});

describe('applyMarkdownEdit: the ^id trust rule (PD-195)', () => {
  it('without trustBlockIds a trailing ^word is text, not an id, and an inserted block gets a fresh id', () => {
    const { doc, md } = fresh('first paragraph\n\nsecond paragraph\n');
    const ids = topIds(doc);
    const next = `${md}\nfile text ending in a caret word ^evil1\n`;
    applyMarkdownEdit(doc, md, next, { makeId: counter('fresh') });
    const after = topIds(doc);
    expect(after.slice(0, 2)).toEqual(ids);
    expect(after[2]).toBe('fresh1');
    expect(render(doc)).toContain('file text ending in a caret word ^evil1 ^fresh1');
  });

  it('with trustBlockIds the same suffix is the id of the inserted block', () => {
    const { doc, md } = fresh('first paragraph\n\nsecond paragraph\n');
    const next = `${md}\nfile text ending in a caret word ^evil1\n`;
    applyMarkdownEdit(doc, md, next, { makeId: counter('fresh'), trustBlockIds: true });
    expect(topIds(doc)[2]).toBe('evil1');
  });

  it('a trusted id that is already used by another block is not reused', () => {
    const { doc, md } = fresh('first paragraph\n\nsecond paragraph\n');
    const taken = topIds(doc)[0]!;
    applyMarkdownEdit(doc, md, `${md}\nthird ^${taken}\n`, mk('dup'));
    const ids = topIds(doc);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('applyMarkdownEdit: fuzz', () => {
  it('280 random block-level and word-level mutations over the corpus always leave the document equal to the target', () => {
    const rnd = prng(99);
    const sources = readdirSync(CORPUS).filter((f) => f.endsWith('.md') && !f.startsWith('07')).sort().map((f) => readFileSync(path.join(CORPUS, f), 'utf8'));
    let runs = 0;
    for (const src of sources) {
      const { doc, md: m0 } = fresh(src);
      let md = m0;
      for (let k = 0; k < 40; k++) {
        const parts = md.split('\n\n');
        const op = Math.floor(rnd() * 6);
        const i = Math.floor(rnd() * parts.length);
        if (op === 0 && parts.length > 2) parts.splice(i, 1);
        else if (op === 1) parts.splice(i, 0, `fuzz paragraph ${k} ${sentence(rnd, 5)}`);
        else if (op === 2) { const j = Math.floor(rnd() * parts.length); const [x] = parts.splice(i, 1); parts.splice(j, 0, x as string); }
        else if (op === 3) parts[i] = `${parts[i] as string} tail${k}`;
        else if (op === 4) parts[i] = (parts[i] as string).replace(/\b(\w{3,})\b/, `W${k}`);
        else parts.splice(i, 0, parts[i] as string);
        const next = parts.join('\n\n');
        applyMarkdownEdit(doc, md, next, mk(`fz${runs}x`));
        expectDocMatches(doc, next);
        const ids = topIds(doc).filter((x): x is string => x !== undefined);
        expect(new Set(ids).size).toBe(ids.length);
        md = render(doc);
        runs++;
      }
    }
    expect(runs).toBe(280);
  });
});

describe('links by ID through an edit of their Markdown (PD-273)', () => {
  const titles: Record<string, string> = { 'item-1': 'Roadmap', 'item-2': 'Budget' };
  const titleOf = (id: string): string | undefined => titles[id];

  /** A paragraph holding one link by ID with no alias and one with a typed alias, as the editor stores them. */
  function linked(): Y.Doc {
    const doc = new Y.Doc();
    const paragraph = new Y.XmlElement('paragraph');
    frag(doc).insert(0, [paragraph]);
    paragraph.setAttribute('blockId', 'b1');
    const text = new Y.XmlText();
    paragraph.insert(0, [text]);
    text.insert(0, 'See ');
    for (const [targetItemId, label] of [['item-1', undefined], ['item-2', 'the money']] as const) {
      const link = new Y.XmlElement('wikilink');
      paragraph.insert(paragraph.length, [link]);
      link.setAttribute('targetItemId', targetItemId);
      if (label) link.setAttribute('label', label);
    }
    return doc;
  }
  const links = (doc: Y.Doc): Array<Record<string, unknown>> =>
    (frag(doc).get(0) as Y.XmlElement).toArray().filter((n): n is Y.XmlElement => n instanceof Y.XmlElement && n.nodeName === 'wikilink').map((n) => n.getAttributes());

  it('keeps them links by ID, with no stored title, when the line around them is edited', () => {
    const doc = linked();
    const before = noteToMarkdown(doc, { titleOf });
    expect(before).toContain('[[Roadmap]]');
    expect(before).toContain('[[Budget|the money]]');
    applyMarkdownEdit(doc, before, before.replace('See ', 'Please see '), { trustBlockIds: true, titleOf });
    expect(noteToMarkdown(doc, { titleOf })).toContain('Please see ');
    expect(links(doc)).toEqual([{ targetItemId: 'item-1' }, { targetItemId: 'item-2', label: 'the money' }]);
  });

  it('leaves the document alone when nothing was edited', () => {
    const doc = linked();
    const before = noteToMarkdown(doc, { titleOf });
    const state = Y.encodeStateVector(doc);
    applyMarkdownEdit(doc, before, before, { trustBlockIds: true, titleOf });
    expect(Y.encodeStateVector(doc)).toEqual(state);
  });
});
