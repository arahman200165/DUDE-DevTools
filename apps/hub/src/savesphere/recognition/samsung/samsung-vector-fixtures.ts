import { assemble } from '../../processing/pdf-fixtures.js';

/**
 * Synthetic "Samsung-like" handwritten-note PDFs, generated in code (32-SS4, Milestone 987; PD-231). Spec and harness support only: production code never imports this file, and no binary is committed.
 * The logic is the Milestone 964 spike generator (`docs/delivery/spikes/ss4/recognition/samsung/gen-samsung-pdfs.mjs`) with a tiny hand-made stroke font in place of the 12 Hershey stroke sets (those are 200 KB each): nine
 * single-stroke lower-case letters (g r e n a p l t b) that spell `green`, `apple` and `table`, smoothed and drawn with a pressure-dependent width. Every word is invented. A page has NO text layer.
 *
 * ASSUMPTION (as in the spike, not verified against a real export): Samsung Notes exports a handwritten page with no text layer and each pen stroke as vector path data. Three shapes are generated so recovery is not tuned to one:
 * - `filled`: each stroke is ONE closed filled outline (left edge as cubic Beziers, round caps, right edge back), a white page, no template;
 * - `filled-ruled`: the same on a white page with a ruled-paper template (grey hairlines and a margin line, stroked paths) that recovery must not read as ink;
 * - `stroked`: each stroke is a stroked polyline (constant width, round caps and joins), what a plain "draw path" exporter writes.
 */
export type SamsungVariant = 'filled' | 'filled-ruled' | 'stroked';

type P = readonly [number, number];
const GLYPHS: Readonly<Record<string, readonly (readonly P[])[]>> = {
  g: [[[3.8, 2.2], [2.5, 2], [1, 2.4], [0.4, 3.4], [1, 4.5], [2.5, 4.8], [3.8, 4.2]], [[3.8, 2], [3.8, 6], [3.4, 7.2], [2.2, 7.8], [1, 7.4]]],
  r: [[[0.5, 2], [0.5, 6]], [[0.5, 3.5], [1.5, 2.3], [3, 2]]],
  e: [[[0.5, 4], [3.8, 4], [3.6, 2.8], [2.4, 2], [1, 2.6], [0.4, 4], [1, 5.4], [2.4, 6], [3.8, 5.4]]],
  n: [[[0.5, 2], [0.5, 6]], [[0.5, 3.5], [1.5, 2.2], [2.8, 2.2], [3.5, 3.2], [3.5, 6]]],
  a: [[[3.6, 3], [2.4, 2], [1, 2.4], [0.4, 4], [1, 5.6], [2.4, 6], [3.6, 5]], [[3.6, 2], [3.6, 6]]],
  p: [[[0.5, 2], [0.5, 8]], [[0.5, 3], [1.6, 2.1], [3, 2.3], [3.8, 3.8], [3, 5.4], [1.6, 5.8], [0.5, 5]]],
  l: [[[1, 0], [1, 6]]],
  t: [[[1.5, 0.5], [1.5, 5.5], [2.3, 6]], [[0.3, 2.3], [3, 2.3]]],
  b: [[[0.5, 0], [0.5, 6]], [[0.5, 3.2], [1.6, 2.2], [3, 2.3], [3.8, 3.8], [3, 5.4], [1.6, 5.9], [0.5, 5.2]]],
};
export const FIXTURE_WORDS: readonly string[] = ['green', 'apple', 'table'];

const PW = 612;
const PH = 792;
const UNIT = 3.2; // points per glyph unit
const ADVANCE = 5; // glyph units
const LINE = 60; // points between lines

interface Pen { x: number; y: number; p: number }

