import { ipcRenderer } from 'electron';
import type { AgentAppliedChange } from '@dude-devtools/contracts';
import type { DesktopSampleWorkbenchBridge } from '@dude-devtools/contracts/shared/models/sample-workbench-bridge.model';

const CHANNEL = 'dude:sample:workbench:';

export function sampleWorkbenchRendererBridge(): DesktopSampleWorkbenchBridge {
  return {
    hydrate: () => ipcRenderer.invoke(CHANNEL + 'hydrate'),
    publish: () => ipcRenderer.invoke(CHANNEL + 'publish'),
    commitKv: (mutations) => ipcRenderer.invoke(CHANNEL + 'commitKv', mutations),
    commitKvNoWait: (mutations) => { void ipcRenderer.invoke(CHANNEL + 'commitKv', mutations).catch(() => undefined); },
    onFlushRequest: () => () => undefined,
    commitEntity: (commit) => ipcRenderer.invoke(CHANNEL + 'commitEntity', commit),
    importEntities: (commits) => ipcRenderer.invoke(CHANNEL + 'importEntities', commits),
    onApplied(listener) {
      const receive = (_event: Electron.IpcRendererEvent, changes: AgentAppliedChange[]) => listener(changes);
      ipcRenderer.on(CHANNEL + 'applied', receive);
      return () => ipcRenderer.removeListener(CHANNEL + 'applied', receive);
    },
  };
}
