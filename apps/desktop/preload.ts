import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { PlatformBridge, FileWatchEvent, DesktopOpenItem } from "@dude-devtools/contracts/shared/models/platform-bridge.model";
import type { CaptureStatus } from "@dude-devtools/contracts";
import { saveSphereRendererBridge } from './device-store/savesphere-renderer-bridge';
import { saveSphereVaultRendererBridge } from './savesphere-vault-renderer-bridge';

// A static flag baked in at preload time from `additionalArguments` (`main.ts`'s `createWindow`),
// the same way `platform.isDesktop` below is a plain literal rather than an IPC round-trip.
const wasRestoredAfterCrash = process.argv.includes('--dude-was-restored-after-crash=true');

const bridge: PlatformBridge = {
  sampleData: {
    availability: () => ipcRenderer.invoke('dude:sample:availability'),
    launch: (requestId, mode, recipe) => ipcRenderer.invoke('dude:sample:launch', requestId, mode, recipe),
    cancel: (requestId) => ipcRenderer.invoke('dude:sample:cancel', requestId),
    onProgress: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, requestId: string, message: string) => callback(requestId, message);
      ipcRenderer.on('dude:sample:progress', listener);
      return () => ipcRenderer.removeListener('dude:sample:progress', listener);
    },
  },
  preferences: {
    get: () => ipcRenderer.invoke('dude:preferences:get'),
    set: (patch) => ipcRenderer.invoke('dude:preferences:set', patch),
    displays: () => ipcRenderer.invoke('dude:preferences:displays'),
    setupRequest: () => ipcRenderer.invoke('dude:preferences:setupRequest'),
  },
  open: {
    ready: () => ipcRenderer.send('dude:open:ready'),
    pickFile: () => ipcRenderer.invoke('dude:open:pickFile'),
    getPathForFile: (file) => webUtils.getPathForFile(file as File),
    enqueuePath: (path) => ipcRenderer.invoke('dude:open:enqueuePath', path),
    reopen: (path) => ipcRenderer.invoke('dude:open:reopen', path),
    onItem: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, item: DesktopOpenItem) => callback(item);
      ipcRenderer.on('dude:open:item', listener);
      return () => ipcRenderer.removeListener('dude:open:item', listener);
    },
  },
  deepLink: {
    ready: () => ipcRenderer.send('dude:deepLink:ready'),
    onItem: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, url: string) => callback(url);
      ipcRenderer.on('dude:deepLink:item', listener);
      return () => ipcRenderer.removeListener('dude:deepLink:item', listener);
    },
  },
  external: {
    open: (url) => ipcRenderer.invoke('dude:external:open', url),
  },
  deviceInfo: {
    osFacts: () => ipcRenderer.invoke('dude:deviceInfo:osFacts'),
  },
  store: {
    hydrate: () => ipcRenderer.invoke('dude:store:hydrate'),
    commitKv: (mutations) => ipcRenderer.invoke('dude:store:kv:commit', mutations),
    commitKvNoWait: (mutations) => ipcRenderer.send('dude:store:kv:commitNoWait', mutations),
    commitEntity: (commit) => ipcRenderer.invoke('dude:store:entity:commit', commit),
    importEntities: (commits) => ipcRenderer.invoke('dude:store:entity:importMany', commits),
    status: () => ipcRenderer.invoke('dude:store:status'),
    retry: () => ipcRenderer.invoke('dude:store:retry'),
    reset: {
      preview: (kind, options) => ipcRenderer.invoke('dude:store:reset:preview', kind, options),
      apply: (request) => ipcRenderer.invoke('dude:store:reset:apply', request),
    },
    recovery: {
      // No argument is forwarded: main alone chooses the folder.
      openFolder: () => ipcRenderer.invoke('dude:store:recovery:openFolder'),
      quarantinePreview: () => ipcRenderer.invoke('dude:store:recovery:quarantinePreview'),
      quarantineApply: (token) => ipcRenderer.invoke('dude:store:recovery:quarantineApply', token),
    },
    history: {
      add: (entry) => ipcRenderer.invoke('dude:store:history:add', entry),
      list: (query) => ipcRenderer.invoke('dude:store:history:list', query),
      get: (id) => ipcRenderer.invoke('dude:store:history:get', id),
      remove: (id) => ipcRenderer.invoke('dude:store:history:remove', id),
      clear: () => ipcRenderer.invoke('dude:store:history:clear'),
      clearTool: (toolId) => ipcRenderer.invoke('dude:store:history:clearTool', toolId),
    },
    network: {
      add: (run) => ipcRenderer.invoke('dude:store:network:add', run),
      list: (query) => ipcRenderer.invoke('dude:store:network:list', query),
      get: (id) => ipcRenderer.invoke('dude:store:network:get', id),
      remove: (id) => ipcRenderer.invoke('dude:store:network:remove', id),
      clear: () => ipcRenderer.invoke('dude:store:network:clear'),
    },
    onFlushRequest: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, id: number) => {
        void Promise.resolve().then(callback).catch(() => undefined).finally(() => ipcRenderer.send('dude:store:flushed', id));
      };
      ipcRenderer.on('dude:store:flush', listener);
      return () => ipcRenderer.removeListener('dude:store:flush', listener);
    },
    onHealth: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, health: Parameters<typeof callback>[0]) => callback(health);
      ipcRenderer.on('dude:store:health', listener);
      return () => ipcRenderer.removeListener('dude:store:health', listener);
    },
  },
  device: {
    get: () => ipcRenderer.invoke('dude:device:get'),
    rename: (displayName) => ipcRenderer.invoke('dude:device:rename', displayName),
    agentStatus: () => ipcRenderer.invoke('dude:device:agentStatus'),
    setAgentAutostart: (enabled) => ipcRenderer.invoke('dude:device:setAgentAutostart', enabled),
    stopAgent: () => ipcRenderer.invoke('dude:device:stopAgent'),
    startAgent: () => ipcRenderer.invoke('dude:device:startAgent'),
  },
  saveSpherePackage: {
    pickImport: () => ipcRenderer.invoke('dude:saveSpherePackage:pickImport'),
    uploadImportPiece: (handle) => ipcRenderer.invoke('dude:saveSpherePackage:uploadImportPiece', handle),
    pickExportDestination: (jobId) => ipcRenderer.invoke('dude:saveSpherePackage:pickExportDestination', jobId),
    saveExportPiece: (handle) => ipcRenderer.invoke('dude:saveSpherePackage:saveExportPiece', handle),
    release: (handle) => ipcRenderer.invoke('dude:saveSpherePackage:release', handle),
  },
  owner: {
    call: (op, params) => ipcRenderer.invoke('dude:owner:call', op, params),
    stepUp: (password) => ipcRenderer.invoke('dude:owner:stepUp', password),
    saveDeck: (request) => ipcRenderer.invoke('dude:owner:saveDeck', request),
  },
  hub: {
    status: () => ipcRenderer.invoke('dude:hub:status'),
    probeLocal: (a) => ipcRenderer.invoke('dude:hub:probeLocal', a),
    reachabilityEcho: (a) => ipcRenderer.invoke('dude:hub:reachabilityEcho', a),
    enroll: (a) => ipcRenderer.invoke('dude:hub:enroll', a),
    reconnect: (a) => ipcRenderer.invoke('dude:hub:reconnect', a),
    unenroll: (a) => ipcRenderer.invoke('dude:hub:unenroll', a),
    ownerStatus: () => ipcRenderer.invoke('dude:hub:owner:status'),
    ownerSignIn: (a) => ipcRenderer.invoke('dude:hub:owner:signIn', a),
    ownerSignOut: () => ipcRenderer.invoke('dude:hub:owner:signOut'),
    listDevices: () => ipcRenderer.invoke('dude:hub:owner:listDevices'),
    syncSummary: () => ipcRenderer.invoke('dude:hub:owner:syncSummary'),
    presence: () => ipcRenderer.invoke('dude:hub:owner:presence'),
    diagnostics: () => ipcRenderer.invoke('dude:hub:owner:diagnostics'),
    agentDiagnostics: () => ipcRenderer.invoke('dude:hub:agentDiagnostics'),
    createPairingCode: (a, b) => ipcRenderer.invoke('dude:hub:owner:createPairingCode', ...(b === undefined ? [a] : [a, b])),
    backupStatus: () => ipcRenderer.invoke('dude:hub:owner:backupStatus'),
    provisioningStatus: () => ipcRenderer.invoke('dude:hub:owner:provisioningStatus'),
    renameDevice: (a, b) => ipcRenderer.invoke('dude:hub:owner:renameDevice', a, b),
    revokeDevicePreview: (a) => ipcRenderer.invoke('dude:hub:owner:revokeDevicePreview', a),
    revokeDevice: (a, b) => ipcRenderer.invoke('dude:hub:owner:revokeDevice', a, b),
    setRecoveryTrust: (a, b, c) => ipcRenderer.invoke('dude:hub:owner:setRecoveryTrust', a, b, c),
    setNotificationsAccess: (a, b) => ipcRenderer.invoke('dude:hub:owner:setNotificationsAccess', a, b),
    listSessions: () => ipcRenderer.invoke('dude:hub:owner:listSessions'),
    revokeSession: (a) => ipcRenderer.invoke('dude:hub:owner:revokeSession', a),
    revokeAllPreview: () => ipcRenderer.invoke('dude:hub:owner:revokeAllPreview'),
    revokeAll: (a) => ipcRenderer.invoke('dude:hub:owner:revokeAll', a),
    listAudit: (a) => ipcRenderer.invoke('dude:hub:owner:listAudit', a),
    listSecurityAlerts: () => ipcRenderer.invoke('dude:hub:owner:listSecurityAlerts'),
    markSecurityAlertsSeen: (a) => ipcRenderer.invoke('dude:hub:owner:markSecurityAlertsSeen', a),
    recoveryCodesPreview: () => ipcRenderer.invoke('dude:hub:owner:recoveryCodesPreview'),
    regenerateRecoveryCodes: (a) => ipcRenderer.invoke('dude:hub:owner:regenerateRecoveryCodes', a),
    changePassword: (a, b) => ipcRenderer.invoke('dude:hub:owner:changePassword', a, b),
    listJobs: () => ipcRenderer.invoke('dude:hub:owner:jobs'),
    saveSphereTrashSummary: () => ipcRenderer.invoke('dude:hub:owner:saveSphereTrashSummary'),
    saveSpherePurgePreview: (a) => ipcRenderer.invoke('dude:hub:owner:saveSpherePurgePreview', ...(a === undefined ? [] : [a])),
    saveSpherePurge: (a, b) => ipcRenderer.invoke('dude:hub:owner:saveSpherePurge', ...(b === undefined ? [a] : [a, b])),
    listNotifications: () => ipcRenderer.invoke('dude:hub:notifications:list'),
    markNotificationsRead: (a) => ipcRenderer.invoke('dude:hub:notifications:markRead', a),
    dismissNotification: (a) => ipcRenderer.invoke('dude:hub:notifications:dismiss', a),
    listCollabRooms: () => ipcRenderer.invoke('dude:hub:collab:rooms:list'),
    createCollabRoom: (a) => ipcRenderer.invoke('dude:hub:collab:rooms:create', a),
    keepCollabRoom: (a, b) => ipcRenderer.invoke('dude:hub:collab:rooms:keep', a, b),
    listCollabDocuments: () => ipcRenderer.invoke('dude:hub:collab:documents:list'),
    deleteCollabDocument: (a) => ipcRenderer.invoke('dude:hub:collab:documents:delete', a),
    listCollabHistory: (a) => ipcRenderer.invoke('dude:hub:collab:history:list', a),
    getCollabSnapshot: (a) => ipcRenderer.invoke('dude:hub:collab:history:get', a),
    restoreCollabSnapshot: (a) => ipcRenderer.invoke('dude:hub:collab:history:restore', a),
    recoverOwner: (a) => ipcRenderer.invoke('dude:hub:recoverOwner', a),
    localHubInfo: () => ipcRenderer.invoke('dude:hub:localHubInfo'),
    setupLocalHub: (a) => ipcRenderer.invoke('dude:hub:setupLocalHub', a),
    updateLocalHub: () => ipcRenderer.invoke('dude:hub:updateLocalHub'),
    hubServiceState: () => ipcRenderer.invoke('dude:hub:hubServiceState'),
    startHubService: () => ipcRenderer.invoke('dude:hub:startHubService'),
    provisionOpen: () => ipcRenderer.invoke('dude:hub:provisionOpen'),
    provisionStep: (a) => ipcRenderer.invoke('dude:hub:provisionStep', a),
    provisionChooseBackupFolder: () => ipcRenderer.invoke('dude:hub:provisionChooseBackupFolder'),
    provisionClose: () => ipcRenderer.invoke('dude:hub:provisionClose'),
    onProvisionProgress: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, progress: Parameters<typeof callback>[0]) => callback(progress);
      ipcRenderer.on('dude:hub:provisionProgress', listener);
      return () => ipcRenderer.removeListener('dude:hub:provisionProgress', listener);
    },
    openWeb: () => ipcRenderer.invoke('dude:hub:openWeb'),
    rootCertificatePreview: () => ipcRenderer.invoke('dude:hub:rootCertificate:preview'),
    installRootCertificate: (a) => ipcRenderer.invoke('dude:hub:rootCertificate:install', a),
    onStatusChanged: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, status: Parameters<typeof callback>[0]) => callback(status);
      ipcRenderer.on('dude:hub:statusChanged', listener);
      return () => ipcRenderer.removeListener('dude:hub:statusChanged', listener);
    },
    onViewChanged: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, topic: Parameters<typeof callback>[0]) => callback(topic);
      ipcRenderer.on('dude:hub:viewChanged', listener);
      return () => ipcRenderer.removeListener('dude:hub:viewChanged', listener);
    },
    onNotification: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, notification: Parameters<typeof callback>[0]) => callback(notification);
      ipcRenderer.on('dude:hub:notification', listener);
      return () => ipcRenderer.removeListener('dude:hub:notification', listener);
    },
    onOpenNotifications: (callback) => {
      const listener = () => callback();
      ipcRenderer.on('dude:hub:openNotifications', listener);
      return () => ipcRenderer.removeListener('dude:hub:openNotifications', listener);
    },
  },
  sync: {
    status: () => ipcRenderer.invoke('dude:sync:status'),
    setCategories: (a) => ipcRenderer.invoke('dude:sync:setCategories', a),
    setPaused: (a) => ipcRenderer.invoke('dude:sync:setPaused', a),
    syncNow: () => ipcRenderer.invoke('dude:sync:now'),
    listConflicts: () => ipcRenderer.invoke('dude:sync:conflicts:list'),
    resolveConflict: (a, b) => ipcRenderer.invoke('dude:sync:conflicts:resolve', a, b),
    listQuarantined: () => ipcRenderer.invoke('dude:sync:quarantine:list'),
    retryQuarantined: (a) => ipcRenderer.invoke('dude:sync:quarantine:retry', a),
    discardQuarantinedPreview: (a) => ipcRenderer.invoke('dude:sync:quarantine:discardPreview', a),
    discardQuarantined: (a, b) => ipcRenderer.invoke('dude:sync:quarantine:discard', a, b),
    exportQuarantined: () => ipcRenderer.invoke('dude:sync:quarantine:export'),
    firstSyncPreview: () => ipcRenderer.invoke('dude:sync:firstSync:preview'),
    firstSyncApply: (a, b, c) => ipcRenderer.invoke('dude:sync:firstSync:apply', a, b, c),
    standalonePreview: () => ipcRenderer.invoke('dude:sync:standalone:preview'),
    standaloneApply: (a, b) => ipcRenderer.invoke('dude:sync:standalone:apply', a, b),
    onStatusChanged: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, status: Parameters<typeof callback>[0]) => callback(status);
      ipcRenderer.on('dude:sync:statusChanged', listener);
      return () => ipcRenderer.removeListener('dude:sync:statusChanged', listener);
    },
    onApplied: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, changes: Parameters<typeof callback>[0]) => callback(changes);
      ipcRenderer.on('dude:sync:applied', listener);
      return () => ipcRenderer.removeListener('dude:sync:applied', listener);
    },
  },
  appearance: {
    setNative: (mode, background, attributes) => ipcRenderer.invoke('dude:appearance:set', { mode, background, ...(attributes ? { attributes } : {}) }),
  },
  standby: {
    status: () => ipcRenderer.invoke('dude:standby:status'),
    pullNow: () => ipcRenderer.invoke('dude:standby:pullNow'),
    chooseFolder: () => ipcRenderer.invoke('dude:standby:chooseFolder'),
  },
  savesphere: saveSphereRendererBridge(),
  presence: {
    setActivity: (activity) => ipcRenderer.invoke('dude:presence:setActivity', activity),
  },
  collabHub: {
    open: () => ipcRenderer.invoke('dude:collab-hub:open'),
    send: (frame) => ipcRenderer.invoke('dude:collab-hub:send', frame),
    close: () => ipcRenderer.invoke('dude:collab-hub:close'),
    onFrame: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, frame: Parameters<typeof callback>[0]) => callback(frame);
      ipcRenderer.on('dude:collab-hub:frame', listener);
      return () => ipcRenderer.removeListener('dude:collab-hub:frame', listener);
    },
    onState: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, state: Parameters<typeof callback>[0]) => callback(state);
      ipcRenderer.on('dude:collab-hub:state', listener);
      return () => ipcRenderer.removeListener('dude:collab-hub:state', listener);
    },
  },
  menu: {
    ready: () => ipcRenderer.send('dude:menu:ready'),
    setToolMenuData: (tools) => ipcRenderer.invoke('dude:menu:setToolMenuData', tools),
    onAction: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, action: string) => callback(action);
      ipcRenderer.on('dude:menu:action', listener);
      return () => ipcRenderer.removeListener('dude:menu:action', listener);
    },
  },
  // Desktop capture (32-SS3, Milestone 901). `submit` takes the dropped `File` objects and resolves their paths HERE with `webUtils.getPathForFile` (a `File` cannot be forged); the
  // renderer never supplies a path string, and main parses and re-validates the request before the Device Agent stages anything.
  capture: {
    submit: (draft, files) => {
      const paths: string[] = [];
      for (const file of files ?? []) {
        try { const path = webUtils.getPathForFile(file as File); if (path) paths.push(path); } catch { /* not a real file: skipped */ }
      }
      return ipcRenderer.invoke('dude:savesphere:capture:submit', { ...draft, ...(paths.length > 0 ? { paths } : {}) });
    },
    list: (p) => ipcRenderer.invoke('dude:savesphere:capture:list', p ?? {}),
    retry: (p) => ipcRenderer.invoke('dude:savesphere:capture:retry', p),
    discard: (p) => ipcRenderer.invoke('dude:savesphere:capture:discard', p),
    status: () => ipcRenderer.invoke('dude:savesphere:capture:status'),
    onChanged: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, status: CaptureStatus) => callback(status);
      ipcRenderer.on('dude:savesphere:capture:changed', listener);
      return () => ipcRenderer.removeListener('dude:savesphere:capture:changed', listener);
    },
  },
  saveSphereImport: {
    previewFolder: (rootPath) => ipcRenderer.invoke('dude:saveSphereImport:previewFolder', rootPath),
    startFolder: (token) => ipcRenderer.invoke('dude:saveSphereImport:startFolder', token),
  },
  savesphereMirror: {
    status: () => ipcRenderer.invoke('dude:savesphereMirror:status'),
    preview: (params) => ipcRenderer.invoke('dude:savesphereMirror:preview', params),
    confirm: (params) => ipcRenderer.invoke('dude:savesphereMirror:confirm', params),
    revoke: (params) => ipcRenderer.invoke('dude:savesphereMirror:revoke', params),
    pushItem: (payload) => ipcRenderer.invoke('dude:savesphereMirror:pushItem', payload),
    initialSync: (params) => ipcRenderer.invoke('dude:savesphereMirror:initialSync', params),
    takeIncoming: (params) => (params === undefined ? ipcRenderer.invoke('dude:savesphereMirror:takeIncoming') : ipcRenderer.invoke('dude:savesphereMirror:takeIncoming', params)),
    resolveIncoming: (result) => ipcRenderer.invoke('dude:savesphereMirror:resolveIncoming', result),
    listAttention: (params) => ipcRenderer.invoke('dude:savesphereMirror:listAttention', params),
    showConflict: (params) => ipcRenderer.invoke('dude:savesphereMirror:showConflict', params),
    onIncomingReady: (callback) => {
      const listener = () => callback();
      ipcRenderer.on('dude:savesphereMirror:incomingReady', listener);
      return () => ipcRenderer.removeListener('dude:savesphereMirror:incomingReady', listener);
    },
    onStatusChanged: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, status: Parameters<typeof callback>[0]) => callback(status);
      ipcRenderer.on('dude:savesphereMirror:statusChanged', listener);
      return () => ipcRenderer.removeListener('dude:savesphereMirror:statusChanged', listener);
    },
  },
  savesphereVault: saveSphereVaultRendererBridge(),
  savesphereEditor: {
    open: (payload) => ipcRenderer.invoke('dude:savesphereEditor:open', payload),
    stop: (params) => ipcRenderer.invoke('dude:savesphereEditor:stop', params),
    status: () => ipcRenderer.invoke('dude:savesphereEditor:status'),
    takeSaves: () => ipcRenderer.invoke('dude:savesphereEditor:takeSaves'),
    resolveSave: (result) => ipcRenderer.invoke('dude:savesphereEditor:resolveSave', result),
    onSavesReady: (callback) => {
      const listener = () => callback();
      ipcRenderer.on('dude:savesphereEditor:savesReady', listener);
      return () => ipcRenderer.removeListener('dude:savesphereEditor:savesReady', listener);
    },
    onStatusChanged: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, status: Parameters<typeof callback>[0]) => callback(status);
      ipcRenderer.on('dude:savesphereEditor:statusChanged', listener);
      return () => ipcRenderer.removeListener('dude:savesphereEditor:statusChanged', listener);
    },
  },
  quickCapture: {
    open: () => ipcRenderer.invoke('dude:quickCapture:open'),
    getHotkey: () => ipcRenderer.invoke('dude:quickCapture:getHotkey'),
    setHotkey: (accelerator) => ipcRenderer.invoke('dude:quickCapture:setHotkey', accelerator),
  },
  quickLauncher: {
    ready: () => ipcRenderer.send('dude:quickLauncher:ready'),
    onOpen: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, value: { compact: boolean }) => callback(value);
      ipcRenderer.on('dude:quickLauncher:open', listener);
      return () => ipcRenderer.removeListener('dude:quickLauncher:open', listener);
    },
    onDismissed: (callback) => {
      const listener = () => callback();
      ipcRenderer.on('dude:quickLauncher:dismissed', listener);
      return () => ipcRenderer.removeListener('dude:quickLauncher:dismissed', listener);
    },
    dismiss: () => ipcRenderer.invoke('dude:quickLauncher:dismiss'),
    promote: () => ipcRenderer.invoke('dude:quickLauncher:promote'),
    getHotkey: () => ipcRenderer.invoke('dude:quickLauncher:getHotkey'),
    setHotkey: (accelerator) => ipcRenderer.invoke('dude:quickLauncher:setHotkey', accelerator),
  },
  platform: { isDesktop: true, wasRestoredAfterCrash },
  fs: {
    pickDirectory: (defaultPath) => ipcRenderer.invoke('dude:fs:pickDirectory', defaultPath),
    pickFile: (defaultPath) => ipcRenderer.invoke('dude:fs:pickFile', defaultPath),
    pickSavePath: (request) => ipcRenderer.invoke('dude:fs:pickSavePath', request),
    readRange: (rootPath, relativePath, offset, length) => ipcRenderer.invoke('dude:fs:readRange', rootPath, relativePath, offset, length),
    listRemembered: () => ipcRenderer.invoke('dude:fs:listRemembered'),
    remember: (rootPath) => ipcRenderer.invoke('dude:fs:remember', rootPath),
    forget: (rootPath) => ipcRenderer.invoke('dude:fs:forget', rootPath),
    isGranted: (rootPath) => ipcRenderer.invoke('dude:fs:isGranted', rootPath),
    walk: (rootPath) => ipcRenderer.invoke('dude:fs:walk', rootPath),
    readFile: (rootPath, relativePath) => ipcRenderer.invoke('dude:fs:readFile', rootPath, relativePath),
    readdir: (rootPath, relativePath) => ipcRenderer.invoke('dude:fs:readdir', rootPath, relativePath),
    stat: (rootPath, relativePath, followSymlink) => ipcRenderer.invoke('dude:fs:stat', rootPath, relativePath, followSymlink),
  },
  fsJobs: {
    start: (request) => ipcRenderer.invoke('dude:fsjob:start', request),
    cancel: (jobId) => ipcRenderer.invoke('dude:fsjob:cancel', jobId),
    onEvent: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, value: import("@dude-devtools/contracts/fs/fs-types").FsJobEvent) => callback(value);
      ipcRenderer.on('dude:fsjob:event', listener);
      return () => ipcRenderer.removeListener('dude:fsjob:event', listener);
    },
  },
  fsWatch: {
    get: () => ipcRenderer.invoke('dude:fswatch:get'),
    add: (path, folder) => ipcRenderer.invoke('dude:fswatch:add', path, folder),
    update: (id, patch) => ipcRenderer.invoke('dude:fswatch:update', id, patch),
    remove: (id) => ipcRenderer.invoke('dude:fswatch:remove', id),
    setSettings: (patch) => ipcRenderer.invoke('dude:fswatch:setSettings', patch),
    timeline: (query) => ipcRenderer.invoke('dude:fswatch:timeline', query),
    clearTimeline: (id) => ipcRenderer.invoke('dude:fswatch:clearTimeline', id),
    clearContent: (id) => ipcRenderer.invoke('dude:fswatch:clearContent', id),
    content: (id, hash) => ipcRenderer.invoke('dude:fswatch:content', id, hash),
    onChanged: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, state: import("@dude-devtools/contracts/fs/watch-types").FolderWatchState) => callback(state);
      ipcRenderer.on('dude:fswatch:changed', listener);
      return () => ipcRenderer.removeListener('dude:fswatch:changed', listener);
    },
    captureList: () => ipcRenderer.invoke('dude:fswatch:captureList'),
    previewExisting: (id) => ipcRenderer.invoke('dude:fswatch:previewExisting', id),
    importExisting: (id, token) => ipcRenderer.invoke('dude:fswatch:importExisting', id, token),
    getCaptureStatus: (id) => ipcRenderer.invoke('dude:fswatch:captureStatus', id),
    suggestStartAtLogin: () => ipcRenderer.invoke('dude:fswatch:suggestStartAtLogin'),
  },
  fsSnapshots: {
    list: () => ipcRenderer.invoke('dude:fssnap:list'),
    export: (id) => ipcRenderer.invoke('dude:fssnap:export', id),
    import: (json) => ipcRenderer.invoke('dude:fssnap:import', json),
    delete: (id) => ipcRenderer.invoke('dude:fssnap:delete', id),
    compare: (baseId, compareId) => ipcRenderer.invoke('dude:fssnap:compare', baseId, compareId),
  },
  fsMutation: {
    planTrash: (root, paths, tool, title) => ipcRenderer.invoke('dude:fsmut:planTrash', root, paths, tool, title),
    planWriteText: (root, relativePath, text, tool) => ipcRenderer.invoke('dude:fsmut:planWriteText', root, relativePath, text, tool),
    planUndo: (planId) => ipcRenderer.invoke('dude:fsmut:planUndo', planId),
    issueToken: (planId) => ipcRenderer.invoke('dude:fsmut:issueToken', planId),
    apply: (planId, token, options) => ipcRenderer.invoke('dude:fsmut:apply', planId, token, options),
    cancelApply: (planId) => ipcRenderer.invoke('dude:fsmut:cancelApply', planId),
    discard: (planId) => ipcRenderer.invoke('dude:fsmut:discard', planId),
    journal: () => ipcRenderer.invoke('dude:fsmut:journal'),
    getSettings: () => ipcRenderer.invoke('dude:fsmut:getSettings'),
    setSettings: (patch) => ipcRenderer.invoke('dude:fsmut:setSettings', patch),
    purgeBackups: (planId) => ipcRenderer.invoke('dude:fsmut:purgeBackups', planId),
    onProgress: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, value: { planId: string; done: number; total: number }) => callback(value);
      ipcRenderer.on('dude:fsmut:progress', listener);
      return () => ipcRenderer.removeListener('dude:fsmut:progress', listener);
    },
  },
  secrets: {
    status: (purpose) => ipcRenderer.invoke('dude:secrets:status', purpose),
    set: (purpose, value) => ipcRenderer.invoke('dude:secrets:set', purpose, value),
    remove: (purpose) => ipcRenderer.invoke('dude:secrets:remove', purpose),
  },
  ai: {
    getConfig: () => ipcRenderer.invoke('dude:ai:getConfig'),
    setConfig: (config) => ipcRenderer.invoke('dude:ai:setConfig', config),
  },
  llm: {
    isConfigured: () => ipcRenderer.invoke('dude:llm:isConfigured'),
    chat: (request) => ipcRenderer.invoke('dude:llm:chat', request),
  },
  shell: {
    getLaunchOnLogin: () => ipcRenderer.invoke('dude:shell:getLaunchOnLogin'),
    setLaunchOnLogin: (enabled) => ipcRenderer.invoke('dude:shell:setLaunchOnLogin', enabled),
    openDefaultApps: () => ipcRenderer.invoke('dude:shell:openDefaultApps'),
    getFileAssociations: () => ipcRenderer.invoke('dude:shell:getFileAssociations'),
  },
  quickActions: {
    list: () => ipcRenderer.invoke('dude:quickActions:list'),
    run: (actionId) => ipcRenderer.invoke('dude:quickActions:run', actionId),
    setHotkey: (actionId, accelerator) => ipcRenderer.invoke('dude:quickActions:setHotkey', actionId, accelerator),
  },
  smartPaste: {
    ready: () => ipcRenderer.send('dude:smartPaste:ready'),
    onTrigger: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, text: string) => callback(text);
      ipcRenderer.on('dude:smartPaste:trigger', listener);
      return () => ipcRenderer.removeListener('dude:smartPaste:trigger', listener);
    },
    getHotkey: () => ipcRenderer.invoke('dude:smartPaste:getHotkey'),
    setHotkey: (accelerator) => ipcRenderer.invoke('dude:smartPaste:setHotkey', accelerator),
  },
  notifications: {
    show: (title, body) => ipcRenderer.invoke('dude:notifications:show', title, body),
  },
  fileWatch: {
    watch: (rootPath, relativePath, recursive) => ipcRenderer.invoke('dude:fileWatch:watch', rootPath, relativePath, recursive),
    unwatch: (watchId) => ipcRenderer.invoke('dude:fileWatch:unwatch', watchId),
    onEvent: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, message: FileWatchEvent) => callback(message);
      ipcRenderer.on('dude:fileWatch:event', listener);
      return () => ipcRenderer.removeListener('dude:fileWatch:event', listener);
    },
  },
  collab: {
    startSession: () => ipcRenderer.invoke('dude:collab:startSession'),
    stopSession: () => ipcRenderer.invoke('dude:collab:stopSession'),
    participantCount: () => ipcRenderer.invoke('dude:collab:participantCount'),
  },
  network: {
    prepare: (request) => ipcRenderer.invoke('dude:network:prepare', request),
    start: (request, token) => ipcRenderer.invoke('dude:network:start', request, token),
    cancel: (jobId) => ipcRenderer.invoke('dude:network:cancel', jobId),
    adminStatus: () => ipcRenderer.invoke('dude:network:adminStatus'),
    relaunchAsAdmin: () => ipcRenderer.invoke('dude:network:relaunchAsAdmin'),
    onEvent: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, value: import("@dude-devtools/contracts/core/platform/network-types").NetworkJobEvent) => callback(value);
      ipcRenderer.on('dude:network:event', listener);
      return () => ipcRenderer.removeListener('dude:network:event', listener);
    },
    watch: {
      get: () => ipcRenderer.invoke('dude:network:watch:get'),
      upsert: (entry) => ipcRenderer.invoke('dude:network:watch:upsert', entry),
      remove: (id) => ipcRenderer.invoke('dude:network:watch:remove', id),
      clearPrepare: () => ipcRenderer.invoke('dude:network:watch:clearPrepare'),
      clearConfirm: (token) => ipcRenderer.invoke('dude:network:watch:clearConfirm', token),
      setSettings: (settings) => ipcRenderer.invoke('dude:network:watch:setSettings', settings),
      checkNow: (id) => ipcRenderer.invoke('dude:network:watch:checkNow', id),
      export: () => ipcRenderer.invoke('dude:network:watch:export'),
      import: (json) => ipcRenderer.invoke('dude:network:watch:import', json),
      onChanged: (callback) => {
        const listener = (_event: Electron.IpcRendererEvent, state: import("@dude-devtools/contracts/core/platform/network-types").WatchState) => callback(state);
        ipcRenderer.on('dude:network:watch:changed', listener);
        return () => ipcRenderer.removeListener('dude:network:watch:changed', listener);
      },
    },
  },
  powershell: {
    catalog: (refresh) => ipcRenderer.invoke('dude:powershell:catalog', refresh),
    preview: (script, cwd) => ipcRenderer.invoke('dude:powershell:preview', script, cwd),
    discard: (previewId) => ipcRenderer.invoke('dude:powershell:discard', previewId),
    confirm: (previewId) => ipcRenderer.invoke('dude:powershell:confirm', previewId),
    run: (previewId, token, timeoutMs) => ipcRenderer.invoke('dude:powershell:run', previewId, token, timeoutMs),
    cancel: (runId) => ipcRenderer.invoke('dude:powershell:cancel', runId),
    history: () => ipcRenderer.invoke('dude:powershell:history'),
    clearHistory: () => ipcRenderer.invoke('dude:powershell:clearHistory'),
    onEvent: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, value: import("@dude-devtools/contracts/system/powershell-types").PowerShellRunEvent) => callback(value);
      ipcRenderer.on('dude:powershell:event', listener);
      return () => ipcRenderer.removeListener('dude:powershell:event', listener);
    },
  },
  dependencyWalker: { walk: (path) => ipcRenderer.invoke('dude:dependency:walk', path) },
  sys: {
    call: (method, params) => ipcRenderer.invoke('dude:sys:call', method, params),
    pwshStatus: (refresh) => ipcRenderer.invoke('dude:sys:pwshStatus', refresh),
    taskList: () => ipcRenderer.invoke('dude:sys:taskList'),
    taskInfo: (taskPath, taskName) => ipcRenderer.invoke('dude:sys:taskInfo', taskPath, taskName),
    startupList: () => ipcRenderer.invoke('dude:sys:startupList'),
    listInstalledSoftware: () => ipcRenderer.invoke('dude:sys:softwareList'),
    featureList: () => ipcRenderer.invoke('dude:sys:featureList'),
    featureCapabilities: () => ipcRenderer.invoke('dude:sys:featureCapabilities'),
    onEvent: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, value: import("@dude-devtools/contracts/system/system-types").SysStreamEvent) => callback(value);
      ipcRenderer.on('dude:sys:event', listener);
      return () => ipcRenderer.removeListener('dude:sys:event', listener);
    },
  },
  sysMutation: {
    plan: (request) => ipcRenderer.invoke('dude:sysmut:plan', request),
    planUndo: (planId) => ipcRenderer.invoke('dude:sysmut:planUndo', planId),
    issueToken: (planId, typed) => ipcRenderer.invoke('dude:sysmut:issueToken', planId, typed),
    apply: (planId, token, options) => ipcRenderer.invoke('dude:sysmut:apply', planId, token, options),
    cancelApply: (planId) => ipcRenderer.invoke('dude:sysmut:cancelApply', planId),
    discard: (planId) => ipcRenderer.invoke('dude:sysmut:discard', planId),
    journal: () => ipcRenderer.invoke('dude:sysmut:journal'),
    getSettings: () => ipcRenderer.invoke('dude:sysmut:getSettings'),
    setSettings: (patch) => ipcRenderer.invoke('dude:sysmut:setSettings', patch),
    purgeBackups: (planId) => ipcRenderer.invoke('dude:sysmut:purgeBackups', planId),
    onProgress: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, value: { planId: string; done: number; total: number }) => callback(value);
      ipcRenderer.on('dude:sysmut:progress', listener);
      return () => ipcRenderer.removeListener('dude:sysmut:progress', listener);
    },
  },
  sysBundle: {
    estimate: (request) => ipcRenderer.invoke('dude:sys-bundle:estimate', request),
    write: (request) => ipcRenderer.invoke('dude:sys-bundle:write', request),
    cancel: (exportId) => ipcRenderer.invoke('dude:sys-bundle:cancel', exportId),
    reveal: (path) => ipcRenderer.invoke('dude:sys-bundle:reveal', path),
    onProgress: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, value: import("@dude-devtools/contracts/system/bundle-types").BundleProgress) => callback(value);
      ipcRenderer.on('dude:sys-bundle:progress', listener);
      return () => ipcRenderer.removeListener('dude:sys-bundle:progress', listener);
    },
  },
  sysSnapshots: {
    list: (kind) => ipcRenderer.invoke('dude:syssnap:list', kind),
    get: (kind, id) => ipcRenderer.invoke('dude:syssnap:get', kind, id),
    save: (kind, name, source, data) => ipcRenderer.invoke('dude:syssnap:save', kind, name, source, data),
    remove: (kind, id) => ipcRenderer.invoke('dude:syssnap:remove', kind, id),
    exportJson: (kind, id) => ipcRenderer.invoke('dude:syssnap:export', kind, id),
    importJson: (json) => ipcRenderer.invoke('dude:syssnap:import', json),
    usage: () => ipcRenderer.invoke('dude:syssnap:usage'),
  },
  runtime: {
    probe: (commands) => ipcRenderer.invoke('dude:runtime:probe', commands),
  },
  elevation: {
    status: () => ipcRenderer.invoke('dude:elevation:status'),
    relaunch: () => ipcRenderer.invoke('dude:elevation:relaunch'),
  },
  update: {
    checkForUpdates: () => ipcRenderer.invoke('dude:update:check'),
    quitAndInstall: () => ipcRenderer.invoke('dude:update:quitAndInstall'),
    downloadUpdate: () => ipcRenderer.invoke('dude:update:download'),
    onUpdateAvailable: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, info: { version: string }) => callback(info);
      ipcRenderer.on('dude:update:available', listener);
      return () => ipcRenderer.removeListener('dude:update:available', listener);
    },
    onUpdateDownloaded: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, info: { version: string }) => callback(info);
      ipcRenderer.on('dude:update:downloaded', listener);
      return () => ipcRenderer.removeListener('dude:update:downloaded', listener);
    },
    onUpdateError: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, message: string) => callback(message);
      ipcRenderer.on('dude:update:error', listener);
      return () => ipcRenderer.removeListener('dude:update:error', listener);
    },
  },
};

contextBridge.exposeInMainWorld('dude', bridge);
