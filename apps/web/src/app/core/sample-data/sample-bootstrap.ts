import type { EnvironmentProviders, Provider } from '@angular/core';
import { validateSampleRecipe, type SampleRecipe, type SampleRunReport } from '@dude-devtools/sample-data';
import { SAVESPHERE_DOC_TRANSPORT } from '../savesphere/savesphere-doc.token';
import { SAVESPHERE } from '../savesphere/savesphere.token';
import { isHubSampleRenderer, SAMPLE_LAUNCH_FRAGMENT, sampleSessionId } from '../platform/sample-host';
import { describeSampleProgress, isSampleCancelled, sampleGenerationFailureMessage, startSampleGeneration } from './sample-generation-run';
import { SAMPLE_CONTEXT,type SampleContext } from './sample-context';
import { restrictSampleBrowser } from './sample-browser-boundary';
import { sampleLaunchUrl } from './sample-launch';
import { openSampleStorage } from './sample-storage';

function statusPanel(titleText: string, message: string): { host: HTMLElement; text: HTMLElement } {
  const host = document.createElement('section');
  host.className = 'mx-auto flex max-w-xl flex-col gap-4 p-8 text-text';
  const title = document.createElement('h1');
  title.className = 'text-xl font-semibold';
  title.textContent = titleText;
  const text = document.createElement('p');
  text.setAttribute('role', 'status');
  text.setAttribute('aria-live', 'polite');
  text.textContent = message;
  host.append(title, text);
  document.body.append(host);
  return { host, text };
}

export function showSampleError(message: string): void {
  statusPanel('Sample session unavailable', message);
}

function readSampleRecipe(browserSession: Storage, key: string): SampleRecipe | null {
  const hash = location.hash;
  const isLaunch = hash.startsWith(SAMPLE_LAUNCH_FRAGMENT);
  const reloaded = performance.getEntriesByType('navigation').some(entry => (entry as PerformanceNavigationTiming).type === 'reload');
  const raw = isLaunch ? decodeURIComponent(hash.slice(SAMPLE_LAUNCH_FRAGMENT.length)) : reloaded ? browserSession.getItem(key) : null;
  if (raw === null || raw.length > 4096) return null;
  const recipe: unknown = JSON.parse(raw);
  const validation = validateSampleRecipe(recipe);
  if (!validation.valid) throw new Error(validation.errors.join(' '));
  const validated = recipe as SampleRecipe;
  if (isLaunch) {
    browserSession.setItem(key, raw);
    history.replaceState(null, '', `${location.href.split('#')[0]}#/app`);
  }
  return validated;
}

export async function prepareSimulationSample(): Promise<Provider[] | null> {
  const id = sampleSessionId();
  if (id === null) {
    showSampleError('Launch another sample session from Settings → Sample Data.');
    return null;
  }

  // The launch lease uses the tab's native session storage. Hold its handle privately before masking all storage globals.
  const browserSession = window.sessionStorage;
  const key = `dude:sample:launch:${id}`;
  const recipe = readSampleRecipe(browserSession, key);
  if (recipe === null) {
    showSampleError('This sample session ended. Launch another from Settings → Sample Data.');
    return null;
  }

  restrictSampleBrowser();
  const panel = statusPanel('Preparing sample session', 'Generating fictional records…');
  const progress = document.createElement('progress');
  progress.className = 'w-full';
  progress.setAttribute('aria-label', 'Sample generation progress');
  progress.max = 1;
  progress.value = 0;
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'w-fit rounded-sm border border-border px-3 py-1 text-ui text-text';
  cancel.textContent = 'Cancel generation';
  panel.host.append(progress, cancel);

  const controller = new AbortController();
  const storage = await openSampleStorage(id);
  const generation = startSampleGeneration(recipe, {
    signal: controller.signal,
    onProgress: (event) => {
      panel.text.textContent = describeSampleProgress(event);
      progress.max = Math.max(1, event.total);
      progress.value = event.completed;
    },
  });
  cancel.onclick = () => {
    cancel.disabled = true;
    generation.cancel();
    controller.abort();
  };
  // Observed up front so an early cancellation can never surface as an unhandled rejection.
  generation.dataset.catch(() => undefined);
  try {
    storage.expose();
    const dataset = await generation.dataset;
    panel.text.textContent = 'Preparing the workbench and SaveSphere…';
    const [{ createSimulationSaveSphere, disposeSimulationSaveSphere }, { createSimulationDocTransport }, { seedSampleWorkbench }] = await Promise.all([
      import('../savesphere/simulation/simulation-savesphere.adapter'),
      import('../savesphere/simulation/simulation-doc.transport'),
      import('./sample-workbench'),
    ]);
    controller.signal.throwIfAborted();
    await seedSampleWorkbench(storage.local, storage.session, dataset, controller.signal);
    controller.signal.throwIfAborted();

    const dispose = async (): Promise<void> => {
      browserSession.removeItem(key);
      disposeSimulationSaveSphere(storage.documents);
      await storage.dispose();
    };
    const context: SampleContext = {
      mode: 'simulation',
      recipe,
      report: { ...dataset.report, mode: 'simulation' },
      async restart(next) {
        const destination = sampleLaunchUrl(document.baseURI, next);
        await dispose();
        location.replace(destination.href);
      },
      async dispose() {
        await dispose();
        window.close();
        document.querySelector('app-root')?.remove();
        statusPanel('Sample session ended', 'The sample data has been discarded. You can close this tab.');
      },
    };
    const providers: Provider[] = [
      { provide: SAMPLE_CONTEXT, useValue: context },
      { provide: SAVESPHERE, useFactory: () => createSimulationSaveSphere(storage.documents, dataset) },
      { provide: SAVESPHERE_DOC_TRANSPORT, useFactory: () => createSimulationDocTransport(storage.documents, dataset) },
    ];
    await storage.flush();
    panel.host.remove();
    return providers;
  } catch (error) {
    browserSession.removeItem(key);
    await storage.dispose().catch(() => undefined);
    panel.host.remove();
    generation.cancel();
    if (controller.signal.aborted || isSampleCancelled(error)) {
      statusPanel('Sample session ended', 'Generation was cancelled and the temporary data has been cleared. Launch another from Settings → Sample Data, or close this tab.');
      return null;
    }
    showSampleError(sampleGenerationFailureMessage(error));
    return null;
  }
}

