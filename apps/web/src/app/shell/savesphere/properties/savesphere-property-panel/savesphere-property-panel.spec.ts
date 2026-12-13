import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { describe, expect, it, vi } from 'vitest';
import { SAVESPHERE } from '../../../../core/savesphere/savesphere.token';
import { SAVESPHERE_DOC_TRANSPORT } from '../../../../core/savesphere/savesphere-doc.token';
import { UNAVAILABLE_SAVESPHERE_DOC_TRANSPORT } from '../../../../core/savesphere/savesphere-doc-transport';
import { SaveSphereError } from '../../../../core/savesphere/savesphere.port';
import { createFakeSaveSpherePort, item } from '../../../../core/savesphere/testing/fake-savesphere-port';
import { SAVESPHERE_STRUCTURE } from '../../types/structure.token';
import { createFakeStructurePort, propertyDef, typeEntry } from '../../types/testing/structure-fixtures';
import { SAVESPHERE_ITEM_PROPERTIES } from '../item-properties.token';
import { createFakeItemPropertiesPort, propertiesResponse, valueEntry, writeResponse, writeResult } from '../testing/item-properties-fixtures';
import { SaveSpherePropertyPanel } from './savesphere-property-panel';

const flush = async (fixture: { detectChanges(): void; whenStable(): Promise<void> }): Promise<void> => {
  for (let i = 0; i < 6; i++) {
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();
  }
};

const points = propertyDef('points', 'proj', { name: 'Points', kind: 'number', position: 0 });
const tags = propertyDef('tags', 'proj', { name: 'Labels', kind: 'multi-select', position: 1, config: { options: [{ id: 'a', name: 'Alpha', color: null }, { id: 'b', name: 'Beta', color: null }, { id: 'c', name: 'Gamma', color: null }] } });
const link = propertyDef('link', 'proj', { name: 'Docs', kind: 'url', position: 2 });
const related = propertyDef('related', 'proj', { name: 'Related', kind: 'relation', position: 3, config: { targetTypeId: null } });
const double = propertyDef('double', 'proj', { name: 'Double', kind: 'formula', position: 4, config: { source: 'prop("points") * 2' } });
const defs = [points, tags, link, related, double];

async function render(properties: Parameters<typeof createFakeItemPropertiesPort>[0] = {}, saveSphere: Parameters<typeof createFakeSaveSpherePort>[0] = {}) {
  TestBed.resetTestingModule();
  const port = createFakeItemPropertiesPort({
    getItemProperties: vi.fn(async (id: string) => propertiesResponse(id, 'proj', [valueEntry('points', 4, 3), valueEntry('tags', ['a'], 5), valueEntry('related', ['live', 'gone'], 1), valueEntry('link', 'https://example.com', 1)], { entries: { author: 'Ada' }, promotedKeys: ['status'] })),
    ...properties,
  });
  const structure = createFakeStructurePort({
    listTypes: vi.fn(async () => ({ types: [typeEntry('proj', { name: 'Project' })] })),
    listProperties: vi.fn(async () => ({ properties: defs })),
  });
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: SAVESPHERE_STRUCTURE, useValue: structure },
      {
        provide: SAVESPHERE,
        useValue: createFakeSaveSpherePort({
          getItem: vi.fn(async (id: string) => {
            if (id === 'gone') throw new SaveSphereError('not-found', 'That item no longer exists.');
            return item(id, { title: 'Live item' });
          }),
          ...saveSphere,
        }),
      },
      { provide: SAVESPHERE_DOC_TRANSPORT, useValue: UNAVAILABLE_SAVESPHERE_DOC_TRANSPORT },
      { provide: SAVESPHERE_ITEM_PROPERTIES, useValue: port },
    ],
  });
  const fixture = TestBed.createComponent(SaveSpherePropertyPanel);
  fixture.componentRef.setInput('itemId', 'i1');
  fixture.detectChanges();
  await flush(fixture);
  const root = fixture.nativeElement as HTMLElement;
  const field = (id: string): HTMLElement => root.querySelector<HTMLElement>(`[data-property-id="${id}"]`)!;
  const within = <T extends HTMLElement>(id: string, testId: string): T | null => field(id).querySelector<T>(`[data-testid="${testId}"]`);
  const type = async (id: string, testId: string, value: string): Promise<void> => {
    const input = within<HTMLInputElement>(id, testId)!;
    input.value = value;
    input.dispatchEvent(new Event('blur'));
    await flush(fixture);
  };
  return { fixture, root, port, field, within, type };
}

