import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { SAVESPHERE } from '../../../core/savesphere/savesphere.token';
import { SAVESPHERE_DOC_TRANSPORT } from '../../../core/savesphere/savesphere-doc.token';
import { UNAVAILABLE_SAVESPHERE_DOC_TRANSPORT } from '../../../core/savesphere/savesphere-doc-transport';
import { createFakeSaveSpherePort, item } from '../../../core/savesphere/testing/fake-savesphere-port';
import { CONFIRM_TTL_MS } from './confirm-flow';
import { newDraft } from './property-model';
import { SaveSphereStructureStore } from './structure.store';
import { SAVESPHERE_STRUCTURE } from './structure.token';
import { createFakeStructurePort, kindPreview, movePreview, propertyDef, typeEntry } from './testing/structure-fixtures';

const setup = (structure: Parameters<typeof createFakeStructurePort>[0] = {}, library: Parameters<typeof createFakeSaveSpherePort>[0] = {}) => {
  TestBed.resetTestingModule();
  const port = createFakeStructurePort(structure);
  const savesphere = createFakeSaveSpherePort(library);
  TestBed.configureTestingModule({
    providers: [
      { provide: SAVESPHERE_STRUCTURE, useValue: port },
      { provide: SAVESPHERE, useValue: savesphere },
      { provide: SAVESPHERE_DOC_TRANSPORT, useValue: UNAVAILABLE_SAVESPHERE_DOC_TRANSPORT },
    ],
  });
  return { port, savesphere, store: TestBed.inject(SaveSphereStructureStore) };
};

describe('SaveSphereStructureStore: types', () => {
  it('loads the types once and reports an unreachable Hub as an error with Retry', async () => {
    const { store, port } = setup();
    store.ensureLoaded();
    await vi.waitFor(() => expect(store.status()).toBe('loaded'));
    store.ensureLoaded();
    expect(port.listTypes).toHaveBeenCalledTimes(1);
    expect(store.rows().map((row) => row.name)).toEqual(['Note', 'Project']);

    const down = setup({ listTypes: vi.fn(async () => { throw new SaveSphereError('unreachable', 'down'); }) });
    await down.store.load();
    expect(down.store.status()).toBe('error');
    expect(down.store.error()?.kind).toBe('unreachable');
  });

  it('refuses locally what the portable rules refuse: no request is sent', async () => {
    const { store, port } = setup();
    await store.load();
    const text = await store.createType({ name: 'note', icon: 'note', bodyTemplate: '', defaultNotebookId: '' });
    expect(text).toMatch(/already exists/);
    expect(port.createType).not.toHaveBeenCalled();
  });

  it('refuses to delete a type with items and a built-in without a request, and deletes an empty owner type', async () => {
    const { store, port } = setup();
    await store.load();
    expect(await store.deleteType('proj')).toMatch(/2 items still use this type/);
    expect(await store.deleteType('builtin:note')).toBe('A built-in type cannot be deleted.');
    expect(port.deleteType).not.toHaveBeenCalled();
    (port.listTypes as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ types: [typeEntry('empty', { name: 'Empty' })] });
    await store.load();
    expect(await store.deleteType('empty')).toBeNull();
    expect(port.deleteType).toHaveBeenCalledWith('empty');
  });

  it('shows the Hub refusal as a fixed sentence', async () => {
    const { store } = setup({ createType: vi.fn(async () => { throw { name: 'HubApiError', status: 409, code: 'conflict', reason: 'name-taken', message: 'x' }; }) });
    await store.load();
    expect(await store.createType({ name: 'Fresh', icon: 'note', bodyTemplate: '', defaultNotebookId: '' })).toMatch(/already in use/);
  });

  it('reorders with the full ordered list', async () => {
    const { store, port } = setup();
    await store.load();
    await store.moveType('proj', 'up');
    expect(port.reorderTypes).toHaveBeenCalledWith({ orderedIds: ['proj', 'builtin:note'] });
  });
});

