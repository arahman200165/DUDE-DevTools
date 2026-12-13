import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import type { HubClient } from '@dude-devtools/api-client';
import type { EntityCommitResult } from '@dude-devtools/contracts';
import type { SyncCategory } from '@dude-devtools/contracts/hub';
import type { DesktopSampleWorkbenchBridge } from '@dude-devtools/contracts/shared/models/sample-workbench-bridge.model';
import type { DeviceStoreHost } from './device-store/agent-host';
import { validateEntityBatch, validateEntityCommit, validateKvBatch } from './device-store/store-validation';

export const SAMPLE_WORKBENCH_CATEGORIES: readonly SyncCategory[] = [
  'favorites', 'pipelines', 'projects', 'workspaces', 'home', 'usage', 'workspace-layout', 'scratchpad',
];
const RECORD_TYPES = new Set(['favorite', 'pipeline', 'project', 'workspace-template', 'home-layout', 'usage']);
const APPLIED_TYPES = new Set([...RECORD_TYPES, 'workspace-layout', 'scratchpad']);
const CHANNEL = 'dude:sample:workbench:';

export const isSampleWorkbenchCategory = (category: SyncCategory): boolean => SAMPLE_WORKBENCH_CATEGORIES.includes(category);

export async function configureSampleWorkbenchHub(owner: HubClient): Promise<void> {
  for (const category of SAMPLE_WORKBENCH_CATEGORIES) {
    const result = await owner.webAccessSet(category, true);
    if (!result.access[category]) throw new Error('The temporary Hub could not enable workbench web access.');
  }
}

export async function syncSampleWorkbench(agent: DeviceStoreHost): Promise<void> {
  const result = await agent.call('sync.now', {}, { timeoutMs: 30_000 });
  if (result.lastError || result.pending || result.held || result.quarantined || result.stranded) {
    throw new Error('The temporary workbench changes could not reach the Hub.');
  }
}

export function attachSampleWorkbenchEvents(window: BrowserWindow, agent: DeviceStoreHost): () => void {
  return agent.onEvent?.((event) => {
    if (event.event !== 'sync.applied' || window.isDestroyed() || window.webContents.isDestroyed()) return;
    const changes = event.changes.filter(({ entityType }) => APPLIED_TYPES.has(entityType));
    if (changes.length) window.webContents.send(CHANNEL + 'applied', changes);
  }) ?? (() => undefined);
}

/** The resolver supplied by the sample window registry authenticates its top-level desktop frame. */
export function registerSampleWorkbenchHandlers(resolveAgent: (event: IpcMainInvokeEvent) => DeviceStoreHost | undefined): void {
  const failure = { ok: false, error: 'The temporary workbench is unavailable.' } as const;
  const invalid = { ok: false, error: 'Invalid temporary workbench request.' } as const;

  ipcMain.handle(CHANNEL + 'hydrate', async (event, ...args: unknown[]) => {
    const agent = resolveAgent(event);
    if (!agent || args.length) throw new Error(failure.error);
    const snapshot = await agent.call('store.hydrate', {});
    return { ...snapshot, records: snapshot.records.filter(({ entityType }) => RECORD_TYPES.has(entityType)) };
  });

  ipcMain.handle(CHANNEL + 'publish', async (event, ...args: unknown[]) => {
    const agent = resolveAgent(event);
    if (!agent || args.length) throw new Error(failure.error);
    await syncSampleWorkbench(agent);
  });

  ipcMain.handle(CHANNEL + 'commitKv', async (event, ...args: unknown[]): ReturnType<DesktopSampleWorkbenchBridge['commitKv']> => {
    const agent = resolveAgent(event);
    if (!agent) return failure;
    const validated = validateKvBatch(args[0]);
    if (args.length !== 1 || !validated.ok) return invalid;
    try {
      return { ok: true, ...await agent.call('kv.commit', { mutations: validated.value }) };
    } catch {
      return failure;
    }
  });

  ipcMain.handle(CHANNEL + 'commitEntity', async (event, ...args: unknown[]): Promise<EntityCommitResult> => {
    const agent = resolveAgent(event);
    if (!agent) return failure;
    const validated = validateEntityCommit(args[0]);
    if (args.length !== 1 || !validated.ok || !RECORD_TYPES.has(validated.value.entityType)) return invalid;
    try {
      return await agent.call('entity.commit', validated.value);
    } catch {
      return failure;
    }
  });

  ipcMain.handle(CHANNEL + 'importEntities', async (event, ...args: unknown[]): ReturnType<DesktopSampleWorkbenchBridge['importEntities']> => {
    const agent = resolveAgent(event);
    if (!agent) return failure;
    const validated = validateEntityBatch(args[0]);
    if (args.length !== 1 || !validated.ok) return invalid;
    const entityType = validated.value[0]?.entityType;
    if (!entityType) return { ok: true, count: 0, backpressure: false };
    if (!RECORD_TYPES.has(entityType) || validated.value.some((item) => item.entityType !== entityType || item.op !== 'upsert')) return invalid;
    const items = validated.value.map(({ entityId, payload }) => ({ entityId, payload }));
    try {
      return await agent.call('entity.importMany', { entityType, items });
    } catch {
      return failure;
    }
  });
}
