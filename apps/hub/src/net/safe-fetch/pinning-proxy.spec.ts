import http from 'node:http';
import net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { startPinningProxy } from './pinning-proxy.js';
import type { PinningProxy, PinningProxyOptions } from './pinning-proxy.js';

/** The child-process proxy against hostile destinations and a rebinding resolver, over real loopback sockets ("public" addresses are redirected to a local origin). */
const cleanups: Array<() => unknown> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

const PUBLIC = '93.184.216.34';

async function origin(): Promise<number> {
  const server = http.createServer((request, response) => response.end(`origin ${request.headers.host} ${request.url}`));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  cleanups.push(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
  return (server.address() as net.AddressInfo).port;
}

async function proxy(options: PinningProxyOptions): Promise<PinningProxy> {
  const started = await startPinningProxy(options);
  cleanups.push(() => started.close());
  return started;
}

/** Sends raw bytes to the proxy and returns everything answered until the socket closes. */
function talk(at: PinningProxy, text: string): Promise<string> {
  const { port } = new URL(at.url);
  return new Promise((resolve, reject) => {
    let out = '';
    const socket = net.connect(Number(port), '127.0.0.1', () => socket.write(text));
    socket.on('data', (chunk) => { out += chunk.toString('utf8'); });
    socket.on('close', () => resolve(out));
    socket.on('error', reject);
  });
}

const tunnel = (authority: string): string => `CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\nGET /inside HTTP/1.1\r\nHost: media.example\r\nConnection: close\r\n\r\n`;
const plain = (url: string): string => `GET ${url} HTTP/1.1\r\nHost: ignored\r\nConnection: close\r\n\r\n`;

describe('the pinning proxy', () => {
  it('connects to the address that was checked, resolving once, and refuses the name once it rebinds', async () => {
    const port = await origin();
    const connected: string[] = [];
    let lookups = 0;
    const at = await proxy({
      resolveAll: async () => [{ address: (lookups += 1) === 1 ? PUBLIC : '127.0.0.1', family: 4 }],
      connectOverride: (checked) => { connected.push(checked); return { address: '127.0.0.1', port }; },
    });
    const first = await talk(at, tunnel('media.example:443'));
    expect(first).toContain('200 Connection Established');
    expect(first).toContain('origin media.example /inside');
    expect([lookups, connected]).toEqual([1, [PUBLIC]]);
    const second = await talk(at, tunnel('media.example:443'));
    expect(second).toContain('403 Forbidden');
    expect(connected).toEqual([PUBLIC]);
  });

  it('forwards a plain http request to the checked address under the original name', async () => {
    const port = await origin();
    const at = await proxy({ resolveAll: async () => [{ address: PUBLIC, family: 4 }], connectOverride: () => ({ address: '127.0.0.1', port }) });
    expect(await talk(at, plain('http://media.example/a?b=1'))).toContain('origin media.example /a?b=1');
  });

  it('refuses private, local, mixed, non-web-port and unresolvable destinations without opening a connection', async () => {
    let connections = 0;
    const at = await proxy({
      resolveAll: async (host) => {
        if (host === 'missing.example') throw new Error('ENOTFOUND');
        if (host === 'mixed.example') return [{ address: PUBLIC, family: 4 }, { address: '10.0.0.5', family: 4 }];
        return [{ address: host === 'public.example' ? PUBLIC : '169.254.169.254', family: 4 }];
      },
      connectOverride: () => { connections += 1; return { address: '127.0.0.1', port: 9 }; },
    });
    const tunnels = ['127.0.0.1:443', '[::1]:443', '169.254.169.254:80', '2130706433:443', 'localhost:443', 'hub.local:443', 'metadata.example:443', 'mixed.example:443', 'missing.example:443', 'public.example:22', 'public.example:8443', 'user@public.example:443'];
    for (const authority of tunnels) expect(await talk(at, tunnel(authority)), authority).toContain('403 Forbidden');
    for (const url of ['http://127.0.0.1/', 'http://metadata.example/latest', 'http://public.example:8080/', 'ftp://public.example/', '/relative']) expect(await talk(at, plain(url)), url).toContain('403');
    expect(connections).toBe(0);
  });
});
