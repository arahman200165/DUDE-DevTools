import { DestroyRef, inject, provideAppInitializer, type EnvironmentProviders, type Provider } from '@angular/core';
import type { AgentAppliedChange, EntityCommit, KvMutation } from '@dude-devtools/contracts';
import type { DesktopSampleWorkbenchBridge } from '@dude-devtools/contracts/shared/models/sample-workbench-bridge.model';
import { findKvEntityBinding, findSettingDefinition } from '@dude-devtools/persistence';
import type { SampleDataset } from '@dude-devtools/sample-data';
import { buildStorageKey } from '@dude-devtools/tool-engine/core/persistence/persistence-keys';
import { provideBootSnapshot } from '../persistence/device-store/boot-snapshot';
import { createDeviceKvBackend, parseStorageKey } from '../persistence/device-store/device-kv-backend';
import { createBrowserEntityCollection } from '../persistence/entities/browser-entity-store';
import { createDeviceEntityCollection, IMPORT_CHUNK } from '../persistence/entities/device-entity-store';
import { ENTITY_STORE, type EntityStore } from '../persistence/entities/entity-store';
import { RemoteEntityRegistry } from '../persistence/entities/remote-entity-registry';
import { installLocalBackend } from '../persistence/local-backend-registry';
import { PersistenceService } from '../persistence/persistence.service';
import { RemoteChangesService } from '../sync/remote-changes.service';
import type { SampleStorage } from './sample-storage';
import { SAMPLE_WORKBENCH_SEEDED, seedSampleWorkbench } from './sample-workbench';

const SHARED_RECORD_TYPES = new Set(['favorite', 'pipeline', 'project', 'workspace-template', 'home-layout', 'usage']);
const LEGACY_COLLECTION_KEYS = new Set([
  buildStorageKey('__favorites__', 'pinned'), buildStorageKey('__pipelines__', 'saved'),
  buildStorageKey('__projects__', 'projects'), buildStorageKey('__workspace-templates__', 'userTemplates'),
  buildStorageKey('__home-layout__', 'layout'), buildStorageKey('__usage__', 'activity'),
]);

function seedKv(storage: Storage): KvMutation[] {
  const mutations: KvMutation[] = [];
  for (let i = 0; i < storage.length; i++) {
    const fullKey = storage.key(i);
    if (!fullKey || LEGACY_COLLECTION_KEYS.has(fullKey)) continue;
    const address = parseStorageKey(fullKey);
    const raw = storage.getItem(fullKey);
    if (!address || raw === null) continue;
    const scope = findKvEntityBinding(address.namespace, address.key) ? 'workspace' : 'local-only';
    mutations.push({ ...address, policy: 'local', scope, value: JSON.parse(raw) });
  }
  return mutations;
}

/** Populate the temporary Device Agent before Angular initializes workbench stores. */
export async function prepareSampleWorkbenchDesktop(
  bridge: DesktopSampleWorkbenchBridge,
  storage: SampleStorage,
  dataset: SampleDataset,
  signal: AbortSignal,
): Promise<(Provider | EnvironmentProviders)[]> {
  const changes: AgentAppliedChange[][] = [];
  let adopt: ((batch: readonly AgentAppliedChange[]) => void) | undefined;
  const off = bridge.onApplied((batch) => {
    if (adopt) adopt(batch);
    else changes.push([...batch]);
  });
  try {
    signal.throwIfAborted();
    let boot = await bridge.hydrate();
    if (boot.status !== 'ready' || !boot.device) throw new Error('The temporary workbench store is unavailable.');
    if (storage.local.getItem(SAMPLE_WORKBENCH_SEEDED) !== '1') {
      const groups = new Map<string, EntityCommit[]>();
      await seedSampleWorkbench(storage.local, storage.session, dataset, signal, {
        deviceId: boot.device.deviceId,
        add(record) {
          const group = groups.get(record.entityType);
          if (group) group.push(record);
          else groups.set(record.entityType, [record]);
        },
      });
      for (const records of groups.values()) {
        for (let i = 0; i < records.length; i += IMPORT_CHUNK) {
          signal.throwIfAborted();
          const result = await bridge.importEntities(records.slice(i, i + IMPORT_CHUNK));
          if (!result.ok) throw new Error(result.error);
          if (result.backpressure) throw new Error('The temporary workbench sync queue is full.');
        }
      }
      const values = seedKv(storage.local);
      if (values.length) {
        signal.throwIfAborted();
        const result = await bridge.commitKv(values);
        if (!result.ok) throw new Error(result.error);
      }
      signal.throwIfAborted();
      await bridge.publish();
      boot = await bridge.hydrate();
      if (boot.status !== 'ready' || !boot.device) throw new Error('The temporary workbench store is unavailable.');
      storage.local.setItem(SAMPLE_WORKBENCH_SEEDED, '1');
      await storage.flush();
    }
    signal.throwIfAborted();
    const backend = createDeviceKvBackend(boot, bridge, {
      immediate: (namespace, key) => findSettingDefinition(namespace, key)?.journal === true,
    });
    installLocalBackend(backend);
    return [
      provideBootSnapshot({ boot }),
      { provide: ENTITY_STORE, useFactory: (): EntityStore => {
        const persistence = inject(PersistenceService);
        const registry = inject(RemoteEntityRegistry);
        return {
          collection: (codec, legacy, options) => {
            if (!SHARED_RECORD_TYPES.has(codec.entityType)) return createBrowserEntityCollection(persistence, codec, legacy, options?.context);
            const collection = createDeviceEntityCollection({ codec, legacy, options, boot, bridge, persist: true });
            registry.register(codec.entityType, collection);
            return collection;
          },
        };
      } },
      provideAppInitializer(() => {
        const remote = inject(RemoteChangesService);
        adopt = (batch) => remote.apply(batch);
        for (const batch of changes) adopt(batch);
        changes.length = 0;
        inject(DestroyRef).onDestroy(() => { off(); backend.dispose(); });
      }),
    ];
  } catch (error) {
    off();
    throw error;
  }
}
