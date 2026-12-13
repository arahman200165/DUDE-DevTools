import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, rmdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { app, type Session } from 'electron';
import { createHubClient, type HubClient, type HubTransport } from '@dude-devtools/api-client';
import { HUB_MIN_CLIENT_PROTOCOL, HUB_PROTOCOL_VERSION, parsePairingString } from '@dude-devtools/contracts/hub';
import { createPinnedTransport, spkiSha256Of } from '../device-agent/src/hub/pinned-transport';
import { currentAppInfo, deviceCapabilities, deviceStoreDir, READY_TIMEOUT_MS, SHUTDOWN_EXIT_CAP_MS, startDeviceAgent, type DeviceStoreHost } from './device-store/agent-host';
import { createPipeTransport, resolveAgentLaunch } from './device-store/agent-transport';
import { defaultDeps, findHubInstall, HUB_EXE } from './device-store/local-hub';
import { configureSampleWorkbenchHub, isSampleWorkbenchCategory } from './sample-workbench-bridge';

const LOOPBACK = '127.0.0.1';
const START_TIMEOUT_MS = 45_000;
const PREFIX = 'dude-devtools-sample-';
const OWNERSHIP_FILE = '.sample-owner';
/** `mkdtemp` appends exactly six alphanumeric characters. Anything else with the prefix is not ours. */
const SAMPLE_DIRECTORY = /^dude-devtools-sample-[A-Za-z0-9]{6}$/;
const OWNER_TOKEN = /^[A-Za-z0-9_-]{43}$/;
/** A marker younger than this is never swept, even when its owner process is gone. */
const STALE_MIN_AGE_MS = 10 * 60_000;
/** An older marker without a recorded owner process has no liveness signal, so it needs a much longer age. */
const STALE_LEGACY_MIN_AGE_MS = 24 * 60 * 60_000;
const SESSION_COOKIE = '__Host-dude_session';
const PROTOCOL = { clientProtocol: HUB_PROTOCOL_VERSION, minHubProtocol: HUB_MIN_CLIENT_PROTOCOL };

export class SampleHubError extends Error {
  constructor(readonly code: 'unsupported-platform' | 'not-installed' | 'incompatible' | 'start-failed' | 'cleanup-failed', message: string) {
    super(message);
    this.name = 'SampleHubError';
  }
}

/**
 * The ownership marker is the random token, optionally followed by `pid=<owner process id>` on a second line.
 * The token-only form written by earlier builds stays valid. Anything else is not a marker.
 */
export function formatOwnerMarker(token: string, pid: number): string {
  return `${token}\npid=${pid}\n`;
}

export function parseOwnerMarker(content: string): { token: string; pid: number | null } | null {
  const [token, second, ...rest] = content.split('\n');
  if (!token || !OWNER_TOKEN.test(token)) return null;
  if (second === undefined || (second === '' && rest.length === 0)) return { token, pid: null };
  const match = /^pid=([1-9]\d{0,9})$/.exec(second);
  if (!match || rest.length > 1 || (rest.length === 1 && rest[0] !== '')) return null;
  return { token, pid: Number(match[1]) };
}

/**
 * The one removal path for a temporary sample directory (session cleanup and the stale sweep): the path must already be
 * its own real path, be a real directory (not a link) holding a regular marker file whose content `accept` approves.
 * Nothing without a valid marker is ever removed.
 */
