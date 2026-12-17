import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLocalOpenAiProvider } from '@dude-devtools/savesphere-ai';
import { createPinnedFetch } from './pinned-fetch.js';
import type { ResolveAll } from '../../net/safe-fetch/fetcher-core.js';

/**
 * The address-pinned transport of the local AI adapter against a real server on 127.0.0.1 (32-SS5, Milestone 1026, PD-253, PD-131): the pin (the DNS-rebinding case), every resolved address checked,
 * the owner's origin only, no redirect, the response cap, the timeout and the abort. No name is resolved by the system: each spec injects a resolver.
 */
let server: http.Server;
let port = 0;
const seen: Array<{ method?: string; url?: string; headers: http.IncomingHttpHeaders; body: string }> = [];

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString('utf8') });
      const url = req.url ?? '';
      if (url === '/v1/chat/completions') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'pinned ok' } }], usage: { prompt_tokens: 3, completion_tokens: 2 } })); return; }
      if (url === '/redirect') { res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' }); res.end(); return; }
      if (url === '/missing') { res.writeHead(404, { 'content-type': 'application/json' }); res.end('{"error":"model not found"}'); return; }
      if (url === '/big') { res.writeHead(200); res.end(Buffer.alloc(2 * 1024 * 1024, 65)); return; }
      if (url === '/slow') { res.writeHead(200); const t = setInterval(() => res.write('x'), 100); res.on('close', () => clearInterval(t)); return; }
      res.writeHead(404); res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); });

const answers = (...addresses: string[]): ResolveAll => () => Promise.resolve(addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })));
const init = (body = '{"model":"m"}', signal: AbortSignal = new AbortController().signal) => ({ method: 'POST' as const, headers: { 'content-type': 'application/json', authorization: 'Bearer local-key' }, body, signal, redirect: 'manual' as const });
const failure = async (promise: Promise<unknown>): Promise<{ name: string; message: string; reason?: string }> => {
  try { await promise; } catch (error) { return error as { name: string; message: string; reason?: string }; }
  throw new Error('did not fail');
};

