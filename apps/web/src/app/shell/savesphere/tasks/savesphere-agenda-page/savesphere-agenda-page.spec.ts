import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { describe, expect, it, vi } from 'vitest';
import { SAVESPHERE_TASKS_PORT, TASKS_ENVIRONMENT } from '../tasks.token';
import { createFakeTasksPort, fixedEnvironment, queryResult, taskRow } from '../testing/tasks-fixtures';
import { SaveSphereAgendaPage } from './savesphere-agenda-page';

const flush = async (fixture: { detectChanges(): void; whenStable(): Promise<void> }): Promise<void> => {
  for (let i = 0; i < 5; i++) {
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();
  }
};

async function render(overrides: Parameters<typeof createFakeTasksPort>[0] = {}) {
  TestBed.resetTestingModule();
  let rows = [taskRow('a', { status: 'todo', due: '2026-12-10', priority: 'high' }, 'Pay rent'), taskRow('b', { status: 'doing', due: '2026-12-11' }, 'Call the bank')];
  const port = createFakeTasksPort({
    evaluate: vi.fn(async () => queryResult(rows)),
    complete: vi.fn(async (id: string) => {
      rows = rows.filter((row) => row.item.id !== id);
      return (await import('../testing/tasks-fixtures')).completeResponse(id);
    }),
    undoComplete: vi.fn(async (id: string) => {
      rows = [taskRow('a', { status: 'todo', due: '2026-12-10', priority: 'high' }, 'Pay rent'), ...rows.filter((row) => row.item.id !== id)];
      return { task: { itemId: id, status: 'todo' as const, due: null, completedAt: null, itemRevision: 3 }, removedCompletionId: 'x' };
    }),
    ...overrides,
  });
  TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: SAVESPHERE_TASKS_PORT, useValue: port }, { provide: TASKS_ENVIRONMENT, useValue: fixedEnvironment() }] });
  const fixture = TestBed.createComponent(SaveSphereAgendaPage);
  fixture.detectChanges();
  await flush(fixture);
  const root = fixture.nativeElement as HTMLElement;
  const click = async (element: Element | null): Promise<void> => {
    (element as HTMLElement).click();
    await flush(fixture);
  };
  const row = (id: string): HTMLElement => root.querySelector<HTMLElement>(`[data-task-id="${id}"]`)!;
  return { fixture, root, port, click, row };
}

describe('app-savesphere-agenda-page', () => {
  it('lists the open bucket with an accessible checkbox, overdue marking that is not colour alone, and priority', async () => {
    const { root, row } = await render();
    expect(root.querySelector('h2')?.textContent).toContain('Today');
    expect(root.querySelectorAll('[data-testid="savesphere-agenda-list"] [data-task-id]')).toHaveLength(2);
    const check = row('a').querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(check.getAttribute('aria-label')).toBe('Complete Pay rent');
    expect(row('a').querySelector('[data-testid="savesphere-task-overdue"]')?.textContent).toContain('Overdue');
    expect(row('a').querySelector('[data-testid="savesphere-task-priority"]')?.textContent).toContain('High priority');
    expect(row('b').querySelector('[data-testid="savesphere-task-overdue"]')).toBeNull();
    expect(root.querySelector('nav[aria-label="Agenda buckets"] [aria-current="page"]')?.textContent).toContain('Today');
  });

  it('completes with the checkbox, drops the row, offers Undo, and Undo brings the task back', async () => {
    const { root, port, click, row } = await render();
    await click(row('a').querySelector('input[type="checkbox"]'));
    expect(port.complete).toHaveBeenCalledExactlyOnceWith('a', 'America/New_York');
    expect(row('a')).toBeNull();
    const bar = root.querySelector('[data-testid="savesphere-agenda-undo"]')!;
    expect(bar.textContent).toContain('Completed “Pay rent”');
    expect(bar.textContent).toContain('10 seconds');
    await click(root.querySelector('[data-testid="savesphere-agenda-undo-button"]'));
    expect(port.undoComplete).toHaveBeenCalledExactlyOnceWith('a', { revisionId: 'rev-1' });
    expect(row('a')).not.toBeNull();
    expect(root.querySelector('[data-testid="savesphere-agenda-undo-button"]')).toBeNull();
    expect(root.querySelector('[data-testid="savesphere-agenda-notice"]')?.textContent).toContain('Restored “Pay rent”');
  });

  it('a repeating task shows its rule in words and a Skip button; skipping offers Undo with the next due', async () => {
    const rows = [taskRow('r', { status: 'todo', due: '2026-12-11', recurrence: 'FREQ=WEEKLY;BYDAY=MO,WE;INTERVAL=2' }, 'Water plants'), taskRow('n', { status: 'todo', due: '2026-12-11' }, 'No repeat')];
    const { root, port, click, row } = await render({ evaluate: vi.fn(async () => queryResult(rows)) });
    expect(row('r').querySelector('[data-testid="savesphere-task-repeat"]')?.textContent).toBe('Repeats: Every 2 weeks on Mon, Wed');
    expect(row('n').querySelector('[data-testid="savesphere-task-skip"]')).toBeNull();
    await click(row('r').querySelector('[data-testid="savesphere-task-skip"]'));
    expect(port.skip).toHaveBeenCalledExactlyOnceWith('r', 'America/New_York');
    const bar = root.querySelector('[data-testid="savesphere-agenda-undo"]')!;
    expect(bar.textContent).toContain('Skipped “Water plants”');
    expect(bar.textContent).toContain('Next: Fri, Dec 18');
    await click(root.querySelector('[data-testid="savesphere-agenda-undo-button"]'));
    expect(port.undoSkip).toHaveBeenCalledExactlyOnceWith('r', { revisionId: 'skip-1' });
    expect(port.undoComplete).not.toHaveBeenCalled();
  });

  it('a refused completion keeps the row and says so', async () => {
    const { root, click, row } = await render({ complete: vi.fn(async () => { throw new TypeError('failed to fetch'); }) });
    await click(row('a').querySelector('input[type="checkbox"]'));
    expect(row('a')).not.toBeNull();
    expect(root.querySelector('[data-testid="savesphere-agenda-notice"]')?.textContent).toContain('could not be reached');
    expect(root.querySelector('[data-testid="savesphere-agenda-undo-button"]')).toBeNull();
  });

  it('moves between the checkboxes with the arrow keys and between buckets with the rail', async () => {
    const { fixture, root, port, click } = await render();
    const checks = root.querySelectorAll<HTMLInputElement>('input[data-task-check]');
    checks[0]!.focus();
    checks[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(document.activeElement).toBe(checks[1]);
    await click(root.querySelector('[data-bucket="overdue"]'));
    expect(port.evaluate).toHaveBeenLastCalledWith(expect.objectContaining({ filters: [expect.objectContaining({ conditions: expect.arrayContaining([expect.objectContaining({ op: 'before' })]) })] }));
    root.querySelector('nav')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    await flush(fixture);
    expect(root.querySelector('nav [aria-current="page"]')?.textContent).toContain('No date');
  });

  it('shows the empty state of a bucket and the soft-limit banner when over', async () => {
    const { root } = await render({ evaluate: vi.fn(async () => queryResult([])), summary: vi.fn(async () => ({ total: 20_001, softLimit: 20_000, overSoftLimit: true })) });
    expect(root.querySelector('[data-testid="savesphere-agenda-empty"]')?.textContent).toContain('Nothing is due today.');
    expect(root.querySelector('[data-testid="savesphere-agenda-banner"]')?.textContent).toContain('20,000');
  });
});
