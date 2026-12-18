import { ipcRenderer } from 'electron';
import type { DesktopVaultBridge } from '@dude-devtools/contracts/shared/models/platform-bridge.model';

/**
 * `window.dude.savesphereVault` (32-SS5, Milestone 1043): typed functions only, one per channel of `VAULT_REQUESTS` in `savesphere-vault-ipc.ts` (a spec pins the two lists equal). The preload holds no state, no
 * secret and no generic `invoke`: a password or a value passes through a call and is not kept.
 */
export function saveSphereVaultRendererBridge(): DesktopVaultBridge {
  return {
    status: () => ipcRenderer.invoke('dude:savesphereVault:status'),
    unlock: (p) => ipcRenderer.invoke('dude:savesphereVault:unlock', p),
    lock: () => ipcRenderer.invoke('dude:savesphereVault:lock'),
    list: (p) => ipcRenderer.invoke('dude:savesphereVault:list', p),
    get: (p) => ipcRenderer.invoke('dude:savesphereVault:get', p),
    create: (p) => ipcRenderer.invoke('dude:savesphereVault:create', p),
    update: (p) => ipcRenderer.invoke('dude:savesphereVault:update', p),
    trash: (p) => ipcRenderer.invoke('dude:savesphereVault:trash', p),
    restore: (p) => ipcRenderer.invoke('dude:savesphereVault:restore', p),
    copy: (p) => ipcRenderer.invoke('dude:savesphereVault:copy', p),
    onStateChanged: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, status: Parameters<typeof callback>[0]) => callback(status);
      ipcRenderer.on('dude:savesphereVault:stateChanged', listener);
      return () => ipcRenderer.removeListener('dude:savesphereVault:stateChanged', listener);
    },
  };
}
