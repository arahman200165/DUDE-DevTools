import { describe, expect, it } from 'vitest';
import { isCanvasElementId } from '@dude-devtools/savesphere-canvas';
import { canvasJumpFromQuery, canvasJumpQuery, canvasRoute, isCanvasJumpId } from './canvas-jump';

const query = (params: Record<string, string>) => (name: string): string | null => params[name] ?? null;

describe('canvas jump query', () => {
  it('reads a plain identifier of 1 to 40 characters and nothing else', () => {
    expect(canvasJumpFromQuery(query({ element: 'a' }))).toBe('a');
    expect(canvasJumpFromQuery(query({ element: '123e4567-e89b-12d3-a456-426614174000' }))).toBe('123e4567-e89b-12d3-a456-426614174000');
    expect(canvasJumpFromQuery(query({ element: 'x'.repeat(40) }))).toBe('x'.repeat(40));
    expect(canvasJumpFromQuery(query({}))).toBeNull();
  });

  it('ignores anything that is not a plain identifier', () => {
    for (const bad of ['', ' a', 'a b', 'a/b', '../x', 'x'.repeat(41), 'a;b', '<img src=x>', 'a\nb', 'é', "a'b", 'a%20b', '[object Object]']) {
      expect(canvasJumpFromQuery(query({ element: bad })), JSON.stringify(bad)).toBeNull();
    }
  });

  it('reads only the element parameter (a PDF page or annotation never opens a canvas jump)', () => {
    expect(canvasJumpFromQuery(query({ page: '3', annotation: 'a1' }))).toBeNull();
  });

  it('builds the query and the route from an id that parses, and refuses one that does not', () => {
    expect(canvasJumpQuery('el-1')).toEqual({ element: 'el-1' });
    expect(canvasJumpQuery('bad id')).toBeNull();
    expect(canvasRoute('item1')).toEqual(['/savesphere', 'item1', 'canvas']);
  });

  it('is the same rule as the portable package', () => {
    const samples = ['', 'a', 'A-b_9', 'x'.repeat(40), 'x'.repeat(41), 'a b', 'a.b', 'a/b', 'é', '-', '_', '0', null, 5, undefined, {}];
    for (const sample of samples) expect(isCanvasJumpId(sample), String(sample)).toBe(isCanvasElementId(sample));
  });
});