describe('the pinned transport', () => {
  it('POSTs the JSON body with the caller headers to the resolved loopback address', async () => {
    seen.length = 0;
    const transport = createPinnedFetch({ baseUrl: `http://localhost:${String(port)}`, resolveAll: answers('127.0.0.1') });
    const response = await transport(`http://localhost:${String(port)}/v1/chat/completions`, init());
    expect(response.status).toBe(200);
    expect(JSON.parse(await response.text())).toMatchObject({ choices: [{ message: { content: 'pinned ok' } }] });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ method: 'POST', url: '/v1/chat/completions', body: '{"model":"m"}' });
    expect(seen[0]!.headers).toMatchObject({ 'content-type': 'application/json', authorization: 'Bearer local-key', host: `localhost:${String(port)}`, 'accept-encoding': 'identity' });
    expect(seen[0]!.headers['content-length']).toBe('13');
    expect(seen[0]!.headers['cookie']).toBeUndefined();
  });

  it('resolves ONCE and connects to the first checked address, so a rebinding resolver cannot move the connection', async () => {
    seen.length = 0;
    let lookups = 0;
    // The first (and only) lookup answers the private address; a second lookup would answer a public one. The pin means the second never happens.
    const rebinding: ResolveAll = () => { lookups += 1; return Promise.resolve([{ address: lookups === 1 ? '127.0.0.1' : '8.8.8.8', family: 4 }]); };
    const transport = createPinnedFetch({ baseUrl: `http://rebind.test:${String(port)}`, resolveAll: rebinding });
    const response = await transport(`http://rebind.test:${String(port)}/v1/chat/completions`, init());
    expect(response.status).toBe(200);
    expect(lookups).toBe(1);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.headers['host']).toBe(`rebind.test:${String(port)}`); // Host keeps the name; the socket went to 127.0.0.1
  });

  it('classifies EVERY answer: a public or forbidden address anywhere in the answer refuses the call before any connection', async () => {
    seen.length = 0;
    for (const addresses of [['127.0.0.1', '8.8.8.8'], ['8.8.8.8'], ['127.0.0.1', '169.254.169.254'], ['10.0.0.1', '0.0.0.0']]) {
      const transport = createPinnedFetch({ baseUrl: `http://mix.test:${String(port)}`, resolveAll: answers(...addresses) });
      const error = await failure(transport(`http://mix.test:${String(port)}/v1/chat/completions`, init()));
      expect(error.reason, addresses.join()).toBe('address');
      expect(error.message).toBe('That address is not allowed.'); // neutral: no address, no host
    }
    expect(seen).toHaveLength(0);
  });

  it('allows a non-LAN address only for the confirmed host, and never a forbidden one', async () => {
    seen.length = 0;
    const base = `http://confirmed.test:${String(port)}`;
    const mixed = answers('127.0.0.1', '8.8.8.8'); // LAN first: the pin connects to it
    const okTransport = createPinnedFetch({ baseUrl: base, confirmedHost: () => 'confirmed.test', resolveAll: mixed });
    expect((await okTransport(`${base}/v1/chat/completions`, init())).status).toBe(200);
    const wrongHost = createPinnedFetch({ baseUrl: base, confirmedHost: () => 'other.test', resolveAll: mixed }); // the owner confirmed a different host
    expect((await failure(wrongHost(`${base}/v1/chat/completions`, init()))).reason).toBe('address');
    const forbidden = createPinnedFetch({ baseUrl: base, confirmedHost: () => 'confirmed.test', resolveAll: answers('127.0.0.1', '169.254.169.254') });
    expect((await failure(forbidden(`${base}/v1/chat/completions`, init()))).reason).toBe('address');
    expect(seen).toHaveLength(1);
  });

  it('only reaches the provider\'s own origin (scheme, host and port)', async () => {
    const transport = createPinnedFetch({ baseUrl: `http://localhost:${String(port)}`, resolveAll: answers('127.0.0.1') });
    for (const url of [`http://localhost:${String(port + 1)}/v1/x`, `https://localhost:${String(port)}/v1/x`, `http://other.test:${String(port)}/v1/x`, 'http://169.254.169.254/latest', 'not a url']) {
      expect((await failure(transport(url, init()))).reason, url).toBe('bad-url');
    }
  });

  it('refuses a redirect, whatever it points at, and returns an error status with no body', async () => {
    seen.length = 0;
    const transport = createPinnedFetch({ baseUrl: `http://localhost:${String(port)}`, resolveAll: answers('127.0.0.1') });
    expect((await failure(transport(`http://localhost:${String(port)}/redirect`, init()))).reason).toBe('bad-redirect');
    expect(seen.map((s) => s.url)).toEqual(['/redirect']); // never followed
    const missing = await transport(`http://localhost:${String(port)}/missing`, init());
    expect([missing.status, await missing.text()]).toEqual([404, '']);
  });

  it('caps the response size, ends at the timeout and at the caller abort, with the names the adapter maps', async () => {
    const base = `http://localhost:${String(port)}`;
    expect((await failure(createPinnedFetch({ baseUrl: base, resolveAll: answers('127.0.0.1'), maxBytes: 1024 })(`${base}/big`, init()))).reason).toBe('too-large');
    const slow = await failure(createPinnedFetch({ baseUrl: base, resolveAll: answers('127.0.0.1'), timeoutMs: 300 })(`${base}/slow`, init()));
    expect(slow.name).toBe('TimeoutError');
    const controller = new AbortController();
    const pending = failure(createPinnedFetch({ baseUrl: base, resolveAll: answers('127.0.0.1') })(`${base}/slow`, init('{}', controller.signal)));
    setTimeout(() => controller.abort(), 100);
    expect((await pending).name).toBe('AbortError');
    const already = new AbortController();
    already.abort();
    expect((await failure(createPinnedFetch({ baseUrl: base, resolveAll: answers('127.0.0.1') })(`${base}/v1/chat/completions`, init('{}', already.signal)))).name).toBe('AbortError');
  });

  it('works end to end under the local adapter, and an unreachable port is a closed provider error', async () => {
    const base = `http://localhost:${String(port)}`;
    const provider = createLocalOpenAiProvider({ id: 'ollama', baseUrl: base, models: ['llama3.2'], transport: createPinnedFetch({ baseUrl: base, resolveAll: answers('127.0.0.1') }) });
    expect(await provider.chat!({ model: 'llama3.2', messages: [{ role: 'user', content: 'hi' }] }, new AbortController().signal)).toMatchObject({ text: 'pinned ok', usage: { inputTokens: 3, outputTokens: 2 } });
    const dead = `http://localhost:${String(port + 7)}`;
    const down = createLocalOpenAiProvider({ id: 'ollama', baseUrl: dead, models: ['llama3.2'], transport: createPinnedFetch({ baseUrl: dead, resolveAll: answers('127.0.0.1') }) });
    await expect(down.chat!({ model: 'llama3.2', messages: [{ role: 'user', content: 'hi' }] }, new AbortController().signal)).rejects.toMatchObject({ code: 'provider-error', message: 'The provider failed.' });
  });
});