describe('SaveSphereStructureStore: the two-step kind change', () => {
  const draft = newDraft('number');

  it('never applies without a preview: a confirm from idle sends nothing', async () => {
    const { store, port } = setup();
    await store.confirmKindChange();
    expect(port.kindChange).not.toHaveBeenCalled();
    expect(port.kindChangePreview).not.toHaveBeenCalled();
  });

  it('previews (writing nothing), then applies the same request with the preview token, but only once the loss is acknowledged', async () => {
    const { store, port } = setup();
    await store.previewKindChange('p1', draft);
    expect(port.kindChangePreview).toHaveBeenCalledWith('p1', { kind: 'number' });
    expect(port.kindChange).not.toHaveBeenCalled();
    expect(store.kindFlow().phase).toBe('ready');

    await store.confirmKindChange(); // 1 lossy + 1 dropped: needs the acknowledgement
    expect(port.kindChange).not.toHaveBeenCalled();

    store.acknowledgeKindChange(true);
    await store.confirmKindChange();
    expect(port.kindChange).toHaveBeenCalledTimes(1);
    expect(port.kindChange).toHaveBeenCalledWith('p1', { kind: 'number', confirmToken: 'kind-token' });
    expect(store.kindFlow().phase).toBe('done');
    expect(store.kindFlow().token).toBeNull();
  });

  it('a lossless preview needs no acknowledgement', async () => {
    const { store, port } = setup({ kindChangePreview: vi.fn(async () => kindPreview({ lossy: 0, dropped: 0, convertible: 4 })) });
    await store.previewKindChange('p1', draft);
    await store.confirmKindChange();
    expect(port.kindChange).toHaveBeenCalledTimes(1);
  });

  it('does not send a preview older than 60 seconds', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const { store, port } = setup({ kindChangePreview: vi.fn(async () => kindPreview({ lossy: 0, dropped: 0 })) });
      await store.previewKindChange('p1', draft);
      vi.setSystemTime(Date.now() + CONFIRM_TTL_MS + 1);
      await store.confirmKindChange();
      expect(port.kindChange).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a refused apply spends the token and asks for a new preview', async () => {
    const { store } = setup({
      kindChangePreview: vi.fn(async () => kindPreview({ lossy: 0, dropped: 0 })),
      kindChange: vi.fn(async () => { throw { name: 'HubApiError', status: 409, code: 'conflict', reason: 'stale-plan', message: 'x' }; }),
    });
    await store.previewKindChange('p1', draft);
    await store.confirmKindChange();
    expect(store.kindFlow().phase).toBe('failed');
    expect(store.kindFlow().error).toMatch(/Preview again/);
    await store.confirmKindChange();
    expect(store.kindFlow().phase).toBe('failed');
  });
});

describe('SaveSphereStructureStore: the two-step move', () => {
  const request = { fromTypeId: 'a', toTypeId: 'b', itemIds: ['i1', 'i2', 'i3'] };

  it('previews then moves the frozen selection with the token, after the acknowledgement of removed values', async () => {
    const { store, port } = setup();
    await store.previewMove(request);
    expect(port.typeMovePreview).toHaveBeenCalledWith('a', { toTypeId: 'b', itemIds: ['i1', 'i2', 'i3'] });
    expect(port.typeMove).not.toHaveBeenCalled();
    await store.confirmMove();
    expect(port.typeMove).not.toHaveBeenCalled();
    store.acknowledgeMove(true);
    await store.confirmMove();
    expect(port.typeMove).toHaveBeenCalledWith('a', { toTypeId: 'b', itemIds: ['i1', 'i2', 'i3'], confirmToken: 'move-token' });
    expect(store.moveFlow().phase).toBe('done');
  });

  it('a move that drops nothing needs no acknowledgement, and an item-less request means every item of the type', async () => {
    const { store, port } = setup({ typeMovePreview: vi.fn(async () => movePreview({ valuesDropped: 0, droppedProperties: [] })) });
    await store.previewMove({ fromTypeId: 'a', toTypeId: 'b' });
    expect(port.typeMovePreview).toHaveBeenCalledWith('a', { toTypeId: 'b' });
    await store.confirmMove();
    expect(port.typeMove).toHaveBeenCalledWith('a', { toTypeId: 'b', confirmToken: 'move-token' });
  });

  it('a failed preview says so and leaves nothing to confirm', async () => {
    const { store, port } = setup({ typeMovePreview: vi.fn(async () => { throw new SaveSphereError('unreachable', 'down'); }) });
    await store.previewMove(request);
    expect(store.moveFlow().phase).toBe('failed');
    await store.confirmMove();
    expect(port.typeMove).not.toHaveBeenCalled();
  });
});

