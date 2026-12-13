import { mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HubRequest, HubResponse, HubTransport } from '@dude-devtools/api-client';
import { formatOwnerMarker, openOwner, parseOwnerMarker, parseSampleHubListening, removeOwnedDirectory, sweepStaleSampleDirectories } from './sample-hub';

vi.mock('electron', () => ({ app: {}, ipcMain: {}, safeStorage: {} }));

describe('installed sample Hub listener', () => {
  const pin = 'a'.repeat(43);
  const line = (url: string, spkiSha256 = pin): string => JSON.stringify({ event: 'listening', url, spkiSha256 });

  it('accepts a single HTTPS loopback endpoint and its SPKI pin', () => {
    expect(parseSampleHubListening(line('https://127.0.0.1:39126'))).toEqual({
      origin: 'https://127.0.0.1:39126', port: 39126, pin,
    });
  });

  it.each([
    'http://127.0.0.1:39126', 'https://localhost:39126', 'https://192.168.1.1:39126',
    'https://127.0.0.1:0', 'https://127.0.0.1:65536', 'https://127.0.0.1:39126/',
    'https://127.0.0.1:39126?next=external', 'https://127.0.0.1:39126#other',
    'https://127.0.0.1:39126@external.example',
  ])('ignores invalid listener %s', (url) => {
    expect(parseSampleHubListening(line(url))).toBeNull();
  });

  it('ignores routine logs and incomplete or malformed pins', () => {
    expect(parseSampleHubListening('{"level":30}')).toBeNull();
    expect(parseSampleHubListening('Listening on localhost')).toBeNull();
    expect(parseSampleHubListening(line('https://127.0.0.1:39126', 'pin'))).toBeNull();
  });
});

const TOKEN = 'T'.repeat(43);
const exists = (path: string): Promise<boolean> => stat(path).then(() => true, () => false);

describe('sample ownership marker', () => {
  it('records the owner process and still reads the token-only marker of earlier builds', () => {
    expect(formatOwnerMarker(TOKEN, 4321)).toBe(`${TOKEN}\npid=4321\n`);
    expect(parseOwnerMarker(formatOwnerMarker(TOKEN, 4321))).toEqual({ token: TOKEN, pid: 4321 });
    expect(parseOwnerMarker(TOKEN)).toEqual({ token: TOKEN, pid: null });
  });

  it.each(['', 'short', `${TOKEN}\npid=abc`, `${TOKEN}\npid=0`, `${TOKEN}\nextra`, `${TOKEN}\npid=1\nmore`, `${TOKEN}x`])('rejects %j', (content) => {
    expect(parseOwnerMarker(content)).toBeNull();
  });
});

