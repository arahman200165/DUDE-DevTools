import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { SaveSphereQueryRequest, SaveSphereReminder } from '@dude-devtools/contracts/hub';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PANEL_DEFINITIONS } from '../../../core/registry/panel-definitions';
import { SAVESPHERE } from '../../../core/savesphere/savesphere.token';
import { createFakeSaveSpherePort } from '../../../core/savesphere/testing/fake-savesphere-port';
import { SAVESPHERE_REMINDERS_PORT } from '../reminders/reminders.token';
import { createFakeRemindersPort, reminder } from '../reminders/testing/reminders-fixtures';
import { SAVESPHERE_REVIEW_PORT } from '../review/review.token';
import { createFakeReviewPort, deck } from '../review/testing/review-fixtures';
import { SAVESPHERE_TASKS_PORT, TASKS_ENVIRONMENT } from '../tasks/tasks.token';
import { completeResponse, createFakeTasksPort, fixedEnvironment, queryResult, taskRow } from '../tasks/testing/tasks-fixtures';
import { SaveSphereAgendaPanel, SaveSphereCardsPanel, SaveSphereHomeRemindersPanel } from './savesphere-structure-panels';

const flush = async (fixture: { detectChanges(): void; whenStable(): Promise<void> }): Promise<void> => {
  for (let i = 0; i < 5; i++) {
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();
  }
};

const click = async (fixture: { detectChanges(): void; whenStable(): Promise<void> }, element: Element | null): Promise<void> => {
  expect(element).not.toBeNull();
  (element as HTMLElement).click();
  await flush(fixture);
};

describe('the structure Home panels are contributed through their own manifests (Milestone 1023)', () => {
  const setup = (overrides: Parameters<typeof createFakeSaveSpherePort>[0] = {}) => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [{ provide: SAVESPHERE, useValue: createFakeSaveSpherePort(overrides) }] });
  };

  it('are lazy, picker-only, and shown only where the structure screens exist', () => {
    for (const id of ['savesphere-agenda', 'savesphere-cards', 'savesphere-reminders']) {
      const panel = PANEL_DEFINITIONS.find((candidate) => candidate.id === id);
      expect(panel, id).toBeDefined();
      expect(panel?.deferUntilVisible).toBe(true);
      expect(panel?.dataDependencies).toContain('savesphere');
      expect(panel?.defaultPlacement).toBeUndefined();
      setup({ capabilities: { history: true, purge: true, markReviewed: true, vault: true, inbox: true, structure: true } });
      expect(TestBed.runInInjectionContext(() => panel!.showWhen!()), id).toBe(true);
      setup({ capabilities: { history: true, purge: true, markReviewed: true, vault: true, inbox: true } });
      expect(TestBed.runInInjectionContext(() => panel!.showWhen!()), id).toBe(false);
      setup({ available: false });
      expect(TestBed.runInInjectionContext(() => panel!.showWhen!()), id).toBe(false);
    }
  });

  it('the Resurfaced panel is real (Milestone 1038): gated on the structure screens like its neighbours and no longer a placeholder', () => {
    const panel = PANEL_DEFINITIONS.find((candidate) => candidate.id === 'savesphere-resurfaced');
    expect(panel?.description).not.toMatch(/later release/);
    setup({ capabilities: { history: true, purge: true, markReviewed: true, vault: true, inbox: true, structure: true } });
    expect(TestBed.runInInjectionContext(() => panel!.showWhen!())).toBe(true);
    setup({ capabilities: { history: true, purge: true, markReviewed: true, vault: true, inbox: true } });
    expect(TestBed.runInInjectionContext(() => panel!.showWhen!())).toBe(false);
  });
});