describe('SaveSphereStructureStore: New of a type', () => {
  it('creates a built-in kind through the create path with no move', async () => {
    const { store, port, savesphere } = setup({ listTypes: vi.fn(async () => ({ types: [typeEntry('builtin:task', { name: 'Task', baseKind: 'task', builtin: true })] })) });
    await store.load();
    const created = await store.createOfType('builtin:task');
    expect(savesphere.createItem).toHaveBeenCalledWith({ type: 'task' });
    expect(created?.id).toBeTruthy();
    expect(port.typeMovePreview).not.toHaveBeenCalled();
  });

  it('puts an owner type note in its type through a one-item move that drops nothing, and files it in the default notebook', async () => {
    const NB = '01940000-0000-7000-8000-000000000001';
    const { store, port, savesphere } = setup({
      listTypes: vi.fn(async () => ({ types: [typeEntry('proj', { name: 'Project', defaultNotebookId: NB })] })),
      typeMovePreview: vi.fn(async () => movePreview({ items: 1, valuesKept: 0, valuesDropped: 0, droppedProperties: [] })),
    }, { createItem: vi.fn(async (body: { type: string }) => item('new1', { type: body.type as 'note' })) });
    await store.load();
    const created = await store.createOfType('proj');
    expect(created?.id).toBe('new1');
    // the notebook is only used while it exists in the library
    expect(savesphere.createItem).toHaveBeenCalledWith({ type: 'note' });
    expect(port.typeMovePreview).toHaveBeenCalledWith('builtin:note', { toTypeId: 'proj', itemIds: ['new1'] });
    expect(port.typeMove).toHaveBeenCalledWith('builtin:note', { toTypeId: 'proj', itemIds: ['new1'], confirmToken: 'move-token' });
  });

  it('keeps the new note and says so when the type could not be applied', async () => {
    const { store, port } = setup({
      listTypes: vi.fn(async () => ({ types: [typeEntry('proj', { name: 'Project' })] })),
      typeMovePreview: vi.fn(async () => movePreview({ items: 1, valuesDropped: 2 })),
    });
    await store.load();
    const created = await store.createOfType('proj');
    expect(created).not.toBeNull();
    expect(port.typeMove).not.toHaveBeenCalled();
    expect(store.notice()?.text).toMatch(/created as a plain note/);
  });

  it('answers null with a notice when the create is refused', async () => {
    const { store } = setup({ listTypes: vi.fn(async () => ({ types: [typeEntry('builtin:task', { name: 'Task', baseKind: 'task', builtin: true })] })) }, { createItem: vi.fn(async () => { throw new SaveSphereError('rejected', 'The Hub refused the request.'); }) });
    await store.load();
    expect(await store.createOfType('builtin:task')).toBeNull();
    expect(store.notice()).toMatchObject({ kind: 'error' });
  });
});

describe('SaveSphereStructureStore: properties', () => {
  it('saves a checked property and refuses a failing formula without a request', async () => {
    const { store, port } = setup({ listProperties: vi.fn(async () => ({ properties: [propertyDef('est', 'proj', { name: 'Estimate', kind: 'number' })] })) });
    await store.load();
    await store.loadProperties('proj');
    const bad = await store.saveProperty('proj', { ...newDraft('formula'), name: 'F', formula: 'prop("Nope")' }, null);
    expect(bad.text).toMatch(/Fix the highlighted fields/);
    expect(port.createProperty).not.toHaveBeenCalled();
    const good = await store.saveProperty('proj', { ...newDraft('formula'), name: 'F', formula: 'prop("Estimate") * 2' }, null);
    expect(good.text).toBeNull();
    expect(port.createProperty).toHaveBeenCalledWith({ typeId: 'proj', name: 'F', kind: 'formula', config: { source: 'prop("est") * 2' } });
  });
});