describe('app-savesphere-property-panel', () => {
  it('shows the type, a typed editor per kind, the computed value read-only, the tombstone chip, the safe link and the imported metadata', async () => {
    const { root, field, within } = await render();
    expect(root.querySelector('[data-testid="savesphere-property-type"]')?.textContent).toContain('Project');
    expect(within<HTMLInputElement>('points', 'savesphere-property-number')?.value).toBe('4');
    expect(field('tags').textContent).toContain('Alpha');
    // Related: one live chip with its title, one tombstone for the deleted item.
    expect(field('related').querySelectorAll('[data-testid="savesphere-relation-chip"]')).toHaveLength(2);
    expect(field('related').textContent).toContain('Live item');
    expect(within('related', 'savesphere-relation-tombstone')?.textContent).toContain('Deleted item');
    const open = within<HTMLAnchorElement>('link', 'savesphere-property-url-open')!;
    expect(open.getAttribute('rel')).toBe('noopener noreferrer');
    expect(open.getAttribute('href')).toBe('https://example.com');
    // Computed: shown, not editable, and evaluated here from the held value.
    expect(within('double', 'savesphere-computed-value')?.textContent).toBe('8');
    expect(field('double').querySelector('input, textarea, select')).toBeNull();
    expect(root.querySelector('[data-testid="savesphere-source-meta"]')?.textContent).toContain('author');
    expect(root.querySelector('[data-testid="savesphere-source-meta"]')?.textContent).toContain('Ada');
  });

  it('saves one field at the revision the Hub last confirmed (optimistic), and the computed value follows', async () => {
    const { port, type, within } = await render();
    await type('points', 'savesphere-property-number', '10');
    expect(port.updateItemProperties).toHaveBeenCalledTimes(1);
    expect(port.updateItemProperties).toHaveBeenCalledWith('i1', { changes: [{ propertyId: 'points', value: 10, basedOnRevision: 3, base: 4 }] });
    expect(within('double', 'savesphere-computed-value')?.textContent).toBe('20');
  });

  it('refuses an invalid value with a fixed sentence beside the field and sends nothing', async () => {
    const { port, type, within } = await render();
    await type('points', 'savesphere-property-number', 'abc');
    expect(port.updateItemProperties).not.toHaveBeenCalled();
    expect(within('points', 'savesphere-property-validation')?.textContent).toContain('number');
  });

  it('a lossy conflict shows what was kept and what was not, and "Use the other value" writes it back as a new edit (nothing is dropped)', async () => {
    const updateItemProperties = vi.fn()
      .mockResolvedValueOnce(writeResponse('i1', writeResult('points', { status: 'merged', value: 7, revision: 9, conflict: { reason: 'concurrent-edit', lost: 10 } })))
      .mockImplementation(async (itemId: string) => writeResponse(itemId, writeResult('points', { value: 10, revision: 10 })));
    const { within, type, fixture } = await render({ updateItemProperties });
    await type('points', 'savesphere-property-number', '10');
    expect(within('points', 'savesphere-property-outcome')?.getAttribute('data-tone')).toBe('conflict');
    expect(within('points', 'savesphere-outcome-now')?.textContent).toBe('7');
    expect(within('points', 'savesphere-outcome-lost')?.textContent).toBe('10');
    expect(within<HTMLInputElement>('points', 'savesphere-property-number')?.value).toBe('7');
    within<HTMLButtonElement>('points', 'savesphere-property-restore')!.click();
    await flush(fixture);
    // The restore is a new write at the revision the merge returned (9), based on the value the Hub now holds (7).
    expect(updateItemProperties).toHaveBeenLastCalledWith('i1', { changes: [{ propertyId: 'points', value: 10, basedOnRevision: 9, base: 7 }] });
    expect(within('points', 'savesphere-property-outcome')).toBeNull();
    expect(within<HTMLInputElement>('points', 'savesphere-property-number')?.value).toBe('10');
  });

  it('an add-wins set merge says what each side added and shows the merged chips', async () => {
    const updateItemProperties = vi.fn(async (itemId: string) => writeResponse(itemId, writeResult('tags', { status: 'merged', value: ['a', 'b', 'c'], revision: 6 })));
    const { within, field, fixture } = await render({ updateItemProperties });
    const add = field('tags').querySelector<HTMLSelectElement>('select[aria-label="Add an option"]')!;
    add.value = 'b';
    add.dispatchEvent(new Event('change'));
    await flush(fixture);
    expect(updateItemProperties).toHaveBeenCalledWith('i1', { changes: [{ propertyId: 'tags', value: ['a', 'b'], basedOnRevision: 5, base: ['a'] }] });
    const outcome = within('tags', 'savesphere-property-outcome')!;
    expect(outcome.getAttribute('data-tone')).toBe('merged');
    expect(outcome.textContent).toContain('You added: Beta');
    expect(outcome.textContent).toContain('Added elsewhere: Gamma');
    expect(field('tags').textContent).toContain('Gamma');
  });

  it('a failed write keeps the edit in the field with Retry and Discard, and Retry sends it again', async () => {
    const updateItemProperties = vi.fn()
      .mockRejectedValueOnce(new SaveSphereError('unreachable', 'The Hub could not be reached.'))
      .mockImplementation(async (itemId: string) => writeResponse(itemId, writeResult('points', { value: 12, revision: 4 })));
    const { within, type, fixture } = await render({ updateItemProperties });
    await type('points', 'savesphere-property-number', '12');
    expect(within('points', 'savesphere-property-failed')?.textContent).toContain('Your edit is kept in the field');
    expect(within<HTMLInputElement>('points', 'savesphere-property-number')?.value).toBe('12');
    within<HTMLButtonElement>('points', 'savesphere-property-retry')!.click();
    await flush(fixture);
    expect(updateItemProperties).toHaveBeenCalledTimes(2);
    expect(within('points', 'savesphere-property-failed')).toBeNull();
    expect(within<HTMLInputElement>('points', 'savesphere-property-number')?.value).toBe('12');
  });

  it('Discard puts the confirmed value back', async () => {
    const updateItemProperties = vi.fn(async () => { throw new SaveSphereError('unreachable', 'The Hub could not be reached.'); });
    const { within, type, fixture } = await render({ updateItemProperties });
    await type('points', 'savesphere-property-number', '12');
    within<HTMLButtonElement>('points', 'savesphere-property-discard')!.click();
    await flush(fixture);
    expect(within<HTMLInputElement>('points', 'savesphere-property-number')?.value).toBe('4');
  });

  it('a read-only item (trashed or offline) disables every editor', async () => {
    const { fixture, field } = await render();
    fixture.componentRef.setInput('editable', false);
    await flush(fixture);
    expect([...field('points').querySelectorAll<HTMLInputElement>('input')].every((input) => input.disabled)).toBe(true);
  });
});
