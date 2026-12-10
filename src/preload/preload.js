// Preload en SANDBOX: solo puede usar los módulos de electron permitidos
// (contextBridge, ipcRenderer, webUtils...). La config llega por argumento
// (--sg-config=<base64 JSON>, lo arma src/main/index.js).
const { contextBridge, ipcRenderer, webUtils } = require('electron');

function readConfig() {
  const arg = (process.argv || []).find((a) => a.startsWith('--sg-config='));
  if (!arg) return {};
  try {
    return JSON.parse(atob(arg.slice('--sg-config='.length)));
  } catch (err) {
    return {};
  }
}

const config = Object.freeze(readConfig());

// Cada suscripción devuelve una función para desuscribirse, y el callback
// nunca recibe el objeto "event" de Electron (eso expondría ipcRenderer).
function subscribe(channel, callback) {
  const listener = (_event, data) => callback(data);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('sg', {
  config: {
    apiBaseUrl: config.apiBaseUrl || '',
    appVersion: config.appVersion || '0.0.0',
    appName: config.appName || 'SG-Client'
  },
  platform: process.platform,
  files: {
    // Electron 32+ ya no expone File.path: la ruta real de un archivo soltado
    // desde el explorador se obtiene acá.
    pathFor: (file) => {
      try {
        return webUtils.getPathForFile(file) || '';
      } catch (err) {
        return '';
      }
    }
  },
  system: {
    info: () => ipcRenderer.invoke('system:info'),
    gpu: () => ipcRenderer.invoke('system:gpu')
  },
  server: {
    ping: (address, opts) => ipcRenderer.invoke('server:ping', address, opts || {})
  },
  live: {
    status: () => ipcRenderer.invoke('live:status')
  },
  modrinth: {
    search: (params) => ipcRenderer.invoke('modrinth:search', params),
    install: (params) => ipcRenderer.invoke('modrinth:install', params),
    checkUpdates: (params) => ipcRenderer.invoke('modrinth:check-updates', params),
    applyUpdate: (params) => ipcRenderer.invoke('modrinth:apply-update', params)
  },
  mrpack: {
    import: () => ipcRenderer.invoke('mrpack:import'),
    export: (instanceId) => ipcRenderer.invoke('mrpack:export', instanceId),
    onProgress: (cb) => subscribe('mrpack:progress', cb)
  },
  support: { test:()=>ipcRenderer.invoke('support:test'), system:()=>ipcRenderer.invoke('support:system'), saveLogs:id=>ipcRenderer.invoke('support:save-logs',id) },
  reports: {
    sendBug: (params) => ipcRenderer.invoke('reports:send-bug', params)
  },
  screenshots: {
    list: (instanceId) => ipcRenderer.invoke('screenshots:list', instanceId),
    view: (instanceId, name) => ipcRenderer.invoke('screenshots:view', instanceId, name),
    open: (instanceId, name) => ipcRenderer.invoke('screenshots:open', instanceId, name),
    openFolder: (instanceId) => ipcRenderer.invoke('screenshots:open-folder', instanceId),
    copy: (instanceId, name) => ipcRenderer.invoke('screenshots:copy', instanceId, name),
    remove: (instanceId, name) => ipcRenderer.invoke('screenshots:delete', instanceId, name),
    share: (instanceId, name, opts) => ipcRenderer.invoke('screenshots:share', instanceId, name, opts || {})
  },
  gallery: {
    list: (opts) => ipcRenderer.invoke('gallery:list', opts || {}),
    remove: (id) => ipcRenderer.invoke('gallery:delete', id)
  },
  storage: {
    usage: () => ipcRenderer.invoke('storage:usage'),
    clean: (action, instanceId) => ipcRenderer.invoke('storage:clean', action, instanceId),
    location: () => ipcRenderer.invoke('data:location'),
    move: (opts) => ipcRenderer.invoke('data:move', opts || {}),
    onMoveProgress: (callback) => subscribe('data:move-progress', callback)
  },
  lan: {
    status: () => ipcRenderer.invoke('lan:status')
  },
  analytics: {
    get: (params) => ipcRenderer.invoke('analytics:get', params || {})
  },
  java: {
    status: () => ipcRenderer.invoke('java:status'),
    pickExecutable: () => ipcRenderer.invoke('java:pick-executable'),
    test: (javaPath) => ipcRenderer.invoke('java:test', javaPath)
  },
  window: {
    minimize: () => ipcRenderer.invoke('window:minimize'),
    maximize: () => ipcRenderer.invoke('window:maximize'),
    close: () => ipcRenderer.invoke('window:close'),
    onStateChange: (callback) => subscribe('window:state', callback)
  },
  auth: {
    silentLogin: () => ipcRenderer.invoke('auth:silent-login'),
    startLogin: () => ipcRenderer.invoke('auth:start-login'),
    listAccounts: () => ipcRenderer.invoke('auth:list-accounts'),
    addAccount: () => ipcRenderer.invoke('auth:add-account'),
    switchAccount: id => ipcRenderer.invoke('auth:switch-account',id),
    removeAccount: id => ipcRenderer.invoke('auth:remove-account',id),
    cancelLogin: () => ipcRenderer.invoke('auth:cancel-login'),
    logout: () => ipcRenderer.invoke('auth:logout'),
    onBanned: (callback) => subscribe('auth:banned', callback)
  },
  instances: {
    list: () => ipcRenderer.invoke('instances:list'),
    get: (id) => ipcRenderer.invoke('instances:get', id),
    create: (data) => ipcRenderer.invoke('instances:create', data),
    update: (id, data) => ipcRenderer.invoke('instances:update', id, data),
    remove: (id) => ipcRenderer.invoke('instances:delete', id),
    clone: (id) => ipcRenderer.invoke('instances:clone', id),
    openFolder: (id) => ipcRenderer.invoke('instances:open-folder', id),
    pickImage: () => ipcRenderer.invoke('instances:pick-image'),
    uploadImage: (dataUrl) => ipcRenderer.invoke('instances:upload-image', dataUrl),
    play: (id, opts) => ipcRenderer.invoke('instances:play', id, opts || {}),
    pendingUpdate: (id) => ipcRenderer.invoke('instances:pending-update', id),
    stop: (id) => ipcRenderer.invoke('instances:stop', id),
    running: () => ipcRenderer.invoke('instances:running'),
    playtime: (id) => ipcRenderer.invoke('instances:playtime', id),
    openLog: (id) => ipcRenderer.invoke('instances:open-log', id),
    openCrashLog: (id) => ipcRenderer.invoke('instances:open-crash-log', id),
    estimateSize: (id) => ipcRenderer.invoke('instances:estimate-size', id),
    repair: (id) => ipcRenderer.invoke('instances:repair', id),
    stats: (id) => ipcRenderer.invoke('instances:stats', id),
    copyLibrariesFrom: (targetId, sourceId) => ipcRenderer.invoke('instances:copy-libraries-from', targetId, sourceId),
    onLaunchProgress: (callback) => subscribe('launch:progress', callback)
  },
  shell: {
    openExternal: (url) => ipcRenderer.invoke('shell:open-external', url)
  },
  meta: {
    mcVersions: () => ipcRenderer.invoke('meta:mc-versions'),
    fabricVersions: () => ipcRenderer.invoke('meta:fabric-versions'),
    loaderVersions: (loader, mcVersion) => ipcRenderer.invoke('meta:loader-versions', loader, mcVersion)
  },
  permissions: {
    list: () => ipcRenderer.invoke('permissions:list'),
    create: (data) => ipcRenderer.invoke('permissions:create', data),
    remove: (id) => ipcRenderer.invoke('permissions:delete', id)
  },
  bans: {
    list: () => ipcRenderer.invoke('bans:list'),
    create: (data) => ipcRenderer.invoke('bans:create', data),
    remove: (id) => ipcRenderer.invoke('bans:delete', id)
  },
  instancePermissions: {
    list: (instanceId) => ipcRenderer.invoke('instance-permissions:list', instanceId),
    create: (instanceId, data) => ipcRenderer.invoke('instance-permissions:create', instanceId, data),
    remove: (instanceId, id) => ipcRenderer.invoke('instance-permissions:delete', instanceId, id)
  },
  configFiles: {
    list: (instanceId) => ipcRenderer.invoke('config-files:list', instanceId),
    pickFile: () => ipcRenderer.invoke('config-files:pick-file'),
    pickFolder: () => ipcRenderer.invoke('config-files:pick-folder'),
    expandDroppedPaths: (paths) => ipcRenderer.invoke('config-files:expand-dropped-paths', paths),
    upload: (instanceId, payload) => ipcRenderer.invoke('config-files:upload', instanceId, payload),
    getContent: (instanceId, fileId) => ipcRenderer.invoke('config-files:get-content', instanceId, fileId),
    updateContent: (instanceId, fileId, content) => ipcRenderer.invoke('config-files:update-content', instanceId, fileId, content),
    remove: (instanceId, fileId) => ipcRenderer.invoke('config-files:delete', instanceId, fileId),
    removeFolder: (instanceId, folderPath, category) => ipcRenderer.invoke('config-files:delete-folder', instanceId, folderPath, category)
  },
  launcherStats: () => ipcRenderer.invoke('launcher:stats'),
  auditLog: {
    list: () => ipcRenderer.invoke('audit:list')
  },
  whitelist: {
    list: (instanceId) => ipcRenderer.invoke('whitelist:list', instanceId),
    add: (instanceId, username) => ipcRenderer.invoke('whitelist:add', instanceId, username),
    bulkAdd: (instanceId, usernames) => ipcRenderer.invoke('whitelist:bulk-add', instanceId, usernames),
    pickCsv: () => ipcRenderer.invoke('whitelist:pick-csv'),
    remove: (instanceId, entryId) => ipcRenderer.invoke('whitelist:remove', instanceId, entryId)
  },
  libraries: {
    list: (instanceId) => ipcRenderer.invoke('libraries:list', instanceId),
    pickFile: () => ipcRenderer.invoke('libraries:pick-file'),
    pickReplacementFile: () => ipcRenderer.invoke('libraries:pick-replacement-file'),
    pickFolder: () => ipcRenderer.invoke('libraries:pick-folder'),
    upload: (instanceId, payload) => ipcRenderer.invoke('libraries:upload', instanceId, payload),
    update: (instanceId, libraryId, payload) => ipcRenderer.invoke('libraries:update', instanceId, libraryId, payload),
    remove: (instanceId, libraryId) => ipcRenderer.invoke('libraries:delete', instanceId, libraryId),
    bulkRemove: (instanceId, ids) => ipcRenderer.invoke('libraries:bulk-delete', instanceId, ids),
    inspectFiles: (filePaths) => ipcRenderer.invoke('libraries:inspect-files', filePaths)
  },
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    save: (partial) => ipcRenderer.invoke('settings:save', partial)
  },
  account: {
    pickSkin: () => ipcRenderer.invoke('account:pick-skin'),
    readSkinFile: (filePath) => ipcRenderer.invoke('account:read-skin-file', filePath),
    getProfile: () => ipcRenderer.invoke('account:get-profile'),
    changeSkin: ({ filePath, dataUrl, variant }) => ipcRenderer.invoke('account:change-skin', { filePath, dataUrl, variant }),
    applyWardrobeSkin: (id, variant) => ipcRenderer.invoke('account:apply-wardrobe-skin', { id, variant }),
    resetSkin: () => ipcRenderer.invoke('account:reset-skin'),
    setCape: (capeId) => ipcRenderer.invoke('account:set-cape', capeId),
    importPlayer: (username) => ipcRenderer.invoke('account:import-player', username),
    exportSkin: (dataUrl, suggestedName) => ipcRenderer.invoke('account:export-skin', { dataUrl, suggestedName }),
    wardrobe: {
      list: () => ipcRenderer.invoke('account:wardrobe-list'),
      save: (payload) => ipcRenderer.invoke('account:wardrobe-save', payload),
      rename: (id, name) => ipcRenderer.invoke('account:wardrobe-rename', { id, name }),
      setVariant: (id, variant) => ipcRenderer.invoke('account:wardrobe-set-variant', { id, variant }),
      remove: (id) => ipcRenderer.invoke('account:wardrobe-delete', id)
    }
  },
  updater: {
    install: () => ipcRenderer.invoke('update:install'),
    onInstalling: (callback) => subscribe('update:installing', callback)
  },
  app: {
    openLogs: () => ipcRenderer.invoke('app:open-logs'),
    openGameFolder: () => ipcRenderer.invoke('app:open-game-folder'),
    clearCache: () => ipcRenderer.invoke('app:clear-cache')
  }
});