function parseTrustedRecipe(raw: string): SampleRecipe {
  const recipe: unknown = JSON.parse(raw);
  const validation = validateSampleRecipe(recipe);
  if (!validation.valid) throw new Error(validation.errors.join(' '));
  return recipe as SampleRecipe;
}

export async function prepareNativeSample(): Promise<{ providers: (Provider | EnvironmentProviders)[]; linkedHub: boolean } | null> {
  const bridge = window.dudeSampleSession;
  const metadata = await bridge?.metadata();
  if (!bridge || !metadata) return null;
  const linkedHub = metadata.role === 'web';
  if (metadata.id !== sampleSessionId() || linkedHub !== isHubSampleRenderer()) throw new Error('The sample window could not verify its session.');
  restrictSampleBrowser(linkedHub ? location.origin : undefined);
  const recipe = parseTrustedRecipe(metadata.recipe);
  let report = JSON.parse(metadata.report) as SampleRunReport;
  const providers: (Provider | EnvironmentProviders)[] = [];

  if (!linkedHub) {
    const id = metadata.id;
    const storage = await openSampleStorage(id);
    storage.expose();
    const signal = new AbortController().signal;
    const [{ prepareSampleWorkbenchDesktop }, { createDesktopSaveSphere }, { createDesktopDocTransport }, dataset] = await Promise.all([
      import('./sample-real-workbench'), import('../savesphere/desktop-savesphere.adapter'), import('../savesphere/desktop-doc.transport'),
      startSampleGeneration(recipe, { signal }).dataset,
    ]);
    if (metadata.documentTargets.length) {
      const { prepareSampleDocumentUpdates } = await import('./sample-real-documents');
      const updates = prepareSampleDocumentUpdates(dataset, metadata.documentTargets);
      report = JSON.parse(await bridge.seedDocuments(updates)) as SampleRunReport;
    }
    providers.push(...await prepareSampleWorkbenchDesktop(bridge.workbench, storage, dataset, signal));
    const { workbench, projects, pipelines } = dataset.report.created;
    report = { ...report, created: { ...report.created, workbench, projects, pipelines } };
    providers.push(
      { provide: SAVESPHERE, useFactory: () => createDesktopSaveSphere({ bridge: () => bridge.savesphere }) },
      { provide: SAVESPHERE_DOC_TRANSPORT, useFactory: () => createDesktopDocTransport({ bridge: () => bridge.savesphere }) },
    );
  }

  const context: SampleContext = {
    mode: 'hub', recipe, report,
    restart: (next) => bridge.restart(JSON.stringify(next)),
    dispose: () => bridge.discard(),
    ...(linkedHub ? {} : { openLinkedHub: () => bridge.openLinkedHub() }),
  };
  providers.push({ provide: SAMPLE_CONTEXT, useValue: context });
  return { providers, linkedHub };
}
