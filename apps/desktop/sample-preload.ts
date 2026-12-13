import { contextBridge, ipcRenderer } from 'electron';
import type { DesktopSampleSessionBridge } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import { saveSphereRendererBridge } from './device-store/savesphere-renderer-bridge';
import { sampleWorkbenchRendererBridge } from './sample-workbench-renderer';

const bridge: DesktopSampleSessionBridge = {
  ready: (error) => ipcRenderer.invoke('dude:sample:ready', error),
  metadata: () => ipcRenderer.invoke('dude:sample:metadata'),
  discard: () => ipcRenderer.invoke('dude:sample:discard'),
  restart: (recipe) => ipcRenderer.invoke('dude:sample:restart', recipe),
  openLinkedHub: () => ipcRenderer.invoke('dude:sample:linked'),
  seedDocuments: (updates) => ipcRenderer.invoke('dude:sample:documents', updates),
  savesphere: saveSphereRendererBridge('dude:sample:replica'),
  workbench: sampleWorkbenchRendererBridge(),
};

// The full application bridge is never exposed in either sample window.
contextBridge.exposeInMainWorld('dudeSampleSession', bridge);
