import { ipcRenderer } from 'electron';
import type { DesktopSaveSphereBridge } from '@dude-devtools/contracts/shared/models/platform-bridge.model';

export function saveSphereRendererBridge(namespace = 'dude:savesphere'): DesktopSaveSphereBridge {
  return {
    status: () => ipcRenderer.invoke(`${namespace}:status`),
    enable: (p) => ipcRenderer.invoke(`${namespace}:enable`, p ?? {}),
    confirm: (p) => ipcRenderer.invoke(`${namespace}:confirm`, p ?? {}),
    disable: () => ipcRenderer.invoke(`${namespace}:disable`),
    wipe: (p) => ipcRenderer.invoke(`${namespace}:wipe`, p ?? {}),
    getBudget: () => ipcRenderer.invoke(`${namespace}:budget:get`),
    setBudget: (p) => ipcRenderer.invoke(`${namespace}:budget:set`, p),
    syncNow: () => ipcRenderer.invoke(`${namespace}:syncNow`),
    listItems: (p) => ipcRenderer.invoke(`${namespace}:items:list`, p ?? {}),
    getItem: (p) => ipcRenderer.invoke(`${namespace}:items:get`, p),
    searchItems: (p) => ipcRenderer.invoke(`${namespace}:items:search`, p),
    listNeedsReview: (p) => ipcRenderer.invoke(`${namespace}:items:needsReview`, p ?? {}),
    listTags: () => ipcRenderer.invoke(`${namespace}:tags:list`),
    listCollections: (p) => ipcRenderer.invoke(`${namespace}:collections:list`, p ?? {}),
    listCollectionMembers: (p) => ipcRenderer.invoke(`${namespace}:collections:members`, p),
    countCollectionMembers: () => ipcRenderer.invoke(`${namespace}:collections:counts`),
    listViews: (p) => ipcRenderer.invoke(`${namespace}:views:list`, p ?? {}),
    listSavedSearches: (p) => ipcRenderer.invoke(`${namespace}:savedSearches:list`, p ?? {}),
    evaluateView: (p) => ipcRenderer.invoke(`${namespace}:views:evaluate`, p),
    evaluateSavedSearch: (p) => ipcRenderer.invoke(`${namespace}:savedSearches:evaluate`, p),
    evaluateQuery: (p) => ipcRenderer.invoke(`${namespace}:query:evaluate`, p),
    listLinks: (p) => ipcRenderer.invoke(`${namespace}:links:list`, p),
    listBacklinks: (p) => ipcRenderer.invoke(`${namespace}:backlinks:list`, p),
    listAttachments: (p) => ipcRenderer.invoke(`${namespace}:attachments:list`, p),
    createItem: (p) => ipcRenderer.invoke(`${namespace}:items:create`, p ?? {}),
    editItem: (p) => ipcRenderer.invoke(`${namespace}:items:edit`, p),
    trashItem: (p) => ipcRenderer.invoke(`${namespace}:items:trash`, p),
    restoreItem: (p) => ipcRenderer.invoke(`${namespace}:items:restore`, p),
    readDoc: (p) => ipcRenderer.invoke(`${namespace}:doc:read`, p),
    appendDocUpdate: (p) => ipcRenderer.invoke(`${namespace}:doc:append`, p),
    setDerived: (p) => ipcRenderer.invoke(`${namespace}:doc:setDerived`, p),
    listStaleDerived: () => ipcRenderer.invoke(`${namespace}:doc:stale`),
    getSaveStates: (p) => ipcRenderer.invoke(`${namespace}:saveStates`, p ?? {}),
    listOps: (p) => ipcRenderer.invoke(`${namespace}:ops:list`, p ?? {}),
    dismissOp: (p) => ipcRenderer.invoke(`${namespace}:ops:dismiss`, p),
    readAttachment: (p) => ipcRenderer.invoke(`${namespace}:attachments:read`, p),
    onStatusChanged: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, status: Parameters<typeof callback>[0]) => callback(status);
      ipcRenderer.on(`${namespace}:statusChanged`, listener);
      return () => ipcRenderer.removeListener(`${namespace}:statusChanged`, listener);
    },
    onChanged: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, change: Parameters<typeof callback>[0]) => callback(change);
      ipcRenderer.on(`${namespace}:changed`, listener);
      return () => ipcRenderer.removeListener(`${namespace}:changed`, listener);
    },
  };
}
