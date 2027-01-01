import { spawn, type ChildProcess } from 'node:child_process';
import { generateKeyPairSync, randomUUID, sign, type KeyObject } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import https from 'node:https';
import { connect, createServer } from 'node:net';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { chromium, expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { createHubClient, type HubClient, type HubRequest, type HubResponse, type HubTransport } from '@dude-devtools/api-client';
import { deviceAuthMessage, enrollMessage, parsePairingString } from '@dude-devtools/contracts/hub';
import type { SyncOp, SyncOpResult, SyncRecord } from '@dude-devtools/contracts/hub';

export const hubUrl = (): string => process.env['HUB_E2E_URL']!;
export const hubDataDir = (): string => process.env['HUB_E2E_DATA_DIR']!;
export const hubPort = (): number => Number(process.env['HUB_E2E_PORT']);

export function readSetupToken(): string {
  return readFileSync(path.join(hubDataDir(), 'config', 'setup-token'), 'utf8').trim();
}

/** One running Hub the specs talk to: the shared one (global setup) or an extra one spawned by a spec (`spawnExtraHub`). */
export interface HubTarget {
  readonly url: string;
  readonly port: number;
  /** PEM of the Hub's leaf and, when it has one, its local CA root: what a Node client pins. */
  readonly cert: string;
  /** The leaf's SPKI SHA-256 (base64url): what Chromium is told to trust. */
  readonly spki: string;
  readonly dataDir: string;
}

/** The Hub that the global setup started and the other specs share. */
export const sharedHub = (): HubTarget => ({
  url: hubUrl(), port: hubPort(), cert: process.env['HUB_E2E_CERT']!, spki: process.env['HUB_E2E_SPKI']!, dataDir: hubDataDir(),
});

/** A Node HubTransport that pins the Hub's own self-signed certificate (`ca`); certificate errors are never ignored. */
export function pinnedTransport(target: HubTarget = sharedHub()): HubTransport {
  const ca = target.cert;
  const port = target.port;
  return {
    request: (req: HubRequest) =>
      new Promise<HubResponse>((resolve, reject) => {
        const body = req.body === undefined ? undefined : JSON.stringify(req.body);
        const raw = req.rawBody === undefined ? undefined : Buffer.from(req.rawBody.buffer, req.rawBody.byteOffset, req.rawBody.byteLength);
        const r = https.request(
          {
            host: '127.0.0.1',
            port,
            servername: 'localhost',
            method: req.method,
            path: req.path,
            ca,
            headers: {
              host: `localhost:${port}`,
              accept: 'application/json',
              ...(body === undefined ? {} : { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) }),
              ...(raw === undefined ? {} : { 'content-length': String(raw.byteLength) }),
              ...req.headers,
            },
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (c: Buffer) => chunks.push(c));
            res.on('end', () => {
              // A `responseType: 'bytes'` request (a blob piece) gets a successful body as the exact bytes; an error envelope is still parsed below.
              if (req.responseType === 'bytes' && (res.statusCode ?? 0) >= 200 && (res.statusCode ?? 0) < 300) {
                const whole = Buffer.concat(chunks);
                resolve({ status: res.statusCode ?? 0, headers: Object.fromEntries(Object.entries(res.headers).map(([k, v]) => [k, String(v)])), body: new Uint8Array(whole.buffer, whole.byteOffset, whole.byteLength) });
                return;
              }
              const text = Buffer.concat(chunks).toString('utf8');
              let parsed: unknown = text;
              try {
                parsed = text === '' ? undefined : JSON.parse(text);
              } catch {
                // Leave the raw text for the caller to assert on.
              }
              resolve({ status: res.statusCode ?? 0, headers: Object.fromEntries(Object.entries(res.headers).map(([k, v]) => [k, String(v)])), body: parsed });
            });
          },
        );
        r.on('error', reject);
        if (body !== undefined) r.write(body);
        if (raw !== undefined) r.write(raw);
        r.end();
      }),
  };
}

export const hubClient = (target: HubTarget = sharedHub()): HubClient => createHubClient(pinnedTransport(target), { clientProtocol: 1, minHubProtocol: 1 });

const b64url = (buf: Buffer): string => buf.toString('base64url');