export async function removeOwnedDirectory(root: string, accept: (markerContent: string) => boolean): Promise<void> {
  const marker = join(root, OWNERSHIP_FILE);
  const verified = await (async () => await realpath(root) === root && (await lstat(root)).isDirectory() && (await lstat(marker)).isFile() && accept(await readFile(marker, 'utf8')))()
    .catch(() => false);
  if (!verified) throw new SampleHubError('cleanup-failed', 'The temporary directory could not be verified for cleanup.');
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

function processAlive(pid: number): boolean {
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists but belongs to someone else.
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

export interface SampleSweepOptions {
  readonly tempDir?: string;
  readonly now?: number;
  readonly minAgeMs?: number;
  readonly legacyMinAgeMs?: number;
  readonly isAlive?: (pid: number) => boolean;
}

/** Removes sample directories left behind by a crashed session: marked, older than the threshold and with an owner process that is gone. Best effort. */
export async function sweepStaleSampleDirectories(options: SampleSweepOptions = {}): Promise<{ removed: number; skipped: number }> {
  const result = { removed: 0, skipped: 0 };
  const now = options.now ?? Date.now();
  const isAlive = options.isAlive ?? processAlive;
  let tempRoot: string;
  let names: string[];
  try {
    tempRoot = await realpath(options.tempDir ?? app.getPath('temp'));
    names = (await readdir(tempRoot, { withFileTypes: true })).filter((entry) => entry.isDirectory() && SAMPLE_DIRECTORY.test(entry.name)).map((entry) => entry.name);
  } catch { return result; }
  for (const name of names) {
    const root = join(tempRoot, name);
    try {
      const marker = join(root, OWNERSHIP_FILE);
      const [info, content] = await Promise.all([lstat(marker), readFile(marker, 'utf8')]);
      const owner = info.isFile() ? parseOwnerMarker(content) : null;
      const age = now - info.mtimeMs;
      const stale = owner !== null && (owner.pid === null ? age >= (options.legacyMinAgeMs ?? STALE_LEGACY_MIN_AGE_MS)
        : age >= (options.minAgeMs ?? STALE_MIN_AGE_MS) && !isAlive(owner.pid));
      if (!stale) { result.skipped++; continue; }
      await removeOwnedDirectory(root, (current) => current === content);
      result.removed++;
    } catch { result.skipped++; }
  }
  return result;
}

/** Main-process only. The pinned owner client keeps its credentials in a private transport. */
export interface SampleHubSession {
  readonly origin: string;
  readonly certificate: string;
  readonly profileDir: string;
  readonly owner: HubClient;
  readonly agent: DeviceStoreHost;
  authenticateBrowser(partition: Pick<Session, 'cookies' | 'isPersistent'>): Promise<void>;
  dispose(): Promise<void>;
}

interface Listening { origin: string; port: number; pin: string }

export function parseSampleHubListening(line: string): Listening | null {
  try {
    const { event, url, spkiSha256 } = JSON.parse(line) as Record<string, unknown>;
    if (event !== 'listening' || typeof url !== 'string' || typeof spkiSha256 !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(spkiSha256)) return null;
    const match = /^https:\/\/127\.0\.0\.1:([1-9]\d{0,4})$/.exec(url);
    const port = Number(match?.[1]);
    if (!match || port > 65_535) return null;
    return { origin: url, port, pin: spkiSha256 };
  } catch { return null; }
}

function waitForListening(child: ChildProcess, signal?: AbortSignal): Promise<Listening> {
  const lines = createInterface({ input: child.stdout! });
  return new Promise((resolve, reject) => {
    const finish = (listening: Listening | null): void => {
      clearTimeout(timer);
      lines.close();
      child.off('close', onClose);
      signal?.removeEventListener('abort', onClose);
      if (listening) resolve(listening);
      else reject(new SampleHubError('start-failed', 'The temporary Hub did not open a loopback listener.'));
    };
    const onClose = (): void => finish(null);
    const timer = setTimeout(onClose, START_TIMEOUT_MS);
    child.once('close', onClose);
    signal?.addEventListener('abort', onClose, { once: true });
    lines.on('line', (line) => {
      const address = parseSampleHubListening(line);
      if (address) finish(address);
    });
    if (signal?.aborted) onClose();
  });
}

function running(child: ChildProcess): boolean {
  return child.pid !== undefined && child.exitCode === null && child.signalCode === null;
}

async function stopChild(child: ChildProcess): Promise<void> {
  if (!running(child)) return;
  await new Promise<void>((resolve, reject) => {
    const onExit = (): void => { clearTimeout(timer); clearTimeout(forceStop); resolve(); };
    // Give the inherited-pipe shutdown a chance to checkpoint first. Windows kill is immediate.
    const forceStop = setTimeout(() => { if (running(child)) child.kill(); }, 4_500);
    const timer = setTimeout(() => {
      child.off('exit', onExit);
      reject(new SampleHubError('cleanup-failed', 'A temporary process did not exit. Its data directory was retained.'));
    }, 5_000);
    child.once('exit', onExit);
    child.stdin?.end();
  });
}

function runtimeEnv(temp: string): NodeJS.ProcessEnv {
  // Native helpers need these Windows variables. Allowlisting also excludes cloud credentials,
  // DUDE overrides, proxies, NODE_OPTIONS and Electron mode switches from the temporary runtime.
  const allowed = /^(SystemRoot|SystemDrive|WINDIR|ProgramFiles(?:\(x86\))?|ProgramW6432|ComSpec|OS|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS)$/i;
  const windows = process.env.SystemRoot ?? 'C:\\Windows';
  return { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => allowed.test(key))), PATH: join(windows, 'System32'), TEMP: temp, TMP: temp };
}

