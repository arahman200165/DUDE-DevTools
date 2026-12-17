import { describe, expect, it } from 'vitest';
import { AiError, createAnthropicProvider } from '@dude-devtools/savesphere-ai';
import { AI_EGRESS_ALLOWLIST, AiEgressError, createAllowlistedFetch } from './egress.js';
import type { BaseFetch } from './egress.js';

/** The Hub's AI egress allowlist (32-SS5, Milestone 1026, PD-253): exactly `api.anthropic.com:443`, enforced on every request of the cloud adapter. */
const KEY = 'sk-ant-SENTINEL-egress-KEY-5a6b7c8d';
const init = (signal: AbortSignal = new AbortController().signal) => ({ method: 'POST' as const, headers: { 'x-api-key': KEY }, body: '{}', signal, redirect: 'manual' as const });
const calls: string[] = [];
const base = (make: () => Response): BaseFetch => (input) => { calls.push(input); return Promise.resolve(make()); };
const refusal = async (promise: Promise<unknown>): Promise<string> => { try { await promise; } catch (e) { return e instanceof AiEgressError ? e.code : `other:${String(e)}`; } return 'allowed'; };

describe('the AI egress allowlist', () => {
  it('is exactly api.anthropic.com:443', () => {
    expect([...AI_EGRESS_ALLOWLIST]).toEqual(['api.anthropic.com:443']);
  });

  it('reaches api.anthropic.com over https and nothing else, and never calls the network for a refused URL', async () => {
    calls.length = 0;
    const fetchLike = createAllowlistedFetch({ fetch: base(() => new Response('{"ok":true}', { status: 200 })) });
    expect(await refusal(fetchLike('https://api.anthropic.com/v1/messages', init()))).toBe('allowed');
    expect(await refusal(fetchLike('https://API.ANTHROPIC.COM:443/v1/messages', init()))).toBe('allowed');
    const refused: Array<[string, string]> = [
      ['https://evil.example/v1/messages', 'host-not-allowed'],
      ['https://api.anthropic.com.evil.example/v1/messages', 'host-not-allowed'],
      ['https://evil.api.anthropic.com/v1/messages', 'host-not-allowed'],
      ['https://anthropic.com/v1/messages', 'host-not-allowed'],
      ['https://api.openai.com/v1/chat/completions', 'host-not-allowed'],
      ['https://api.anthropic.com:8443/v1/messages', 'host-not-allowed'],
      ['https://160.79.104.10/v1/messages', 'host-not-allowed'],
      ['https://127.0.0.1/v1/messages', 'host-not-allowed'],
      ['http://api.anthropic.com/v1/messages', 'not-https'],
      ['https://user:pw@api.anthropic.com/v1/messages', 'not-https'],
      ['ftp://api.anthropic.com/', 'not-https'],
      ['nonsense', 'not-https'],
    ];
    for (const [url, expected] of refused) expect(await refusal(fetchLike(url, init())), url).toBe(expected);
    expect(calls).toEqual(['https://api.anthropic.com/v1/messages', 'https://api.anthropic.com/v1/messages']);
  });

  it('refuses every redirect, so a key can never follow a redirect to another host', async () => {
    const redirecting = createAllowlistedFetch({ fetch: base(() => new Response(null, { status: 302, headers: { location: 'https://evil.example/' } })) });
    expect(await refusal(redirecting('https://api.anthropic.com/v1/messages', init()))).toBe('redirect-refused');
  });

  it('bounds the body it reads, and passes an abort or timeout through while turning any other failure into a closed code', async () => {
    const big = createAllowlistedFetch({ maxBytes: 100, fetch: base(() => new Response('x'.repeat(500), { status: 200 })) });
    const response = await big('https://api.anthropic.com/v1/messages', init());
    await expect(response.text()).rejects.toMatchObject({ code: 'too-large' });
    const declared = createAllowlistedFetch({ maxBytes: 100, fetch: base(() => new Response('x', { status: 200, headers: { 'content-length': '5000' } })) });
    await expect((await declared('https://api.anthropic.com/v1/messages', init())).text()).rejects.toMatchObject({ code: 'too-large' });
    const aborting = createAllowlistedFetch({ fetch: () => Promise.reject(Object.assign(new Error('x'), { name: 'AbortError' })) });
    await expect(aborting('https://api.anthropic.com/v1/messages', init())).rejects.toMatchObject({ name: 'AbortError' });
    const failing = createAllowlistedFetch({ fetch: () => Promise.reject(new Error(`connect ECONNREFUSED with ${KEY}`)) });
    const e = await failing('https://api.anthropic.com/v1/messages', init()).catch((x: unknown) => x as AiEgressError);
    expect(e).toMatchObject({ code: 'network', message: 'AI provider request refused or failed (network).' });
    expect(`${(e as Error).message}${JSON.stringify(e)}`).not.toContain(KEY);
  });

  it('sends the request with no cookies, no cache and a manual redirect policy', async () => {
    let seen: RequestInit | undefined;
    const fetchLike = createAllowlistedFetch({ fetch: (_url, requestInit) => { seen = requestInit; return Promise.resolve(new Response('{}')); } });
    await fetchLike('https://api.anthropic.com/v1/messages', init());
    expect(seen).toMatchObject({ method: 'POST', redirect: 'manual', credentials: 'omit', cache: 'no-store' });
  });

  it('is what makes the cloud adapter unable to reach any other host, whatever it is asked', async () => {
    calls.length = 0;
    const adapter = createAnthropicProvider({ id: 'a', keyReader: () => Promise.resolve(KEY), fetch: createAllowlistedFetch({ fetch: base(() => new Response('{}')) }) });
    // The adapter cannot be pointed elsewhere (no base URL option); a transport asked for another host still refuses it.
    const direct = createAllowlistedFetch({ fetch: base(() => new Response('{}')) });
    expect(await refusal(direct('https://attacker.example/v1/messages', init()))).toBe('host-not-allowed');
    await expect(adapter.chat!({ model: 'claude-sonnet-5-5', messages: [{ role: 'user', content: 'x' }] }, new AbortController().signal)).rejects.toBeInstanceOf(AiError);
    expect(calls).toEqual(['https://api.anthropic.com/v1/messages']);
  });
});
