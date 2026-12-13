import { describe, expect, it } from 'vitest';
import { ITEM_DRAG_MIME, decodeItemDrag, encodeItemDrag, isItemDrag, startItemDrag } from './card-drag';

describe('item drag payload (Milestone 993, PD-234)', () => {
  it('carries the item ids and nothing else', () => {
    expect(JSON.parse(encodeItemDrag(['a', 'b']))).toEqual({ items: ['a', 'b'] });
    expect(decodeItemDrag(encodeItemDrag(['n1', 'n2']))).toEqual(['n1', 'n2']);
  });

  it('removes duplicates and malformed ids, and caps the list at 300', () => {
    expect(decodeItemDrag(encodeItemDrag(['a', 'a', '', 'b c', 'x'.repeat(200), 'ok']))).toEqual(['a', 'ok']);
    const many = Array.from({ length: 500 }, (_, i) => `item-${i}`);
    expect(decodeItemDrag(encodeItemDrag(many))).toHaveLength(300);
    expect(decodeItemDrag(JSON.stringify({ items: many }))).toHaveLength(300);
  });

  it.each([
    ['null', null], ['undefined', undefined], ['empty', ''], ['not json', '{items'], ['an array', '["a"]'], ['a string', '"a"'], ['a number', '7'],
    ['no items key', '{}'], ['items not a list', '{"items":"a"}'], ['an extra key (a title smuggled in)', '{"items":["a"],"title":"Secret"}'],
    ['__proto__ key', '{"__proto__":{"items":["a"]}}'], ['too large', `{"items":["a"],"pad":"${'x'.repeat(70_000)}"}`],
  ])('answers no ids for %s', (_name, raw) => {
    expect(decodeItemDrag(raw as string | null | undefined)).toEqual([]);
  });

  it('ignores non-string entries', () => {
    expect(decodeItemDrag('{"items":[1,null,{"id":"a"},["b"],"fine"]}')).toEqual(['fine']);
  });

  it('recognises an item drag from its types, before the drop', () => {
    expect(isItemDrag([ITEM_DRAG_MIME, 'text/plain'])).toBe(true);
    expect(isItemDrag(['Files'])).toBe(false);
    expect(isItemDrag(undefined)).toBe(false);
  });

  it('starts a drag with the id payload and the title as plain text only', () => {
    const set: Record<string, string> = {};
    const dataTransfer = { setData: (type: string, value: string) => { set[type] = value; }, effectAllowed: 'none' } as unknown as DataTransfer;
    startItemDrag({ dataTransfer }, 'n1', 'My note');
    expect(JSON.parse(set[ITEM_DRAG_MIME]!)).toEqual({ items: ['n1'] });
    expect(set['text/plain']).toBe('My note');
    expect(dataTransfer.effectAllowed).toBe('copyLink');
    startItemDrag({ dataTransfer: null }, 'n1', 'x');
  });
});
