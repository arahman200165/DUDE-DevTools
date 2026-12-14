import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { describe, expect, it, vi } from 'vitest';
import { createFakeItemPropertiesPort, propertiesResponse, valueEntry } from '../../properties/testing/item-properties-fixtures';
import { addDays, gridFor, todayIn } from '../calendar-model';
import { DUE, STATUS, TASK_TYPE, createFakeViewsPort, queryResult, queryRow, viewEntry } from '../testing/views-fixtures';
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

const VIEW = 'calendar-view';
const today = todayIn(new Date());

interface Body { filters?: { conditions?: { op?: string; propertyId?: string; from?: string; to?: string }[] }[]; group?: unknown }
const isUnscheduledQuery = (body: Body): boolean => (body.filters ?? []).some((group) => (group.conditions ?? []).some((c) => c.op === 'empty'));

async function render(properties: Parameters<typeof createFakeItemPropertiesPort>[0] = {}) {
  TestBed.resetTestingModule();
  const views = createFakeViewsPort({
    listViews: vi.fn(async () => ({ views: [viewEntry(VIEW, { name: 'Calendar', kind: 'calendar', query: { text: '', filters: [], sorts: [], groupBy: `${DUE}_month` }, visibleProperties: [STATUS] })] })),
    evaluateQuery: vi.fn(async (body: Body) =>
      isUnscheduledQuery(body) ? queryResult([queryRow('t2', { values: {} })]) : queryResult([queryRow('t1', { values: { [DUE]: today } })])),
  });
  const props = createFakeItemPropertiesPort({
    getItemProperties: vi.fn(async (id: string) => propertiesResponse(id, TASK_TYPE, id === 't1' ? [valueEntry(DUE, today, 5)] : [])),
    ...properties,
  });
  TestBed.configureTestingModule({ providers: [provideRouter([]), ...viewsProviders(views, props)] });
  const fixture = TestBed.createComponent(SaveSphereViewsPage);
  fixture.detectChanges();
  await flush(fixture);
  return { fixture, root: fixture.nativeElement as HTMLElement, views, props, store: TestBed.inject(SaveSphereViewsStore) };
}

const click = async (fixture: Parameters<typeof flush>[0], element: Element | null): Promise<void> => {
  (element as HTMLElement).click();
  await flush(fixture);
};

describe('app-savesphere-view-calendar: a date write is an ordinary property write', () => {
  it('places items by day, lists the undated ones, and ANDs the visible range onto the query without saving it', async () => {
    const { root, views, store } = await render();
    expect(root.querySelector('[role="grid"][data-testid="savesphere-calendar-grid"]')).not.toBeNull();
    const cell = root.querySelector(`[role="gridcell"][data-day="${today}"]`);
    expect(cell?.getAttribute('aria-label')).toContain('1 item');
    expect(cell?.querySelector('[data-calendar-item="t1"]')).not.toBeNull();
    expect(root.querySelector('[data-testid="savesphere-calendar-unscheduled"] [data-calendar-item="t2"]')).not.toBeNull();

    const grid = gridFor('month', today, 1);
    const bodies = (views.evaluateQuery as unknown as { mock: { calls: [Body][] } }).mock.calls.map(([body]) => body);
    const main = bodies.find((body) => !isUnscheduledQuery(body))!;
    const range = main.filters!.flatMap((group) => group.conditions ?? []).find((c) => c.op === 'between');
    expect(range?.propertyId).toBe(DUE);
    // The grid is whole weeks around the month; whichever week start the runtime has, the range covers the month's own days.
    expect(range!.from! <= `${today.slice(0, 7)}-01`).toBe(true);
    expect(range!.to! >= `${today.slice(0, 7)}-28`).toBe(true);
    expect(grid.days.length % 7).toBe(0);
    expect(main.group ?? null).toBeNull();
    // Nothing of that went into the saved view, and the view is not "changed".
    expect(views.updateView).not.toHaveBeenCalled();
    expect(store.dirty()).toBe(false);
  });

  it('"Change date" writes the date property at the revision the page read, and the item moves to that day', async () => {
    const { fixture, root, props, views } = await render();
    const target = addDays(today, today.slice(8, 10) === '28' || Number(today.slice(8, 10)) > 20 ? -1 : 1);
    await click(fixture, root.querySelector('[data-calendar-item="t1"] [data-testid="savesphere-calendar-change-date"]'));
    const input = root.querySelector<HTMLInputElement>('[data-testid="savesphere-calendar-change-input"]')!;
    expect(input.value).toBe(today);
    input.value = target;
    await click(fixture, root.querySelector('[data-testid="savesphere-calendar-change-apply"]'));
    expect(props.updateItemProperties).toHaveBeenCalledTimes(1);
    expect(props.updateItemProperties).toHaveBeenCalledWith('t1', { changes: [{ propertyId: DUE, value: target, basedOnRevision: 5, base: today }] });
    expect(root.querySelector(`[role="gridcell"][data-day="${target}"] [data-calendar-item="t1"]`)).not.toBeNull();
    expect(root.querySelector(`[role="gridcell"][data-day="${today}"] [data-calendar-item="t1"]`)).toBeNull();
    expect(views.updateView).not.toHaveBeenCalled();
  });

  it('an undated item gets a day from "Change date", leaves the Unscheduled list, and a failed write puts the item back', async () => {
    let fail: (error: Error) => void = () => undefined;
    const { fixture, root, props } = await render({
      updateItemProperties: vi.fn(() => new Promise((_resolve, reject) => { fail = reject; })),
    });
    await click(fixture, root.querySelector('[data-testid="savesphere-calendar-unscheduled"] [data-testid="savesphere-calendar-change-date"]'));
    root.querySelector<HTMLInputElement>('[data-testid="savesphere-calendar-change-input"]')!.value = today;
    await click(fixture, root.querySelector('[data-testid="savesphere-calendar-change-apply"]'));
    expect(props.updateItemProperties).toHaveBeenCalledWith('t2', { changes: [{ propertyId: DUE, value: today, basedOnRevision: 0, base: null }] });
    // Optimistic: it is on the day and off the Unscheduled list while the write is in flight.
    expect(root.querySelector(`[role="gridcell"][data-day="${today}"] [data-calendar-item="t2"]`)).not.toBeNull();
    expect(root.querySelector('[data-testid="savesphere-calendar-unscheduled"] [data-calendar-item="t2"]')).toBeNull();
    fail(new Error('boom'));
    await flush(fixture);
    expect(root.querySelector(`[role="gridcell"][data-day="${today}"] [data-calendar-item="t2"]`)).toBeNull();
    expect(root.querySelector('[data-testid="savesphere-calendar-unscheduled"] [data-calendar-item="t2"]')).not.toBeNull();
    expect(root.querySelector('[data-testid="savesphere-calendar-message"]')?.textContent).toContain('The item was not moved.');
  });

  it('leaving the calendar reads the view again without its range, as the stored view', async () => {
    const { fixture, root, views, store } = await render();
    expect(views.evaluateView).not.toHaveBeenCalled();
    store.setKind('table');
    await flush(fixture);
    expect(root.querySelector('[data-testid="savesphere-calendar-grid"]')).toBeNull();
    expect(views.evaluateView).toHaveBeenCalledWith(VIEW, {});
  });
});