/** A device simulated in Node: an Ed25519 key, enrolled with a pairing string over the pinned transport. */
export class SimulatedDevice {
  readonly deviceId: string;
  private readonly privateKey: KeyObject;
  private readonly publicKey: string;
  private readonly client: HubClient;

  /** `identity` re-uses a device id and (optionally) key, e.g. to present the same device to another Hub (`moveTo`). */
  constructor(private readonly target: HubTarget = sharedHub(), identity?: { deviceId: string; privateKey?: KeyObject; publicKey?: string }) {
    this.deviceId = identity?.deviceId ?? randomUUID();
    if (identity?.privateKey !== undefined && identity.publicKey !== undefined) {
      this.privateKey = identity.privateKey;
      this.publicKey = identity.publicKey;
    } else {
      const pair = generateKeyPairSync('ed25519');
      this.privateKey = pair.privateKey;
      this.publicKey = pair.publicKey.export({ format: 'jwk' }).x!;
    }
    this.client = hubClient(target);
  }

  /** The same device id (and, unless `newKey`, the same key) talking to another Hub: what a restored Hub sees from a paired desktop. */
  moveTo(target: HubTarget, options: { newKey?: boolean } = {}): SimulatedDevice {
    return new SimulatedDevice(target, options.newKey === true ? { deviceId: this.deviceId } : { deviceId: this.deviceId, privateKey: this.privateKey, publicKey: this.publicKey });
  }

  /** The Hub's own `hello` as this device's client sees it. */
  hello(): ReturnType<HubClient['hello']> {
    return this.client.hello();
  }

  private sign(message: string): string {
    return b64url(sign(null, Buffer.from(message, 'utf8'), this.privateKey));
  }

  async enroll(pairingString: string, displayName: string): Promise<void> {
    const parts = parsePairingString(pairingString);
    if (parts === null) throw new Error(`Unparseable pairing string: ${pairingString}`);
    if (parts.port !== this.target.port) throw new Error(`Pairing string port ${parts.port} is not the Hub's ${this.target.port}`);
    if (parts.spkiSha256 !== this.target.spki) throw new Error('The pairing string pins a different certificate');
    const hello = await this.client.hello();
    await this.client.enroll({
      pairingCode: parts.code,
      device: { deviceId: this.deviceId, displayName, platform: 'linux', appVersion: '0.0.0-e2e', protocolVersion: 1, capabilities: [] },
      publicKey: this.publicKey,
      signature: this.sign(enrollMessage({ hubInstanceId: hello.hubInstanceId, pairingCode: parts.code, deviceId: this.deviceId, publicKey: this.publicKey })),
    });
  }

  private cached: { token: string; at: number } | null = null;

  /** A device token, reused for a few minutes (each exchange spends a challenge). */
  async bearer(): Promise<string> {
    if (this.cached && Date.now() - this.cached.at < 5 * 60_000) return this.cached.token;
    const token = await this.token();
    this.cached = { token, at: Date.now() };
    return token;
  }

  /** Pushes ops as this device. */
  async push(ops: readonly SyncOp[]): Promise<readonly SyncOpResult[]> {
    return (await this.client.syncPush(await this.bearer(), ops)).results;
  }

  /** Reads the change feed after `after` (every page). */
  async changes(after = 0): Promise<SyncRecord[]> {
    const out: SyncRecord[] = [];
    let cursor = after;
    for (;;) {
      const page = await this.client.syncChanges(await this.bearer(), cursor, 1000);
      out.push(...page.changes);
      cursor = page.cursor;
      if (!page.hasMore) return out;
    }
  }

  /** The newest record of an entity in the feed, or undefined. */
  async latest(entityType: string, entityId: string): Promise<SyncRecord | undefined> {
    return (await this.changes(0)).filter((r) => r.entityType === entityType && r.entityId === entityId).sort((a, b) => a.revision - b.revision).at(-1);
  }

  /** Reports this device's sync state, as the Agent does after a pull (what the Sync device table is built from). */
  async reportState(cursor: number, extraCategories: Record<string, boolean> = {}): Promise<void> {
    const categories = { ...Object.fromEntries(['settings', 'favorites', 'pipelines', 'projects', 'workspaces', 'home', 'usage', 'workspace-layout', 'scratchpad'].map((id) => [id, true])), ...extraCategories };
    await this.client.syncReportState(await this.bearer(), {
      cursor, pending: 0, quarantined: 0, conflicts: 0, stranded: 0, categories, lastSyncAt: new Date().toISOString(),
    } as Parameters<HubClient['syncReportState']>[1]);
  }

