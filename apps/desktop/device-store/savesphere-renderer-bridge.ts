import { ipcRenderer, webUtils } from 'electron';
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
    listItemTypes: (p) => ipcRenderer.invoke(`${namespace}:types:list`, p ?? {}),
    listPropertyDefs: (p) => ipcRenderer.invoke(`${namespace}:properties:defs`, p),
    listItemProperties: (p) => ipcRenderer.invoke(`${namespace}:properties:list`, p),
    setProperty: (p) => ipcRenderer.invoke(`${namespace}:properties:set`, p),
    clearProperty: (p) => ipcRenderer.invoke(`${namespace}:properties:clear`, p),
    completeTask: (p) => ipcRenderer.invoke(`${namespace}:tasks:complete`, p),
    undoCompleteTask: (p) => ipcRenderer.invoke(`${namespace}:tasks:undoComplete`, p),
    skipTask: (p) => ipcRenderer.invoke(`${namespace}:tasks:skip`, p),
    undoSkipTask: (p) => ipcRenderer.invoke(`${namespace}:tasks:undoSkip`, p),
    taskAgenda: (p) => ipcRenderer.invoke(`${namespace}:tasks:agenda`, p ?? {}),
    listTaskCompletions: (p) => ipcRenderer.invoke(`${namespace}:tasks:completions`, p),
    createReminder: (p) => ipcRenderer.invoke(`${namespace}:reminders:create`, p),
    updateReminder: (p) => ipcRenderer.invoke(`${namespace}:reminders:update`, p),
    deleteReminder: (p) => ipcRenderer.invoke(`${namespace}:reminders:delete`, p),
    listReminders: (p) => ipcRenderer.invoke(`${namespace}:reminders:list`, p ?? {}),
    dueReminders: () => ipcRenderer.invoke(`${namespace}:reminders:due`),
    openJournal: (p) => ipcRenderer.invoke(`${namespace}:journal:open`, p),
    listJournalEntries: (p) => ipcRenderer.invoke(`${namespace}:journal:entries`, p),
    journalOnThisDay: (p) => ipcRenderer.invoke(`${namespace}:journal:onThisDay`, p),
    listDecks: (p) => ipcRenderer.invoke(`${namespace}:cards:decks`, p ?? {}),
    cardQueue: (p) => ipcRenderer.invoke(`${namespace}:cards:queue`, p ?? {}),
    reviewCard: (p) => ipcRenderer.invoke(`${namespace}:cards:review`, p),
    undoCardReview: (p) => ipcRenderer.invoke(`${namespace}:cards:undoReview`, p),
    setResurface: (p) => ipcRenderer.invoke(`${namespace}:resurface:set`, p),
    listComments: (p) => ipcRenderer.invoke(`${namespace}:comments:list`, p),
    createComment: (p) => ipcRenderer.invoke(`${namespace}:comments:create`, p),
    replyToComment: (p) => ipcRenderer.invoke(`${namespace}:comments:reply`, p),
    resolveComment: (p) => ipcRenderer.invoke(`${namespace}:comments:setResolved`, p),
    editComment: (p) => ipcRenderer.invoke(`${namespace}:comments:edit`, p),
    deleteComment: (p) => ipcRenderer.invoke(`${namespace}:comments:delete`, p),
    listShareMarks: (p) => ipcRenderer.invoke(`${namespace}:marks:list`, p),
    uploadAttachmentPiece: (file, uploadId) => {
      // The path is resolved HERE from a real File (which cannot be forged); the renderer never supplies one.
      let path = '';
      try { path = webUtils.getPathForFile(file as File); } catch { /* not a real file: refused by main */ }
      return ipcRenderer.invoke(`${namespace}:attach:piece`, { path, mime: (file as File).type, ...(uploadId === undefined ? {} : { uploadId }) });
    },
    addAttachment: (p) => ipcRenderer.invoke(`${namespace}:attachments:add`, p),
    resolveReview: (p) => ipcRenderer.invoke(`${namespace}:items:resolveReview`, p),
    createCollection: (p) => ipcRenderer.invoke(`${namespace}:collections:create`, p),
    updateCollection: (p) => ipcRenderer.invoke(`${namespace}:collections:update`, p),
    setCollectionTrashed: (p) => ipcRenderer.invoke(`${namespace}:collections:setTrashed`, p),
    createLink: (p) => ipcRenderer.invoke(`${namespace}:links:create`, p),
    updateLink: (p) => ipcRenderer.invoke(`${namespace}:links:update`, p),
    removeLink: (p) => ipcRenderer.invoke(`${namespace}:links:remove`, p),
    listInbox: (p) => ipcRenderer.invoke(`${namespace}:inbox:list`, p ?? {}),
    inboxCount: () => ipcRenderer.invoke(`${namespace}:inbox:count`),
    triageInbox: (p) => ipcRenderer.invoke(`${namespace}:inbox:triage`, p),
    listLinks: (p) => ipcRenderer.invoke(`${namespace}:links:list`, p),
    graphLocal: (p) => ipcRenderer.invoke(`${namespace}:graph:local`, p),
    graphGlobal: (p) => ipcRenderer.invoke(`${namespace}:graph:global`, p),
    listBacklinks: (p) => ipcRenderer.invoke(`${namespace}:backlinks:list`, p),
    listAttachments: (p) => ipcRenderer.invoke(`${namespace}:attachments:list`, p),
    createItem: (p) => ipcRenderer.invoke(`${namespace}:items:create`, p ?? {}),
    ensureAnnotationLayer: (p) => ipcRenderer.invoke(`${namespace}:annotations:ensure`, p),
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
    notifyStatus: () => ipcRenderer.invoke(`${namespace}:notify:status`),
    onNotifyOpen: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, path: unknown) => { if (typeof path === 'string') callback(path); };
      ipcRenderer.on(`${namespace}:notify:open`, listener);
      return () => ipcRenderer.removeListener(`${namespace}:notify:open`, listener);
    },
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
