import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { SaveSphereNotifyPreferences, SaveSphereReminder, SaveSphereReminderSettings } from '@dude-devtools/contracts/hub';
import { describe, expect, it, vi } from 'vitest';
import { PlatformService } from '../../../../core/platform/platform.service';
import { createFakeNotifyPort, prefsWith } from '../../notify/testing/notify-fixtures';
import { SAVESPHERE_NOTIFY_PORT } from '../../notify/notify.token';
import { SAVESPHERE_RESURFACE_PORT } from '../../resurface/resurface.token';
import { createFakeResurfacePort } from '../../resurface/testing/resurface-fixtures';
import { SAVESPHERE_REVIEW_PORT } from '../../review/review.token';
import { createFakeReviewPort } from '../../review/testing/review-fixtures';
import { SAVESPHERE_TASKS_PORT, TASKS_ENVIRONMENT } from '../../tasks/tasks.token';
import { createFakeTasksPort, fixedEnvironment, queryResult, taskRow } from '../../tasks/testing/tasks-fixtures';
import { SAVESPHERE_REMINDERS_PORT } from '../reminders.token';
import { SETTINGS, createFakeRemindersPort, reminder } from '../testing/reminders-fixtures';
import { SaveSphereRemindersBell } from './savesphere-reminders-bell';

const flush = async (fixture: { detectChanges(): void; whenStable(): Promise<void> }): Promise<void> => {
  for (let i = 0; i < 5; i++) {
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();
  }
};

/** Noon in New York (the specs' clock). */
const DUE = { at: '2026-12-11T16:00:00.000Z' };
const LATER = { at: '2026-12-13T14:00:00.000Z' };

async function mount(initial: SaveSphereReminder[], settings: SaveSphereReminderSettings = SETTINGS, available = true) {
  TestBed.resetTestingModule();
  localStorage.clear();
  let rows = initial;
  const port = {
    ...createFakeRemindersPort({
      upTo: vi.fn(async () => rows),
      settings: vi.fn(async () => settings),
      update: vi.fn(async (id: string, body: { state?: SaveSphereReminder['state']; snoozedUntil?: string | null }) => {
        rows = rows.map((row) => (row.id === id ? { ...row, state: body.state ?? row.state, snoozedUntil: body.snoozedUntil ?? null } : row));
        return rows.find((row) => row.id === id)!;
      }),
    }),
    available,
  };
  TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: SAVESPHERE_REMINDERS_PORT, useValue: port }, { provide: TASKS_ENVIRONMENT, useValue: fixedEnvironment() }] });
  const fixture = TestBed.createComponent(SaveSphereRemindersBell);
  document.body.appendChild(fixture.nativeElement);
  fixture.detectChanges();
  await flush(fixture);
  const el = fixture.nativeElement as HTMLElement;
  const q = <T extends HTMLElement = HTMLElement>(testId: string): T | null => el.querySelector<T>(`[data-testid="${testId}"]`);
  const click = async (target: Element | null): Promise<void> => {
    expect(target).not.toBeNull();
    (target as HTMLElement).click();
    await flush(fixture);
  };
  return { fixture, el, q, click, port };
}

