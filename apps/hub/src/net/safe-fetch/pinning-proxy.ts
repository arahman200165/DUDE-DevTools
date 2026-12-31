import http from 'node:http';
import net from 'node:net';
import type { LookupAddress } from 'node:dns';
import type { Duplex } from 'node:stream';
import { isLocalHostName, isPublicAddress } from './address.js';
import { DEFAULT_PORTS, systemResolveAll } from './fetcher-core.js';
import type { ResolveAll } from './fetcher-core.js';

/**
 * A loopback forward proxy that holds a child process (`yt-dlp`, its `ffmpeg`) to the fetcher's rules (32-SS6, Milestone 1094, PD-291). A process that resolves names itself can be
 * DNS-rebound after any check made before it started, so it is given this proxy instead: for EVERY connection (redirects and media CDNs included) the name is resolved here once, EVERY
 * answer must be public, and the socket goes to a checked address. Only ports 80 and 443; local names and non-public literals are refused with 403.
 * `CONNECT` tunnels carry TLS end to end (the client still verifies the certificate against the name); plain `http://` requests are forwarded.
 */
export interface PinningProxyOptions {
  /** Replaces the system resolver (specs). */
  resolveAll?: ResolveAll;
  /** Specs only: after the checks passed on `checked`, connect here instead. */
  connectOverride?: (checked: string, port: number) => { address: string; port: number };
}

export interface PinningProxy {
  /** `http://127.0.0.1:<port>`. */
  url: string;
  close(): Promise<void>;
}

const RESOLVE_TIMEOUT_MS = 10_000;
const CONNECT_TIMEOUT_MS = 20_000;

export async function startPinningProxy(options: PinningProxyOptions = {}): Promise<PinningProxy> {
  const resolveAll = options.resolveAll ?? systemResolveAll;
  const sockets = new Set<Duplex>();
  const track = (socket: Duplex): void => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
  };

  /** Every checked address of `host`, or null when the destination is refused. */
  async function checked(host: string, port: number): Promise<string[] | null> {
    if (host === '' || !DEFAULT_PORTS.includes(port)) return null;
    if (net.isIP(host) !== 0) return isPublicAddress(host) ? [host] : null;
    if (isLocalHostName(host)) return null;
    let timer: NodeJS.Timeout | undefined;
    let answers: LookupAddress[];
    try {
      answers = await Promise.race([
        resolveAll(host),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('dns-timeout')), RESOLVE_TIMEOUT_MS); }),
      ]);
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
    return answers.length > 0 && answers.every((entry) => isPublicAddress(entry.address)) ? answers.map((entry) => entry.address) : null;
  }

  /** A connected socket to the first checked address that answers. */
  async function connect(addresses: string[], port: number): Promise<net.Socket | null> {
    for (const address of addresses) {
      const to = options.connectOverride?.(address, port) ?? { address, port };
      const socket = net.connect({ host: to.address, port: to.port });
      track(socket);
      const ok = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => socket.destroy(), CONNECT_TIMEOUT_MS);
        const done = (value: boolean): void => { clearTimeout(timer); resolve(value); };
        socket.once('connect', () => done(true));
        socket.once('close', () => done(false));
      });
      if (ok) return socket;
    }
    return null;
  }

  const hostOf = (url: URL): string => url.hostname.replace(/^\[|\]$/g, '');

  const server = http.createServer((request, response) => {
    const deny = (status: 403 | 502): void => { response.writeHead(status, { Connection: 'close' }).end(); };
    void (async () => {
      let url: URL;
      try { url = new URL(request.url ?? ''); } catch { return deny(403); }
      if (url.protocol !== 'http:' || url.username !== '' || url.password !== '') return deny(403);
      const port = url.port === '' ? 80 : Number(url.port);
      const addresses = await checked(hostOf(url), port);
      if (addresses === null) return deny(403);
      const socket = await connect(addresses, port);
      if (socket === null) return deny(502);
      const headers: http.OutgoingHttpHeaders = { ...request.headers, host: url.host, connection: 'close' };
      delete headers['proxy-authorization'];
      delete headers['proxy-connection'];
      const upstream = http.request({ createConnection: () => socket, method: request.method ?? 'GET', path: `${url.pathname}${url.search}`, headers }, (reply) => {
        response.writeHead(reply.statusCode ?? 502, { ...reply.headers, connection: 'close' });
        reply.pipe(response);
      });
      upstream.on('error', () => response.destroy());
      request.pipe(upstream);
    })();
  });
  server.on('connection', track);
  server.on('connect', (request: http.IncomingMessage, client: Duplex, head: Buffer) => {
    const deny = (status: '403 Forbidden' | '502 Bad Gateway'): void => { client.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); };
    client.on('error', () => client.destroy());
    void (async () => {
      let url: URL;
      try { url = new URL(`https://${request.url ?? ''}`); } catch { return deny('403 Forbidden'); }
      if (url.username !== '' || url.password !== '' || url.pathname !== '/') return deny('403 Forbidden');
      const port = url.port === '' ? 443 : Number(url.port);
      const addresses = await checked(hostOf(url), port);
      if (addresses === null) return deny('403 Forbidden');
      const upstream = await connect(addresses, port);
      if (upstream === null) return deny('502 Bad Gateway');
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length > 0) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
      upstream.on('close', () => client.destroy());
      client.on('close', () => upstream.destroy());
    })();
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  return {
    url: `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`,
    close: () => new Promise<void>((resolve) => {
      server.close(() => resolve());
      for (const socket of sockets) socket.destroy();
    }),
  };
}
