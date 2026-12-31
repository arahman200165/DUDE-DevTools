import { describe, expect, it, vi } from 'vitest';
import { handOff } from '../ask-ui/ask-model';
import { TRANSFER_OFFLINE_NOTE, TRANSFER_PINNED_NOTE, transferView } from './transfer-model';

describe('export and import on Android', () => {
  it('links to the Hub web settings for a public certificate only, through handOff', async () => {
    const view = transferView({ kind: 'connected', trustMode: 'public-ca', trustDomain: 'hub.example-owner.dev' });
    expect(view.url).toBe('https://hub.example-owner.dev/settings/savesphere');
    const open = vi.fn(async () => {});
    expect(await handOff(view.plan, view.url!, open)).toEqual({ ok: true, message: null });
    expect(open).toHaveBeenCalledWith(view.url);
  });

  it('offers no link for a pinned or unreachable Hub', () => {
    expect(transferView({ kind: 'connected', trustMode: 'pinned' })).toMatchObject({ url: null, note: TRANSFER_PINNED_NOTE });
    expect(transferView({ kind: 'unreachable' })).toMatchObject({ url: null, note: TRANSFER_OFFLINE_NOTE });
  });
});