  /** The typed client and a device token: the pair a desktop Agent's `HubConnectionManager.deviceCall` hands its callbacks. */
  async call<T>(fn: (api: HubClient, deviceToken: string) => Promise<T>): Promise<T> {
    return fn(this.client, await this.bearer());
  }

  /** Exchanges the owner password for an owner bearer (what a desktop does for owner-gated actions). */
  async ownerBearer(password: string): Promise<string> {
    return (await this.client.ownerBearer(await this.bearer(), password)).accessToken;
  }

  /** Challenge, sign, and exchange for a device token. */
  async token(): Promise<string> {
    const hello = await this.client.hello();
    const { nonce } = await this.client.deviceChallenge(this.deviceId);
    const signature = this.sign(deviceAuthMessage({ hubInstanceId: hello.hubInstanceId, nonce, deviceId: this.deviceId }));
    return (await this.client.deviceToken({ deviceId: this.deviceId, nonce, signature })).accessToken;
  }
}

export interface PageDiagnostics {
  cspViolations: () => Promise<string[]>;
  consoleErrors: string[];
  clear: () => Promise<void>;
}

/**
 * Records `securitypolicyviolation` events (in every frame and the main document) and console errors. Violations in
 * the page are pushed to `window.__cspViolations`; ones inside sandboxed iframes are relayed through the console.
 */
