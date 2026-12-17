import { describe, expect, it } from 'vitest';
import { ConfirmationStore, CONFIRMATION_TTL_MS } from '../../security/confirmation-store.js';
import { AI_ENDPOINT_CONFIRM_ACTION, addressPolicy, assessEndpoint, classifyLocalAddress, endpointDigest, endpointOf, normalizeHost } from './local-endpoint-guard.js';
import type { LocalAddressClass } from './local-endpoint-guard.js';

/**
 * The private-address rules of the local AI endpoint (32-SS5, Milestone 1026, PD-253): the classifier table, the add-time assessment of a base URL through an injected resolver (names resolve to
 * mixed addresses, WHATWG host spellings), the per-host address policy, and the confirmation token's binding (host, single use, expiry).
 */
describe('classifyLocalAddress', () => {
  const table: Array<[string, LocalAddressClass]> = [
    // loopback, RFC 1918, link-local, unique-local: the private LAN
    ['127.0.0.1', 'lan'], ['127.255.255.254', 'lan'], ['::1', 'lan'], ['[::1]', 'lan'],
    ['10.0.0.5', 'lan'], ['172.16.0.1', 'lan'], ['172.31.255.255', 'lan'], ['192.168.1.20', 'lan'],
    ['169.254.10.20', 'lan'], ['fe80::1', 'lan'], ['fe80::1%eth0', 'lan'], ['febf::1', 'lan'],
    ['fc00::1', 'lan'], ['fd12:3456:789a::1', 'lan'],
    // IPv4-mapped IPv6 takes the IPv4 class
    ['::ffff:127.0.0.1', 'lan'], ['::ffff:192.168.0.9', 'lan'], ['::ffff:7f00:1', 'lan'], ['::ffff:8.8.8.8', 'outside'], ['::ffff:169.254.169.254', 'forbidden'],
    // public and the other special-use ranges are outside
    ['8.8.8.8', 'outside'], ['93.184.216.34', 'outside'], ['172.15.0.1', 'outside'], ['172.32.0.1', 'outside'], ['192.169.0.1', 'outside'], ['100.64.0.1', 'outside'], ['198.18.0.1', 'outside'],
    ['2606:4700:4700::1111', 'outside'], ['2001:db8::1', 'outside'], ['64:ff9b::a00:1', 'outside'],
    // never allowed
    ['169.254.169.254', 'forbidden'], ['169.254.170.2', 'forbidden'], ['168.63.129.16', 'forbidden'], ['100.100.100.200', 'forbidden'], ['fd00:ec2::254', 'forbidden'],
    ['0.0.0.0', 'forbidden'], ['::', 'forbidden'], ['224.0.0.1', 'forbidden'], ['255.255.255.255', 'forbidden'], ['ff02::1', 'forbidden'],
    ['2002:c000:204::1', 'forbidden'], ['2001:0:4136:e378::1', 'forbidden'], ['fec0::1', 'forbidden'], ['::ffff:0:10.0.0.1', 'forbidden'],
    ['not-an-ip', 'forbidden'], ['999.1.1.1', 'forbidden'], ['', 'forbidden'],
  ];
  it.each(table)('%s is %s', (address, expected) => {
    expect(classifyLocalAddress(address)).toBe(expected);
  });
});

describe('numeric host spellings', () => {
  it('are normalized by the URL parser before the guard sees them, so none dodges a rule', () => {
    for (const [spelled, normalized] of [['2130706433', '127.0.0.1'], ['0x7f.1', '127.0.0.1'], ['017700000001', '127.0.0.1'], ['0xA9FEA9FE', '169.254.169.254'], ['3232235777', '192.168.1.1'], ['[0:0:0:0:0:0:0:1]', '::1']] as const) {
      expect(endpointOf(`http://${spelled}:11434`)?.host, spelled).toBe(normalized.startsWith(':') ? '[::1]'.replace(/[[\]]/gu, '') : normalized);
    }
    expect(normalizeHost('[::1]')).toBe('::1');
    expect(normalizeHost('Ollama.Example.COM.')).toBe('ollama.example.com');
    expect(endpointOf('ftp://h')).toBeNull();
    expect(endpointOf('http://u:p@h')).toBeNull();
    expect(endpointOf('not a url')).toBeNull();
    expect(endpointOf('https://h')).toMatchObject({ port: 443, plaintext: false });
    expect(endpointOf('http://h')).toMatchObject({ port: 80, plaintext: true });
  });
});

