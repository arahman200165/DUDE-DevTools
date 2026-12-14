import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TASKS_ENVIRONMENT } from '../../tasks/tasks.token';
import { fixedEnvironment } from '../../tasks/testing/tasks-fixtures';
import { SAVESPHERE_REMINDERS_PORT } from '../reminders.token';
import { ITEM, SETTINGS, createFakeRemindersPort, reminder } from '../testing/reminders-fixtures';
import { SaveSphereRemindersPanel } from './savesphere-reminders-panel';

const flush = async (fixture: { detectChanges(): void; whenStable(): Promise<void> }): Promise<void> => {
  for (let i = 0; i < 5; i++) {
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();
  }
};

async function render(overrides: Parameters<typeof createFakeRemindersPort>[0] = {}) {
  TestBed.resetTestingModule();
  localStorage.clear();
  // The panel re-reads after each change, so the fake keeps the rows as the Hub would.
  const rows = signal([reminder('c1')]);
  const port = createFakeRemindersPort({
    forItem: vi.fn(async () => rows()),
    update: vi.fn(async (id: string, body: { state?: 'snoozed' | 'dismissed'; snoozedUntil?: string | null }) => {
      rows.set(rows().map((row) => (row.id === id ? { ...row, state: body.state ?? row.state, snoozedUntil: body.snoozedUntil ?? null } : row)));
      return rows().find((row) => row.id === id)!;
    }),
    remove: vi.fn(async (id: string) => rows.set(rows().filter((row) => row.id !== id))),
    ...overrides,
  });
  TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: SAVESPHERE_REMINDERS_PORT, useValue: port }, { provide: TASKS_ENVIRONMENT, useValue: fixedEnvironment() }] });
  const fixture = TestBed.createComponent(SaveSphereRemindersPanel);
  fixture.componentRef.setInput('itemId', ITEM);
  fixture.detectChanges();
  await flush(fixture);
  const root = fixture.nativeElement as HTMLElement;
  const click = async (element: Element | null): Promise<void> => {
    expect(element).not.toBeNull();
    (element as HTMLElement).click();
    await flush(fixture);
  };
  const row = (id: string): HTMLElement => root.querySelector<HTMLElement>(`[data-reminder-id="${id}"]`)!;
  return { fixture, root, port, click, row, rows };
}

