import { describe, expect, it, vi } from 'vitest';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { item } from '../../../core/savesphere/testing/fake-savesphere-port';
import { mapLimit } from './map-limit';
import {
  BULK_MAX_ITEMS, BULK_WRITE_CONCURRENCY, applyBulk, bulkNeedsAcknowledgement, bulkResultText, bulkRows, bulkSelection, planBulk, readBulk, summarizeBulk, type BulkReading, type BulkRequest,
} from './property-bulk';

const request: BulkRequest = { typeId: 'proj', propertyId: 'status', value: 'done', itemIds: ['a', 'b', 'c', 'd'] };
const read = (itemId: string, value: string | null, revision: number): BulkReading => ({ itemId, status: 'read', value, revision });

describe('bulkSelection', () => {
  it('needs a selection of ONE type and refuses the vault, the trash-only and too many', () => {
    expect(bulkSelection([])).toEqual({ ok: false, text: 'Select items first.' });
    expect(bulkSelection([item('a', { typeId: 'proj' }), item('b', { typeId: 'proj' })])).toMatchObject({ ok: true, typeId: 'proj', skipped: 0 });
    expect(bulkSelection([item('a'), item('b', { type: 'task' })])).toMatchObject({ ok: false, text: expect.stringContaining('different types') });
    expect(bulkSelection([item('a', { type: 'credential' })])).toMatchObject({ ok: false, text: 'Vault items carry no properties.' });
    expect(bulkSelection([item('a', { trashedAt: '2026-12-01T10:00:00.000Z' })])).toMatchObject({ ok: false });
    expect(bulkSelection(Array.from({ length: BULK_MAX_ITEMS + 1 }, (_, i) => item(`i${i}`)))).toMatchObject({ ok: false, text: expect.stringContaining(String(BULK_MAX_ITEMS)) });
  });

  it('leaves trashed items out and counts them; a plain note selection is the builtin:note type', () => {
    const selection = bulkSelection([item('a'), item('b', { trashedAt: '2026-12-01T10:00:00.000Z' })]);
    expect(selection).toMatchObject({ ok: true, typeId: 'builtin:note', skipped: 1 });
    expect(selection.ok && selection.targets.map((target) => target.id)).toEqual(['a']);
  });
});

describe('planBulk (the preview: nothing is written)', () => {
  it('counts the items that change, those that already hold the value, the overwrites and the unreadable', () => {
    const preview = planBulk(request, [read('a', null, 0), read('b', 'todo', 3), read('c', 'done', 2), { itemId: 'd', status: 'failed', message: 'The Hub could not be reached.' }]);
    expect(preview.total).toBe(4);
    expect(preview.changes).toEqual([{ itemId: 'a', basedOnRevision: 0, base: null }, { itemId: 'b', basedOnRevision: 3, base: 'todo' }]);
    expect(preview.unchanged).toBe(1);
    expect(preview.overwrites).toBe(1);
    expect(preview.unreadable).toHaveLength(1);
    expect(bulkNeedsAcknowledgement(preview)).toBe(true);
    expect(bulkRows(preview).map((row) => row.value)).toEqual(['4', '2', '1', '1', '1']);
  });

  it('setting values on items that have none needs no acknowledgement; clearing a value does', () => {
    expect(bulkNeedsAcknowledgement(planBulk(request, [read('a', null, 0)]))).toBe(false);
    const clear = planBulk({ ...request, value: null }, [read('a', 'todo', 1), read('b', null, 0)]);
    expect(clear.changes).toHaveLength(1);
    expect(bulkNeedsAcknowledgement(clear)).toBe(true);
  });
});

describe('the runners', () => {
  const response = (itemId: string, status: 'applied' | 'merged' | 'unchanged', conflict = false) => ({
    itemId, linksChanged: 0,
    results: [{ propertyId: 'status', status, value: 'done', revision: 2, updatedAt: '2026-12-13T10:00:00.000Z', conflict: conflict ? { reason: 'concurrent-edit' as const, lost: 'todo' } : null }],
  });

  it('readBulk reads each item once and turns a failed read into a failed reading', async () => {
    const getItemProperties = vi.fn(async (id: string) => {
      if (id === 'b') throw new SaveSphereError('unreachable', 'The Hub could not be reached.');
      return { itemId: id, typeId: 'proj', values: id === 'a' ? [{ propertyId: 'status', value: 'todo', revision: 4, updatedAt: '2026-12-13T10:00:00.000Z' }] : [], sourceMeta: null };
    });
    const readings = await readBulk({ ...request, itemIds: ['a', 'b', 'c'] }, { getItemProperties });
    expect(readings).toEqual([read('a', 'todo', 4), { itemId: 'b', status: 'failed', message: 'The Hub could not be reached.' }, read('c', null, 0)]);
  });

  it('applyBulk sends ONE request per changing item at the preview revision, with bounded concurrency, and isolates failures', async () => {
    let inFlight = 0;
    let peak = 0;
    const updateItemProperties = vi.fn(async (itemId: string, _body: unknown) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 2));
      inFlight -= 1;
      if (itemId === 'i3') throw new SaveSphereError('rejected', 'That value is not valid for the property.', 'invalid-value');
      return response(itemId, itemId === 'i1' ? 'merged' : itemId === 'i2' ? 'unchanged' : 'applied', itemId === 'i5');
    });
    const ids = Array.from({ length: 10 }, (_, i) => `i${i}`);
    const preview = planBulk({ ...request, itemIds: ids }, ids.map((id, index) => read(id, 'todo', index + 1)));
    const results = await applyBulk({ ...request, itemIds: ids }, preview, { updateItemProperties });
    expect(updateItemProperties).toHaveBeenCalledTimes(10);
    expect(updateItemProperties).toHaveBeenCalledWith('i4', { changes: [{ propertyId: 'status', value: 'done', basedOnRevision: 5, base: 'todo' }] });
    expect(peak).toBeLessThanOrEqual(BULK_WRITE_CONCURRENCY);
    const summary = summarizeBulk(results);
    expect(summary).toMatchObject({ total: 10, merged: 1, unchanged: 1, conflicts: 1, applied: 6 });
    expect(summary.failures).toEqual([{ itemId: 'i3', outcome: 'failed', message: 'That value is not valid for the property.' }]);
    expect(bulkResultText(summary)).toContain('1 failed');
  });
});

describe('mapLimit', () => {
  it('keeps order, bounds concurrency and still finishes the others when one rejects', async () => {
    let inFlight = 0;
    let peak = 0;
    const done: number[] = [];
    await expect(mapLimit([1, 2, 3, 4, 5, 6], 2, async (n) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      inFlight -= 1;
      if (n === 3) throw new Error('boom');
      done.push(n);
      return n * 2;
    })).rejects.toThrow('boom');
    expect(peak).toBe(2);
    expect(done.sort()).toEqual([1, 2, 4, 5, 6]);
    expect(await mapLimit([3, 1, 2], 2, async (n) => n * 10)).toEqual([30, 10, 20]);
    expect(await mapLimit([], 4, async (n) => n)).toEqual([]);
  });
});
