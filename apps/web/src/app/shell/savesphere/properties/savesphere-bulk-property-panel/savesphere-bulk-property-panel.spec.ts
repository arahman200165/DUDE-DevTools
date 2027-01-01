import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { describe, expect, it, vi } from 'vitest';
import { SAVESPHERE } from '../../../../core/savesphere/savesphere.token';
import { SAVESPHERE_DOC_TRANSPORT } from '../../../../core/savesphere/savesphere-doc.token';
import { UNAVAILABLE_SAVESPHERE_DOC_TRANSPORT } from '../../../../core/savesphere/savesphere-doc-transport';
import { SaveSphereError } from '../../../../core/savesphere/savesphere.port';
import { createFakeSaveSpherePort, item } from '../../../../core/savesphere/testing/fake-savesphere-port';
import { SAVESPHERE_STRUCTURE } from '../../types/structure.token';
import { createFakeStructurePort, propertyDef } from '../../types/testing/structure-fixtures';
import { SAVESPHERE_ITEM_PROPERTIES } from '../item-properties.token';
import { createFakeItemPropertiesPort, propertiesResponse, valueEntry, writeResponse, writeResult } from '../testing/item-properties-fixtures';
import { SaveSphereBulkPropertyPanel } from './savesphere-bulk-property-panel';

const flush = async (fixture: { detectChanges(): void; whenStable(): Promise<void> }): Promise<void> => {
  for (let i = 0; i < 5; i++) {
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();
  }
};

const status = propertyDef('status', 'proj', { name: 'Status', kind: 'select', config: { options: [{ id: 'todo', name: 'To do', color: null }, { id: 'done', name: 'Done', color: 'success' }] } });
const total = propertyDef('total', 'proj', { name: 'Total', kind: 'formula', config: { source: '1' }, position: 1 });
const items = [item('a', { typeId: 'proj', title: 'Alpha' }), item('b', { typeId: 'proj', title: 'Beta' }), item('c', { typeId: 'proj', title: 'Gamma' })];

async function render(options: { items?: typeof items; properties?: Parameters<typeof createFakeItemPropertiesPort>[0] } = {}) {
  TestBed.resetTestingModule();
  const properties = createFakeItemPropertiesPort({
    // a is empty, b holds todo, c already holds done.
    getItemProperties: vi.fn(async (id: string) => propertiesResponse(id, 'proj', id === 'b' ? [valueEntry('status', 'todo', 3)] : id === 'c' ? [valueEntry('status', 'done', 2)] : [])),
    ...options.properties,
  });
  const structure = createFakeStructurePort({ listProperties: vi.fn(async () => ({ properties: [status, total] })) });
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: SAVESPHERE_STRUCTURE, useValue: structure },
      { provide: SAVESPHERE, useValue: createFakeSaveSpherePort() },
      { provide: SAVESPHERE_DOC_TRANSPORT, useValue: UNAVAILABLE_SAVESPHERE_DOC_TRANSPORT },
      { provide: SAVESPHERE_ITEM_PROPERTIES, useValue: properties },
    ],
  });
  const fixture = TestBed.createComponent(SaveSphereBulkPropertyPanel);
  fixture.componentRef.setInput('items', options.items ?? items);
  fixture.detectChanges();
  await flush(fixture);
  const root = fixture.nativeElement as HTMLElement;
  const q = <T extends HTMLElement>(testId: string): T | null => root.querySelector<T>(`[data-testid="${testId}"]`);
  const click = async (testId: string): Promise<void> => {
    q(testId)!.click();
    await flush(fixture);
  };
  const choose = async (value: string): Promise<void> => {
    const select = q<HTMLSelectElement>('savesphere-property-select')!;
    select.value = value;
    select.dispatchEvent(new Event('change'));
    await flush(fixture);
  };
  return { fixture, root, properties, q, click, choose };
}