export async function trackDiagnostics(page: Page): Promise<PageDiagnostics> {
  await page.addInitScript(() => {
    const w = window as unknown as { __cspViolations: string[] };
    w.__cspViolations = w.__cspViolations ?? [];
    document.addEventListener('securitypolicyviolation', (e) => {
      const line = `${e.violatedDirective} blocked=${e.blockedURI} source=${e.sourceFile}:${e.lineNumber} sample=${e.sample}`;
      w.__cspViolations.push(line);
      console.error(`[csp-violation] ${line}`);
    });
  });
  const consoleErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`));
  return {
    consoleErrors,
    cspViolations: async () => {
      const own = await page.evaluate(() => (window as unknown as { __cspViolations?: string[] }).__cspViolations ?? []).catch(() => []);
      // Violations reported by other documents (sandboxed iframes, workers) arrive only as console errors.
      const relayed = consoleErrors.filter((m) => /Content Security Policy|\[csp-violation\]/i.test(m));
      return [...own, ...relayed.filter((m) => !m.startsWith('[csp-violation]'))];
    },
    clear: async () => {
      consoleErrors.length = 0;
      await page.evaluate(() => ((window as unknown as { __cspViolations: string[] }).__cspViolations = [])).catch(() => undefined);
    },
  };
}

export const PASSWORD = 'correct horse battery staple 42';
/** The owner password after the recovery step of the flow spec; later specs sign in with it. */
export const NEW_PASSWORD = 'a different horse battery staple 77';

let opCounter = 0;
/** An upsert op in the wire shape the Agent journals. */
export function upsertOp(entityType: string, entityId: string, payload: unknown, basedOnRevision: number | null, schemaVersion = 1): SyncOp {
  return { opId: `e2e-${Date.now().toString(36)}-${opCounter++}-${randomUUID().slice(0, 8)}`, entityType, entityId, opKind: 'upsert', schemaVersion, basedOnRevision, payload } as SyncOp;
}

/** A `favorite` record payload for a tool. */
export const favoritePayload = (toolId: string, order: number): Record<string, unknown> => ({
  id: `tool:${toolId}`, kind: 'tool', targetId: toolId, order, pinnedAt: new Date().toISOString(),
});

/**
 * Submits the current form and, when the Hub's credential-endpoint rate bucket answers 'Too many attempts' (the specs
 * issue a burst of sign-ins), waits out the page's own retry countdown and submits again.
 */
export async function submitWithRetry(p: Page, stillOn: RegExp, password?: string): Promise<void> {
  for (let attempt = 0; attempt < 4; attempt++) {
    // The sign-in page clears the password after any failed attempt, including a throttled one.
    if (password !== undefined) await p.getByLabel('Password', { exact: true }).fill(password);
    // A request that was already in flight may complete (and navigate away) while this waits.
    const enabled = await expect(p.getByTestId('submit')).toBeEnabled({ timeout: 30_000 }).then(() => true, () => false);
    if (!stillOn.test(p.url())) return;
    if (!enabled) throw new Error('The submit button never became enabled');
    await p.getByTestId('submit').click();
    // allInnerTexts() never waits for a match: the page can navigate away between the URL check and these reads, and a
    // waiting innerText() would then block on an element that is gone for good, outliving the poll's timeout.
    // Hub web signs in with a full page load (PD-053 boot runs signed in), so a read can race the unload.
    const state = async (): Promise<string> => {
      if (!stillOn.test(p.url())) return 'done';
      try {
        const [submit] = await p.getByTestId('submit').allInnerTexts();
        if (submit === undefined || /…/.test(submit)) return 'waiting';
        const [error = ''] = await p.getByTestId('error').allInnerTexts();
        if (/Too many attempts/.test(error)) return 'throttled';
        return error.trim() === '' ? 'waiting' : `failed: ${error}`;
      } catch (error) {
        if (/Execution context was destroyed|navigation/i.test(String(error))) return 'waiting';
        throw error;
      }
    };
    let outcome = 'waiting';
    await expect.poll(async () => (outcome = await state()), { message: `still waiting on ${p.url()}`, timeout: 45_000 }).not.toBe('waiting');
    if (outcome === 'done') return;
    if (outcome !== 'throttled') throw new Error(outcome);
  }
  throw new Error('Still rate limited after several attempts');
}

/** Signs in as the owner with `password` (after the flow spec: NEW_PASSWORD) and waits to leave the sign-in page. */
export async function signInAsOwner(p: Page, password = NEW_PASSWORD, returnTo = '/'): Promise<void> {
  await p.goto(`/hub/sign-in?returnUrl=${encodeURIComponent(returnTo)}`);
  await submitWithRetry(p, /\/hub\/sign-in/, password);
  await expect(p).not.toHaveURL(/\/hub\/sign-in/);
}

/** Opens Settings > Devices, mints a pairing string through the UI and enrolls a new simulated device with it. */
export async function pairSimulatedDevice(p: Page, name: string, target: HubTarget = sharedHub()): Promise<SimulatedDevice> {
  await p.goto('/settings/devices');
  await p.getByRole('button', { name: 'Pair a device' }).click();
  const pairingString = (await p.getByTestId('pairing-string').innerText()).trim();
  const device = new SimulatedDevice(target);
  await device.enroll(pairingString, name);
  return device;
}

// --- Extra Hubs, the dude-devtools-hub CLI and a Chromium that trusts one extra Hub (Phase 31G backup/transfer drill) ---------------------

const REPO_ROOT = path.resolve(__dirname, '../..');
const HUB_BUNDLE = path.join(REPO_ROOT, 'dist', 'hub-test', 'dude-devtools-hub.cjs');
const WEB_ROOT = path.join(REPO_ROOT, 'dist', 'hub-web', 'browser');

export interface ExtraHub {
  readonly target: HubTarget;
  /** Stops the process and waits for it to exit (idempotent). */
  stop(): Promise<void>;
  /** Everything the Hub wrote to stderr (for failure messages). */
  stderr(): string;
}

/**
 * Starts one more Hub from the compiled TEST bundle on `dataDir` (a fresh directory or a restored one) and an OS-chosen port.
 * It never touches the shared Hub of the other specs. Its certificate is read from the data directory once it listens, so
 * Node clients pin it (`ca`) and Chromium trusts exactly its leaf key (`openHubBrowser`). `env` adds TEST-ONLY knobs
 * (`apps/hub/src/cli/test-overrides.ts`) for this Hub alone.
 */
export async function spawnExtraHub(dataDir: string, env: Record<string, string> = {}, fixedPort = 0): Promise<ExtraHub> {
  if (!existsSync(HUB_BUNDLE)) throw new Error(`The test bundle is missing: ${HUB_BUNDLE}`);
  const child: ChildProcess = spawn(process.execPath, [HUB_BUNDLE, 'run', '--data-dir', dataDir, '--port', String(fixedPort), '--web-root', WEB_ROOT], {
    cwd: REPO_ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, DUDE_HUB_TEST_RELAX_RATE_LIMITS: '1', ...env },
  });
  let stderr = '';
  child.stderr?.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
  let exited = false;
  const exit = new Promise<void>((resolve) => child.once('exit', () => { exited = true; resolve(); }));
  const stop = async (): Promise<void> => {
    if (exited) return;
    const force = setTimeout(() => child.kill('SIGKILL'), 10_000);
    child.kill('SIGTERM');
    await exit;
    clearTimeout(force);
  };

  try {
    const listening = await new Promise<{ url: string; spkiSha256: string }>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`The extra Hub did not start within 60 s. ${stderr}`)), 60_000);
      child.once('exit', (code) => reject(new Error(`The extra Hub exited early with ${code}. ${stderr}`)));
      createInterface({ input: child.stdout! }).on('line', (line) => {
        try {
          const parsed = JSON.parse(line) as { event?: string; url?: string; spkiSha256?: string };
          if (parsed.event === 'listening' && parsed.url && parsed.spkiSha256) {
            clearTimeout(timer);
            resolve({ url: parsed.url, spkiSha256: parsed.spkiSha256 });
          }
        } catch {
          // Not a JSON line (log output).
        }
      });
    });
    const port = Number(new URL(listening.url).port);
    const rootFile = path.join(dataDir, 'config', 'tls', 'ca', 'ca-cert.pem');
    const cert = readFileSync(path.join(dataDir, 'config', 'tls', 'cert.pem'), 'utf8') + (existsSync(rootFile) ? readFileSync(rootFile, 'utf8') : '');
    return { target: { url: `https://localhost:${port}`, port, cert, spki: listening.spkiSha256, dataDir }, stop, stderr: () => stderr };
  } catch (error) {
    await stop();
    throw error;
  }
}