describe('app-savesphere-agenda-panel', () => {
  async function render(overrides: Parameters<typeof createFakeTasksPort>[0] = {}) {
    TestBed.resetTestingModule();
    let overdue = [taskRow('o1', { status: 'todo', due: '2026-12-09' }, 'Pay rent'), taskRow('o2', { status: 'todo', due: '2026-12-10' }, 'File taxes')];
    let today = ['t1', 't2', 't3', 't4'].map((id) => taskRow(id, { status: 'todo', due: '2026-12-11' }, `Today ${id}`));
    const port = createFakeTasksPort({
      evaluate: vi.fn(async (body: SaveSphereQueryRequest) => queryResult((body.filters?.[0]?.conditions ?? []).some((c) => 'op' in c && c.op === 'before') ? overdue : today)),
      complete: vi.fn(async (id: string) => {
        overdue = overdue.filter((row) => row.item.id !== id);
        today = today.filter((row) => row.item.id !== id);
        return completeResponse(id);
      }),
      ...overrides,
    });
    TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: SAVESPHERE_TASKS_PORT, useValue: port }, { provide: TASKS_ENVIRONMENT, useValue: fixedEnvironment() }] });
    const fixture = TestBed.createComponent(SaveSphereAgendaPanel);
    fixture.detectChanges();
    await flush(fixture);
    return { fixture, root: fixture.nativeElement as HTMLElement, port };
  }

  it('reads nothing before it mounts, then shows the counts and the first five rows with overdue marked in words', async () => {
    TestBed.resetTestingModule();
    const port = createFakeTasksPort();
    TestBed.configureTestingModule({ providers: [{ provide: SAVESPHERE_TASKS_PORT, useValue: port }, { provide: TASKS_ENVIRONMENT, useValue: fixedEnvironment() }] });
    expect(port.evaluate).not.toHaveBeenCalled();

    const { root, port: live } = await render();
    expect(live.evaluate).toHaveBeenCalledTimes(2);
    expect(root.querySelector('[data-testid="savesphere-agenda-panel-count"]')?.textContent).toBe('2 overdue · 4 due today');
    const rows = root.querySelectorAll('li[data-task-id]');
    expect([...rows].map((row) => row.getAttribute('data-task-id'))).toEqual(['o1', 'o2', 't1', 't2', 't3']);
    expect(rows[0]!.querySelector('[data-testid="savesphere-agenda-panel-overdue"]')?.textContent).toContain('Overdue');
    expect(rows[2]!.querySelector('[data-testid="savesphere-agenda-panel-overdue"]')).toBeNull();
    expect(rows[2]!.querySelector('[data-testid="savesphere-agenda-panel-due"]')?.textContent).toBe('Today');
    expect(rows[0]!.querySelector('input[type="checkbox"]')?.getAttribute('aria-label')).toBe('Complete Pay rent');
    expect(root.querySelector('[data-testid="savesphere-agenda-panel-link"]')?.getAttribute('href')).toBe('/savesphere/agenda');
    expect(root.textContent).toContain('1 more in the Agenda.');
  });

  it('completes with the checkbox: the row leaves, the buckets are read again and the panel says what it did', async () => {
    const { fixture, root, port } = await render();
    await click(fixture, root.querySelector('li[data-task-id="o1"] input[type="checkbox"]'));
    expect(port.complete).toHaveBeenCalledExactlyOnceWith('o1', 'America/New_York');
    expect(root.querySelector('li[data-task-id="o1"]')).toBeNull();
    expect(port.evaluate).toHaveBeenCalledTimes(4);
    expect(root.querySelector('[data-testid="savesphere-agenda-panel-count"]')?.textContent).toBe('1 overdue · 4 due today');
    expect(root.querySelector('[data-testid="savesphere-agenda-panel-notice"]')?.textContent).toContain('Completed “Pay rent”.');
  });

  it('says a refusal in a sentence and keeps the row', async () => {
    const { fixture, root } = await render({ complete: vi.fn(async () => { throw Object.assign(new Error('x'), { name: 'HubApiError', status: 404, reason: 'not-found' }); }) });
    await click(fixture, root.querySelector('li[data-task-id="o1"] input[type="checkbox"]'));
    expect(root.querySelector('li[data-task-id="o1"]')).not.toBeNull();
    expect(root.querySelector('[data-testid="savesphere-agenda-panel-notice"]')?.textContent).toContain('no longer exists');
  });

  it('has an honest empty state with a link, and an error with Retry', async () => {
    const empty = await render({ evaluate: vi.fn(async () => queryResult([])) });
    expect(empty.root.querySelector('[data-testid="savesphere-agenda-panel-message"]')?.textContent).toContain('Nothing is due today and nothing is overdue.');
    TestBed.resetTestingModule();
    const failing = await render({ evaluate: vi.fn(async () => { throw new Error('boom'); }) });
    expect(failing.root.querySelector('[role="alert"]')).not.toBeNull();
    expect(failing.root.textContent).toContain('Retry');
  });

  it('says it is unavailable and reads nothing where the tasks port has no adapter', async () => {
    const { root, port } = await render({ available: false });
    expect(port.evaluate).not.toHaveBeenCalled();
    expect(root.querySelector('[data-testid="savesphere-agenda-panel-message"]')?.textContent).toContain('The Agenda is available');
  });
});

