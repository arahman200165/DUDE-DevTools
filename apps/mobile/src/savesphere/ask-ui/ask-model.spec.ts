import { describe, expect, it, vi } from 'vitest';
import { OPEN_FAILED, canAskAboutItem, handOff, parseAskItemParam, resolveAsk } from './ask-model';
import { ASK_ROUTE, askRoute } from './routes';

const ITEM = '0194f1c2-7a3b-7c4d-8e5f-0123456789ab';
const PUBLIC = { kind: 'connected', trustMode: 'public-ca', trustDomain: 'hub.example-owner.dev' } as const;

describe('the item rules of Ask', () => {
  it('only a UUID is accepted as an item parameter, and routes carry nothing else', () => {
    expect(parseAskItemParam(ITEM.toUpperCase())).toBe(ITEM);
    for (const bad of [undefined, '', 'note text', ['x'], 42, `${ITEM}&x=1`, `../${ITEM}`, 'javascript:alert(1)']) expect(parseAskItemParam(bad)).toBeNull();
    expect(askRoute(ITEM)).toBe(`${ASK_ROUTE}?item=${ITEM}`);
  });

  it('never offers a vault, trashed or unknown-vault item', () => {
    expect(canAskAboutItem({ type: 'note', trashedAt: null })).toBe(true);
    expect(canAskAboutItem({ type: 'note', trashedAt: '2026-12-18T00:00:00Z' })).toBe(false);
    for (const type of ['vault', 'vault-credential', 'Vault']) expect(canAskAboutItem({ type, trashedAt: null }), type).toBe(false);
  });
});

describe('the browser hand-off (inbox suggestions, export and import)', () => {
  it('offers no link unless connected to a public-certificate Hub with a valid domain', () => {
    expect(resolveAsk({ ...PUBLIC, kind: 'unreachable' })).toEqual({ kind: 'needs-hub' });
    expect(resolveAsk({ kind: 'connected', trustMode: 'pinned' })).toEqual({ kind: 'pinned' });
    for (const trustDomain of [undefined, '', 'localhost', '10.0.0.5', 'hub.test', 'evil.com/path', 'a b.dev']) expect(resolveAsk({ kind: 'connected', trustMode: 'public-ca', trustDomain }).kind, String(trustDomain)).toBe('pinned');
  });

  it('opens only the addresses of a browser plan and reports a failure with a fixed sentence', async () => {
    const open = vi.fn(async () => undefined);
    const plan = resolveAsk(PUBLIC);
    if (plan.kind !== 'browser') throw new Error('expected a browser plan');
    for (const url of ['https://evil.example/savesphere/inbox', 'http://hub.example-owner.dev/savesphere/inbox', 'intent://x', `${plan.inboxUrl}?q=my+secret`]) expect(await handOff(plan, url, open), url).toEqual({ ok: false, message: null });
    expect(await handOff(resolveAsk({ kind: 'connected' }), plan.inboxUrl, open)).toEqual({ ok: false, message: null });
    expect(open).not.toHaveBeenCalled();
    for (const url of [plan.inboxUrl, plan.settingsUrl]) expect(await handOff(plan, url, open)).toEqual({ ok: true, message: null });
    expect(await handOff(plan, plan.inboxUrl, async () => { throw new Error('Unable to open URL with token'); })).toEqual({ ok: false, message: OPEN_FAILED });
  });
});