describe('app-savesphere-reminders-panel', () => {
  beforeEach(() => localStorage.clear());

  it('lists the reminders of the item with their kind, time in the owner zone and state, and the may-fire-twice note', async () => {
    const { root, row } = await render();
    expect(row('c1').querySelector('[data-testid="savesphere-reminder-kind"]')?.textContent).toBe('Reminder');
    expect(row('c1').querySelector('[data-testid="savesphere-reminder-when"]')?.textContent).toContain('Tomorrow 9:00');
    expect(row('c1').querySelector('[data-testid="savesphere-reminder-state"]')?.textContent).toBe('Pending');
    expect(root.querySelector('[data-testid="savesphere-reminders-note"]')?.textContent).toContain('may fire again on another');
  });

  it('snoozes for 10 minutes: one PATCH with the absolute instant, then the row reads Snoozed', async () => {
    const { port, click, row } = await render();
    await click(row('c1').querySelector('[data-testid="savesphere-reminder-snooze"]'));
    await click(row('c1').querySelector('[data-snooze="10-minutes"]'));
    expect(port.update).toHaveBeenCalledTimes(1);
    expect(port.update).toHaveBeenCalledWith('c1', { state: 'snoozed', snoozedUntil: '2026-12-11T17:10:00.000Z' });
    expect(row('c1').querySelector('[data-testid="savesphere-reminder-state"]')?.textContent).toBe('Snoozed');
    expect(row('c1').querySelector('[data-testid="savesphere-reminder-when"]')?.textContent).toContain('Snoozed until Today 12:10');
  });

  it('snoozes until tomorrow morning and until a picked date and time, and refuses a time in the past', async () => {
    const { fixture, root, port, click, row } = await render();
    await click(row('c1').querySelector('[data-testid="savesphere-reminder-snooze"]'));
    await click(row('c1').querySelector('[data-snooze="tomorrow"]'));
    expect(port.update).toHaveBeenLastCalledWith('c1', { state: 'snoozed', snoozedUntil: '2026-12-12T14:00:00.000Z' });

    await click(row('c1').querySelector('[data-testid="savesphere-reminder-snooze"]'));
    await click(row('c1').querySelector('[data-snooze="pick"]'));
    const set = (selector: string, value: string): void => {
      const input = root.querySelector<HTMLInputElement>(selector)!;
      input.value = value;
      input.dispatchEvent(new Event('input'));
    };
    set('[data-testid="savesphere-snooze-date"]', '2026-12-10');
    set('[data-testid="savesphere-snooze-time"]', '08:00');
    await click(root.querySelector('[data-testid="savesphere-snooze-apply"]'));
    expect(root.querySelector('[data-testid="savesphere-snooze-error"]')?.textContent).toBe('Pick a time in the future.');
    expect(port.update).toHaveBeenCalledTimes(1);
    set('[data-testid="savesphere-snooze-date"]', '2026-12-14');
    set('[data-testid="savesphere-snooze-time"]', '08:30');
    await click(root.querySelector('[data-testid="savesphere-snooze-apply"]'));
    expect(port.update).toHaveBeenLastCalledWith('c1', { state: 'snoozed', snoozedUntil: '2026-12-14T13:30:00.000Z' });
    fixture.destroy();
  });

  it('dismisses a reminder: it stays listed as Dismissed with no snooze or dismiss buttons left', async () => {
    const { click, row } = await render();
    await click(row('c1').querySelector('[data-testid="savesphere-reminder-dismiss"]'));
    expect(row('c1').querySelector('[data-testid="savesphere-reminder-state"]')?.textContent).toBe('Dismissed');
    expect(row('c1').querySelector('[data-testid="savesphere-reminder-snooze"]')).toBeNull();
    expect(row('c1').querySelector('[data-testid="savesphere-reminder-dismiss"]')).toBeNull();
    expect(row('c1').querySelector('[data-testid="savesphere-reminder-delete"]')).not.toBeNull();
  });

  it('deletes a custom reminder but offers no Delete on a derived one', async () => {
    const derived = reminder('rem:x:due:0', { kind: 'due', at: '2026-12-12T14:00:00.000Z' });
    const { port, click, row, root } = await render({ forItem: vi.fn(async () => [reminder('c1'), derived]) });
    expect(row('rem:x:due:0').querySelector('[data-testid="savesphere-reminder-delete"]')).toBeNull();
    expect(row('rem:x:due:0').querySelector('[data-testid="savesphere-reminder-kind"]')?.textContent).toBe('At the due time');
    await click(row('c1').querySelector('[data-testid="savesphere-reminder-delete"]'));
    expect(port.remove).toHaveBeenCalledWith('c1');
    expect(root.querySelector('[data-testid="savesphere-reminders-notice"]')?.textContent).toContain('Reminder deleted');
  });

  it('adds a reminder from a preset (tomorrow morning) as an absolute instant', async () => {
    const { port, click, root } = await render();
    await click(root.querySelector('[data-testid="savesphere-reminders-new"]'));
    await click(root.querySelector('[data-preset="tomorrow-morning"]'));
    expect(port.create).toHaveBeenCalledWith(ITEM, '2026-12-12T14:00:00.000Z');
    expect(root.querySelector('[data-testid="savesphere-reminders-form"]')).toBeNull();
  });

  it('shows the time-zone prompt when the browser zone differs from the Hub zone, and reschedules on request', async () => {
    const { port, click, root } = await render({ settings: vi.fn(async () => ({ ...SETTINGS, ownerTimeZone: 'Europe/Paris' })) });
    expect(root.querySelector('[data-testid="savesphere-reminder-zone-prompt"]')?.textContent).toContain('Europe/Paris');
    await click(root.querySelector('[data-testid="savesphere-reminder-reschedule"]'));
    expect(port.reschedule).toHaveBeenCalledWith({ kind: 'zone-changed', newTz: 'America/New_York' });
  });

  it('shows no prompt when the zones agree, and says plainly when the item has no reminders', async () => {
    const { root } = await render({ forItem: vi.fn(async () => []) });
    expect(root.querySelector('[data-testid="savesphere-reminder-zone-prompt"]')).toBeNull();
    expect(root.querySelector('[data-testid="savesphere-reminders-empty"]')).not.toBeNull();
  });
});
