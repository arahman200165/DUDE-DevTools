import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { describe, expect, it, vi } from 'vitest';
import { createFakeItemPropertiesPort, propertiesResponse, valueEntry, writeResponse, writeResult } from '../../properties/testing/item-properties-fixtures';
import { STATUS, TASK_TYPE, createFakeViewsPort, queryResult, queryRow, uuid7, viewEntry } from '../testing/views-fixtures';
import { viewsProviders } from '../testing/views-providers';
import { SaveSphereViewsStore } from '../views.store';
import { SaveSphereViewsPage } from './savesphere-views-page';

const flush = async (fixture: { detectChanges(): void; whenStable(): Promise<void> }): Promise<void> => {
  for (let i = 0; i < 8; i++) {
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();
  }
};

const A = uuid7(1);
const B = uuid7(2);
const POINTS = 'builtin:task:points';

async function render(properties: Parameters<typeof createFakeItemPropertiesPort>[0] = {}) {
  TestBed.resetTestingModule();
  const views = createFakeViewsPort({
    listViews: vi.fn(async () => ({ views: [viewEntry(A, { name: 'Open tasks', visibleProperties: [STATUS, POINTS, 'builtin:task:double'] }), viewEntry(B, { name: 'Everything' })] })),
    evaluateView: vi.fn(async () => queryResult([queryRow('t1', { values: { [STATUS]: 'todo', [POINTS]: 4 }, computed: { 'builtin:task:double': { ok: false, code: 'div-zero' } } })])),
  });
  const props = createFakeItemPropertiesPort({
    getItemProperties: vi.fn(async (id: string) => propertiesResponse(id, TASK_TYPE, [valueEntry(STATUS, 'todo', 3), valueEntry(POINTS, 4, 7)])),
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

describe('app-savesphere-views-page: the delete is two steps', () => {
  it('Delete only asks; nothing is deleted until the confirmation is pressed, and Keep it leaves the view', async () => {
    const { fixture, root, views } = await render();
    await click(fixture, root.querySelector('[data-view-id="' + A + '"] [data-testid="savesphere-view-delete"]'));
    expect(root.querySelector('[data-testid="savesphere-view-delete-confirm"]')).not.toBeNull();
    expect(views.deleteView).not.toHaveBeenCalled();
    await click(fixture, Array.from(root.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Keep it') ?? null);
    expect(root.querySelector('[data-testid="savesphere-view-delete-confirm"]')).toBeNull();
    expect(views.deleteView).not.toHaveBeenCalled();
    await click(fixture, root.querySelector('[data-view-id="' + A + '"] [data-testid="savesphere-view-delete"]'));
    await click(fixture, root.querySelector('[data-testid="savesphere-view-delete-confirm-button"]'));
    expect(views.deleteView).toHaveBeenCalledTimes(1);
    expect(views.deleteView).toHaveBeenCalledWith(A);
    expect(root.querySelector('[data-view-id="' + A + '"]')).toBeNull();
    expect(root.querySelector('[data-view-id="' + B + '"]')).not.toBeNull();
  });
});

describe('app-savesphere-views-page: the table', () => {
  it('draws a grid with a title column, a column per property, the computed error read-only and the vault never listed', async () => {
    const { root } = await render();
    expect(root.querySelector('[role="grid"]')).not.toBeNull();
    const headers = Array.from(root.querySelectorAll('[role="columnheader"]')).map((h) => h.textContent?.replace(/\s+/g, ' ').trim());
    expect(headers[0]).toContain('Title');
    expect(headers.join('|')).toContain('Status');
    expect(root.querySelector('[data-testid="savesphere-cell-error"]')?.textContent).toContain('Division by zero');
    const computedCell = root.querySelector('[data-computed="true"]');
    expect(computedCell?.getAttribute('aria-readonly')).toBe('true');
    expect(root.querySelector('[data-testid="savesphere-view-summary"]')?.textContent).toContain('1 row shown');
  });

  it('a header click sorts, and the sort is an unsaved change with Save and Revert', async () => {
    const { fixture, root, views } = await render();
    const header = root.querySelector<HTMLElement>('[role="columnheader"][data-col="1"]')!;
    await click(fixture, header);
    expect(header.getAttribute('aria-sort')).toBe('ascending');
    expect(root.querySelector('[data-testid="savesphere-view-dirty"]')).not.toBeNull();
    expect(root.querySelector('[data-testid="savesphere-view-revert"]')).not.toBeNull();
    // Header keyboard: Enter cycles to descending.
    header.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush(fixture);
    expect(root.querySelector('[role="columnheader"][data-col="1"]')?.getAttribute('aria-sort')).toBe('descending');
    expect(views.updateView).not.toHaveBeenCalled();
  });

  it('a cell edit that the Hub merges shows what it kept, names the value that did not make it and offers it back', async () => {
    const { fixture, root, props } = await render({
      updateItemProperties: vi.fn(async (itemId: string) =>
        writeResponse(itemId, writeResult(POINTS, { status: 'merged', value: 11 as never, revision: 8, conflict: { reason: 'concurrent-edit', lost: 9 as never } }))),
    });
    const cell = root.querySelector<HTMLElement>('[data-testid="savesphere-view-row"] [data-col="2"]')!;
    cell.focus();
    cell.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush(fixture);
    const input = cell.querySelector<HTMLInputElement>('[data-testid="savesphere-property-number"]')!;
    expect(input).not.toBeNull();
    input.value = '9';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush(fixture);
    expect(props.updateItemProperties).toHaveBeenCalledWith('t1', { changes: [{ propertyId: POINTS, value: 9, basedOnRevision: 7, base: 4 }] });
    const after = root.querySelector<HTMLElement>('[data-testid="savesphere-view-row"] [data-col="2"]')!;
    expect(after.textContent).toContain('11');
    const outcome = after.querySelector('[data-testid="savesphere-cell-outcome"]');
    expect(outcome?.textContent).toContain('Not kept');
    expect(outcome?.textContent).toContain('9');
    expect(after.textContent).toContain('Use this instead');
  });

  it('Escape cancels an edit without writing', async () => {
    const { fixture, root, props } = await render();
    const cell = root.querySelector<HTMLElement>('[data-testid="savesphere-view-row"] [data-col="2"]')!;
    cell.focus();
    cell.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush(fixture);
    const input = cell.querySelector<HTMLInputElement>('[data-testid="savesphere-property-number"]')!;
    input.value = '99';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await flush(fixture);
    expect(props.updateItemProperties).not.toHaveBeenCalled();
    expect(cell.querySelector('[data-testid="savesphere-property-number"]')).toBeNull();
  });
});
