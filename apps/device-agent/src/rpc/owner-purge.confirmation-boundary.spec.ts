import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HubApiError } from '@dude-devtools/api-client';
import type { HubClient } from '@dude-devtools/api-client';
import { cleanupTemp, openReady, tempDir } from '../testing/test-utils.js';
import { HubManagerError } from '../hub/errors.js';
import type { HubRuntime } from '../hub/index.js';
import { createRpcServer } from './server.js';

afterEach(cleanupTemp);

/**
 * The Device Agent's part of the desktop purge (32-SS5, Milestone 1044, PD-261; Destructive-Action Contract): `hub.owner.saveSphereTrashSummary|saveSpherePurgePreview|saveSpherePurge`.
 * They use the OWNER bearer only (so nothing runs unless the owner is signed in on this Agent), the Agent itself adds `client: 'desktop'` (the renderer cannot choose it), the
 * selection grammar is checked BEFORE the Hub is called, and a moved selection keeps its closed reason. The Agent keeps no token and no answer.
 */
const NOW = new Date('2026-12-18T12:00:00.000Z');
const TOKEN = 'T'.repeat(43);

function server(api: Partial<Record<keyof HubClient, unknown>>, withOwnerImpl?: (fn: (client: HubClient, token: string) => Promise<unknown>) => Promise<unknown>) {
  const withOwner = vi.fn(withOwnerImpl ?? (async (fn: (client: HubClient, token: string) => Promise<unknown>) => fn(api as unknown as HubClient, 'owner-token')));
  const hub = { manager: { owner: { withOwner } } } as unknown as HubRuntime;
  const rpc = createRpcServer(openReady(tempDir()), { now: () => NOW, randomBytes: (n) => new Uint8Array(randomBytes(n)), hub });
  const call = (method: string, params: unknown) => rpc.handle({ id: 1, method, params: params as never } as never);
  return { call, withOwner };
}

describe('desktop purge RPC', () => {
  it('previews with the owner bearer and sends the selection as given (no client claim: a preview audits nothing)', async () => {
    const saveSpherePurgePreview = vi.fn(async () => ({ confirmToken: TOKEN }));
    const { call, withOwner } = server({ saveSpherePurgePreview });
    expect(await call('hub.owner.saveSpherePurgePreview', {})).toMatchObject({ ok: true });
    expect(await call('hub.owner.saveSpherePurgePreview', { itemIds: ['a', 'b'] })).toMatchObject({ ok: true });
    expect(withOwner).toHaveBeenCalledTimes(2);
    expect(saveSpherePurgePreview.mock.calls).toEqual([['owner-token', {}], ['owner-token', { itemIds: ['a', 'b'] }]]);
  });

  it('applies with the token and ALWAYS client: desktop, whatever the caller says', async () => {
    const saveSpherePurge = vi.fn(async () => ({ purged: 2 }));
    const { call } = server({ saveSpherePurge });
    await call('hub.owner.saveSpherePurge', { confirmToken: TOKEN, itemIds: ['a', 'b'] });
    await call('hub.owner.saveSpherePurge', { confirmToken: TOKEN, client: 'web', itemIds: ['a'] });
    await call('hub.owner.saveSpherePurge', { confirmToken: TOKEN });
    expect(saveSpherePurge.mock.calls).toEqual([
      ['owner-token', { itemIds: ['a', 'b'], confirmToken: TOKEN, client: 'desktop' }],
      ['owner-token', { itemIds: ['a'], confirmToken: TOKEN, client: 'desktop' }],
      ['owner-token', { confirmToken: TOKEN, client: 'desktop' }],
    ]);
  });

  it('refuses a bad selection or a missing token before the Hub is called', async () => {
    const saveSpherePurge = vi.fn(async () => ({}));
    const saveSpherePurgePreview = vi.fn(async () => ({}));
    const { call } = server({ saveSpherePurge, saveSpherePurgePreview });
    const badSelections: unknown[] = [[], ['a', 'a'], ['a b'], [1], 'a', ['../x'], Array.from({ length: 501 }, (_, i) => `i${i}`), ['x'.repeat(65)]];
    for (const itemIds of badSelections) {
      expect(await call('hub.owner.saveSpherePurgePreview', { itemIds })).toMatchObject({ ok: false, error: { code: 'invalid-params' } });
      expect(await call('hub.owner.saveSpherePurge', { confirmToken: TOKEN, itemIds })).toMatchObject({ ok: false, error: { code: 'invalid-params' } });
    }
    for (const confirmToken of [undefined, '', 5, 'x'.repeat(257)]) {
      expect(await call('hub.owner.saveSpherePurge', { confirmToken })).toMatchObject({ ok: false, error: { code: 'invalid-params' } });
    }
    expect(saveSpherePurge).not.toHaveBeenCalled();
    expect(saveSpherePurgePreview).not.toHaveBeenCalled();
  });

  it('needs an owner signed in on this Agent: with none, the Hub is never called and the code is owner-not-signed-in', async () => {
    const saveSpherePurge = vi.fn(async () => ({}));
    const { call } = server({ saveSpherePurge }, async () => { throw new HubManagerError('owner-not-signed-in', 'Sign in as the Hub owner first.'); });
    for (const [method, params] of [['hub.owner.saveSphereTrashSummary', {}], ['hub.owner.saveSpherePurgePreview', {}], ['hub.owner.saveSpherePurge', { confirmToken: TOKEN, itemIds: ['a'] }]] as const) {
      expect(await call(method, params)).toMatchObject({ ok: false, error: { code: 'owner-not-signed-in' } });
    }
    expect(saveSpherePurge).not.toHaveBeenCalled();
  });

  it('keeps the closed stale-preview reason (with a fixed sentence) and maps the other refusals to their hub- codes', async () => {
    const { call } = server({
      saveSpherePurge: vi.fn()
        .mockRejectedValueOnce(new HubApiError(409, 'conflict', 'Hub text that must not travel', 'stale-preview'))
        .mockRejectedValueOnce(new HubApiError(409, 'conflict', 'another conflict', 'revision-conflict'))
        .mockRejectedValueOnce(new HubApiError(403, 'forbidden', 'The confirmation is missing, expired, already used or belongs to another selection or session.')),
    });
    const stale = await call('hub.owner.saveSpherePurge', { confirmToken: TOKEN });
    expect(stale).toMatchObject({ ok: false, error: { code: 'stale-preview', message: 'The trash changed since the preview.' } });
    expect(await call('hub.owner.saveSpherePurge', { confirmToken: TOKEN })).toMatchObject({ ok: false, error: { code: 'hub-conflict' } });
    expect(await call('hub.owner.saveSpherePurge', { confirmToken: TOKEN })).toMatchObject({ ok: false, error: { code: 'hub-forbidden' } });
  });
});