export async function openOwner(transport: HubTransport, address: Listening, password: string, seedSignal?: AbortSignal): Promise<{ owner: HubClient; cookieValue: string }> {
  let cookie: string | undefined;
  let csrf: string | undefined;
  const owner = createHubClient({
    async request(request) {
      const authenticated = { ...request, headers: {
        ...request.headers, origin: address.origin, ...(cookie ? { cookie: `${SESSION_COOKIE}=${cookie}` } : {}), ...(csrf ? { 'x-dude-csrf': csrf } : {}),
      } };
      seedSignal?.throwIfAborted();
      let response = await transport.request(authenticated);
      // The ordinary Hub rate limits also apply to an isolated owner. A 429 is
      // an explicit refusal before the route executes, so repeating it is safe.
      // Transport errors and other responses retain the client's usual behavior.
      for (let retry = 0; seedSignal && response.status === 429 && retry < 12; retry++) {
        const seconds = Number(response.headers['retry-after']);
        const wait = Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, 10_000) : 1000;
        await delay(wait + retry * 25, undefined, { signal: seedSignal });
        response = await transport.request(authenticated);
      }
      const session = /(?:^|,\s*)__Host-dude_session=([A-Za-z0-9_-]+)/.exec(response.headers['set-cookie'] ?? '');
      if (session) cookie = session[1];
      return response;
    },
  }, PROTOCOL);
  csrf = (await owner.signIn(password)).csrfToken;
  if (!cookie) throw new SampleHubError('start-failed', 'The temporary Hub did not create an owner session.');
  return { owner, cookieValue: cookie };
}

async function discoverSampleHub(): Promise<{ executable: string; webRoot: string }> {
  if (process.platform !== 'win32') throw new SampleHubError('unsupported-platform', 'An installed temporary Hub is available on Windows.');
  const discovery = defaultDeps();
  const installDir = await findHubInstall(discovery);
  if (!installDir) throw new SampleHubError('not-installed', 'The Windows Hub installation was not found.');

  const executable = join(installDir, HUB_EXE);
  const webRoot = join(installDir, 'service', 'web');
  const entry = await readFile(join(webRoot, 'index.html'), 'utf8').catch(() => '');
  if (!/name="dude-sample-data"\s+content="1"/.test(entry)) {
    throw new SampleHubError('incompatible', 'The installed Hub does not include Sample Data web support.');
  }
  return { executable, webRoot };
}

export async function sampleHubAvailability(): Promise<{ available: boolean; reason?: string }> {
  try {
    await discoverSampleHub();
    return { available: true };
  } catch (error) {
    return { available: false, reason: error instanceof SampleHubError ? error.message : 'The installed Hub could not be checked.' };
  }
}

