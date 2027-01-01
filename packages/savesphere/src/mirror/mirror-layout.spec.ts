import { describe, expect, it } from 'vitest';
import {
  MIRROR_ATTACHMENTS_DIR, MIRROR_FILE_EXTENSION, blobLinksToMirrorPaths, isMirrorCanvasPath, isMirrorSidecarPath, mirrorFoldKey, mirrorPathsToBlobLinks, parseMirrorFileName, planMirrorLayout, planMirrorMoves, relativeMirrorLink, sanitizeSegment,
  shortIdOf,
} from './mirror-layout.js';
import type { MirrorItemInput, MirrorNotebook } from './mirror-layout.js';

function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A UUIDv7-shaped id: a time prefix and a tail whose last hex digits are `tail`. */
const id = (n: number, tail = n.toString(16).padStart(8, '0')): string => `0192${n.toString(16).padStart(4, '0')}0-0000-7000-8000-0000${tail}`;
const item = (n: number, title: string, extra: Partial<MirrorItemInput> = {}): MirrorItemInput => ({ id: id(n), type: 'note', title, collectionIds: [], ...extra });
const nb = (n: number, name: string, parentId: string | null = null, trashed = false): MirrorNotebook => ({ id: id(900 + n), name, parentId, trashed });
const ALL = { scope: { all: true } } as const;
const BAD_CHARS = /[<>:"|?*\\\u0000-\u001f]/;

describe('sanitizeSegment: hostile names', () => {
  const cases: Array<[string, string]> = [
    ['CON', '_CON'], ['con', '_con'], ['PRN', '_PRN'], ['AUX', '_AUX'], ['NUL', '_NUL'], ['COM1', '_COM1'], ['com9', '_com9'], ['LPT3', '_LPT3'], ['COM¹', '_COM¹'],
    ['con.txt', '_con.txt'], ['NUL.tar.gz', '_NUL.tar.gz'], ['CON ', '_CON'], ['COM10', 'COM10'], ['console', 'console'],
    ['a/b\\c:d*e?f"g<h>i|j', 'a_b_c_d_e_f_g_h_i_j'],
    ['report...', 'report'], ['name. . ', 'name'], ['  spaced   out  ', 'spaced out'], ['..hidden', '_hidden'], ['.', 'Untitled'], ['..', 'Untitled'], ['...', 'Untitled'], ['. . .', 'Untitled'],
    ['', 'Untitled'], ['   ', 'Untitled'], ['\u0000\u0001', 'Untitled'],
    ['line\nbreak\ttab', 'line break tab'], ['zero​width‮RLO﻿bom', 'zerowidthRLObom'],
    ['café', 'café'], ['😀 smile', '😀 smile'], ['lone\ud800surrogate', 'lone�surrogate'],
  ];
  for (const [input, expected] of cases) {
    it(`${JSON.stringify(input)} becomes ${JSON.stringify(expected)}`, () => {
      expect(sanitizeSegment(input)).toBe(expected);
    });
  }

  it('cuts to the length limit without splitting a surrogate pair, and the cut never ends in a dot or space', () => {
    expect(Array.from(sanitizeSegment('x'.repeat(500), 40))).toHaveLength(40);
    const emoji = sanitizeSegment('😀'.repeat(60), 10);
    expect(Array.from(emoji)).toHaveLength(10);
    expect(emoji).not.toMatch(/[\ud800-\udbff]$/);
    expect(sanitizeSegment('abc def. ghi', 8)).toBe('abc def');
  });

  it('keeps a component under 200 UTF-8 bytes even for wide characters', () => {
    expect(new TextEncoder().encode(sanitizeSegment('日本語'.repeat(60), 100)).length).toBeLessThanOrEqual(200);
  });

  it('property: always safe and idempotent over random hostile strings', () => {
    const rnd = prng(7);
    const alphabet = ['a', 'B', ' ', '.', '/', '\\', ':', '*', '?', '"', '<', '>', '|', '\n', '\t', '\u0000', '​', '‮', 'é', 'é', '😀', '\ud800', 'CON', 'nul', 'COM1', '日', '-', '_', '~', '%', '#', ' '];
    for (let n = 0; n < 600; n++) {
      const input = Array.from({ length: Math.floor(rnd() * 30) }, () => alphabet[Math.floor(rnd() * alphabet.length)]!).join('');
      const out = sanitizeSegment(input, 40);
      expect(out.length).toBeGreaterThan(0);
      expect(out).not.toMatch(BAD_CHARS);
      expect(out).not.toMatch(/[. ]$/);
      expect(out).not.toMatch(/^[. ]/);
      expect(out).not.toMatch(/\/|[​-‏‪-‮﻿]/);
      expect(out).toBe(out.normalize('NFC'));
      expect(out.split('.')[0]!.trimEnd()).not.toMatch(/^(?:con|prn|aux|nul|com\d|lpt\d)$/i);
      expect(sanitizeSegment(out, 40)).toBe(out);
    }
  });
});

describe('short ids and file names', () => {
  it('takes the random tail of the id, lower-case', () => {
    expect(shortIdOf('01926b8e-1234-7abc-8def-0123456789AB')).toBe('456789ab');
    expect(shortIdOf('01926b8e-1234-7abc-8def-0123456789AB', 12)).toBe('0123456789ab');
    expect(shortIdOf('ab', 8)).toBe('000000ab');
  });
  it('reads the suffix back from a mirror file name only', () => {
    expect(parseMirrorFileName('My note [a1b2c3d4].md')).toEqual({ title: 'My note', idSuffix: 'a1b2c3d4' });
    expect(parseMirrorFileName('My note [a1b2c3d4] (conflict pc 20261209).md')).toBeNull();
    expect(parseMirrorFileName('plain.md')).toBeNull();
  });
});

describe('planMirrorLayout', () => {
  it('names a file from the sanitized title and the id suffix, in the root when there is no notebook', () => {
    const layout = planMirrorLayout([item(1, 'Hello / World')], [], ALL);
    expect(layout.files).toHaveLength(1);
    expect(layout.files[0]).toMatchObject({ path: `Hello _ World [${shortIdOf(id(1))}]${MIRROR_FILE_EXTENSION}`, directory: '', notebookId: null, flattened: false });
  });

  it('puts an item in its notebook chain, and in its primary notebook (the smallest id) when it belongs to several', () => {
    const work = nb(1, 'Work');
    const projects = nb(2, 'Projects', work.id);
    const home = nb(3, 'Home');
    const books = [work, projects, home];
    const layout = planMirrorLayout([item(1, 'Plan', { collectionIds: [home.id, projects.id] }), item(2, 'Chores', { collectionIds: [home.id] })], books, ALL);
    expect(layout.byItemId.get(id(1))!.directory).toBe('Work/Projects');
    expect(layout.byItemId.get(id(1))!.notebookId).toBe(projects.id);
    expect(layout.byItemId.get(id(2))!.directory).toBe('Home');
  });

  it('ignores plain collections and trashed notebooks (a trashed parent removes its subtree)', () => {
    const live = nb(1, 'Live');
    const gone = nb(2, 'Gone', null, true);
    const child = nb(3, 'Child', gone.id);
    const layout = planMirrorLayout([item(1, 'a', { collectionIds: ['not-a-notebook', gone.id, child.id, live.id] })], [live, gone, child], ALL);
    expect(layout.byItemId.get(id(1))!.directory).toBe('Live');
    const orphan = planMirrorLayout([item(2, 'b', { collectionIds: [child.id] })], [gone, child], ALL);
    expect(orphan.byItemId.get(id(2))!.directory).toBe('');
  });

  it('survives a cyclic or missing parent chain', () => {
    const a = { id: id(901), name: 'A', parentId: id(902) };
    const b = { id: id(902), name: 'B', parentId: id(901) };
    const orphan = { id: id(903), name: 'Orphan', parentId: 'missing' };
    const layout = planMirrorLayout([item(1, 'x', { collectionIds: [a.id] }), item(2, 'y', { collectionIds: [orphan.id] })], [a, b, orphan], ALL);
    expect(layout.byItemId.get(id(1))!.directory.split('/').length).toBeLessThanOrEqual(2);
    expect(layout.byItemId.get(id(2))!.directory).toBe('Orphan');
  });

  it('mirrors only the chosen notebooks and their descendants, and leaves unfiled items out', () => {
    const work = nb(1, 'Work');
    const projects = nb(2, 'Projects', work.id);
    const home = nb(3, 'Home');
    const items = [item(1, 'in work', { collectionIds: [work.id] }), item(2, 'in projects', { collectionIds: [projects.id] }), item(3, 'in home', { collectionIds: [home.id] }), item(4, 'unfiled')];
    const layout = planMirrorLayout(items, [work, projects, home], { scope: { notebookIds: [work.id] } });
    expect([...layout.byItemId.keys()].sort()).toEqual([id(1), id(2)]);
    expect(layout.byItemId.get(id(2))!.directory).toBe('Work/Projects');
    expect(layout.excluded.map((e) => [e.itemId, e.reason]).sort()).toEqual([[id(3), 'out-of-scope'], [id(4), 'out-of-scope']]);
  });

  it('never mirrors the vault, unknown types or trashed items, and mirrors bookmarks and file items', () => {
    const layout = planMirrorLayout([
      item(1, 'secret', { type: 'secure-note' }), item(2, 'login', { type: 'credential' }), item(3, 'passport', { type: 'id-record' }), item(4, 'a file', { type: 'file' }), item(8, 'a task', { type: 'task' }),
      item(5, 'trashed', { trashed: true }), item(6, 'a link', { type: 'bookmark' }), item(7, 'a note'),
    ], [], ALL);
    expect([...layout.byItemId.keys()].sort()).toEqual([id(4), id(6), id(7)]);
    expect(Object.fromEntries(layout.excluded.map((e) => [e.itemId, e.reason]))).toEqual({
      [id(1)]: 'vault', [id(2)]: 'vault', [id(3)]: 'vault', [id(8)]: 'not-mirrored-type', [id(5)]: 'trashed',
    });
  });

  it('mirrors a canvas as two read-only files with one stem, and no other reader mistakes them for a note (Milestone 990)', () => {
    const layout = planMirrorLayout([item(1, 'Board', { type: 'canvas' }), item(2, 'Board'), item(3, 'Trashed board', { type: 'canvas', trashed: true })], [], ALL);
    const plan = layout.byItemId.get(id(1))!;
    expect(plan.path).toBe(`Board [${shortIdOf(id(1))}].canvas.svg`);
    expect(plan.sidecarPath).toBe(`Board [${shortIdOf(id(1))}].canvas.json`);
    expect(layout.byItemId.get(id(2))!.sidecarPath).toBeUndefined();
    expect(layout.byItemId.has(id(3))).toBe(false);
    expect(parseMirrorFileName(plan.fileName)).toBeNull();
    for (const p of [plan.path, plan.sidecarPath!, `Work/${plan.path}`]) { expect(isMirrorCanvasPath(p)).toBe(true); expect(isMirrorSidecarPath(p)).toBe(true); }
    expect(isMirrorCanvasPath('Board.canvas.svg')).toBe(false);
    expect(isMirrorCanvasPath('Board [a1b2c3d4].md')).toBe(false);
    expect(isMirrorCanvasPath('.savesphere/Board [a1b2c3d4].canvas.svg')).toBe(false);
  });

  it('a canvas whose title folds onto another canvas lengthens its suffix, and a long canvas title still fits', () => {
    const layout = planMirrorLayout([
      { id: `0192000a0-0000-7000-8000-0000aaaaaa11`, type: 'canvas', title: 'Board', collectionIds: [] },
      { id: `0192000b0-0000-7000-8000-0000bbbbbb11`, type: 'canvas', title: 'BOARD', collectionIds: [] },
    ], [], ALL);
    const paths = [...layout.byItemId.values()].flatMap((p) => [p.path, p.sidecarPath!]).map(mirrorFoldKey);
    expect(new Set(paths).size).toBe(4);
    const long = planMirrorLayout([item(1, 'x'.repeat(400), { type: 'canvas' })], [], ALL).byItemId.get(id(1))!;
    expect(new TextEncoder().encode(long.fileName).length).toBeLessThanOrEqual(255);
    expect(long.path.endsWith('.canvas.svg')).toBe(true);
  });

  it('is deterministic: any input order gives the same paths', () => {
    const rnd = prng(3);
    const books = [nb(1, 'Alpha'), nb(2, 'alpha'), nb(3, 'Beta', id(901))];
    const items = Array.from({ length: 40 }, (_, i) => item(i + 1, i % 5 === 0 ? 'Same title' : `Title ${i}`, { collectionIds: i % 3 === 0 ? [books[i % 3 + (i % 2)]!.id] : [] }));
    const reference = planMirrorLayout(items, books, ALL).files.map((f) => `${f.itemId} ${f.path}`);
    for (let n = 0; n < 8; n++) {
      const shuffled = [...items].sort(() => rnd() - 0.5);
      expect(planMirrorLayout(shuffled, [...books].reverse(), ALL).files.map((f) => `${f.itemId} ${f.path}`)).toEqual(reference);
    }
  });

  it('keeps sibling notebooks that fold to one name apart, and never lets a notebook take a reserved directory name', () => {
    const books = [nb(1, 'Work'), nb(2, 'work'), nb(3, '_attachments'), nb(4, '.savesphere'), nb(5, 'CON')];
    const layout = planMirrorLayout(books.map((b, i) => item(i + 1, `t${i}`, { collectionIds: [b.id] })), books, ALL);
    const dirs = [...layout.byItemId.values()].map((f) => f.directory);
    expect(new Set(dirs.map(mirrorFoldKey)).size).toBe(dirs.length);
    expect(layout.byItemId.get(id(1))!.directory).toBe('Work');
    expect(layout.byItemId.get(id(2))!.directory).toMatch(/^work \[[0-9a-f]{8}\]$/);
    expect(layout.byItemId.get(id(3))!.directory).toBe('_attachments (notebook)');
    expect(layout.byItemId.get(id(4))!.directory).toBe('_savesphere');
    expect(layout.byItemId.get(id(5))!.directory).toBe('_CON');
  });

  it('lengthens the id suffix of a later item whose path collides case-insensitively, and the first item keeps its path', () => {
    const a = item(1, 'Notes', { id: '01926b8e-0000-7000-8000-aaaaaaaa00000000'.slice(0, 36) });
    const first = '01926b8e-0000-7000-8000-1111aabbccdd';
    const second = '01926b8e-0000-7000-8000-2222aabbccdd'; // same last 8 hex digits
    const layout = planMirrorLayout([{ ...a, id: second }, { ...a, id: first, title: 'NOTES' }], [], ALL);
    expect(layout.byItemId.get(first)!.path).toBe('NOTES [aabbccdd].md');
    expect(layout.byItemId.get(second)!.path).toBe('Notes [2222aabbccdd].md');
    expect(layout.byItemId.get(second)!.idSuffix).toHaveLength(12);
    const keys = layout.files.map((f) => mirrorFoldKey(f.path));
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('fits long titles and deep notebooks into the path budget, flattening when it cannot', () => {
    const chain: MirrorNotebook[] = [];
    for (let i = 0; i < 8; i++) chain.push({ id: id(900 + i), name: `A very long notebook name number ${i} that goes on and on`, parentId: i === 0 ? null : id(899 + i) });
    const deepest = chain[chain.length - 1]!;
    const long = 'T'.repeat(400);
    for (const rootPathLength of [20, 60, 120, 180]) {
      const layout = planMirrorLayout([item(1, long, { collectionIds: [deepest.id] })], chain, { scope: { all: true }, rootPathLength, maxPath: 240 });
      const f = layout.files[0]!;
      expect(rootPathLength + 1 + f.path.length + 56).toBeLessThanOrEqual(240 + (f.flattened ? 60 : 0));
      expect(f.path.endsWith('.md')).toBe(true);
      expect(f.path.split('/').every((s) => s.length > 0 && s.length <= 200)).toBe(true);
    }
    const tight = planMirrorLayout([item(1, long, { collectionIds: [deepest.id] })], chain, { scope: { all: true }, rootPathLength: 130, maxPath: 240 }).files[0]!;
    expect(tight.flattened).toBe(true);
    expect(tight.directory).toBe('');
    expect(tight.notebookId).toBeNull();
  });

  it('plans attachments flat under _attachments as <hash8>-<name>, shares identical ones and keeps hostile names inside', () => {
    const shaA = 'a'.repeat(64);
    const shaB = 'b'.repeat(64);
    const items = [
      item(1, 'one', { attachments: [{ id: 'att1', sha256: shaA, name: 'photo one.png' }, { id: 'att2', sha256: shaB, name: '../../etc/passwd' }, { id: 'att3', sha256: 'c'.repeat(64), name: 'CON.png' }] }),
      item(2, 'two', { attachments: [{ id: 'att4', sha256: shaA, name: 'photo one.png' }] }),
    ];
    const layout = planMirrorLayout(items, [], ALL);
    const one = layout.byItemId.get(id(1))!.attachments;
    expect(one[0]!.path).toBe(`${MIRROR_ATTACHMENTS_DIR}/aaaaaaaa-photo one.png`);
    expect(one[1]!.path).toBe(`${MIRROR_ATTACHMENTS_DIR}/bbbbbbbb-__._etc_passwd`);
    expect(one[2]!.path).toBe(`${MIRROR_ATTACHMENTS_DIR}/cccccccc-_CON.png`);
    expect(layout.byItemId.get(id(2))!.attachments[0]!.path).toBe(one[0]!.path);
    expect([...layout.attachmentPaths.keys()]).toHaveLength(3);
    for (const path of layout.attachmentPaths.keys()) expect(path.split('/')).toHaveLength(2);
  });

  it('gives a different blob that folds to the same attachment name a longer hash prefix', () => {
    const a = `abcdef12${'0'.repeat(56)}`;
    const b = `abcdef12${'1'.repeat(56)}`;
    const layout = planMirrorLayout([item(1, 'x', { attachments: [{ id: '1', sha256: a, name: 'Pic.PNG' }, { id: '2', sha256: b, name: 'pic.png' }] })], [], ALL);
    const [p, q] = layout.byItemId.get(id(1))!.attachments;
    expect(mirrorFoldKey(p!.path)).not.toBe(mirrorFoldKey(q!.path));
    expect(q!.path.startsWith(`${MIRROR_ATTACHMENTS_DIR}/abcdef12`)).toBe(true);
  });

  it('property: every planned path is relative, safe, unique case-insensitively and under the budget', () => {
    const rnd = prng(21);
    const words = ['CON', 'a/b', '..', 'x'.repeat(150), 'Report', 'report', 'REPORT', ' ', 'nul.txt', '‮', 'café', 'café', '😀', 'q?', 'dot.'];
    const books = [nb(1, 'Top'), nb(2, words[3]!, id(901)), nb(3, 'a/b', id(902)), nb(4, 'CON'), nb(5, 'con')];
    const items = Array.from({ length: 120 }, (_, i) => item(i + 1, `${words[Math.floor(rnd() * words.length)]} ${words[Math.floor(rnd() * words.length)]}`, { collectionIds: [books[Math.floor(rnd() * 6)]?.id ?? 'none'] }));
    const layout = planMirrorLayout(items, books, { scope: { all: true }, rootPathLength: 70 });
    expect(layout.files).toHaveLength(120);
    const keys = new Set<string>();
    for (const f of layout.files) {
      expect(f.path).not.toMatch(BAD_CHARS);
      expect(f.path.startsWith('/')).toBe(false);
      expect(f.path.split('/').every((s) => s !== '' && s !== '.' && s !== '..' && !/[. ]$/.test(s))).toBe(true);
      expect(70 + 1 + f.path.length).toBeLessThanOrEqual(240);
      expect(keys.has(mirrorFoldKey(f.path))).toBe(false);
      keys.add(mirrorFoldKey(f.path));
      expect(parseMirrorFileName(f.fileName)?.idSuffix).toBe(f.idSuffix);
    }
  });
});

describe('planMirrorMoves', () => {
  const books = [nb(1, 'Work')];
  const before = planMirrorLayout([item(1, 'Old title', { collectionIds: [books[0]!.id] }), item(2, 'Stays'), item(3, 'Leaves')], books, ALL);
  const previous = new Map(before.files.map((f) => [f.itemId, f.path] as const));

  it('is empty when nothing changed', () => {
    expect(planMirrorMoves(previous, before)).toEqual({ moves: [], added: [], removed: [] });
  });

  it('plans a rename on a title change, a move when the notebook is renamed, and reports added and removed items', () => {
    const renamed = planMirrorLayout([item(1, 'New title', { collectionIds: [books[0]!.id] }), item(2, 'Stays'), item(4, 'Fresh')], [{ ...books[0]!, name: 'Job' }], ALL);
    const plan = planMirrorMoves(previous, renamed);
    expect(plan.moves).toEqual([{ itemId: id(1), from: previous.get(id(1)), to: renamed.byItemId.get(id(1))!.path, caseOnly: false }]);
    expect(plan.moves[0]!.to).toBe(`Job/New title [${shortIdOf(id(1))}].md`);
    expect(plan.added).toEqual([id(4)]);
    expect(plan.removed).toEqual([{ itemId: id(3), path: previous.get(id(3)) }]);
  });

  it('flags a case-only rename', () => {
    const next = planMirrorLayout([item(2, 'STAYS')], [], ALL);
    const plan = planMirrorMoves(new Map([[id(2), previous.get(id(2))!]]), next);
    expect(plan.moves).toHaveLength(1);
    expect(plan.moves[0]!.caseOnly).toBe(true);
  });

  it('the same item maps to the same path again (no churn between runs)', () => {
    const again = planMirrorLayout([item(1, 'Old title', { collectionIds: [books[0]!.id] }), item(2, 'Stays'), item(3, 'Leaves')], books, ALL);
    expect(planMirrorMoves(previous, again).moves).toEqual([]);
  });
});

describe('attachment links', () => {
  const sha = 'a'.repeat(64);
  const other = 'b'.repeat(64);
  const attachments = [{ sha256: sha, path: '_attachments/aaaaaaaa-photo one.png' }];

  it('rewrites blob links to relative attachment links from the file directory and back', () => {
    const md = `Look: [image: photo one](/api/v1/savesphere/blobs/${sha}) and [other](/api/v1/savesphere/blobs/${other}).\n`;
    const out = blobLinksToMirrorPaths(md, 'Work/Projects', attachments);
    expect(out).toBe(`Look: [image: photo one](../../_attachments/aaaaaaaa-photo%20one.png) and [other](/api/v1/savesphere/blobs/${other}).\n`);
    expect(mirrorPathsToBlobLinks(out, attachments)).toBe(md);
    expect(blobLinksToMirrorPaths(md, '', attachments)).toContain('](_attachments/aaaaaaaa-photo%20one.png)');
  });

  it('never touches fenced code, math blocks or inline code spans', () => {
    const link = `](/api/v1/savesphere/blobs/${sha})`;
    const md = `before [a${link}\n\n\`\`\`txt\n[b${link}\n\`\`\`\n\n~~~\n[c${link}\n~~~\n\n$$\n[d${link}\n$$\n\ninline \`[e${link}\` and [f${link}\n`;
    const out = blobLinksToMirrorPaths(md, '', attachments);
    expect(out).toContain(`[b${link}`);
    expect(out).toContain(`[c${link}`);
    expect(out).toContain(`[d${link}`);
    expect(out).toContain(`\`[e${link}\``);
    expect(out).toContain('[a](_attachments/');
    expect(out).toContain('[f](_attachments/');
    expect(mirrorPathsToBlobLinks(out, attachments)).toBe(md);
  });

  it('leaves links to files the item does not have, external links and malformed escapes alone', () => {
    const md = '[new](_attachments/zzzzzzzz-dropped.png) [web](https://a.test/_attachments/x) [bad](_attachments/%E0%A4%A.png)\n';
    expect(mirrorPathsToBlobLinks(md, attachments)).toBe(md);
    expect(blobLinksToMirrorPaths(md, '', attachments)).toBe(md);
  });

  it('encodes link-hostile characters of the relative path', () => {
    expect(relativeMirrorLink('A', '_attachments/x (1)#2%.png')).toBe('../_attachments/x%20%281%29%232%25.png');
  });
});