// --- The fake OpenID provider beside a test Hub (32-SS1 platform drill, 32-SS6 sharing drill) ------------------------------------------------

/** A loopback port that is free right now (for a Hub whose port must be in its config before it starts). */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

export interface FakeIdpProcess {
  readonly url: string;
  readonly clientId: string;
  readonly clientSecret: string;
  stop(): void;
  /** One `/control` operation of `apps/hub/src/testing/fake-idp-server.ts`. */
  control<T = unknown>(op: string, params?: Record<string, unknown>): Promise<T>;
}

/** Starts `dist/hub-test/fake-idp-server.cjs`; a Hub reaches it through `DUDE_HUB_TEST_OIDC_IDP_URL`. */
export async function startFakeIdp(): Promise<FakeIdpProcess> {
  const bundle = path.join(REPO_ROOT, 'dist', 'hub-test', 'fake-idp-server.cjs');
  if (!existsSync(bundle)) throw new Error(`The fake identity provider bundle is missing: ${bundle}. Run "npm run hub:compile:test".`);
  const child = spawn(process.execPath, [bundle], { stdio: ['ignore', 'pipe', 'pipe'] });
  const listening = await new Promise<{ url: string; clientId: string; clientSecret: string }>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('The fake identity provider did not start within 30 s.')), 30_000);
    child.once('exit', (code) => reject(new Error(`The fake identity provider exited early with ${code}.`)));
    createInterface({ input: child.stdout! }).on('line', (line) => {
      try {
        const parsed = JSON.parse(line) as { event?: string; url?: string; clientId?: string; clientSecret?: string };
        if (parsed.event === 'listening' && parsed.url && parsed.clientId && parsed.clientSecret) {
          clearTimeout(timer);
          resolve({ url: parsed.url, clientId: parsed.clientId, clientSecret: parsed.clientSecret });
        }
      } catch {
        // Not a JSON line.
      }
    });
  });
  return {
    ...listening,
    stop: () => void child.kill(),
    async control<T = unknown>(op: string, params: Record<string, unknown> = {}): Promise<T> {
      const res = await fetch(`${listening.url}/control`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ op, ...params }) });
      if (!res.ok) throw new Error(`fake idp ${op}: ${res.status} ${await res.text()}`);
      return (await res.json()) as T;
    },
  };
}

