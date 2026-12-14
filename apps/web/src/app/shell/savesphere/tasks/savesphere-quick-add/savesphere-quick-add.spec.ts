import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { describe, expect, it } from 'vitest';
import { SAVESPHERE_TASKS_PORT, TASKS_ENVIRONMENT } from '../tasks.token';
import { createFakeTasksPort, fixedEnvironment } from '../testing/tasks-fixtures';
import { SaveSphereQuickAdd } from './savesphere-quick-add';

const flush = async (fixture: { detectChanges(): void; whenStable(): Promise<void> }): Promise<void> => {
  for (let i = 0; i < 4; i++) {
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();
  }
};

describe('app-savesphere-quick-add', () => {
  async function render() {
    TestBed.resetTestingModule();
    const port = createFakeTasksPort();
    TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: SAVESPHERE_TASKS_PORT, useValue: port }, { provide: TASKS_ENVIRONMENT, useValue: fixedEnvironment() }] });
    const fixture = TestBed.createComponent(SaveSphereQuickAdd);
    fixture.detectChanges();
    await flush(fixture);
    const root = fixture.nativeElement as HTMLElement;
    const type = async (text: string): Promise<void> => {
      const input = root.querySelector<HTMLInputElement>('[data-testid="savesphere-quick-add-input"]')!;
      input.value = text;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await flush(fixture);
    };
    return { fixture, root, port, type };
  }

  it('shows the parse before saving, and nothing is created until Add task', async () => {
    const { fixture, root, port, type } = await render();
    expect(root.querySelector<HTMLButtonElement>('[data-testid="savesphere-quick-add-save"]')!.disabled).toBe(true);
    await type('buy milk tomorrow 5pm !high');
    expect(root.querySelector('[data-testid="savesphere-quick-add-title"]')?.textContent).toBe('buy milk');
    const chips = Array.from(root.querySelectorAll('[data-chip]')).map((chip) => chip.textContent);
    expect(chips).toEqual(['Due Tomorrow 5:00 PM', 'High priority']);
    expect(root.querySelector('[data-testid="savesphere-quick-add-recurrence"]')).toBeNull();
    expect(port.createTask).not.toHaveBeenCalled();
    root.querySelector<HTMLFormElement>('form')!.dispatchEvent(new Event('submit'));
    await flush(fixture);
    expect(port.createTask).toHaveBeenCalledExactlyOnceWith('buy milk');
    expect(root.querySelector('[data-testid="savesphere-quick-add-added"]')?.textContent).toContain('Added “buy milk”');
    expect(root.querySelector<HTMLInputElement>('[data-testid="savesphere-quick-add-input"]')!.value).toBe('');
  });

  it('shows a repeat phrase as a chip and saves it as the recurrence property', async () => {
    const { fixture, root, port, type } = await render();
    await type('water plants every 2 weeks');
    expect(root.querySelector('[data-chip="recurrence"]')?.textContent).toBe('Repeats: every 2 weeks on Fri');
    expect(root.querySelector('[data-testid="savesphere-quick-add-recurrence"]')).toBeNull();
    root.querySelector<HTMLFormElement>('form')!.dispatchEvent(new Event('submit'));
    await flush(fixture);
    const writes = port.writeProperties.mock.calls[0]![1] as Array<{ propertyId: string; value: string }>;
    expect(writes.map((write) => write.propertyId)).toEqual(['builtin:task:status', 'builtin:task:recurrence']);
    expect(writes[1]!.value).toBe('FREQ=WEEKLY;BYDAY=FR;INTERVAL=2');
  });

  it('a line with only a date has no title and cannot be added', async () => {
    const { root, type } = await render();
    await type('tomorrow 5pm');
    expect(root.querySelector<HTMLButtonElement>('[data-testid="savesphere-quick-add-save"]')!.disabled).toBe(true);
    expect(root.querySelector('[data-testid="savesphere-quick-add-preview"]')?.textContent).toContain('Add a title');
  });
});
