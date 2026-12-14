import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { calendarView, type JournalTarget, type YearMonth } from '../journal-model';
import { SaveSphereJournalCalendar } from './savesphere-journal-calendar';

const ENTRIES = [{ id: 'a', date: '2026-12-14', period: 'day' as const }, { id: 'w', date: '2026-12-07', period: 'week' as const }];

async function render(open: JournalTarget = { period: 'day', date: '2026-12-14' }, month: YearMonth = { year: 2026, month: 12 }) {
  TestBed.resetTestingModule();
  const fixture = TestBed.createComponent(SaveSphereJournalCalendar);
  fixture.componentRef.setInput('view', calendarView(month, ENTRIES, '2026-12-15', open));
  fixture.componentRef.setInput('month', month);
  fixture.componentRef.setInput('selected', open);
  const days: string[] = [];
  const weeks: string[] = [];
  const steps: number[] = [];
  fixture.componentInstance.openDay.subscribe((d) => days.push(d));
  fixture.componentInstance.openWeek.subscribe((w) => weeks.push(w));
  fixture.componentInstance.monthStep.subscribe((n) => steps.push(n));
  fixture.detectChanges();
  await fixture.whenStable();
  const root = fixture.nativeElement as HTMLElement;
  const cell = (date: string): HTMLButtonElement => root.querySelector<HTMLButtonElement>(`[data-date="${date}"]`)!;
  const press = async (from: HTMLElement, key: string): Promise<void> => {
    from.focus();
    from.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    fixture.detectChanges();
    await fixture.whenStable();
  };
  return { fixture, root, cell, press, days, weeks, steps };
}

describe('app-savesphere-journal-calendar', () => {
  it('is a labelled grid with Monday-first headers, dots on days with entries and today and the open day named in their labels', async () => {
    const { root, cell } = await render();
    expect(root.querySelector('[role="grid"]')!.getAttribute('aria-labelledby')).toBe(root.querySelector('h2')!.id);
    expect([...root.querySelectorAll('[role="columnheader"]')].map((h) => h.textContent!.trim())).toEqual(['Wk', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
    expect(root.querySelectorAll('[role="row"]')).toHaveLength(6);
    expect(cell('2026-12-14').querySelector('[data-testid="savesphere-journal-dot"]')).not.toBeNull();
    expect(cell('2026-12-16').querySelector('[data-testid="savesphere-journal-dot"]')).toBeNull();
    expect(cell('2026-12-14').getAttribute('aria-label')).toBe('Monday, 14 December 2026, has an entry, open');
    expect(cell('2026-12-15').getAttribute('aria-current')).toBe('date');
    expect(cell('2026-12-14').closest('[role="gridcell"]')!.getAttribute('aria-selected')).toBe('true');
  });

  it('has exactly one day in the tab order, the open one', async () => {
    const { root } = await render();
    const stops = [...root.querySelectorAll<HTMLElement>('[data-date]')].filter((b) => b.tabIndex === 0);
    expect(stops.map((b) => b.dataset['date'])).toEqual(['2026-12-14']);
  });

  it('arrow keys move the focus by a day or a week, and Home and End to the ends of the row', async () => {
    const { cell, press, fixture } = await render();
    await press(cell('2026-12-14'), 'ArrowRight');
    expect(document.activeElement).toBe(cell('2026-12-15'));
    await press(cell('2026-12-15'), 'ArrowDown');
    expect(document.activeElement).toBe(cell('2026-12-22'));
    await press(cell('2026-12-22'), 'End');
    expect(document.activeElement).toBe(cell('2026-12-27'));
    await press(cell('2026-12-27'), 'Home');
    expect(document.activeElement).toBe(cell('2026-12-21'));
    expect(cell('2026-12-21').tabIndex).toBe(0);
    expect(cell('2026-12-14').tabIndex).toBe(-1);
    fixture.destroy();
  });

  it('Enter opens the focused day (a native button click) and W opens its week entry', async () => {
    const { cell, press, days, weeks, root } = await render();
    cell('2026-12-16').click();
    expect(days).toEqual(['2026-12-16']);
    await press(cell('2026-12-16'), 'w');
    expect(weeks).toEqual(['2026-12-14']);
    root.querySelector<HTMLButtonElement>('[data-week-button="2026-12-07"]')!.click();
    expect(weeks).toEqual(['2026-12-14', '2026-12-07']);
  });

  it('leaving the grid asks for the neighbouring month, while a greyed day of the next month is focused in place', async () => {
    const { cell, press, steps } = await render();
    await press(cell('2026-12-31'), 'ArrowRight');
    expect(steps).toEqual([]);
    expect(document.activeElement).toBe(cell('2027-01-01'));
    await press(cell('2026-12-14'), 'PageDown');
    expect(steps).toEqual([1]);
    await press(cell('2026-12-14'), 'ArrowUp');
    await press(cell('2026-12-07'), 'PageUp');
    expect(steps).toEqual([1, -1]);
  });

  it('marks the open week by pressed state and text, not colour alone', async () => {
    const { root } = await render({ period: 'week', date: '2026-12-14' });
    const button = root.querySelector('[data-week-button="2026-12-14"]')!;
    expect(button.getAttribute('aria-pressed')).toBe('true');
    expect(button.getAttribute('aria-label')).toBe('Week 51, open');
  });
});