describe('app-savesphere-cards-panel', () => {
  async function render(decks = [deck('a', { name: 'Alpha', queue: 4 }), deck('b', { name: 'Beta', queue: 9 }), deck('c', { name: 'Gamma', queue: 0 }), deck('d', { name: 'Delta', queue: 2 }), deck('e', { name: 'Eps', queue: 1 })], available = true) {
    TestBed.resetTestingModule();
    const port = { ...createFakeReviewPort({ decks: vi.fn(async () => ({ decks })) }), available };
    TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: SAVESPHERE_REVIEW_PORT, useValue: port }] });
    const fixture = TestBed.createComponent(SaveSphereCardsPanel);
    fixture.detectChanges();
    await flush(fixture);
    return { fixture, root: fixture.nativeElement as HTMLElement, port };
  }

  beforeEach(() => TestBed.resetTestingModule());

  it('lists the three biggest queues with counts and a Review button to the deck', async () => {
    const { root, port } = await render();
    expect(port.decks).toHaveBeenCalledTimes(1);
    expect(root.querySelector('[data-testid="savesphere-cards-panel-count"]')?.textContent).toContain('16 cards to study today');
    const names = [...root.querySelectorAll('[data-testid="savesphere-cards-panel-name"]')].map((el) => el.textContent);
    expect(names).toEqual(['Beta', 'Alpha', 'Delta']);
    const review = root.querySelector('li[data-deck-id="b"] [data-testid="savesphere-cards-panel-review"]')!;
    expect(review.getAttribute('href')).toBe('/savesphere/review/b');
    expect(review.textContent).toContain('Review (9)');
    expect(review.getAttribute('aria-label')).toBe('Review Beta, 9 cards today');
    expect(root.textContent).toContain('1 more deck to study.');
  });

  it('is honestly empty with no decks and caught up when nothing is due', async () => {
    expect((await render([])).root.querySelector('[data-testid="savesphere-cards-panel-message"]')?.textContent).toContain('No decks yet');
    expect((await render([deck('a', { queue: 0 })])).root.querySelector('[data-testid="savesphere-cards-panel-message"]')?.textContent).toContain('All caught up');
  });

  it('reads nothing where there is no adapter', async () => {
    const { root, port } = await render([], false);
    expect(port.decks).not.toHaveBeenCalled();
    expect(root.querySelector('[data-testid="savesphere-cards-panel-message"]')?.textContent).toContain('Flashcards are available');
  });
});

describe('app-savesphere-home-reminders-panel', () => {
  it('shows what is due now with Snooze and Dismiss (no Delete) and how many come up', async () => {
    TestBed.resetTestingModule();
    localStorage.clear();
    let rows: SaveSphereReminder[] = [
      reminder('due1', { at: '2026-12-11T16:00:00.000Z' }),
      reminder('later1', { at: '2026-12-13T14:00:00.000Z' }),
    ];
    const port = createFakeRemindersPort({
      upTo: vi.fn(async () => rows),
      update: vi.fn(async (id: string, body: { state?: SaveSphereReminder['state'] }) => {
        rows = rows.map((row) => (row.id === id ? { ...row, state: body.state ?? row.state } : row));
        return rows.find((row) => row.id === id)!;
      }),
    });
    TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: SAVESPHERE_REMINDERS_PORT, useValue: port }, { provide: TASKS_ENVIRONMENT, useValue: fixedEnvironment() }] });
    const fixture = TestBed.createComponent(SaveSphereHomeRemindersPanel);
    fixture.detectChanges();
    await flush(fixture);
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('[data-testid="savesphere-reminders-panel-count"]')?.textContent).toBe('1 due now · 1 coming up');
    expect(root.querySelectorAll('[data-reminder-id]')).toHaveLength(1);
    expect(root.querySelector('[data-testid="savesphere-reminder-delete"]')).toBeNull();
    await click(fixture, root.querySelector('[data-testid="savesphere-reminder-dismiss"]'));
    expect(port.update).toHaveBeenCalledExactlyOnceWith('due1', { state: 'dismissed' });
    expect(root.querySelector('[data-testid="savesphere-reminders-panel-count"]')?.textContent).toBe('0 due now · 1 coming up');
    expect(root.textContent).toContain('Nothing is due right now.');
  });

  it('is honestly empty', async () => {
    TestBed.resetTestingModule();
    localStorage.clear();
    TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: SAVESPHERE_REMINDERS_PORT, useValue: createFakeRemindersPort() }, { provide: TASKS_ENVIRONMENT, useValue: fixedEnvironment() }] });
    const fixture = TestBed.createComponent(SaveSphereHomeRemindersPanel);
    fixture.detectChanges();
    await flush(fixture);
    expect((fixture.nativeElement as HTMLElement).querySelector('[data-testid="savesphere-reminders-panel-message"]')?.textContent).toContain('No reminders are due');
  });
});