describe('app-savesphere-bulk-property-panel (the two-step boundary)', () => {
  it('offers only stored properties, and Preview is disabled until a value is chosen; opening reads and writes nothing', async () => {
    const { q, root, properties } = await render();
    const options = [...root.querySelectorAll<HTMLOptionElement>('[data-testid="savesphere-bulk-property"] option')].map((option) => option.textContent?.trim());
    expect(options).toEqual(['Status (Select)']);
    expect(q<HTMLButtonElement>('savesphere-bulk-preview')!.disabled).toBe(true);
    expect(properties.getItemProperties).not.toHaveBeenCalled();
    expect(properties.updateItemProperties).not.toHaveBeenCalled();
  });

  it('Preview only READS (once per item) and counts the change; Set stays disabled until the overwrite is acknowledged; no write happens before that', async () => {
    const { q, click, choose, properties } = await render();
    await choose('done');
    await click('savesphere-bulk-preview');
    expect(properties.getItemProperties).toHaveBeenCalledTimes(3);
    expect(properties.updateItemProperties).not.toHaveBeenCalled();
    const cells = [...q('savesphere-bulk-rows')!.querySelectorAll('dt, dd')].map((cell) => cell.textContent?.trim());
    expect(cells).toEqual(['Items selected', '3', 'Items that change', '2', 'Already hold this value', '1', 'Existing values replaced or cleared', '1']);
    const confirm = q<HTMLButtonElement>('savesphere-bulk-confirm')!;
    expect(confirm.textContent).toContain('Set on 2 items');
    expect(confirm.disabled).toBe(true);
    confirm.click();
    expect(properties.updateItemProperties).not.toHaveBeenCalled();
  });

  it('after the acknowledgement, Set sends ONE request per changing item at the revision the preview saw, then summarizes', async () => {
    const { q, click, choose, properties, fixture } = await render();
    await choose('done');
    await click('savesphere-bulk-preview');
    q<HTMLInputElement>('savesphere-bulk-ack')!.click();
    await flush(fixture);
    expect(q<HTMLButtonElement>('savesphere-bulk-confirm')!.disabled).toBe(false);
    await click('savesphere-bulk-confirm');
    expect(properties.updateItemProperties).toHaveBeenCalledTimes(2);
    expect(properties.updateItemProperties).toHaveBeenCalledWith('a', { changes: [{ propertyId: 'status', value: 'done', basedOnRevision: 0, base: null }] });
    expect(properties.updateItemProperties).toHaveBeenCalledWith('b', { changes: [{ propertyId: 'status', value: 'done', basedOnRevision: 3, base: 'todo' }] });
    expect(q('savesphere-bulk-result')?.textContent).toContain('2 items changed');
  });

  it('a failed item is listed by title in the summary and the others still change', async () => {
    const updateItemProperties = vi.fn(async (itemId: string) => {
      if (itemId === 'b') throw new SaveSphereError('rejected', 'That value is not valid for the property.', 'invalid-value');
      return writeResponse(itemId, writeResult('status', { value: 'done' }));
    });
    const { q, click, choose, fixture } = await render({ properties: { updateItemProperties } });
    await choose('done');
    await click('savesphere-bulk-preview');
    q<HTMLInputElement>('savesphere-bulk-ack')!.click();
    await flush(fixture);
    await click('savesphere-bulk-confirm');
    expect(updateItemProperties).toHaveBeenCalledTimes(2);
    expect(q('savesphere-bulk-result')?.textContent).toContain('1 failed');
    expect(q('savesphere-bulk-failures')?.textContent).toContain('Beta');
    expect(q('savesphere-bulk-failures')?.textContent).toContain('That value is not valid');
  });

  it('changing the value after a preview discards the preview: there is nothing to confirm until it is previewed again', async () => {
    const { q, click, choose, properties } = await render();
    await choose('done');
    await click('savesphere-bulk-preview');
    expect(q('savesphere-bulk-confirm')).not.toBeNull();
    await choose('todo');
    expect(q('savesphere-bulk-confirm')).toBeNull();
    expect(q('savesphere-bulk-rows')).toBeNull();
    expect(properties.updateItemProperties).not.toHaveBeenCalled();
  });

  it('refuses a mixed selection with a sentence and offers nothing to preview', async () => {
    const { q, properties } = await render({ items: [item('a', { typeId: 'proj' }), item('b')] as typeof items });
    expect(q('savesphere-bulk-refused')?.textContent).toContain('different types');
    expect(q('savesphere-bulk-preview')).toBeNull();
    expect(properties.getItemProperties).not.toHaveBeenCalled();
  });

  it('takes the preview from the Hub where the host has it, and shows a refusal without writing', async () => {
    const previewBulkSet = vi.fn(async () => ({ total: 3, changes: [{ itemId: 'a', basedOnRevision: 0, base: null }], unchanged: 2, overwrites: 0, unreadable: [] }));
    const { q, click, choose, properties } = await render({ properties: { previewBulkSet } });
    await choose('done');
    await click('savesphere-bulk-preview');
    expect(previewBulkSet).toHaveBeenCalledWith('status', { value: 'done', itemIds: ['a', 'b', 'c'] });
    expect(properties.getItemProperties).not.toHaveBeenCalled();
    expect(properties.updateItemProperties).not.toHaveBeenCalled();
    expect(q('savesphere-bulk-confirm')!.textContent).toContain('Set on 1 item');

    previewBulkSet.mockRejectedValueOnce(new Error('refused'));
    await choose('todo');
    await click('savesphere-bulk-preview');
    expect(q('savesphere-bulk-error')).not.toBeNull();
    expect(q('savesphere-bulk-confirm')).toBeNull();
    expect(properties.updateItemProperties).not.toHaveBeenCalled();
  });
});
