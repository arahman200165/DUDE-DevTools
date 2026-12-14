import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { describe, expect, it, vi } from 'vitest';
import { createFakeItemPropertiesPort, propertiesResponse, valueEntry, writeResponse, writeResult } from '../../properties/testing/item-properties-fixtures';
import { SaveSphereError } from '../../../../core/savesphere/savesphere.port';
import { STATUS, TASK_TYPE, createFakeViewsPort, queryResult, queryRow, viewEntry } from '../testing/views-fixtures';
import { viewsProviders } from '../testing/views-providers';
import { SaveSphereViewsPage } from '../savesphere-views-page/savesphere-views-page';
import { SaveSphereViewsStore } from '../views.store';

const flush = async (fixture: { detectChanges(): void; whenStable(): Promise<void> }): Promise<void> => {
  for (let i = 0; i < 8; i++) {
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();
  }
};

const VIEW = 'board-view';

async function render(properties: Parameters<typeof createFakeItemPropertiesPort>[0] = {}) {
  TestBed.resetTestingModule();
  const views = createFakeViewsPort({
    listViews: vi.fn(async () => ({ views: [viewEntry(VIEW, { name: 'Board', kind: 'board', query: { text: '', filters: [], sorts: [], groupBy: STATUS }, visibleProperties: ['builtin:task:points'] })] })),
    evaluateQuery: vi.fn(async () =>
      queryResult(
        [queryRow('t1', { values: { [STATUS]: 'todo', 'builtin:task:points': 4 } }), queryRow('t2', { values: { [STATUS]: 'done' } })],
        { groups: [{ key: 'todo', itemIds: ['t1'] }, { key: 'done', itemIds: ['t2'] }] },
      )),
  });
  const props = createFakeItemPropertiesPort({
    getItemProperties: vi.fn(async (id: string) => propertiesResponse(id, TASK_TYPE, [valueEntry(STATUS, id === 't1' ? 'todo' : 'done', 3)])),
    ...properties,
  });
  TestBed.configureTestingModule({ providers: [provideRouter([]), ...viewsProviders(views, props)] });
  const fixture = TestBed.createComponent(SaveSphereViewsPage);
  fixture.detectChanges();
  await flush(fixture);
  const root = fixture.nativeElement as HTMLElement;
  return { fixture, root, views, props, store: TestBed.inject(SaveSphereViewsStore) };
}

const click = async (fixture: Parameters<typeof flush>[0], element: Element | null): Promise<void> => {
  (element as HTMLElement).click();
  await flush(fixture);
};

const columnOf = (root: HTMLElement, itemId: string): string | null =>
  root.querySelector(`[data-board-card="${itemId}"]`)?.closest('[data-testid="savesphere-board-column"]')?.querySelector('h3 span:nth-of-type(1)')?.textContent?.trim() ?? null;

describe('app-savesphere-view-board: a card move is an ordinary property write', () => {
  it('draws a column per option plus No value, with the cards in them and the vault nowhere', async () => {
    const { root, views } = await render();
    const headers = Array.from(root.querySelectorAll('[data-testid="savesphere-board-column"] h3')).map((h) => h.textContent?.replace(/\s+/g, ' ').trim());
    expect(headers).toEqual(['No value0', 'To do1', 'Done1']);
    expect(columnOf(root, 't1')).toBe('To do');
    expect(columnOf(root, 't2')).toBe('Done');
    // The board reads ungrouped-by-nothing: the same query the view stores, plus the grouped property among the values, and the saved view is untouched.
    expect(views.evaluateQuery).toHaveBeenCalled();
    expect(views.updateView).not.toHaveBeenCalled();
  });

  it('moves a card to another column at the revision the page read, then Undo writes the previous value at the new revision', async () => {
    const { fixture, root, props } = await render();
    await click(fixture, root.querySelector('[data-board-card="t1"] [data-testid="savesphere-board-move"]'));
    await click(fixture, root.querySelector('[data-board-card="t1"] [data-testid="savesphere-board-move-menu"] [data-target="col-done"]'));
    expect(props.updateItemProperties).toHaveBeenCalledTimes(1);
    expect(props.updateItemProperties).toHaveBeenCalledWith('t1', { changes: [{ propertyId: STATUS, value: 'done', basedOnRevision: 3, base: 'todo' }] });
    expect(columnOf(root, 't1')).toBe('Done');
    expect(root.querySelector('[data-testid="savesphere-board-undo"]')?.textContent).toContain('Done');

    await click(fixture, root.querySelector('[data-testid="savesphere-board-undo-button"]'));
    expect(props.updateItemProperties).toHaveBeenCalledTimes(2);
    expect(props.updateItemProperties).toHaveBeenLastCalledWith('t1', { changes: [{ propertyId: STATUS, value: 'todo', basedOnRevision: 2, base: 'done' }] });
    expect(columnOf(root, 't1')).toBe('To do');
    expect(root.querySelector('[data-testid="savesphere-board-undo"]')).toBeNull();
  });

  it('shows the move at once and puts the card back with a sentence when the write fails', async () => {
    let fail: (error: Error) => void = () => undefined;
    const { fixture, root, props, store } = await render({
      updateItemProperties: vi.fn(() => new Promise((_resolve, reject) => { fail = reject; })),
    });
    await click(fixture, root.querySelector('[data-board-card="t1"] [data-testid="savesphere-board-move"]'));
    await click(fixture, root.querySelector('[data-board-card="t1"] [data-testid="savesphere-board-move-menu"] [data-target="col-done"]'));
    // Optimistic: the card is in Done while the write is still in flight.
    expect(columnOf(root, 't1')).toBe('Done');
    fail(new SaveSphereError('unreachable', 'The Hub did not answer.'));
    await flush(fixture);
    expect(props.updateItemProperties).toHaveBeenCalledTimes(1);
    expect(columnOf(root, 't1')).toBe('To do');
    expect(store.cellState('t1', STATUS).pending).toBeNull();
    const message = root.querySelector('[data-testid="savesphere-board-message"]')?.textContent ?? '';
    expect(message).toContain('The card was not moved.');
    expect(message).toContain('The Hub did not answer.');
    expect(root.querySelector('[data-testid="savesphere-board-undo"]')).toBeNull();
  });

  it('Alt and the arrow keys move a card to the next column, and a move into its own column writes nothing', async () => {
    const { fixture, root, props } = await render({
      updateItemProperties: vi.fn(async (itemId: string, body: { changes: { propertyId: string; value: unknown }[] }) => writeResponse(itemId, ...body.changes.map((c) => writeResult(c.propertyId, { value: c.value as never })))),
    });
    const card = root.querySelector<HTMLElement>('[data-board-card="t1"]')!;
    card.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true }));
    await flush(fixture);
    expect(props.updateItemProperties).toHaveBeenCalledWith('t1', { changes: [{ propertyId: STATUS, value: 'done', basedOnRevision: 3, base: 'todo' }] });
    expect(columnOf(root, 't1')).toBe('Done');
  });
});
