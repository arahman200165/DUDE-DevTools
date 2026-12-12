/** Seeded fixtures for the canvas specs: small synthetic strokes and mixed scenes. No font data. */
import { packStrokeData, type InkPoint, type Stroke } from '@dude-devtools/savesphere-ink';
import type { ElementInit } from '../types.js';

/** Seeded PRNG (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A synthetic pen stroke of `n` points, a wavy line starting near (seed * 10, seed * 7). */
export function penStroke(seed: number, n = 30, id = `s${seed}`): Stroke {
  const points: InkPoint[] = [];
  for (let i = 0; i < n; i++) points.push({ x: seed * 10 + i * 2, y: seed * 7 + Math.sin(i / 4 + seed) * 6, t: i * 4, pressure: 0.5, tilt: 0.7, orientation: 3.9 });
  return { id, tool: 'pen', brush: 'pressure-pen', size: 3, color: 'auto', startTime: 0, points };
}

export function penBlob(seed: number, n = 30): Uint8Array {
  const s = penStroke(seed, n);
  return packStrokeData({ tool: s.tool, brush: s.brush, size: s.size, startTime: s.startTime, points: s.points });
}

export const ink = (id: string, seed: number, extra: Partial<ElementInit> = {}): ElementInit => ({ id, kind: 'ink', data: penBlob(seed), ...extra });
export const shape = (id: string, x: number, y: number, extra: Partial<ElementInit> = {}): ElementInit => ({
  id,
  kind: 'shape',
  transform: [x, y],
  w: 80,
  h: 60,
  data: { shape: 'rectangle' },
  style: { stroke: '#ffffff', sw: 2 },
  ...extra,
});
export const frame = (id: string, x: number, y: number, w: number, h: number, extra: Partial<ElementInit> = {}): ElementInit => ({ id, kind: 'frame', transform: [x, y], w, h, style: { title: id }, ...extra });
export const connector = (id: string, extra: Partial<ElementInit> = {}): ElementInit => ({ id, kind: 'connector', pointA: [0, 0], pointB: [100, 0], ...extra });

const WORDS = 'ink canvas layer zoom stroke merge replica frame card shape plan idea todo review sketch note draft link graph arrow cluster pen tile cache index sync offline'.split(' ');

/**
 * A mixed scene like the Milestone 966 spike's: ink, shapes, connectors, frames, text, cards and images in the same
 * proportions (60 / 13 / 1.6 / 0.4 / 10 / 10 / 5 %). IDs are unique and increase with the index.
 */
export function mixedScene(total: number, seed = 966): ElementInit[] {
  const r = rng(seed);
  const rnd = (a: number, b: number): number => Math.round(a + r() * (b - a));
  const word = (): string => WORDS[Math.floor(r() * WORDS.length)]!;
  const nInk = Math.round(total * 0.6);
  const nText = Math.round(total * 0.1);
  const nCard = Math.round(total * 0.1);
  const nConn = Math.round(total * 0.016);
  const nFrame = Math.max(1, Math.round(total * 0.004));
  const nImg = Math.round(total * 0.05);
  const nShape = total - nInk - nText - nCard - nConn - nFrame - nImg;
  const out: ElementInit[] = [];
  let n = 0;
  const id = (p: string): string => `${p}${String(n++).padStart(6, '0')}`;
  const shapeIds: string[] = [];
  for (let i = 0; i < nFrame; i++) out.push(frame(id('f'), rnd(0, 7000), rnd(0, 4000), rnd(600, 1200), rnd(400, 900)));
  for (let i = 0; i < nShape; i++) {
    const sid = id('s');
    shapeIds.push(sid);
    out.push(shape(sid, rnd(0, 7700), rnd(0, 4700), { w: rnd(40, 220), h: rnd(30, 180), data: { shape: (['rectangle', 'ellipse', 'diamond', 'triangle', 'line'] as const)[Math.floor(r() * 5)] }, style: { stroke: '#9ecbff', fill: r() < 0.5 ? '#ffd47955' : null, sw: 2 } }));
  }
  for (let i = 0; i < nConn; i++) out.push(connector(id('c'), { bindA: shapeIds[Math.floor(r() * shapeIds.length)], bindB: shapeIds[Math.floor(r() * shapeIds.length)], pointA: [0, 0], pointB: [10, 10], style: { stroke: '#cccccc', sw: 2 } }));
  for (let i = 0; i < nInk; i++) out.push(ink(id('i'), 1 + Math.floor(r() * 400), { transform: r() < 0.1 ? [rnd(-30, 30), rnd(-30, 30)] : undefined, color: r() < 0.1 ? '#ff6b6b' : undefined }));
  for (let i = 0; i < nText; i++) out.push({ id: id('t'), kind: 'text', transform: [rnd(0, 7600), rnd(0, 4800)], w: rnd(140, 300), h: rnd(40, 100), text: Array.from({ length: rnd(3, 18) }, word).join(' ') });
  for (let i = 0; i < nCard; i++) out.push({ id: id('k'), kind: 'card', transform: [rnd(0, 7700), rnd(0, 4800)], w: 220, h: 120, data: { item: `item-${i}`, title: `Note ${i}: ${word()} ${word()}`, tags: ['ink', 'plan', 'todo'].slice(0, rnd(0, 3)), snippet: Array.from({ length: rnd(4, 12) }, word).join(' ') } });
  for (let i = 0; i < nImg; i++) {
    const w = rnd(160, 320);
    out.push({ id: id('m'), kind: 'image', transform: [rnd(0, 7600), rnd(0, 4700)], w, h: Math.round((w * 3) / 4), data: { sha: `gen-${Math.floor(r() * 24)}` } });
  }
  // interleave the kinds in z order
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  // frames first, so children added later can name them (none here); batch order is z order
  return out;
}