describe('SaveSphereRemindersBell (Milestone 1023)', () => {
  it('renders nothing and reads nothing where the reminders port is unavailable', async () => {
    const { el, port } = await mount([reminder('r1', DUE)], SETTINGS, false);
    expect(el.textContent?.trim()).toBe('');
    expect(port.upTo).not.toHaveBeenCalled();
  });

  it('counts the reminders due now in the badge and the accessible name, and not the ones that come later', async () => {
    const { q } = await mount([reminder('r1', DUE), reminder('r2', DUE), reminder('r3', LATER)]);
    expect(q('reminders-bell')?.getAttribute('aria-label')).toBe('Reminders, 2 due');
    expect(q('reminders-badge')?.textContent?.trim()).toBe('2');
    expect(q('reminders-live')?.textContent).toBe('2 reminders are due.');
  });

  it('shows no badge when nothing is due', async () => {
    const { q } = await mount([reminder('r3', LATER)]);
    expect(q('reminders-badge')).toBeNull();
    expect(q('reminders-bell')?.getAttribute('aria-label')).toBe('Reminders');
  });

  it('defers inside quiet hours: nothing is counted, and nothing is dropped', async () => {
    const { q, port } = await mount([reminder('r1', DUE)], { ...SETTINGS, quietHours: { start: '11:00', end: '13:00', tz: 'America/New_York' } });
    expect(q('reminders-badge')).toBeNull();
    expect(port.update).not.toHaveBeenCalled();
    const outside = await mount([reminder('r1', DUE)], { ...SETTINGS, quietHours: { start: '22:00', end: '07:00', tz: 'America/New_York' } });
    expect(outside.q('reminders-badge')?.textContent?.trim()).toBe('1');
  });

  it('opens a dialog listing the due reminders with the item title as a link, and Escape closes it and returns focus', async () => {
    const { fixture, q, click, el } = await mount([reminder('r1', DUE)]);
    await click(q('reminders-bell'));
    expect(q('reminders-bell')?.getAttribute('aria-expanded')).toBe('true');
    const panel = q('reminders-panel')!;
    expect(panel.getAttribute('role')).toBe('dialog');
    expect(panel.querySelectorAll('[data-reminder-id]')).toHaveLength(1);
    expect(panel.querySelector('[data-testid="savesphere-reminder-item"]')?.getAttribute('href')).toBe('/savesphere/0198f8a0-0000-7000-8000-000000000001');
    expect(panel.querySelector('[data-testid="savesphere-reminder-delete"]')).toBeNull();
    panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await flush(fixture);
    expect(q('reminders-panel')).toBeNull();
    expect(document.activeElement).toBe(q('reminders-bell'));
    expect(el.contains(document.activeElement)).toBe(true);
  });

  it('snoozes 10 minutes from now: the reminder leaves the list and the badge, and the write carries an absolute instant', async () => {
    const { q, click, port } = await mount([reminder('r1', DUE), reminder('r2', DUE)]);
    await click(q('reminders-bell'));
    await click(q('reminders-panel')!.querySelector('[data-reminder-id="r1"] [data-testid="savesphere-reminder-snooze"]'));
    await click(q('reminders-panel')!.querySelector('[data-snooze="10-minutes"]'));
    expect(port.update).toHaveBeenCalledExactlyOnceWith('r1', { state: 'snoozed', snoozedUntil: '2026-12-11T17:10:00.000Z' });
    expect(q('reminders-panel')!.querySelector('[data-reminder-id="r1"]')).toBeNull();
    expect(q('reminders-badge')?.textContent?.trim()).toBe('1');
  });

  it('snoozes an hour and until tomorrow morning (09:00 in the owner\'s zone)', async () => {
    const hour = await mount([reminder('r1', DUE)]);
    await hour.click(hour.q('reminders-bell'));
    await hour.click(hour.q('reminders-panel')!.querySelector('[data-testid="savesphere-reminder-snooze"]'));
    await hour.click(hour.q('reminders-panel')!.querySelector('[data-snooze="1-hour"]'));
    expect(hour.port.update).toHaveBeenCalledExactlyOnceWith('r1', { state: 'snoozed', snoozedUntil: '2026-12-11T18:00:00.000Z' });
    const tomorrow = await mount([reminder('r1', DUE)]);
    await tomorrow.click(tomorrow.q('reminders-bell'));
    await tomorrow.click(tomorrow.q('reminders-panel')!.querySelector('[data-testid="savesphere-reminder-snooze"]'));
    await tomorrow.click(tomorrow.q('reminders-panel')!.querySelector('[data-snooze="tomorrow"]'));
    expect(tomorrow.port.update).toHaveBeenCalledExactlyOnceWith('r1', { state: 'snoozed', snoozedUntil: '2026-12-12T14:00:00.000Z' });
  });

  it('dismisses: the reminder leaves and the empty list says so', async () => {
    const { q, click, port } = await mount([reminder('r1', DUE)]);
    await click(q('reminders-bell'));
    await click(q('reminders-panel')!.querySelector('[data-testid="savesphere-reminder-dismiss"]'));
    expect(port.update).toHaveBeenCalledExactlyOnceWith('r1', { state: 'dismissed' });
    expect(q('reminders-badge')).toBeNull();
    expect(q('reminders-empty')?.textContent).toContain('Nothing is due');
  });

  it('never announces a title: the live region holds a count only', async () => {
    const { q } = await mount([reminder('r1', DUE)]);
    expect(q('reminders-live')?.textContent).toBe('1 reminder is due.');
    expect(q('reminders-live')?.textContent).not.toContain('Title of');
  });
});