export interface CliResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** Runs one real `dude-devtools-hub` CLI command of the test bundle to completion. The backup passphrase goes in `env`, never a flag. */
export function runHubCli(args: readonly string[], options: { env?: Record<string, string>; timeoutMs?: number } = {}): Promise<CliResult> {
  return new Promise<CliResult>((resolve, reject) => {
    const child = spawn(process.execPath, [HUB_BUNDLE, ...args], {
      cwd: REPO_ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ...options.env },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`dude-devtools-hub ${args.join(' ')} did not finish within ${options.timeoutMs ?? 120_000} ms. ${stderr}`));
    }, options.timeoutMs ?? 120_000);
    child.once('error', (error) => { clearTimeout(timer); reject(error); });
    child.once('exit', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
  });
}

/**
 * A Chromium that trusts exactly one Hub's leaf key (`--ignore-certificate-errors-spki-list`, never a blanket override), in its own cookie jar.
 * `args` adds Chromium switches (the sync collaboration drill pins `localhost` to IPv4).
 */
export async function openHubBrowser(target: HubTarget, options: { args?: readonly string[] } = {}): Promise<{ browser: Browser; context: BrowserContext; page: Page }> {
  const pin = Buffer.from(target.spki, 'base64url').toString('base64');
  const browser = await chromium.launch({ args: [`--ignore-certificate-errors-spki-list=${pin}`, ...(options.args ?? [])] });
  const context = await browser.newContext({ baseURL: target.url });
  return { browser, context, page: await context.newPage() };
}

// --- Shared by the SaveSphere drills (80 sharing, 90 vault and transfer, sync 50 desktop parity) ---------------------------------------------------

/** The owner's cookie session over the pinned transport (the drills make content this way; what a drill is about goes through the UI). */
export async function ownerApi(target: HubTarget): Promise<HubClient> {
  const inner = pinnedTransport(target);
  const signedIn = await inner.request({ method: 'POST', path: '/api/v1/auth/sign-in', body: { password: PASSWORD }, headers: { origin: target.url } });
  expect(signedIn.status, JSON.stringify(signedIn.body)).toBe(200);
  const cookie = /__Host-dude_session=([^;,\s]+)/.exec(signedIn.headers['set-cookie'] ?? '')![1]!;
  const csrf = (signedIn.body as { csrfToken: string }).csrfToken;
  const transport: HubTransport = {
    request: (req) => inner.request({ ...req, headers: { cookie: `__Host-dude_session=${cookie}`, origin: target.url, ...(req.method === 'GET' ? {} : { 'x-dude-csrf': csrf }), ...req.headers } }),
  };
  return createHubClient(transport, { clientProtocol: 1, minHubProtocol: 1 });
}

/**
 * Creates SaveSphere's storage with the admin method `dude-devtools-hub provision` calls, over the Hub's own pipe (this user owns it). The CLI itself insists on an elevated Windows terminal, which a test run
 * does not have; a restart then brings the queue and workers up.
 */
export async function provisionOverAdminPipe(dataDir: string): Promise<void> {
  const endpoint = (JSON.parse(readFileSync(path.join(dataDir, 'run', 'admin-endpoint.json'), 'utf8')) as { path: string }).path;
  const answer = await new Promise<string>((resolve, reject) => {
    const socket = connect(endpoint, () => socket.write(`${JSON.stringify({ id: 1, method: 'provision.run', params: {} })}\n`));
    createInterface({ input: socket }).once('line', (line) => {
      socket.end();
      resolve(line);
    });
    socket.once('error', reject);
  });
  expect((JSON.parse(answer) as { ok: boolean }).ok, answer).toBe(true);
}

/** Guarded actions want a recent password; answers the prompt when the Hub asks for it. */
export async function confirmIfAsked(page: Page, done: () => Promise<boolean>): Promise<void> {
  const prompt = page.getByTestId('step-up-password');
  await expect.poll(async () => (await prompt.isVisible()) || (await done()), { timeout: 30_000 }).toBe(true);
  if (await prompt.isVisible()) {
    await prompt.fill(PASSWORD);
    await page.getByTestId('step-up-confirm').click();
  }
}