describe('assessEndpoint', () => {
  const resolver = (map: Record<string, string[]>) => (host: string): Promise<Array<{ address: string; family: number }>> => {
    const list = map[host];
    return list === undefined ? Promise.reject(new Error('ENOTFOUND')) : Promise.resolve(list.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })));
  };
  const R = resolver({
    localhost: ['127.0.0.1', '::1'], 'ollama.lan': ['192.168.1.50'], 'box.local': ['fe80::1'], nas: ['10.0.0.9'], 'mixed.example': ['192.168.1.5', '8.8.8.8'], 'public.example': ['93.184.216.34'],
    'meta.example': ['10.0.0.1', '169.254.169.254'], 'rebind.example': ['127.0.0.1', '0.0.0.0'], empty: [],
  });
  const assess = (url: string) => assessEndpoint(url, R);

  it('allows loopback, private LAN literals and names that resolve only to LAN addresses (single-label and .local included)', async () => {
    for (const url of ['http://127.0.0.1:11434', 'http://[::1]:1234/v1', 'http://localhost:11434', 'http://ollama.lan:11434', 'http://box.local', 'http://nas:8080', 'http://192.168.1.5', 'http://2130706433:11434', 'http://0x7f.1']) {
      expect((await assess(url)).status, url).toBe('lan');
    }
  });

  it('asks for a named-host confirmation for a public host or a name that resolves to any address outside the private range', async () => {
    expect(await assess('https://public.example')).toEqual({ status: 'needs-confirmation', host: 'public.example', port: 443, plaintext: false });
    expect(await assess('http://mixed.example:8000')).toEqual({ status: 'needs-confirmation', host: 'mixed.example', port: 8000, plaintext: true });
    expect(await assess('http://8.8.8.8:11434')).toMatchObject({ status: 'needs-confirmation', host: '8.8.8.8' });
    expect(await assess('http://100.64.1.1:11434')).toMatchObject({ status: 'needs-confirmation' }); // CGNAT (Tailscale) is not LAN
  });

  it('refuses a forbidden address outright, even one hidden in a mixed answer, and an unresolvable or invalid host', async () => {
    for (const url of ['http://169.254.169.254', 'http://0xA9FEA9FE/latest', 'http://meta.example', 'http://rebind.example', 'http://0.0.0.0:11434', 'http://[fd00:ec2::254]']) {
      expect(await assess(url), url).toMatchObject({ status: 'refused', reason: 'forbidden-address' });
    }
    expect(await assess('http://nowhere.example')).toMatchObject({ status: 'refused', reason: 'unresolvable' });
    expect(await assess('http://empty')).toMatchObject({ status: 'refused', reason: 'unresolvable' });
    expect(await assess('ftp://x')).toMatchObject({ status: 'refused', reason: 'bad-url' });
  });
});

describe('addressPolicy', () => {
  it('allows LAN always, outside only for the confirmed host, and forbidden never', () => {
    const unconfirmed = addressPolicy('ollama.example.com', undefined);
    const confirmed = addressPolicy('ollama.example.com', 'ollama.example.com');
    const other = addressPolicy('ollama.example.com', 'another.example.com'); // a changed host: the old confirmation does not carry over
    for (const policy of [unconfirmed, confirmed, other]) {
      expect(policy('127.0.0.1')).toBe(true);
      expect(policy('10.1.2.3')).toBe(true);
      expect(policy('169.254.169.254')).toBe(false);
      expect(policy('0.0.0.0')).toBe(false);
    }
    expect([unconfirmed('93.184.216.34'), confirmed('93.184.216.34'), other('93.184.216.34')]).toEqual([false, true, false]);
    expect(addressPolicy('OLLAMA.example.com.', 'ollama.example.com')('8.8.8.8')).toBe(true);
  });
});

describe('the confirmation binding', () => {
  const T0 = Date.parse('2026-12-17T12:00:00Z');
  const input = (digest: string, session = 'sess-1') => ({ action: AI_ENDPOINT_CONFIRM_ACTION, digest, bindingId: session, now: T0 });

  it('is bound to the host, the port, the provider and the session, is single use, and expires', () => {
    const store = new ConfirmationStore();
    const digest = endpointDigest('p1', 'ollama.example.com', 11434);
    expect(endpointDigest('p1', 'Ollama.Example.com.', 11434)).toBe(digest);
    const token = store.issue(input(digest));
    expect(store.consume({ ...input(digest), token })).toBe(true);
    expect(store.consume({ ...input(digest), token })).toBe(false); // single use
    for (const [name, other, session] of [['another host', endpointDigest('p1', 'evil.example.com', 11434), 'sess-1'], ['another port', endpointDigest('p1', 'ollama.example.com', 22), 'sess-1'], ['another provider', endpointDigest('p2', 'ollama.example.com', 11434), 'sess-1'], ['another session', digest, 'sess-2']] as const) {
      const t = store.issue(input(digest));
      expect(store.consume({ ...input(other, session), token: t }), name).toBe(false);
      expect(store.consume({ ...input(digest), token: t }), `${name}: spent by the failed attempt`).toBe(false);
    }
    const late = store.issue(input(digest));
    expect(store.consume({ ...input(digest), token: late, now: T0 + CONFIRMATION_TTL_MS + 1 })).toBe(false);
  });
});