/** The bell with every source wired (Hub web): 1 reminder due, 2 tasks (the fake answers each Agenda bucket with one row), 6 cards (1 learning + 5 due) and 2 items to review. */
async function mountFull(prefs: SaveSphereNotifyPreferences, rows: SaveSphereReminder[] = [reminder('r1', DUE)]) {
  TestBed.resetTestingModule();
  localStorage.clear();
  const reminders = {
    ...createFakeRemindersPort({ upTo: vi.fn(async () => rows), settings: vi.fn(async () => SETTINGS), update: vi.fn(async (id: string, body: { state?: SaveSphereReminder['state']; snoozedUntil?: string | null }) => reminder(id, { ...DUE, state: body.state ?? 'pending', snoozedUntil: body.snoozedUntil ?? null })) }),
    available: true,
  };
  const notify = createFakeNotifyPort(prefs);
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: PlatformService, useValue: { hostKind: 'hub-web' } },
      { provide: SAVESPHERE_REMINDERS_PORT, useValue: reminders },
      { provide: SAVESPHERE_NOTIFY_PORT, useValue: notify },
      { provide: SAVESPHERE_TASKS_PORT, useValue: createFakeTasksPort({ evaluate: vi.fn(async () => queryResult([taskRow('t1', { due: '2026-12-11' }, 'Secret Quarterly Salary task')])) }) },
      { provide: SAVESPHERE_REVIEW_PORT, useValue: createFakeReviewPort() },
      { provide: SAVESPHERE_RESURFACE_PORT, useValue: createFakeResurfacePort() },
      { provide: TASKS_ENVIRONMENT, useValue: fixedEnvironment() },
    ],
  });
  const fixture = TestBed.createComponent(SaveSphereRemindersBell);
  document.body.appendChild(fixture.nativeElement);
  fixture.detectChanges();
  await flush(fixture);
  const el = fixture.nativeElement as HTMLElement;
  const q = <T extends HTMLElement = HTMLElement>(testId: string): T | null => el.querySelector<T>(`[data-testid="${testId}"]`);
  const click = async (target: Element | null): Promise<void> => {
    expect(target).not.toBeNull();
    (target as HTMLElement).click();
    await flush(fixture);
  };
  return { fixture, el, q, click, reminders, notify };
}

describe('SaveSphereRemindersBell as the in-app notification channel (Milestone 1039)', () => {
  it('counts tasks, cards and items to review beside the reminders, as content-free rows that link to their lists', async () => {
    const { q, click, el } = await mountFull(prefsWith(() => undefined));
    expect(q('reminders-badge')?.textContent?.trim()).toBe('11');
    expect(q('reminders-bell')?.getAttribute('aria-label')).toBe('Notifications, 11 need your attention');
    expect(q('reminders-live')?.textContent).toBe('11 things need your attention.');
    await click(q('reminders-bell'));
    const rows = Array.from(el.querySelectorAll('[data-testid="notify-summary"] a'));
    expect(rows.map((a) => [a.getAttribute('data-summary'), a.querySelector('span')?.textContent, a.getAttribute('href')])).toEqual([
      ['task', '2 tasks are due today', '/savesphere/agenda'],
      ['cards', '6 cards are due', '/savesphere/review'],
      ['review', '2 items to review', '/savesphere/resurfaced'],
    ]);
    expect(q('notify-summary')!.textContent).not.toContain('Secret');
    expect(q('reminders-live')!.textContent).not.toContain('Secret');
    expect(q('reminders-list')?.querySelectorAll('[data-reminder-id]')).toHaveLength(1);
  });

  it('shows "Notifications are paused" with a link to the settings, and counts and lists nothing', async () => {
    const { q, click } = await mountFull(prefsWith((p) => { p.pauseAll = true; }));
    expect(q('reminders-badge')).toBeNull();
    expect(q('reminders-live')?.textContent).toBe('');
    await click(q('reminders-bell'));
    expect(q('notify-paused')?.textContent).toContain('Notifications are paused');
    expect(q('notify-paused-settings')?.getAttribute('href')).toBe('/settings/savesphere');
    expect(q('reminders-list')).toBeNull();
    expect(q('notify-summary')).toBeNull();
  });

  it('honours the in-app kind switches: a kind that is off is neither counted nor listed', async () => {
    const { q, click, el } = await mountFull(prefsWith((p) => { p.channels['in-app'].kinds.reminder = false; p.channels['in-app'].kinds.cards = false; }));
    expect(q('reminders-badge')?.textContent?.trim()).toBe('4');
    await click(q('reminders-bell'));
    expect(Array.from(el.querySelectorAll('[data-testid="notify-summary"] a')).map((a) => a.getAttribute('data-summary'))).toEqual(['task', 'review']);
    expect(q('reminders-list')).toBeNull();
  });

  it('ignores quiet hours in-app: the counts are still there inside the window', async () => {
    const { q } = await mountFull(prefsWith((p) => { p.quietHours = { enabled: true, start: '00:00', end: '23:59' }; }));
    expect(q('reminders-badge')?.textContent?.trim()).toBe('11');
  });

  it('snoozes by the owner\'s default from the notification preferences', async () => {
    const { q, click, reminders } = await mountFull(prefsWith((p) => { p.snoozeDefaultMinutes = 25; }));
    await click(q('reminders-bell'));
    const first = q('reminders-panel')!.querySelector('[data-reminder-id="r1"] [data-testid="savesphere-reminder-snooze"]');
    await click(first);
    const choice = q('reminders-panel')!.querySelector('[data-snooze="10-minutes"]');
    expect(choice?.textContent?.trim()).toBe('25 minutes');
    await click(choice);
    expect(reminders.update).toHaveBeenCalledExactlyOnceWith('r1', { state: 'snoozed', snoozedUntil: '2026-12-11T17:25:00.000Z' });
  });
});
