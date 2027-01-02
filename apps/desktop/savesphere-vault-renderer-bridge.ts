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
    activity: () => ipcRenderer.invoke('dude:savesphereVault:activity'),
    list: (p) => ipcRenderer.invoke('dude:savesphereVault:list', p),
    get: (p) => ipcRenderer.invoke('dude:savesphereVault:get', p),
    create: (p) => ipcRenderer.invoke('dude:savesphereVault:create', p),
    update: (p) => ipcRenderer.invoke('dude:savesphereVault:update', p),
    trash: (p) => ipcRenderer.invoke('dude:savesphereVault:trash', p),
    restore: (p) => ipcRenderer.invoke('dude:savesphereVault:restore', p),
    copy: (p) => ipcRenderer.invoke('dude:savesphereVault:copy', p),
    listFiles: (p) => ipcRenderer.invoke('dude:savesphereVault:listFiles', p),
    beginFile: (p) => ipcRenderer.invoke('dude:savesphereVault:beginFile', p),
    putFileChunk: (p) => ipcRenderer.invoke('dude:savesphereVault:putFileChunk', p),
    completeFile: (p) => ipcRenderer.invoke('dude:savesphereVault:completeFile', p),
    getFileChunk: (p) => ipcRenderer.invoke('dude:savesphereVault:getFileChunk', p),
    previewFileDelete: (p) => ipcRenderer.invoke('dude:savesphereVault:previewFileDelete', p),
    deleteFile: (p) => ipcRenderer.invoke('dude:savesphereVault:deleteFile', p),
    search: (p) => ipcRenderer.invoke('dude:savesphereVault:search', p),
    listRevisions: (p) => ipcRenderer.invoke('dude:savesphereVault:listRevisions', p),
    getRevision: (p) => ipcRenderer.invoke('dude:savesphereVault:getRevision', p),
    openSaveFile: (p) => ipcRenderer.invoke('dude:savesphereVault:openSaveFile', p),
    writeSaveFile: (p) => ipcRenderer.invoke('dude:savesphereVault:writeSaveFile', p),
    closeSaveFile: (p) => ipcRenderer.invoke('dude:savesphereVault:closeSaveFile', p),
    abortSaveFile: (p) => ipcRenderer.invoke('dude:savesphereVault:abortSaveFile', p),
    onStateChanged: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, status: Parameters<typeof callback>[0]) => callback(status);
      ipcRenderer.on('dude:savesphereVault:stateChanged', listener);
      return () => ipcRenderer.removeListener('dude:savesphereVault:stateChanged', listener);
    },
  };
}