export async function startSampleHub(signal?: AbortSignal): Promise<SampleHubSession> {
  signal?.throwIfAborted();
  const { executable, webRoot } = await discoverSampleHub();
  const discovery = defaultDeps();
  const tempRoot = await realpath(app.getPath('temp'));
  const root = await mkdtemp(join(tempRoot, PREFIX));
  const ownership = formatOwnerMarker(randomBytes(32).toString('base64url'), process.pid);
  const marker = join(root, OWNERSHIP_FILE);
  const children = new Set<ChildProcess>();
  const profileDir = join(root, 'profile');
  const hubDir = join(root, 'hub');
  const temp = join(root, 'tmp');
  const env = runtimeEnv(temp);
  let agent: DeviceStoreHost | undefined;
  let disposing: Promise<void> | undefined;
  let disposed = false;

  function track(child: ChildProcess): ChildProcess {
    children.add(child);
    child.on('error', () => { /* readiness/exit paths return fixed errors */ });
    child.stdin?.on('error', () => { /* the child may have already closed its lifetime pipe */ });
    child.once('close', () => children.delete(child));
    return child;
  }
  const killOnExit = (): void => { for (const child of children) if (running(child)) child.kill(); };

  async function cleanup(): Promise<void> {
    await agent?.shutdown().catch(() => undefined);
    const results = await Promise.allSettled([...children].map(stopChild));
    if (results.some((result) => result.status === 'rejected')) throw new SampleHubError('cleanup-failed', 'A temporary process did not exit. Its data directory was retained.');
    process.off('exit', killOnExit);
    await removeOwnedDirectory(root, (content) => content === ownership);
    disposed = true;
  }
  function dispose(): Promise<void> {
    if (disposed) return Promise.resolve();
    disposing ??= cleanup().catch(() => { throw new SampleHubError('cleanup-failed', 'The temporary session could not be fully removed.'); })
      .finally(() => { disposing = undefined; });
    return disposing;
  }

  try {
    await writeFile(marker, ownership, { flag: 'wx', mode: 0o600 });
  } catch {
    await rmdir(root).catch(() => undefined);
    throw new SampleHubError('start-failed', 'The temporary directory could not be marked for cleanup.');
  }
  process.on('exit', killOnExit);
  try {
    await mkdir(temp);
    const version = await discovery.exec(executable, ['--version'], { timeoutMs: 5_000 });
    if (version.code !== 0 || !/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(version.stdout.trim())) {
      throw new SampleHubError('incompatible', 'The installed Hub did not report a supported release version.');
    }
    signal?.throwIfAborted();
    const hub = track(spawn(executable, ['run', '--data-dir', hubDir, '--port', '0', '--bind', 'loopback', '--web-root', webRoot, '--sample-parent-stdin'], {
      cwd: root, env, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
    }));
    const address = await waitForListening(hub, signal);
    hub.stdout?.resume();
    const certificate = await readFile(join(hubDir, 'config', 'tls', 'cert.pem'), 'utf8');
    if (spkiSha256Of(certificate) !== address.pin) throw new SampleHubError('start-failed', 'The temporary Hub certificate did not match its launch identity.');
    const transport = createPinnedTransport({ host: LOOPBACK, port: address.port, pins: [address.pin] });
    const anonymous = createHubClient(transport, PROTOCOL);
    const hello = await anonymous.hello();
    if (anonymous.compatibility(hello) !== 'compatible' || hello.hubVersion !== version.stdout.trim()) {
      throw new SampleHubError('incompatible', 'The installed Hub could not negotiate a compatible protocol.');
    }
    if (hello.bootstrapped || hello.tls.spkiSha256 !== address.pin) throw new SampleHubError('start-failed', 'The temporary Hub did not identify as a fresh instance.');
    signal?.throwIfAborted();
    const setupToken = (await readFile(join(hubDir, 'config', 'setup-token'), 'utf8')).trim();
    if (!/^[A-Za-z0-9_-]{43}$/.test(setupToken)) throw new SampleHubError('start-failed', 'The temporary Hub did not generate a valid setup token.');
    const password = randomBytes(32).toString('base64url');
    await anonymous.bootstrap({ setupToken, ownerDisplayName: 'Sample Owner', environmentName: 'Sample Data', password });
    const { owner } = await openOwner(transport, address, password, signal);
    try {
      await owner.saveSphereListItems(undefined, { limit: 1 });
      const linkFetch = await owner.saveSphereUpdateLinkFetchSettings(undefined, { metadata: false });
      if (linkFetch.metadata) throw new Error();
    } catch {
      throw new SampleHubError('incompatible', 'The installed Hub does not provide the required SaveSphere APIs and offline settings.');
    }
    signal?.throwIfAborted();

    const storeDir = deviceStoreDir(profileDir);
    const appInfo = currentAppInfo();
    const capabilities = await deviceCapabilities();
    const launch = resolveAgentLaunch({ isPackaged: app.isPackaged, resourcesPath: process.resourcesPath, execPath: process.execPath, scriptDir: __dirname, platform: process.platform }, storeDir);
    agent = await startDeviceAgent({ userDataDir: profileDir, appInfo, capabilities: { ...capabilities, filesystem: false, processes: false }, transport: createPipeTransport({
      storeDir, appVersion: app.isPackaged ? appInfo.appVersion : null, launch: () => launch,
      readyTimeoutMs: READY_TIMEOUT_MS, shutdownCapMs: SHUTDOWN_EXIT_CAP_MS, log: () => undefined,
      spawnProcess: ({ command, args }) => { track(spawn(command, [...args, '--sample-parent-stdin'], { cwd: root, env: { ...env, ...(!app.isPackaged ? { ELECTRON_RUN_AS_NODE: '1' } : {}) }, shell: false, windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] })); },
    }) });
    if (!agent.agentRunning()) throw new SampleHubError('start-failed', 'The temporary Device Agent did not start.');
    signal?.throwIfAborted();
    const pair = await owner.createPairingCode(undefined, { host: LOOPBACK });
    const parsed = parsePairingString(pair.pairingString);
    if (parsed?.trustMode !== 'pinned' || parsed.host !== LOOPBACK || parsed.port !== address.port || parsed.spkiSha256 !== address.pin) {
      throw new SampleHubError('start-failed', 'The pairing code did not target the temporary Hub.');
    }
    const enrollment = await agent.call('hub.enroll', { pairingString: pair.pairingString });
    if (enrollment.enrollment?.hubInstanceId !== hello.hubInstanceId) throw new SampleHubError('start-failed', 'The temporary Device Agent did not enroll to the expected Hub.');
    await agent.call('hub.owner.signIn', { password });
    const firstSync = await agent.call('sync.firstSync.preview', {});
    if (firstSync.categories.some((category) => category.localCount !== 0 || category.hubCount !== 0)) {
      throw new SampleHubError('start-failed', 'The temporary sync environment was expected to be empty.');
    }
    const expectedSynced = ({ category }: (typeof firstSync.categories)[number]): boolean => category === 'savesphere' || isSampleWorkbenchCategory(category);
    const choices = Object.fromEntries(firstSync.categories.map((entry) => [entry.category, expectedSynced(entry) ? 'merge' : 'keep-local'] as const));
    const sync = await agent.call('sync.firstSync.apply', { choices, digest: firstSync.digest });
    if (!sync.categories.savesphere || firstSync.categories.some((entry) => expectedSynced(entry) && !sync.categories[entry.category])) {
      throw new SampleHubError('start-failed', 'The temporary sync categories could not be enabled.');
    }
    await configureSampleWorkbenchHub(owner);
    await agent.call('savesphere.enable', {});
    const replica = await agent.call('savesphere.confirm', {});
    if (!replica.confirmed) throw new SampleHubError('start-failed', 'The temporary SaveSphere replica could not be enabled.');
    signal?.throwIfAborted();
    if (!running(hub)) throw new SampleHubError('start-failed', 'The temporary Hub exited during setup.');
    hub.once('exit', () => { void dispose().catch(() => undefined); });
    return {
      origin: address.origin, certificate, profileDir, owner, agent, dispose,
      async authenticateBrowser(partition) {
        if (disposed || disposing) throw new SampleHubError('start-failed', 'The temporary Hub session is closing.');
        if (partition.isPersistent()) throw new SampleHubError('start-failed', 'Temporary Hub sign-in requires an in-memory browser partition.');
        try {
          const { cookieValue } = await openOwner(transport, address, password);
          await partition.cookies.set({ url: address.origin, name: SESSION_COOKIE, value: cookieValue, path: '/', secure: true, httpOnly: true, sameSite: 'strict' });
        } catch {
          throw new SampleHubError('start-failed', 'The temporary Hub web session could not be signed in.');
        }
      },
    };
  } catch (error) {
    await dispose();
    if (error instanceof SampleHubError || signal?.aborted) throw error;
    throw new SampleHubError('start-failed', 'The temporary Hub session could not be started.');
  }
}
