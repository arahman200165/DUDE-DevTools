import { randomUUID, X509Certificate } from 'node:crypto';
import { join } from 'node:path';
import { BrowserWindow, ipcMain, session, type IpcMainInvokeEvent, type Session } from 'electron';
import { SAVESPHERE_AGENT_METHODS, SAVESPHERE_METHODS, type SaveSphereAgentMethod, type SaveSphereAgentMethodMap } from '@dude-devtools/contracts';
import { estimateSampleRecipe, generateSampleDataset, validateSampleRecipe, type SampleRecipe, type SampleRunReport } from '@dude-devtools/sample-data';
import { APP_SCHEME, createAppProtocolHandler } from './app-protocol';
import { DeviceStoreError } from './device-store/agent-host';
import { isAllowedRendererNavigation } from './navigation-guard';
import { sampleHubAvailability, startSampleHub, sweepStaleSampleDirectories, type SampleHubSession } from './sample-hub';
import { seedSampleHub, seedSampleHubDocuments, type SampleHubDocumentTarget } from './sample-hub-seed';
import { permitsSampleRequest } from './sample-window-policy';
import { attachSampleWorkbenchEvents, registerSampleWorkbenchHandlers, syncSampleWorkbench } from './sample-workbench-bridge';

const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const IPC = 'dude:sample:';
const REPLICA = `${IPC}replica`;
const REPLICA_CONTROL = new Set<SaveSphereAgentMethod>([
  'savesphere.enable', 'savesphere.confirm', 'savesphere.disable', 'savesphere.wipe', 'savesphere.budget.set',
]);

interface RealSample {
  readonly id: string;
  readonly recipe: SampleRecipe;
  report: SampleRunReport;
  readonly hub: SampleHubSession;
  readonly abort: AbortController;
  documentTargets: readonly SampleHubDocumentTarget[];
  documents?: Promise<string>;
  settleStartup?: (error?: string) => void;
  desktop: BrowserWindow | null;
  linked: BrowserWindow | null;
  openingLinked?: Promise<void>;
  disposes?: Promise<void>;
}

function parseRecipe(raw: unknown): SampleRecipe {
  if (typeof raw !== 'string' || raw.length > 4096) throw new Error('The sample recipe is invalid.');
  const value: unknown = JSON.parse(raw);
  const validation = validateSampleRecipe(value);
  if (!validation.valid) throw new Error(validation.errors.join(' '));
  return value as SampleRecipe;
}

function windowUrl(baseUrl: string, id: string, role: 'simulation' | 'desktop' | 'web', recipe: SampleRecipe): URL {
  const url = new URL(baseUrl);
  url.searchParams.set('dude-sample', id);
  if (role === 'web') url.searchParams.set('dude-sample-mode', 'hub');
  url.hash = role === 'simulation' ? `sample-launch=${encodeURIComponent(JSON.stringify(recipe))}` : '/app';
  return url;
}

function createSamplePartition(baseUrl: string, linkedHub: boolean): Session {
  const partition = session.fromPartition(`dude-sample-${randomUUID()}`, { cache: false });
  partition.setPermissionCheckHandler((_contents, permission) => permission === 'clipboard-sanitized-write');
  partition.setPermissionRequestHandler((_contents, permission, respond) => respond(permission === 'clipboard-sanitized-write'));
  partition.webRequest.onBeforeRequest((request, respond) => respond({ cancel: !permitsSampleRequest(request.url, request.method, baseUrl, linkedHub) }));
  partition.on('will-download', event => event.preventDefault());
  if (new URL(baseUrl).protocol === `${APP_SCHEME}:`) {
    partition.protocol.handle(APP_SCHEME, createAppProtocolHandler(join(__dirname, '../dude-devtools/browser')));
  }
  return partition;
}