const chaikin = (pts: readonly P[], rounds = 2): P[] => {
  let cur: P[] = [...pts];
  for (let r = 0; r < rounds; r++) {
    const next: P[] = [cur[0]!];
    for (let i = 0; i < cur.length - 1; i++) {
      const a = cur[i]!, b = cur[i + 1]!;
      next.push([0.75 * a[0] + 0.25 * b[0], 0.75 * a[1] + 0.25 * b[1]], [0.25 * a[0] + 0.75 * b[0], 0.25 * a[1] + 0.75 * b[1]]);
    }
    next.push(cur[cur.length - 1]!);
    cur = next;
  }
  return cur;
};

/** Dense points about `step` points apart, with a pen pressure that rises and falls along the stroke. */
function densify(pts: readonly P[], step: number): Pen[] {
  const out: Pen[] = [];
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]);
  let run = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!, b = pts[i]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n = Math.max(1, Math.round(len / step));
    for (let k = out.length === 0 ? 0 : 1; k <= n; k++) {
      const t = k / n;
      const s = total === 0 ? 0 : (run + len * t) / total;
      out.push({ x: a[0] + (b[0] - a[0]) * t, y: a[1] + (b[1] - a[1]) * t, p: 0.35 + 0.4 * Math.sin(Math.PI * s) });
    }
    run += len;
  }
  return out;
}

/** The strokes of one page, in drawing order, in PDF coordinates (y up). */
function strokesOfPage(words: readonly string[]): Pen[][] {
  const strokes: Pen[][] = [];
  words.forEach((word, line) => {
    [...word].forEach((letter, index) => {
      for (const glyph of GLYPHS[letter] ?? []) {
        const placed = chaikin(glyph).map(([gx, gy]) => [56 + (index * ADVANCE + gx) * UNIT, PH - (96 + line * LINE + gy * UNIT)] as const);
        strokes.push(densify(placed, 1.4));
      }
    });
  });
  return strokes;
}

const f2 = (n: number): string => (+n.toFixed(2)).toString();
const wOf = (p: number): number => 0.8 + 1.5 * p; // the stroke's width in points, 0.8 to 2.3

function normals(pts: readonly Pen[]): Array<{ nx: number; ny: number; tx: number; ty: number }> {
  return pts.map((_, i) => {
    const a = pts[Math.max(0, i - 2)]!, b = pts[Math.min(pts.length - 1, i + 2)]!;
    const dx = b.x - a.x, dy = b.y - a.y, l = Math.hypot(dx, dy) || 1;
    return { nx: -dy / l, ny: dx / l, tx: dx / l, ty: dy / l };
  });
}

function catmull(pts: ReadonlyArray<{ x: number; y: number }>): string {
  let s = '';
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)]!, p1 = pts[i]!, p2 = pts[i + 1]!, p3 = pts[Math.min(pts.length - 1, i + 2)]!;
    s += `${f2(p1.x + (p2.x - p0.x) / 6)} ${f2(p1.y + (p2.y - p0.y) / 6)} ${f2(p2.x - (p3.x - p1.x) / 6)} ${f2(p2.y - (p3.y - p1.y) / 6)} ${f2(p2.x)} ${f2(p2.y)} c\n`;
  }
  return s;
}

function filledOutline(pts: readonly Pen[]): string {
  const n = normals(pts);
  const L: Array<{ x: number; y: number }> = [];
  const R: Array<{ x: number; y: number }> = [];
  pts.forEach((p, i) => { const h = wOf(p.p) / 2; L.push({ x: p.x + n[i]!.nx * h, y: p.y + n[i]!.ny * h }); R.push({ x: p.x - n[i]!.nx * h, y: p.y - n[i]!.ny * h }); });
  R.reverse();
  const cap = (c: Pen, tx: number, ty: number, nx: number, ny: number, h: number): string => {
    let s = '';
    for (let k = 1; k <= 4; k++) { const a = (Math.PI * k) / 5; s += `${f2(c.x + nx * h * Math.cos(a) + tx * h * Math.sin(a))} ${f2(c.y + ny * h * Math.cos(a) + ty * h * Math.sin(a))} l\n`; }
    return s;
  };
  const e = pts.length - 1;
  const hE = wOf(pts[e]!.p) / 2, hS = wOf(pts[0]!.p) / 2;
  let s = `${f2(L[0]!.x)} ${f2(L[0]!.y)} m\n${catmull(L)}${cap(pts[e]!, n[e]!.tx, n[e]!.ty, n[e]!.nx, n[e]!.ny, hE)}${f2(R[0]!.x)} ${f2(R[0]!.y)} l\n${catmull(R)}`;
  s += cap(pts[0]!, -n[0]!.tx, -n[0]!.ty, -n[0]!.nx, -n[0]!.ny, hS);
  return `${s}h f\n`;
}

