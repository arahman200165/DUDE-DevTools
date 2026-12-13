import { describe, expect, it } from 'vitest';
import { canvasRoute, elementParam, isElementId, itemParam, itemRoute } from './item-route';

describe('where an item opens (Milestone 994 part B)', () => {
  it('opens a canvas on the canvas screen, with the element a search hit names, and everything else on the item screen', () => {
    expect(itemRoute('canvas', 'cv-1')).toBe('/savesphere/canvas?item=cv-1');
    expect(itemRoute('canvas', 'cv-1', 'el_7')).toBe('/savesphere/canvas?item=cv-1&element=el_7');
    expect(itemRoute('note', 'n1')).toBe('/savesphere/n1');
    expect(itemRoute('note', 'n1', 'b 1')).toBe('/savesphere/n1?block=b%201');
    expect(itemRoute('file', 'f1')).toBe('/savesphere/f1');
    expect(itemRoute('bookmark', 'b1')).toBe('/savesphere/b1');
    expect(itemRoute(undefined, 'x')).toBe('/savesphere/x');
    expect(itemRoute(null, 'x', null)).toBe('/savesphere/x');
  });

  it('never puts anything but a plain element ID in the canvas route', () => {
    for (const bad of ['', 'a b', 'a/b', '../x', 'a&item=other', 'x'.repeat(41), '\u00e9', 'a?b', '<script>']) {
      expect(isElementId(bad), JSON.stringify(bad)).toBe(false);
      expect(canvasRoute('cv-1', bad)).toBe('/savesphere/canvas?item=cv-1');
    }
    for (const good of ['a', 'el_7', 'A-b_9', 'x'.repeat(40)]) expect(isElementId(good), good).toBe(true);
    expect(canvasRoute('cv 1&x=y')).toBe('/savesphere/canvas?item=cv%201%26x%3Dy');
  });

  it('reads route parameters strictly: a string or the first of a list, an element ID only', () => {
    expect(elementParam('el_1')).toBe('el_1');
    expect(elementParam(['el_1', 'el_2'])).toBe('el_1');
    for (const bad of [undefined, null, 7, {}, '', 'a b', ['../x'], []]) expect(elementParam(bad)).toBeUndefined();
    expect(itemParam('cv-1')).toBe('cv-1');
    expect(itemParam(['cv-1'])).toBe('cv-1');
    for (const bad of [undefined, 3, '', 'a/b', 'x'.repeat(65), '../x']) expect(itemParam(bad)).toBe('');
  });
});
