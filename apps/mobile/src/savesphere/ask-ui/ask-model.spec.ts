import { describe, expect, it, vi } from 'vitest';
import { NEEDS_HUB_TITLE, OPEN_FAILED, canAskAboutItem, handOff, parseAskItemParam, resolveAsk } from './ask-model';
import { ASK_ROUTE, askRoute } from './routes';

const ITEM = '0194f1c2-7a3b-7c4d-8e5f-0123456789ab';
const PUBLIC = { kind: 'connected', trustMode: 'public-ca', trustDomain: 'hub.example-owner.dev' } as const;

describe('what Ask offers on Android', () => {
  it.each(['standalone', 'connecting', 'unreachable', 'revoked', 'untrusted-certificate', 'incompatible', 'reauth-required', 'restore-repair-required'])('says "The Copilot needs your Hub" and offers nothing when the connection is %s', (kind) => {
    const plan = resolveAsk({ kind, trustMode: 'public-ca', trustDomain: 'hub.example-owner.dev' }, ITEM);
    expect(plan.kind).toBe('needs-hub');
    expect(plan.title).toBe(NEEDS_HUB_TITLE);
    expect(plan).not.toHaveProperty('askUrl');
  });

  it('offers the Hub web interface in the browser for a public-certificate Hub, with an item ID at most', () => {
    const plan = resolveAsk(PUBLIC, ITEM);
    expect(plan).toMatchObject({ kind: 'browser', domain: 'hub.example-owner.dev', askUrl: 'https://hub.example-owner.dev/savesphere/ask', itemUrl: `https://hub.example-owner.dev/savesphere/${ITEM}`, itemAskUrl: `https://hub.example-owner.dev/savesphere/ask?item=${ITEM}`, inboxUrl: 'https://hub.example-owner.dev/savesphere/inbox' });
    expect(resolveAsk(PUBLIC, null)).toMatchObject({ kind: 'browser', itemUrl: null, itemAskUrl: null });
  });

  it('offers no link for a pinned (LAN) Hub, whose certificate a browser cannot verify, or for a public mode without a valid domain', () => {
    expect(resolveAsk({ kind: 'connected', trustMode: 'pinned' }, ITEM).kind).toBe('pinned');
    expect(resolveAsk({ kind: 'connected' }, ITEM).kind).toBe('pinned');
    for (const trustDomain of [undefined, '', 'localhost', '10.0.0.5', 'hub.test', 'evil.com/path', 'a b.dev']) expect(resolveAsk({ kind: 'connected', trustMode: 'public-ca', trustDomain }, ITEM).kind, String(trustDomain)).toBe('pinned');
  });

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

describe('the offline and unsupported paths make no call', () => {
  it('a Hub that is not connected, a pinned Hub and a URL the plan did not produce never reach the system', async () => {
    const open = vi.fn(async () => undefined);
    const offline = resolveAsk({ kind: 'unreachable' }, ITEM);
    expect(await handOff(offline, 'https://hub.example-owner.dev/savesphere/ask', open)).toEqual({ ok: false, message: null });
    expect(await handOff(resolveAsk({ kind: 'connected', trustMode: 'pinned' }, ITEM), 'https://hub.example-owner.dev/savesphere/ask', open)).toEqual({ ok: false, message: null });
    const browser = resolveAsk(PUBLIC, ITEM);
    for (const url of ['https://evil.example/savesphere/ask', 'http://hub.example-owner.dev/savesphere/ask', 'intent://x', `${(browser as { askUrl: string }).askUrl}?q=my+secret+question`]) expect(await handOff(browser, url, open), url).toEqual({ ok: false, message: null });
    expect(open).not.toHaveBeenCalled();
  });

  it('opens exactly the three addresses of a browser plan and reports a failure with a fixed sentence', async () => {
    const open = vi.fn(async () => undefined);
    const plan = resolveAsk(PUBLIC, ITEM);
    if (plan.kind !== 'browser') throw new Error('expected a browser plan');
    for (const url of [plan.askUrl, plan.itemUrl!, plan.itemAskUrl!]) expect(await handOff(plan, url, open)).toEqual({ ok: true, message: null });
    expect(open.mock.calls.map((call) => (call as unknown as [string])[0])).toEqual([plan.askUrl, plan.itemUrl, plan.itemAskUrl]);
    expect(await handOff(plan, plan.askUrl, async () => { throw new Error('Unable to open URL: https://hub.example-owner.dev/ with token'); })).toEqual({ ok: false, message: OPEN_FAILED });
  });
});