const strokedPoly = (pts: readonly Pen[]): string => `${f2(pts[0]!.x)} ${f2(pts[0]!.y)} m\n${pts.slice(1).map((p) => `${f2(p.x)} ${f2(p.y)} l\n`).join('')}S\n`;

/** A white page with ruled-paper hairlines and a margin line. Returns the content and how many stroked rules it holds. */
function ruledTemplate(): { content: string; rules: number } {
  let content = '1 1 1 rg 0 0 612 792 re f\n0.78 0.82 0.9 RG 0.5 w\n';
  let rules = 0;
  for (let y = 740; y > 40; y -= 28) { content += `40 ${y} m 572 ${y} l S\n`; rules += 1; }
  content += '0.9 0.55 0.55 RG 0.8 w\n48 770 m 48 30 l S\n';
  return { content, rules: rules + 1 };
}

/** A PDF of pages with the given content streams (no fonts, no images, no text layer). */
export function contentStreamPdf(contents: readonly string[], size: { w: number; h: number } = { w: PW, h: PH }): Buffer {
  const objects: Buffer[] = [];
  const add = (body: Buffer | string): number => { objects.push(typeof body === 'string' ? Buffer.from(body, 'latin1') : body); return objects.length; };
  const catalog = add('');
  const pagesRoot = add('');
  const pageIds: number[] = [];
  for (const content of contents) {
    const raw = Buffer.from(content, 'latin1');
    const contentId = add(Buffer.concat([Buffer.from(`<< /Length ${raw.length} >>\nstream\n`, 'latin1'), raw, Buffer.from('\nendstream', 'latin1')]));
    pageIds.push(add(`<< /Type /Page /Parent ${pagesRoot} 0 R /MediaBox [0 0 ${size.w} ${size.h}] /Contents ${contentId} 0 R >>`));
  }
  objects[catalog - 1] = Buffer.from(`<< /Type /Catalog /Pages ${pagesRoot} 0 R >>`, 'latin1');
  objects[pagesRoot - 1] = Buffer.from(`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`, 'latin1');
  return assemble(objects, catalog);
}

export interface SamsungVectorNote {
  pdf: Buffer;
  /** Pen strokes drawn on EACH page (equal to the pen paths a recovery must find). */
  strokesPerPage: number;
  /** Template rules (stroked hairlines and the margin line) on each page; 0 without a template. */
  rulesPerPage: number;
  pages: number;
}

/** A handwritten-note PDF of `pages` identical pages (default 1) of the invented words, in one of the three shapes. */
export function samsungVectorPdf(options: { variant: SamsungVariant; words?: readonly string[]; pages?: number }): SamsungVectorNote {
  const strokes = strokesOfPage(options.words ?? FIXTURE_WORDS);
  const template = options.variant === 'filled-ruled' ? ruledTemplate() : { content: '1 1 1 rg 0 0 612 792 re f\n', rules: 0 };
  let content = template.content;
  content += options.variant === 'stroked' ? '0.06 0.09 0.35 RG 1.8 w 1 J 1 j\n' : '0.06 0.09 0.35 rg\n';
  for (const pts of strokes) content += options.variant === 'stroked' ? strokedPoly(pts) : filledOutline(pts);
  const pages = options.pages ?? 1;
  return { pdf: contentStreamPdf(Array.from({ length: pages }, () => content)), strokesPerPage: strokes.length, rulesPerPage: template.rules, pages };
}