describe('sample directory ownership and stale sweep', () => {
  let temp: string;
  beforeEach(async () => { temp = await mkdtemp(join(tmpdir(), 'dude-sample-hub-spec-')); });
  afterEach(async () => { await rm(temp, { recursive: true, force: true }); });

  async function sampleDir(suffix: string, marker: string | null, ageMs = 0): Promise<string> {
    const root = join(temp, `dude-devtools-sample-${suffix}`);
    await mkdir(join(root, 'hub'), { recursive: true });
    await writeFile(join(root, 'hub', 'data.db'), 'x');
    if (marker !== null) {
      const file = join(root, '.sample-owner');
      await writeFile(file, marker);
      const at = new Date(Date.now() - ageMs);
      await utimes(file, at, at);
    }
    return root;
  }
  const HOUR = 3_600_000;

  it('cleanup refuses a directory whose marker does not match and keeps its content', async () => {
    const root = await sampleDir('abc123', formatOwnerMarker(TOKEN, 1));
    const real = await realpath(root);
    await expect(removeOwnedDirectory(real, (content) => content === 'another token')).rejects.toMatchObject({ code: 'cleanup-failed' });
    expect(await exists(join(root, 'hub', 'data.db'))).toBe(true);
  });

  it('cleanup refuses a directory without a marker', async () => {
    const root = await sampleDir('abc124', null);
    await expect(removeOwnedDirectory(await realpath(root), () => true)).rejects.toMatchObject({ code: 'cleanup-failed' });
    expect(await exists(root)).toBe(true);
  });

  it('cleanup refuses a path that is not its own real path', async () => {
    const root = await sampleDir('abc125', formatOwnerMarker(TOKEN, 1));
    const link = join(temp, 'link-to-sample');
    try { await symlink(root, link, 'junction'); } catch { return; }
    await expect(removeOwnedDirectory(link, () => true)).rejects.toMatchObject({ code: 'cleanup-failed' });
    expect(await exists(root)).toBe(true);
  });

  it('cleanup removes a verified directory', async () => {
    const root = await sampleDir('abc126', formatOwnerMarker(TOKEN, 1));
    const marker = formatOwnerMarker(TOKEN, 1);
    await removeOwnedDirectory(await realpath(root), (content) => content === marker);
    expect(await exists(root)).toBe(false);
  });

  it('sweeps only marked, old directories whose owner process is gone', async () => {
    const dead = await sampleDir('dead01', formatOwnerMarker(TOKEN, 999_001), 2 * HOUR);
    const live = await sampleDir('live01', formatOwnerMarker(TOKEN, 999_002), 2 * HOUR);
    const fresh = await sampleDir('fresh1', formatOwnerMarker(TOKEN, 999_001), 1000);
    const unmarked = await sampleDir('nomark', null, 2 * HOUR);
    const invalid = await sampleDir('badmrk', 'not a marker', 2 * HOUR);
    const legacyFresh = await sampleDir('legcy1', TOKEN, 2 * HOUR);
    const legacyOld = await sampleDir('legcy2', TOKEN, 48 * HOUR);
    const otherName = join(temp, 'dude-devtools-sample-extra-long-name');
    await mkdir(otherName);
    await writeFile(join(otherName, '.sample-owner'), formatOwnerMarker(TOKEN, 999_001));
    const stranger = join(temp, 'other-directory');
    await mkdir(stranger);
    await writeFile(join(stranger, '.sample-owner'), formatOwnerMarker(TOKEN, 999_001));

    const isAlive = vi.fn((pid: number) => pid === 999_002);
    const result = await sweepStaleSampleDirectories({ tempDir: temp, isAlive });

    expect(result.removed).toBe(2);
    expect(await exists(dead)).toBe(false);
    expect(await exists(legacyOld)).toBe(false);
    for (const kept of [live, fresh, unmarked, invalid, legacyFresh, otherName, stranger]) expect(await exists(kept), kept).toBe(true);
    expect(await readFile(join(live, '.sample-owner'), 'utf8')).toBe(formatOwnerMarker(TOKEN, 999_002));
    expect(isAlive).toHaveBeenCalledWith(999_001);
  });

  it('never treats the current process as stale and tolerates a missing temp directory', async () => {
    const mine = await sampleDir('mine01', formatOwnerMarker(TOKEN, process.pid), 2 * HOUR);
    expect((await sweepStaleSampleDirectories({ tempDir: temp })).removed).toBe(0);
    expect(await exists(mine)).toBe(true);
    await expect(sweepStaleSampleDirectories({ tempDir: join(temp, 'missing') })).resolves.toEqual({ removed: 0, skipped: 0 });
  });
});

describe('sample owner client rate-limit retries', () => {
  const session = { sessionId: 'a', kind: 'cookie', createdAt: 't', lastActiveAt: 't', idleExpiresAt: 't', absoluteExpiresAt: 't', current: true, userAgent: null, ip: null, deviceId: null };
  const signedIn: HubResponse = {
    status: 200, headers: { 'set-cookie': '__Host-dude_session=abc123; Path=/; Secure' },
    body: { csrfToken: 'csrf', session, owner: { ownerId: 'o', displayName: 'Sample Owner', remainingRecoveryCodes: 0 } },
  };
  const limited: HubResponse = { status: 429, headers: { 'retry-after': '0.001' }, body: { error: { code: 'rate-limited', message: 'slow down' } } };
  const address = { origin: 'https://127.0.0.1:39126', port: 39126, pin: 'a'.repeat(43) };
  const transportOf = (...responses: HubResponse[]): { transport: HubTransport; requests: HubRequest[] } => {
    const requests: HubRequest[] = [];
    return { requests, transport: { request: async (request) => { requests.push(request); return responses[Math.min(requests.length - 1, responses.length - 1)]!; } } };
  };

  it('repeats a refused (429) request when a seeding signal is present, then keeps the session cookie', async () => {
    const { transport, requests } = transportOf(limited, limited, signedIn);
    const { cookieValue } = await openOwner(transport, address, 'password', new AbortController().signal);
    expect(requests).toHaveLength(3);
    expect(cookieValue).toBe('abc123');
    expect(requests[0]!.headers).toMatchObject({ origin: address.origin });
  });

  it('does not retry without a seeding signal', async () => {
    const { transport, requests } = transportOf(limited, signedIn);
    await expect(openOwner(transport, address, 'password')).rejects.toMatchObject({ status: 429 });
    expect(requests).toHaveLength(1);
  });

  it('stops retrying when the seeding signal aborts', async () => {
    const requests: HubRequest[] = [];
    const controller = new AbortController();
    const slow: HubResponse = { ...limited, headers: { 'retry-after': '5' } };
    const pending = openOwner({ request: async (request) => { requests.push(request); queueMicrotask(() => controller.abort(new Error('cancelled'))); return slow; } }, address, 'password', controller.signal);
    await expect(pending).rejects.toThrow();
    expect(requests).toHaveLength(1);
  });
});