function createSampleWindow(baseUrl: string, partition: Session): BrowserWindow {
  const window = new BrowserWindow({
    width: 1240, height: 820, show: false,
    webPreferences: {
      preload: join(__dirname, 'sample-preload.js'),
      session: partition,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, target) => {
    if (!isAllowedRendererNavigation(target, baseUrl) || !ID.test(new URL(target).searchParams.get('dude-sample') ?? '')) event.preventDefault();
  });
  window.once('ready-to-show', () => window.show());
  window.once('closed', () => { void partition.clearStorageData().catch(() => undefined); });
  return window;
}

let swept = false;

export function registerSampleWindows(parent: BrowserWindow, baseUrl: string): () => Promise<void> {
  if (!swept) {
    swept = true;
    // Directories orphaned by a crashed session. Best effort, off the startup path.
    setTimeout(() => { void sweepStaleSampleDirectories().catch(() => undefined); }, 10_000).unref();
  }
  const pending = new Map<string, { controller: AbortController; task: Promise<void> }>();
  const simulations = new Set<BrowserWindow>();
  const real = new Set<RealSample>();
  const windows = new Map<number, { sample: RealSample; role: 'desktop' | 'web' }>();
  let shuttingDown = false;

  const ownFrame = (event: IpcMainInvokeEvent): boolean => event.senderFrame === event.sender.mainFrame;
  const parentOnly = (event: IpcMainInvokeEvent): void => {
    if (event.sender !== parent.webContents || !ownFrame(event) || shuttingDown) throw new Error('Sample Data is unavailable in this window.');
  };
  const windowSession = (event: IpcMainInvokeEvent) => ownFrame(event) ? windows.get(event.sender.id) : undefined;

  function dispose(sample: RealSample): Promise<void> {
    sample.disposes ??= Promise.resolve().then(async () => {
      sample.abort.abort();
      if (sample.desktop && !sample.desktop.isDestroyed()) sample.desktop.destroy();
      if (sample.linked && !sample.linked.isDestroyed()) sample.linked.destroy();
      await sample.hub.dispose();
      real.delete(sample);
    }).catch((error: unknown) => {
      sample.disposes = undefined;
      throw error;
    });
    return sample.disposes;
  }

  function attach(window: BrowserWindow, sample: RealSample, role: 'desktop' | 'web'): void {
    const id = window.webContents.id;
    windows.set(id, { sample, role });
    const offWorkbench = role === 'desktop' ? attachSampleWorkbenchEvents(window, sample.hub.agent) : undefined;
    const off = role === 'desktop' ? sample.hub.agent.onEvent?.((event) => {
      if (window.isDestroyed() || window.webContents.isDestroyed()) return;
      if (event.event === 'savesphere.status') window.webContents.send(`${REPLICA}:statusChanged`, event.status);
      if (event.event === 'savesphere.changed') window.webContents.send(`${REPLICA}:changed`, event.change);
    }) : undefined;
    window.once('closed', () => {
      off?.();
      offWorkbench?.();
      windows.delete(id);
      if (role === 'desktop') {
        sample.settleStartup?.('The sample desktop window closed before startup finished.');
        sample.desktop = null;
        void dispose(sample).catch(() => undefined);
      } else sample.linked = null;
    });
  }

  async function openSimulation(recipe: SampleRecipe): Promise<void> {
    const partition = createSamplePartition(baseUrl, false);
    const child = createSampleWindow(baseUrl, partition);
    simulations.add(child);
    child.once('closed', () => simulations.delete(child));
    try {
      await child.loadURL(windowUrl(baseUrl, randomUUID(), 'simulation', recipe).href);
    } catch (error) {
      if (!child.isDestroyed()) child.destroy();
      throw error;
    }
  }

  async function openReal(recipe: SampleRecipe, signal: AbortSignal, progress: (message: string) => void): Promise<void> {
    progress('Starting a temporary Hub and Device Agent…');
    const hub = await startSampleHub(signal);
    let sample: RealSample | undefined;
    try {
      const dataset = generateSampleDataset(recipe);
      progress('Creating records and checking processing and replica sync…');
      const { report, documentTargets } = await seedSampleHub(hub, dataset, signal);
      signal.throwIfAborted();
      sample = { id: randomUUID(), recipe, report, hub, documentTargets, abort: new AbortController(), desktop: null, linked: null };
      real.add(sample);
      const partition = createSamplePartition(baseUrl, false);
      const desktop = createSampleWindow(baseUrl, partition);
      sample.desktop = desktop;
      attach(desktop, sample, 'desktop');
      progress('Preparing the desktop workbench and documents…');
      const startup = new Promise<void>((resolve, reject) => {
        const cancel = (): void => finish('Sample generation cancelled.');
        const finish = (message?: string): void => {
          clearTimeout(timeout);
          signal.removeEventListener('abort', cancel);
          if (message) reject(new Error(message));
          else resolve();
        };
        const timeout = setTimeout(() => finish('The sample desktop took too long to initialize.'), 120_000);
        sample!.settleStartup = finish;
        signal.addEventListener('abort', cancel, { once: true });
      });
      await Promise.all([desktop.loadURL(windowUrl(baseUrl, sample.id, 'desktop', recipe).href), startup]);
      sample.settleStartup = undefined;
    } catch (error) {
      if (sample) {
        sample.settleStartup?.('The sample desktop could not open.');
        await dispose(sample);
      }
      else await hub.dispose();
      throw error;
    }
  }

  async function openLinked(sample: RealSample): Promise<void> {
    if (sample.disposes) throw new Error('The sample session is closing.');
    if (sample.linked) { sample.linked.focus(); return; }
    sample.openingLinked ??= createLinked(sample).finally(() => { sample.openingLinked = undefined; });
    await sample.openingLinked;
  }

  async function createLinked(sample: RealSample): Promise<void> {
    await syncSampleWorkbench(sample.hub.agent);
    const origin = sample.hub.origin;
    const partition = createSamplePartition(origin, true);
    await partition.setProxy({ mode: 'direct' });
    const fingerprint = new X509Certificate(sample.hub.certificate).fingerprint256;
    partition.setCertificateVerifyProc((request, respond) => {
      try {
        respond(request.hostname === '127.0.0.1' && new X509Certificate(request.certificate.data).fingerprint256 === fingerprint ? 0 : -2);
      } catch { respond(-2); }
    });
    await sample.hub.authenticateBrowser(partition);
    if (sample.disposes) throw new Error('The sample session is closing.');
    const linked = createSampleWindow(origin, partition);
    sample.linked = linked;
    attach(linked, sample, 'web');
    try {
      await linked.loadURL(windowUrl(origin, sample.id, 'web', sample.recipe).href);
    } catch (error) {
      if (!linked.isDestroyed()) linked.destroy();
      throw error;
    }
  }

  function trackLaunch(id: string, mode: 'simulation' | 'hub', recipe: SampleRecipe): Promise<void> {
    if (pending.has(id) || pending.size > 0) throw new Error('A sample session is already starting.');
    const controller = new AbortController();
    const onProgress = (message: string): void => {
      if (!parent.isDestroyed() && !parent.webContents.isDestroyed()) parent.webContents.send(`${IPC}progress`, id, message);
    };
    const task = (mode === 'hub' ? openReal(recipe, controller.signal, onProgress) : openSimulation(recipe)).finally(() => pending.delete(id));
    pending.set(id, { controller, task });
    return task;
  }

  ipcMain.handle(`${IPC}availability`, (event) => { parentOnly(event); return sampleHubAvailability(); });
  ipcMain.handle(`${IPC}launch`, (event, id: unknown, mode: unknown, recipe: unknown) => {
    parentOnly(event);
    if (typeof id !== 'string' || !ID.test(id) || (mode !== 'simulation' && mode !== 'hub')) throw new Error('Invalid sample launch.');
    return trackLaunch(id, mode, parseRecipe(recipe));
  });
  ipcMain.handle(`${IPC}cancel`, (event, id: unknown) => {
    parentOnly(event);
    if (typeof id === 'string') pending.get(id)?.controller.abort(new Error('Sample generation cancelled.'));
  });
  ipcMain.handle(`${IPC}metadata`, (event) => {
    const entry = windowSession(event);
    if (!entry) return null;
    const { sample, role } = entry;
    const documentTargets = role === 'desktop' ? sample.documentTargets.map(({ recordId, itemId, kind, docId }) => ({ recordId, itemId, kind, docId })) : [];
    return { id: sample.id, role, recipe: JSON.stringify(sample.recipe), report: JSON.stringify(sample.report), documentTargets };
  });
  ipcMain.handle(`${IPC}ready`, (event, error: unknown) => {
    const entry = windowSession(event);
    if (entry?.role !== 'desktop') return;
    const sample = entry.sample;
    if (typeof error === 'string') {
      sample.settleStartup?.(error.slice(0, 300));
      return;
    }
    const { workbench, projects, pipelines } = estimateSampleRecipe(sample.recipe).counts;
    sample.report = { ...sample.report, created: { ...sample.report.created, workbench, projects, pipelines } };
    sample.settleStartup?.();
  });
  ipcMain.handle(`${IPC}documents`, (event, updates: unknown) => {
    const entry = windowSession(event);
    if (!entry || entry.role !== 'desktop' || entry.sample.disposes || shuttingDown) throw new Error('The sample documents are unavailable in this window.');
    const sample = entry.sample;
    sample.documents ??= seedSampleHubDocuments(sample.hub, sample.documentTargets, updates, sample.report, sample.abort.signal)
      .then((report) => {
        sample.report = report;
        sample.documentTargets = [];
        return JSON.stringify(report);
      }).catch((error: unknown) => {
        sample.documents = undefined;
        throw error;
      });
    return sample.documents;
  });
  ipcMain.handle(`${IPC}linked`, (event) => {
    const entry = windowSession(event);
    if (!entry || entry.role !== 'desktop' || shuttingDown) throw new Error('The linked Hub is unavailable in this window.');
    return openLinked(entry.sample);
  });
  ipcMain.handle(`${IPC}discard`, (event) => {
    const entry = windowSession(event);
    if (!entry) throw new Error('The sample session has ended.');
    return dispose(entry.sample);
  });
  ipcMain.handle(`${IPC}restart`, async (event, raw: unknown) => {
    const entry = windowSession(event);
    if (!entry || shuttingDown) throw new Error('The sample session has ended.');
    await trackLaunch(randomUUID(), 'hub', parseRecipe(raw));
    await dispose(entry.sample);
  });

  function registerReplicaMethod<M extends SaveSphereAgentMethod>(method: M): void {
    const definition = SAVESPHERE_METHODS[method];
    const channel = definition.channel.replace('dude:savesphere', REPLICA);
    ipcMain.handle(channel, async (event, ...args: unknown[]) => {
      const error = (code: string, message: string) => ({ ok: false, error: { code, message } });
      const entry = windowSession(event);
      if (!entry || entry.role !== 'desktop' || entry.sample.disposes || REPLICA_CONTROL.has(method)) return error('forbidden', 'The request is outside the sample replica.');
      if (args.length !== definition.arity) return error('bad-request', 'Invalid request.');
      const parse = definition.parse as (value: unknown) => { ok: true; params: SaveSphereAgentMethodMap[M]['params'] } | { ok: false; message: string };
      const validated = parse(definition.arity === 0 ? {} : args[0]);
      if (!validated.ok) return error('bad-request', validated.message);
      try {
        const result = await entry.sample.hub.agent.call(method, validated.params, { timeoutMs: method === 'savesphere.syncNow' ? 130_000 : 30_000 });
        return { ok: true, result };
      } catch (failure) {
        return failure instanceof DeviceStoreError ? error(failure.code, failure.message) : error('unavailable', 'The sample replica is unavailable.');
      }
    });
  }

  for (const method of SAVESPHERE_AGENT_METHODS) registerReplicaMethod(method);
  registerSampleWorkbenchHandlers((event) => {
    const entry = windowSession(event);
    return entry?.role === 'desktop' && !entry.sample.disposes && !shuttingDown ? entry.sample.hub.agent : undefined;
  });

  return async () => {
    shuttingDown = true;
    for (const launch of pending.values()) launch.controller.abort(new Error('DUDE is closing.'));
    await Promise.allSettled([...pending.values()].map(({ task }) => task));
    for (const window of simulations) if (!window.isDestroyed()) window.destroy();
    await Promise.allSettled([...real].map(dispose));
  };
}
