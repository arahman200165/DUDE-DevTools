import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { createSampleRecipe, estimateSampleRecipe } from '@dude-devtools/sample-data';
import { SAMPLE_CONTEXT, type SampleContext } from '../../core/sample-data/sample-context';
import { SampleSessionBadge } from './sample-session-badge';

const recipe = createSampleRecipe('empty');

function context(overrides: Partial<SampleContext> = {}): SampleContext {
  return {
    mode: 'simulation', recipe, dispose: vi.fn(async () => undefined), restart: vi.fn(async () => undefined),
    report: { requested: recipe.quantities, created: estimateSampleRecipe(recipe).counts, warnings: [], failures: [], verification: [], mediaBytes: 0 },
    ...overrides,
  };
}

async function mount(sample: SampleContext): Promise<{ fixture: ComponentFixture<SampleSessionBadge>; root: HTMLElement; click: (label: string) => void }> {
  await TestBed.configureTestingModule({ providers: [{ provide: SAMPLE_CONTEXT, useValue: sample }] }).compileComponents();
  const fixture = TestBed.createComponent(SampleSessionBadge);
  fixture.detectChanges();
  const root: HTMLElement = fixture.nativeElement;
  const click = (label: string): void => {
    const button = [...root.querySelectorAll('button')].find((item) => item.textContent?.trim() === label);
    expect(button, label).toBeDefined();
    button?.click();
    fixture.detectChanges();
  };
  return { fixture, root, click };
}

describe('sample session discard boundary', () => {
  it('only discards after preview and a separate confirmation', async () => {
    const sample = context();
    const { fixture, click } = await mount(sample);
    click('Exit and discard');
    expect(sample.dispose).not.toHaveBeenCalled();
    click('Keep session');
    expect(sample.dispose).not.toHaveBeenCalled();
    click('Exit and discard');
    click('Confirm discard');
    await fixture.whenStable();
    expect(sample.dispose).toHaveBeenCalledOnce();
  });
});

describe('sample session restart and regenerate boundaries', () => {
  it('restarts with the same recipe only after confirmation', async () => {
    const sample = context({ recipe: createSampleRecipe('new-user', 4321) });
    const { fixture, root, click } = await mount(sample);
    click('Restart with the same dataset');
    expect(root.textContent).toContain('Discard all edits and reload this exact recipe?');
    expect(sample.restart).not.toHaveBeenCalled();
    click('Keep session');
    expect(sample.restart).not.toHaveBeenCalled();
    expect(root.textContent).not.toContain('Discard all edits');
    click('Restart with the same dataset');
    click('Confirm discard');
    await fixture.whenStable();
    expect(sample.restart).toHaveBeenCalledExactlyOnceWith(sample.recipe);
    expect(sample.dispose).not.toHaveBeenCalled();
  });

  it('regenerates with a new seed only after confirmation', async () => {
    const sample = context({ recipe: createSampleRecipe('new-user', 4321) });
    const { fixture, root, click } = await mount(sample);
    click('Generate a different dataset');
    expect(root.textContent).toContain('start a fresh dataset with a new seed');
    expect(sample.restart).not.toHaveBeenCalled();
    click('Keep session');
    expect(sample.restart).not.toHaveBeenCalled();
    click('Generate a different dataset');
    click('Confirm discard');
    await fixture.whenStable();
    expect(sample.restart).toHaveBeenCalledOnce();
    const next = vi.mocked(sample.restart).mock.calls[0][0];
    expect(next.preset).toBe('new-user');
    expect(next.quantities).toEqual(sample.recipe.quantities);
    expect(Number.isInteger(next.seed) && next.seed >= 0).toBe(true);
  });

  it('surfaces a failed restart without closing the session', async () => {
    const sample = context({ restart: vi.fn(async () => { throw new Error('Restart failed.'); }) });
    const { fixture, root, click } = await mount(sample);
    click('Restart with the same dataset');
    click('Confirm discard');
    await fixture.whenStable();
    fixture.detectChanges();
    expect(root.querySelector('[role=alert]')?.textContent).toContain('Restart failed.');
    expect(sample.dispose).not.toHaveBeenCalled();
  });
});

describe('sample session recipe copy and linked Hub', () => {
  const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  afterEach(() => {
    if (original) Object.defineProperty(navigator, 'clipboard', original);
    else Reflect.deleteProperty(navigator, 'clipboard');
  });

  function stubClipboard(writeText: () => Promise<void>): void {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  }

  it('copies the recipe and confirms', async () => {
    const writeText = vi.fn(async () => undefined);
    stubClipboard(writeText);
    const sample = context();
    const { fixture, root, click } = await mount(sample);
    click('Copy recipe');
    await fixture.whenStable();
    fixture.detectChanges();
    expect(writeText).toHaveBeenCalledWith(JSON.stringify(sample.recipe, null, 2));
    expect(root.querySelector('[role=status]')?.textContent).toContain('Recipe copied.');
    expect(root.querySelector('textarea')).toBeNull();
  });

  it('falls back to a selectable recipe when the clipboard is unavailable', async () => {
    stubClipboard(async () => { throw new Error('denied'); });
    const sample = context();
    const { fixture, root, click } = await mount(sample);
    click('Copy recipe');
    await fixture.whenStable();
    fixture.detectChanges();
    expect(root.querySelector('[role=alert]')?.textContent).toContain('Clipboard access is unavailable');
    const field = root.querySelector('textarea');
    expect(field?.readOnly).toBe(true);
    expect(field?.value).toBe(JSON.stringify(sample.recipe, null, 2));
  });

  it('offers the linked Hub window only when the context provides one', async () => {
    const without = await mount(context());
    expect(without.root.textContent).not.toContain('Open linked Hub web window');
    TestBed.resetTestingModule();
    const openLinkedHub = vi.fn(async () => undefined);
    const withHub = await mount(context({ mode: 'hub', openLinkedHub }));
    withHub.click('Open linked Hub web window');
    expect(openLinkedHub).toHaveBeenCalledOnce();
  });
});

describe('sample session processing status', () => {
  it('reports a simulated status from the generation report', async () => {
    const sample = context({
      recipe: createSampleRecipe('new-user'),
      report: { requested: { ...recipe.quantities, processing: 12 }, created: { ...recipe.quantities, processing: 10 }, warnings: [], failures: [], verification: [], mediaBytes: 0 },
    });
    const { root } = await mount(sample);
    expect(root.textContent).toContain('Processing status');
    expect(root.textContent).toContain('Simulated · 10 of 12 processing items created, 2 not created');
  });

  it('names the temporary Hub in Hub mode and notes when nothing was requested', async () => {
    const { root } = await mount(context({ mode: 'hub' }));
    expect(root.textContent).toContain('Temporary Hub · No processing items requested');
  });
});
