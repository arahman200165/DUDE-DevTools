import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { describe, expect, it, vi } from 'vitest';
import { SAVESPHERE } from '../../../../core/savesphere/savesphere.token';
import { SAVESPHERE_DOC_TRANSPORT } from '../../../../core/savesphere/savesphere-doc.token';
import { UNAVAILABLE_SAVESPHERE_DOC_TRANSPORT } from '../../../../core/savesphere/savesphere-doc-transport';
import { createFakeSaveSpherePort } from '../../../../core/savesphere/testing/fake-savesphere-port';
import { SAVESPHERE_STRUCTURE } from '../structure.token';
import { createFakeStructurePort, kindPreview, propertyDef } from '../testing/structure-fixtures';
import { SaveSphereKindChangePanel } from './savesphere-kind-change-panel';

const flush = async (fixture: { detectChanges(): void; whenStable(): Promise<void> }): Promise<void> => {
  for (let i = 0; i < 4; i++) {
    await fixture.whenStable();
    fixture.detectChanges();
  }
};

async function render(structure: Parameters<typeof createFakeStructurePort>[0] = {}) {
  TestBed.resetTestingModule();
  const port = createFakeStructurePort(structure);
  TestBed.configureTestingModule({
    providers: [provideRouter([]), { provide: SAVESPHERE_STRUCTURE, useValue: port }, { provide: SAVESPHERE, useValue: createFakeSaveSpherePort() }, { provide: SAVESPHERE_DOC_TRANSPORT, useValue: UNAVAILABLE_SAVESPHERE_DOC_TRANSPORT }],
  });
  const fixture = TestBed.createComponent(SaveSphereKindChangePanel);
  fixture.componentRef.setInput('def', propertyDef('p1', 'proj', { name: 'Estimate', kind: 'text' }));
  fixture.detectChanges();
  await flush(fixture);
  const root = fixture.nativeElement as HTMLElement;
  const q = <T extends HTMLElement>(testId: string): T | null => root.querySelector<T>(`[data-testid="${testId}"]`);
  const click = async (testId: string): Promise<void> => {
    q(testId)!.click();
    await flush(fixture);
  };
  return { fixture, root, port, q, click };
}

describe('app-savesphere-kind-change-panel (the confirmation boundary)', () => {
  it('opening the panel and choosing a kind change nothing and request nothing', async () => {
    const { q, port, root } = await render();
    const select = root.querySelector<HTMLSelectElement>('#kind-change-kind')!;
    select.value = 'number';
    select.dispatchEvent(new Event('change'));
    expect(q('savesphere-kind-change-confirm')).toBeNull();
    expect(port.kindChangePreview).not.toHaveBeenCalled();
    expect(port.kindChange).not.toHaveBeenCalled();
  });

  it('previews first (counts and samples), keeps Confirm disabled until the loss is acknowledged, then sends the same kind with the token', async () => {
    const { q, click, port, root } = await render();
    const select = root.querySelector<HTMLSelectElement>('#kind-change-kind')!;
    select.value = 'number';
    select.dispatchEvent(new Event('change'));
    await click('savesphere-kind-change-preview');
    expect(port.kindChangePreview).toHaveBeenCalledWith('p1', { kind: 'number' });
    expect(port.kindChange).not.toHaveBeenCalled();
    expect(q('savesphere-kind-change-rows')?.textContent).toContain('Kept with information lost');
    expect(root.querySelectorAll('table[aria-label="Sample values"] tbody tr').length).toBe(2);

    const confirm = q<HTMLButtonElement>('savesphere-kind-change-confirm')!;
    expect(confirm.disabled).toBe(true);
    confirm.click();
    expect(port.kindChange).not.toHaveBeenCalled();

    q<HTMLInputElement>('savesphere-kind-change-ack')!.click();
    await new Promise((resolve) => setTimeout(resolve));
    await click('savesphere-kind-change-confirm');
    expect(port.kindChange).toHaveBeenCalledTimes(1);
    expect(port.kindChange).toHaveBeenCalledWith('p1', { kind: 'number', confirmToken: 'kind-token' });
    expect(q('savesphere-kind-change-result')?.textContent).toContain('2 converted');
  });

  it('choosing another kind after a preview drops that preview: it no longer describes the request', async () => {
    const { q, click, root } = await render({ kindChangePreview: vi.fn(async () => kindPreview({ lossy: 0, dropped: 0 })) });
    await click('savesphere-kind-change-preview');
    expect(q('savesphere-kind-change-confirm')).not.toBeNull();
    const select = root.querySelector<HTMLSelectElement>('#kind-change-kind')!;
    select.value = 'checkbox';
    select.dispatchEvent(new Event('change'));
    await new Promise((resolve) => setTimeout(resolve));
    expect(q('savesphere-kind-change-confirm')).toBeNull();
  });

  it('a lossless preview can be confirmed without the acknowledgement', async () => {
    const { q, click, port } = await render({ kindChangePreview: vi.fn(async () => kindPreview({ lossy: 0, dropped: 0, convertible: 4 })) });
    await click('savesphere-kind-change-preview');
    expect(q('savesphere-kind-change-ack')).toBeNull();
    await click('savesphere-kind-change-confirm');
    expect(port.kindChange).toHaveBeenCalledTimes(1);
  });

  it('shows a refused or expired confirmation plainly and does not keep the token', async () => {
    const { q, click } = await render({
      kindChangePreview: vi.fn(async () => kindPreview({ lossy: 0, dropped: 0 })),
      kindChange: vi.fn(async () => { throw { name: 'HubApiError', status: 403, code: 'forbidden', message: 'no' }; }),
    });
    await click('savesphere-kind-change-preview');
    await click('savesphere-kind-change-confirm');
    expect(q('savesphere-kind-change-error')?.textContent).toMatch(/Preview again/);
    expect(q('savesphere-kind-change-confirm')).toBeNull();
  });
});
