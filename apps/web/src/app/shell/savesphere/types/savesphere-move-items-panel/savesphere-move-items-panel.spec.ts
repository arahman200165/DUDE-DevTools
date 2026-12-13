import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { describe, expect, it, vi } from 'vitest';
import { SAVESPHERE } from '../../../../core/savesphere/savesphere.token';
import { SAVESPHERE_DOC_TRANSPORT } from '../../../../core/savesphere/savesphere-doc.token';
import { UNAVAILABLE_SAVESPHERE_DOC_TRANSPORT } from '../../../../core/savesphere/savesphere-doc-transport';
import { createFakeSaveSpherePort } from '../../../../core/savesphere/testing/fake-savesphere-port';
import { SAVESPHERE_STRUCTURE } from '../structure.token';
import { createFakeStructurePort, movePreview, typeEntry } from '../testing/structure-fixtures';
import { SaveSphereMoveItemsPanel } from './savesphere-move-items-panel';

const flush = async (fixture: { detectChanges(): void; whenStable(): Promise<void> }): Promise<void> => {
  for (let i = 0; i < 4; i++) {
    await fixture.whenStable();
    fixture.detectChanges();
  }
};

async function render(structure: Parameters<typeof createFakeStructurePort>[0] = {}, itemIds?: readonly string[]) {
  TestBed.resetTestingModule();
  const port = createFakeStructurePort({
    listTypes: vi.fn(async () => ({ types: [typeEntry('a', { name: 'Alpha', position: 0, itemCount: 3 }), typeEntry('b', { name: 'Beta', position: 1 })] })),
    ...structure,
  });
  TestBed.configureTestingModule({
    providers: [provideRouter([]), { provide: SAVESPHERE_STRUCTURE, useValue: port }, { provide: SAVESPHERE, useValue: createFakeSaveSpherePort() }, { provide: SAVESPHERE_DOC_TRANSPORT, useValue: UNAVAILABLE_SAVESPHERE_DOC_TRANSPORT }],
  });
  const fixture = TestBed.createComponent(SaveSphereMoveItemsPanel);
  fixture.componentRef.setInput('fromTypeId', 'a');
  if (itemIds !== undefined) fixture.componentRef.setInput('itemIds', itemIds);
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

describe('app-savesphere-move-items-panel (the confirmation boundary)', () => {
  it('opens with Preview only: nothing is previewed or moved by opening or choosing', async () => {
    const { q, port } = await render();
    expect(q('savesphere-move-preview')).not.toBeNull();
    expect(q('savesphere-move-confirm')).toBeNull();
    expect(port.typeMovePreview).not.toHaveBeenCalled();
    expect(port.typeMove).not.toHaveBeenCalled();
  });

  it('Move is not offered until a preview arrives, stays disabled until removed values are acknowledged, and then sends the preview token', async () => {
    const { q, click, port } = await render({}, ['i1', 'i2', 'i3']);
    await click('savesphere-move-preview');
    expect(port.typeMovePreview).toHaveBeenCalledWith('a', { toTypeId: 'b', itemIds: ['i1', 'i2', 'i3'] });
    expect(port.typeMove).not.toHaveBeenCalled();
    expect(q('savesphere-move-rows')?.textContent).toContain('Values removed');
    const confirm = q<HTMLButtonElement>('savesphere-move-confirm')!;
    expect(confirm.disabled).toBe(true);
    confirm.click();
    expect(port.typeMove).not.toHaveBeenCalled();

    q<HTMLInputElement>('savesphere-move-ack')!.click();
    await new Promise((resolve) => setTimeout(resolve));
    await click('savesphere-move-confirm');
    expect(port.typeMove).toHaveBeenCalledTimes(1);
    expect(port.typeMove).toHaveBeenCalledWith('a', { toTypeId: 'b', itemIds: ['i1', 'i2', 'i3'], confirmToken: 'move-token' });
    expect(q('savesphere-move-result')?.textContent).toContain('Moved 3 items');
  });

  it('a preview that drops nothing can be confirmed without the acknowledgement', async () => {
    const { q, click, port } = await render({ typeMovePreview: vi.fn(async () => movePreview({ valuesDropped: 0, droppedProperties: [] })) });
    await click('savesphere-move-preview');
    expect(q('savesphere-move-ack')).toBeNull();
    expect(q<HTMLButtonElement>('savesphere-move-confirm')!.disabled).toBe(false);
    await click('savesphere-move-confirm');
    expect(port.typeMove).toHaveBeenCalledTimes(1);
  });

  it('says so when there is nowhere to move the items', async () => {
    const { q } = await render({ listTypes: vi.fn(async () => ({ types: [typeEntry('a', { name: 'Alpha' })] })) });
    expect(q('savesphere-move-no-target')).not.toBeNull();
    expect(q('savesphere-move-preview')).toBeNull();
  });

  it('shows a refused apply plainly and asks for a new preview', async () => {
    const { q, click } = await render({
      typeMovePreview: vi.fn(async () => movePreview({ valuesDropped: 0, droppedProperties: [] })),
      typeMove: vi.fn(async () => { throw { name: 'HubApiError', status: 403, code: 'forbidden', message: 'no' }; }),
    });
    await click('savesphere-move-preview');
    await click('savesphere-move-confirm');
    expect(q('savesphere-move-error')?.textContent).toMatch(/Preview again/);
    expect(q('savesphere-move-confirm')).toBeNull();
  });
});
