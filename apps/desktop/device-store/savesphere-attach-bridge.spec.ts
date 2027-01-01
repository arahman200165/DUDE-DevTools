import { resolve } from 'node:path';

const mock = vi.hoisted(() => ({ handlers: new Map<string, (...args: any[]) => unknown>() }));
vi.mock('electron', () => ({
  app: { getPath: () => 'C:/ud', isPackaged: false },
  ipcMain: { handle: (channel: string, handler: (...args: any[]) => unknown) => mock.handlers.set(channel, handler) },
}));

import { ATTACH_PIECE_CHANNEL, registerSaveSphereAttachHandlers } from './savesphere-attach-bridge';

const own = { id: 'own' };
const file = resolve('note.pdf');
const calls: Array<{ method: string; params: unknown }> = [];
const call = (sender: unknown, ...args: unknown[]) => (mock.handlers.get(ATTACH_PIECE_CHANNEL) as (event: unknown, ...a: unknown[]) => Promise<any>)({ sender }, ...args);

describe('the desktop attach bridge', () => {
  beforeEach(() => {
    calls.length = 0;
    registerSaveSphereAttachHandlers({ webContents: own } as any, () => ({ call: async (method: string, params: unknown) => { calls.push({ method, params }); return { done: true }; } }) as any);
  });

  it('refuses a foreign sender and anything but the closed shape', async () => {
    expect(await call({ id: 'x' }, { path: file, mime: 'application/pdf' })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    const hostile: unknown[][] = [
      [], [null], ['x'], [{}], [{ path: 'relative.txt', mime: '' }], [{ path: file }], [{ path: file, mime: 5 }], [{ path: `${file}${'x'.repeat(4096)}`, mime: '' }],
      [{ path: file, mime: '', uploadId: '../x' }], [{ path: file, mime: '', token: 't' }], [{ path: file, mime: '' }, {}],
    ];
    for (const args of hostile) expect(await call(own, ...args), JSON.stringify(args)).toMatchObject({ ok: false, error: { code: 'bad-request' } });
    expect(calls).toEqual([]);
  });

  it('forwards a good piece, replacing a media type that is not one', async () => {
    expect(await call(own, { path: file, mime: 'text/html; x' })).toEqual({ ok: true, result: { done: true } });
    await call(own, { path: file, mime: 'application/pdf', uploadId: 'up-1' });
    expect(calls).toEqual([
      { method: 'savesphere.attach.piece', params: { path: file, mime: 'application/octet-stream', uploadId: null } },
      { method: 'savesphere.attach.piece', params: { path: file, mime: 'application/pdf', uploadId: 'up-1' } },
    ]);
  });
});
