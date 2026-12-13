import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { createSampleRecipe } from '@dude-devtools/sample-data';
import { PLATFORM_BRIDGE } from '../../../core/platform/platform-bridge.adapter';
import { SampleDataSettings } from './sample-data-settings';

function text(root: HTMLElement): string { return (root.textContent ?? '').replace(/\s+/g, ' ').trim(); }

function button(root: HTMLElement, label: string): HTMLButtonElement {
  const found = [...root.querySelectorAll('button')].find((item) => item.textContent?.trim() === label);
  if (!found) throw new Error(`No button named ${label}`);
  return found;
}

function labelled<T extends HTMLElement>(root: HTMLElement, label: string, selector: string): T {
  const found = [...root.querySelectorAll('label')].find((item) => item.textContent?.trim().startsWith(label));
  const control = found?.querySelector<T>(selector);
  if (!control) throw new Error(`No ${selector} labelled ${label}`);
  return control;
}

function radio(root: HTMLElement, label: string): HTMLInputElement { return labelled<HTMLInputElement>(root, label, 'input[type=radio]'); }

function change(control: HTMLInputElement | HTMLSelectElement, value: string): void {
  control.value = value;
  control.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('SampleDataSettings', () => {
  async function create(hubAvailable?: boolean): Promise<{ fixture: ComponentFixture<SampleDataSettings>; root: HTMLElement; refresh: () => void }> {
    const providers = hubAvailable === undefined ? [] : [{
      provide: PLATFORM_BRIDGE,
      useValue: {
        get: () => ({
          sampleData: {
            availability: async () => hubAvailable ? { available: true } : { available: false, reason: 'No compatible Hub is installed.' },
            launch: vi.fn(async () => undefined),
            cancel: vi.fn(async () => undefined),
            onProgress: () => () => undefined,
          },
        }),
      },
    }];
    await TestBed.configureTestingModule({ imports: [SampleDataSettings], providers }).compileComponents();
    const fixture = TestBed.createComponent(SampleDataSettings);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    return { fixture, root, refresh: () => fixture.detectChanges() };
  }

  const estimate = (root: HTMLElement): string => text(root.querySelector<HTMLElement>('[data-testid=sample-estimate]') as HTMLElement);
  const quantity = (root: HTMLElement, label: string): HTMLInputElement => root.querySelector<HTMLInputElement>(`input[aria-label="${label} quantity"]`) as HTMLInputElement;
  const period = (root: HTMLElement): HTMLSelectElement => labelled<HTMLSelectElement>(root, 'Activity period', 'select');

  it('applies a scenario preset and re-estimates', async () => {
    const { root, refresh } = await create();
    expect(estimate(root)).toContain('338 records');
    change(labelled<HTMLSelectElement>(root, 'Scenario', 'select'), 'new-user');
    refresh();
    expect(estimate(root)).toContain('15 records');
    expect(quantity(root, 'Notes').value).toBe('4');
  });

  it('shows the estimate line with a capability summary and a per-capability list', async () => {
    const { root } = await create();
    expect(estimate(root)).toMatch(/^338 records · ~\d+ kB · .*capabilities$/);
    const list = text(root.querySelector('ul[aria-label^="Capabilities"]') as HTMLElement);
    expect(list).toContain('Simulated · OCR and text extraction');
    expect(list).toContain('Simulated · Search');
    expect(list).toContain('Unavailable · Desktop-to-web sync');
    expect(list).toContain('Unavailable · Your regular Hub');
  });

  it('turns off ink when notes are disabled and explains why', async () => {
    const { root, refresh } = await create();
    expect(quantity(root, 'Ink and annotated PDFs').value).toBe('8');
    const notes = labelled<HTMLInputElement>(root, 'Notes', 'input[type=checkbox]');
    notes.checked = false;
    notes.dispatchEvent(new Event('change', { bubbles: true }));
    refresh();
    expect(quantity(root, 'Notes').value).toBe('0');
    expect(quantity(root, 'Ink and annotated PDFs').value).toBe('0');
    expect(text(root)).toContain('Ink and annotated PDFs were turned off because they require notes.');
    expect(labelled<HTMLInputElement>(root, 'Ink and annotated PDFs', 'input[type=checkbox]').checked).toBe(false);
  });

  it('turns notes back on when ink is enabled without them', async () => {
    const { root, refresh } = await create();
    for (const label of ['Notes']) {
      const box = labelled<HTMLInputElement>(root, label, 'input[type=checkbox]');
      box.checked = false;
      box.dispatchEvent(new Event('change', { bubbles: true }));
    }
    refresh();
    const ink = labelled<HTMLInputElement>(root, 'Ink and annotated PDFs', 'input[type=checkbox]');
    ink.checked = true;
    ink.dispatchEvent(new Event('change', { bubbles: true }));
    refresh();
    expect(Number(quantity(root, 'Notes').value)).toBeGreaterThan(0);
    expect(text(root)).toContain('Notes were turned on because ink and annotated PDFs require them.');
  });

  it('rejects an invalid copied recipe and keeps the current one', async () => {
    const { root, refresh } = await create();
    const field = root.querySelector('textarea') as HTMLTextAreaElement;
    field.value = JSON.stringify({ ...createSampleRecipe(), version: 99 });
    field.dispatchEvent(new Event('input', { bubbles: true }));
    button(root, 'Use recipe').click();
    refresh();
    expect(text(root.querySelector('[role=alert]') as HTMLElement)).toContain('Unsupported sample recipe version.');
    expect(estimate(root)).toContain('338 records');
    expect(button(root, 'Launch sample session').disabled).toBe(false);

    field.value = '{not json';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    button(root, 'Use recipe').click();
    refresh();
    expect(text(root)).toContain('Paste the JSON from Copy recipe.');
  });

  it('loads a valid copied recipe', async () => {
    const { root, refresh } = await create();
    const field = root.querySelector('textarea') as HTMLTextAreaElement;
    field.value = JSON.stringify(createSampleRecipe('new-user', 77, '2026-01-02'));
    field.dispatchEvent(new Event('input', { bubbles: true }));
    button(root, 'Use recipe').click();
    refresh();
    expect(root.querySelector('[role=alert]')).toBeNull();
    expect(text(root)).toContain('Copied recipe loaded.');
    expect(labelled<HTMLInputElement>(root, 'Seed', 'input').value).toBe('77');
    expect(estimate(root)).toContain('15 records');
  });

  it('disables the Real Hub radio and states why when no Hub is available', async () => {
    const { root } = await create();
    expect(radio(root, 'Real Hub').disabled).toBe(true);
    expect(radio(root, 'Quick Simulation').checked).toBe(true);
    expect(text(root.querySelector('#sample-hub-status') as HTMLElement)).toContain('Real Hub sessions start from the Windows desktop app.');
    expect(radio(root, 'Real Hub').closest('label')?.getAttribute('aria-describedby')).toBe('sample-hub-status');
  });

  it('shows the reason a native Hub check failed and keeps Real Hub disabled', async () => {
    const { root } = await create(false);
    expect(radio(root, 'Real Hub').disabled).toBe(true);
    expect(text(root.querySelector('#sample-hub-status') as HTMLElement)).toBe('No compatible Hub is installed.');
  });

  it('lists Real Hub capabilities when a compatible Hub is available', async () => {
    const { root, refresh } = await create(true);
    expect(radio(root, 'Real Hub').disabled).toBe(false);
    radio(root, 'Real Hub').click();
    refresh();
    const list = text(root.querySelector('ul[aria-label^="Capabilities"]') as HTMLElement);
    expect(list).toContain('Available · OCR and text extraction (real processing where the installed Hub supports it)');
    expect(list).toContain('Available · Linked Hub web window');
    expect(list).toContain('Unavailable · Your regular Hub');
    expect(button(root, 'Launch sample session').disabled).toBe(false);
  });

  it('disables Launch while the recipe is invalid', async () => {
    const { root, refresh } = await create();
    const launch = button(root, 'Launch sample session');
    expect(launch.disabled).toBe(false);
    change(labelled<HTMLInputElement>(root, 'Seed', 'input'), '-1');
    refresh();
    expect(launch.disabled).toBe(true);
    expect(text(root.querySelector('[role=alert]') as HTMLElement)).toContain('Seed must be an integer');
    expect(root.querySelector('[data-testid=sample-estimate]')).toBeNull();
    change(labelled<HTMLInputElement>(root, 'Seed', 'input'), '5');
    refresh();
    expect(launch.disabled).toBe(false);
  });

  it('offers activity period presets and maps them onto the recipe', async () => {
    const { root, refresh } = await create();
    const select = period(root);
    expect([...select.options].map((option) => option.textContent?.trim())).toEqual([
      'Last 7 days', 'Last 30 days', 'Last 90 days', 'Last 180 days', 'Last 365 days',
    ]);
    expect(select.value).toBe('90');
    change(select, '365');
    refresh();
    expect(period(root).value).toBe('365');
    expect(period(root).options.length).toBe(5);
    // The preset is kept when switching scenario.
    change(labelled<HTMLSelectElement>(root, 'Scenario', 'select'), 'new-user');
    refresh();
    expect(period(root).value).toBe('365');
  });

  it('keeps a loaded non-preset activity period as a Custom option', async () => {
    const { root, refresh } = await create();
    const field = root.querySelector('textarea') as HTMLTextAreaElement;
    field.value = JSON.stringify({ ...createSampleRecipe('new-user', 1, '2026-01-02'), activityDays: 45 });
    field.dispatchEvent(new Event('input', { bubbles: true }));
    button(root, 'Use recipe').click();
    refresh();
    const select = period(root);
    expect([...select.options].map((option) => option.textContent?.trim())).toContain('Custom (45 days)');
    expect(select.value).toBe('45');
    change(select, '30');
    refresh();
    expect([...period(root).options].some((option) => option.textContent?.includes('Custom'))).toBe(false);
    expect(period(root).value).toBe('30');
  });

  it('tells browser users that progress appears on the new tab and shows no Cancel button', async () => {
    const { root } = await create();
    expect(text(root)).toContain('Generation progress and any problems are shown on that tab.');
    expect([...root.querySelectorAll('button')].some((item) => item.textContent?.includes('Cancel'))).toBe(false);
  });
});
