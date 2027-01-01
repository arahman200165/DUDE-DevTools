import { describe, expect, it, vi } from 'vitest';
import { parseOwnerCall } from '@dude-devtools/contracts';
import type { DesktopStructureHost } from '../desktop-structure';
import { createDesktopViews } from '../views/desktop-views.adapter';
import { createDesktopStructure } from './desktop-structure.adapter';

const AT = '2026-12-31T09:00:00.000Z';
const ok = <T>(result: T) => Promise.resolve({ ok: true as const, result });
const refused = (code: string) => Promise.resolve({ ok: false as const, error: { code, message: 'x' } });

function setup(answers: Record<string, () => unknown> = {}, bridge: Record<string, unknown> = {}) {
  const call = vi.fn((op: string, _params: unknown) => (answers[op]?.() ?? ok({})) as never);
  const syncNow = vi.fn(() => ok({}));
  const host: DesktopStructureHost = { available: true, bridge: () => ({ syncNow, ...bridge }) as never, owner: () => ({ call }) as never };
  return { host, call, syncNow, ops: () => call.mock.calls.map(([op]) => op) };
}

describe('desktop structure authoring: the two-step changes', () => {
  it('previews a move and a kind change without applying, and applies only with the token given', async () => {
    const { host, call, ops } = setup();
    const port = createDesktopStructure(host);
    await port.typeMovePreview('from', { toTypeId: 'to' });
    await port.kindChangePreview('p', { kind: 'text' });
    expect(ops()).toEqual(['types.movePreview', 'properties.kindChangePreview']);
    await port.typeMove('from', { toTypeId: 'to', confirmToken: 'tok' });
    await port.kindChange('p', { kind: 'text', confirmToken: 'tok2' });
    expect(call).toHaveBeenCalledWith('types.move', { id: 'from', body: { toTypeId: 'to', confirmToken: 'tok' } });
    expect(call).toHaveBeenCalledWith('properties.kindChange', { id: 'p', body: { kind: 'text', confirmToken: 'tok2' } });
  });

  it('cannot ask the Hub to apply without a preview token', () => {
    expect(parseOwnerCall('types.move', { id: 'from', body: { toTypeId: 'to' } }).ok).toBe(false);
    expect(parseOwnerCall('properties.kindChange', { id: 'p', body: { kind: 'text' } }).ok).toBe(false);
  });

  it('opening the lists changes nothing', async () => {
    const { host, ops, syncNow } = setup({ 'types.list': () => ok({ types: [] }), 'views.list': () => ok({ views: [] }) });
    await createDesktopStructure(host).listTypes();
    await createDesktopViews(host).listViews();
    expect(ops()).toEqual(['types.list', 'views.list']);
    expect(syncNow).not.toHaveBeenCalled();
  });
});

describe('desktop structure authoring: writes, refusals and the device copy', () => {
  it('syncs after a write, and words a refusal as Hub web does', async () => {
    const { host, syncNow } = setup({ 'types.create': () => ok({ id: 't' }) });
    await createDesktopStructure(host).createType({ name: 'Book' });
    expect(syncNow).toHaveBeenCalledOnce();
    const taken = createDesktopStructure(setup({ 'types.create': () => ok({ refused: 'name-taken' }) }).host);
    await expect(taken.createType({ name: 'Book' })).rejects.toMatchObject({ kind: 'conflict', reason: 'name-taken', message: expect.stringContaining('already in use') });
    const out = createDesktopViews(setup({ 'views.delete': () => refused('signed-out') }).host);
    await expect(out.deleteView('v')).rejects.toMatchObject({ kind: 'unauthorized', message: expect.stringContaining('Sign in') });
  });

  it("reads this device's copy when signed out, and says so", async () => {
    const listItemTypes = vi.fn(() => ok([{ id: 'builtin:note', name: 'Note', createdAt: AT }]));
    const { host } = setup({ 'types.list': () => refused('signed-out') }, { listItemTypes, listPropertyDefs: vi.fn(() => ok([])) });
    const port = createDesktopStructure(host);
    expect((await port.listTypes()).types.map((type) => type.id)).toEqual(['builtin:note']);
    expect(port.deviceCopyNote?.()).toContain('Sign in');
    expect(port.editable).toBe(true);
  });

  it('evaluates a view this device has not synced yet on the Hub', async () => {
    const result = { rows: [], groups: [], nextCursor: null, plan: 'sql', volatile: false, truncated: false, queryHash: 'h', evaluatedAt: AT };
    const { host, call } = setup({ 'views.evaluate': () => ok(result) }, { evaluateView: vi.fn(() => refused('not-found')) });
    await expect(createDesktopViews(host).evaluateView('v', {})).resolves.toEqual(result);
    expect(call).toHaveBeenCalledWith('views.evaluate', { viewId: 'v', body: {} });
  });
});
