// The renderer is shared with Electron. Never replace its real preload bridge.
(function(){
'use strict';
if(window.sg || !window.__TAURI__)return;
const invoke=window.__TAURI__.core.invoke;
const config={apiBaseUrl:'https://api-sgclient.carlitossg.com',appVersion:'',appName:'SG-Client'};
const pending='Esta función no está disponible en esta versión.';
const fail=e=>({ok:false,error:String(e?.message||e)});
const wrap=async(fn,key)=>{try{const v=await fn();return key?{ok:true,[key]:v}:{ok:true,...v};}catch(e){return fail(e);}};
const read=(op,id,secondary)=>invoke('renderer_read',{op,id:id??null,secondary:secondary??null});
const status=()=>invoke('account_status');
const launchedHere=new Set();
let accountFlight=null;
async function runAccount(command,args){if(accountFlight)return {ok:false,error:'Please wait for the current sign-in to finish.'};accountFlight=account(command,args);try{return await accountFlight;}finally{accountFlight=null;}}
async function account(command,args){try{const s=await invoke(command,args);const profile=s.accounts.find(a=>a.id===s.activeId);return s.signedIn&&profile?{ok:true,profile,permissions:s.permissions}:command==='account_restore'?{ok:false}:{ok:false,error:s.prepared?'No hay una sesión activa.':'No hay una sesión guardada.'};}catch(e){const msg=String(e);return {ok:false,error:msg,banned:msg.includes('bloqueados por SG-Client'),offline:!msg.includes('bloqueados por SG-Client')};}}
// No Minecraft process events are emitted by this alpha. Cache progress is separate.
function subscribe(channel,cb){
 if(channel==='data:move-progress'){let off,done=false;window.__TAURI__.event.listen('native-data-progress',e=>cb(e.payload)).then(f=>{if(done)f();else off=f;}).catch(()=>{});return()=>{done=true;off?.();};}
 if(channel==='mrpack:progress'){let off,done=false;window.__TAURI__.event.listen('native-mrpack-progress',e=>cb(e.payload)).then(f=>{if(done)f();else off=f;}).catch(()=>{});return()=>{done=true;off?.();};}
 if(channel==='update:installing'){let off,done=false;window.__TAURI__.event.listen('native-update-progress',e=>cb(e.payload)).then(f=>{if(done)f();else off=f;}).catch(()=>{});return()=>{done=true;off?.();};}
 if(channel!=='launch:progress')return()=>{};
 let offs=[],done=false;
 const listen=(name,fn)=>window.__TAURI__.event.listen(name,e=>fn(e.payload)).then(off=>{if(done)off();else offs.push(off);}).catch(()=>{});
 listen('native-launch-progress',p=>{cb(p);if(['playing','exited','error','crashed'].includes(p.phase))launchedHere.delete(p.instanceId);});
 for(const [name,stage] of [['native-game-progress','Minecraft'],['native-cache-progress','Archivos cifrados']])listen(name,p=>{if(launchedHere.has(p.id))cb({...p,instanceId:p.id,phase:'downloading',stage:p.stage||stage,message:p.stage||stage});});
 return()=>{done=true;offs.forEach(off=>off());offs=[];};
}

const reads={'permissions:list':['permissions','permissions'],'bans:list':['bans','bans'],'audit:list':['audit','entries'],'launcher:stats':['stats','stats'],'instance-permissions:list':['instance-permissions','permissions'],'whitelist:list':['whitelist','entries'],'libraries:list':['libraries','libraries'],'config-files:list':['config-files','files'],'instances:stats':['instance-stats','stats'],'live:status':['live','live']};
async function mutate(op,first,second,body,key){const v=await invoke('renderer_mutate',{op,first:first??null,second:second??null,body:body??null});return key?{ok:true,[key]:v}:{ok:true,...v};}
async function dispatch(channel,...args){
 if(reads[channel]){const [op,key]=reads[channel];return wrap(()=>read(op,args[0]),key);}
 switch(channel){
 case 'auth:silent-login':return runAccount('account_restore');
 case 'auth:start-login':case 'auth:add-account':return runAccount('account_login');
 case 'auth:switch-account':return runAccount('account_switch',{id:args[0]});
 case 'auth:list-accounts':return wrap(status);
 case 'auth:cancel-login':return wrap(()=>invoke('account_cancel'));
 case 'auth:remove-account':return wrap(()=>invoke('account_remove',{id:args[0]}));
 case 'auth:logout':return wrap(async()=>{const s=await status();return s.activeId?invoke('account_remove',{id:s.activeId}):{};});
 case 'instances:list':try{return await read('instances');}catch(e){throw Error(String(e));}
 case 'instances:get':try{return await read('instance',args[0]);}catch(e){throw Error(String(e));}
 case 'instances:running':return wrap(()=>invoke('game_running'));
 case 'instances:stop':return wrap(()=>invoke('game_stop',{id:args[0]}));
 case 'instances:open-folder':return wrap(()=>invoke('game_open_folder',{id:args[0],logs:false}));
 case 'instances:open-log':return wrap(()=>invoke('game_open_folder',{id:args[0],logs:true}));
 case 'instances:estimate-size':return wrap(async()=>{const r=await invoke('manifest_summary',{id:args[0]});return {totalBytes:r.bytes,fileCount:r.files};});
 case 'config-files:get-content':return wrap(()=>read('config-content',args[0],args[1]));
 case 'meta:mc-versions':return wrap(()=>invoke('game_versions',{loader:null,mc:null}),'versions');
 case 'meta:fabric-versions':return wrap(()=>invoke('game_versions',{loader:'fabric',mc:null}),'versions');
 case 'meta:loader-versions':return wrap(()=>invoke('game_versions',{loader:args[0],mc:args[1]||null}),'versions');
 case 'settings:get':return wrap(()=>invoke('native_settings_get'),'settings');
 case 'settings:save':return wrap(()=>invoke('native_settings_save',{partial:args[0]}));
 case 'java:status':return wrap(()=>invoke('java_status'));
 case 'java:pick-executable':return wrap(()=>invoke('java_pick'));
 case 'java:test':return wrap(()=>invoke('java_test',{path:args[0]}));
 case 'storage:usage':return wrap(()=>invoke('storage_usage'));
 case 'data:move':return wrap(()=>invoke('storage_move',{reset:args[0]?.reset===true}));
 case 'data:location':return wrap(()=>invoke('storage_location'));
 case 'storage:clean':return wrap(()=>invoke('storage_clean',{action:args[0],id:args[1]??null}));
 case 'instances:repair':return wrap(()=>invoke('game_prepare',{id:args[0]}));
 case 'app:clear-cache':return wrap(()=>invoke('storage_clean',{action:'cache',id:null}));
 case 'app:open-game-folder':return wrap(()=>invoke('storage_open'));
 case 'lan:status':return {ok:true,status:{enabled:false,peers:[],receivedBytes:0,servedBytes:0}};
 case 'system:gpu':return wrap(()=>invoke('gpu_report'),'report');
 case 'system:info':return wrap(()=>invoke('native_system_info'));
 case 'instances:create':return wrap(()=>mutate('instance-create',null,null,args[0],'instance'));
 case 'instances:update':return wrap(()=>mutate('instance-update',args[0],null,args[1],'instance'));
 case 'instances:delete':return mutate('instance-delete',args[0]);
 case 'instances:clone':return wrap(()=>mutate('instance-clone',args[0],null,null,'instance'));
 case 'instances:copy-libraries-from':return wrap(()=>mutate('copy-libraries',args[0],args[1]));
 case 'permissions:create':return wrap(()=>mutate('permission-create',null,null,args[0],'permission'));
 case 'permissions:delete':return mutate('permission-delete',args[0]);
 case 'bans:create':return wrap(()=>mutate('ban-create',null,null,args[0],'ban'));
 case 'bans:delete':return mutate('ban-delete',args[0]);
 case 'instance-permissions:create':return wrap(()=>mutate('instance-permission-create',args[0],null,args[1],'permission'));
 case 'instance-permissions:delete':return mutate('instance-permission-delete',args[0],args[1]);
 case 'whitelist:add':return wrap(()=>mutate('whitelist-add',args[0],null,{username:args[1]},'entry'));
 case 'whitelist:bulk-add':return wrap(()=>mutate('whitelist-bulk',args[0],null,{usernames:args[1]}));
 case 'whitelist:remove':return mutate('whitelist-delete',args[0],args[1]);
 case 'libraries:delete':return wrap(()=>mutate('library-delete',args[0],args[1]));
 case 'libraries:bulk-delete':return wrap(()=>mutate('library-bulk',args[0],null,{ids:args[1]}));
 case 'config-files:update-content':return wrap(()=>mutate('config-update',args[0],args[1],{content:args[2]}));
 case 'config-files:delete':return wrap(()=>mutate('config-delete',args[0],args[1]));
 case 'config-files:delete-folder':return wrap(()=>mutate('config-folder-delete',args[0],null,{folderPath:args[1],category:args[2]}));


 case 'reports:send-bug':return wrap(()=>invoke('renderer_bug_report',{id:args[0]?.instanceId||null,description:args[0]?.description||'',includeLogs:args[0]?.includeLogs!==false}));
 case 'mrpack:import':return wrap(()=>invoke('mrpack_import'));
 case 'mrpack:export':return wrap(()=>invoke('mrpack_export',{id:args[0]}));
 case 'modrinth:search':return wrap(()=>invoke('modrinth_search',{params:args[0]||{}}));
 case 'modrinth:check-updates':return wrap(()=>invoke('modrinth_check_updates',{params:args[0]||{}}));
 case 'modrinth:apply-update':return wrap(()=>invoke('modrinth_apply_update',{params:args[0]||{}}));
 case 'modrinth:install':return wrap(()=>invoke('modrinth_install',{params:args[0]||{}}));
 case 'whitelist:pick-csv':try{return await invoke('whitelist_pick_csv');}catch(e){return {error:String(e)};}
 case 'libraries:pick-folder':try{return await invoke('library_pick_folder');}catch(e){if(typeof showToast==='function')showToast(String(e),'error');return null;}
 case 'config-files:pick-folder':try{return await invoke('config_pick_folder');}catch(e){if(typeof showToast==='function')showToast(String(e),'error');return null;}
 case 'account:apply-wardrobe-skin':return wrap(()=>invoke('wardrobe_apply',{id:args[0]?.id,model:args[0]?.variant??null}));
 case 'libraries:pick-file':case 'libraries:pick-replacement-file':case 'config-files:pick-file':try{return await invoke('upload_pick',{kind:channel.startsWith('libraries:')?'library':'config',multiple:!channel.includes('replacement')});}catch(e){if(typeof showToast==='function')showToast(String(e),'error');return null;}
 case 'libraries:inspect-files':return wrap(()=>invoke('upload_inspect',{handles:args[0]||[]}));
 case 'libraries:upload':return wrap(()=>invoke('upload_file',{kind:'library',scope:args[0]||null,library:null,payload:args[1]}),'library');
 case 'libraries:update':return wrap(()=>invoke('upload_file',{kind:'library',scope:args[0]||null,library:args[1],payload:args[2]}),'library');
 case 'config-files:upload':return wrap(()=>invoke('upload_file',{kind:'config',scope:args[0],library:null,payload:args[1]}));
 case 'instances:pick-image':try{return await invoke('image_pick');}catch(e){return {error:String(e)};}
 case 'instances:upload-image':try{return await invoke('image_upload',{dataUrl:args[0]});}catch(e){return {error:String(e)};}
 case 'update:install':return wrap(()=>invoke('native_update'));
 case 'maintenance:performance':return wrap(()=>invoke('performance_sample'));
 case 'maintenance:local-storage':return wrap(()=>invoke('maintenance_local_storage'));
 case 'maintenance:status':return wrap(()=>invoke('maintenance_status'));
 case 'maintenance:cleanup':return wrap(()=>invoke('maintenance_cleanup'));
 case 'maintenance:backup':return wrap(()=>invoke('maintenance_backup',{id:args[0]??null}));
 case 'recovery:status':return wrap(()=>invoke('recovery_status'));
 case 'recovery:select-storage':return wrap(()=>invoke('recovery_select_storage',{id:args[0]}));
 case 'recovery:retry-storage':return wrap(()=>invoke('recovery_retry_storage'));
 case 'recovery:ready':return wrap(()=>invoke('recovery_ready'));
 case 'recovery:restore-settings':return wrap(()=>invoke('recovery_restore_settings'));
 case 'recovery:restart':return wrap(()=>invoke('recovery_restart',{safe:args[0]===true}));
 case 'support:hardware':return wrap(()=>invoke('hardware_compatibility'));
 case 'support:system':return wrap(()=>invoke('support_copy_system'));
 case 'support:save-logs':return wrap(()=>invoke('support_save_logs',{id:args[0]??null}));
 case 'app:open-logs':return wrap(()=>invoke('support_open_logs'));
 case 'account:get-profile':return wrap(()=>invoke('skin_profile'));
 case 'account:pick-skin':try{return await invoke('skin_pick');}catch(e){return fail(e);}
 case 'account:change-skin':return wrap(()=>invoke('skin_change',{dataUrl:args[0]?.dataUrl,model:args[0]?.variant||'classic'}));
 case 'account:reset-skin':return wrap(()=>invoke('skin_reset'));
 case 'account:set-cape':return wrap(()=>invoke('skin_cape',{id:args[0]||null}));
 case 'account:wardrobe-list':return wrap(()=>invoke('wardrobe_list'),'skins');
 case 'account:wardrobe-save':return wrap(()=>invoke('wardrobe_edit',{op:'save',id:null,payload:args[0]}),'skin');
 case 'account:wardrobe-rename':return wrap(()=>invoke('wardrobe_edit',{op:'rename',id:args[0]?.id,payload:args[0]}));
 case 'account:wardrobe-set-variant':return wrap(()=>invoke('wardrobe_edit',{op:'variant',id:args[0]?.id,payload:args[0]}));
 case 'account:wardrobe-delete':return wrap(()=>invoke('wardrobe_edit',{op:'remove',id:args[0],payload:null}));
 case 'account:import-player':return wrap(()=>invoke('skin_import_player',{username:args[0]}),'skin');
 case 'account:export-skin':return wrap(()=>invoke('skin_export',{dataUrl:args[0]?.dataUrl,name:args[0]?.suggestedName||'skin'}));
 case 'support:test':return wrap(()=>invoke('renderer_diagnostics'),'results');
 case 'shell:open-external':try{await invoke('renderer_external',{url:args[0]});return {ok:true};}catch(e){if(typeof showToast==='function')showToast(String(e),'error');return fail(e);}
 case 'window:minimize':case 'window:maximize':case 'window:close':return wrap(()=>invoke('renderer_window',{action:channel.split(':')[1]}));
 case 'instances:play':{if(launchedHere.has(args[0]))return fail('Esta instancia ya se está preparando.');launchedHere.add(args[0]);try{return await wrap(()=>invoke('game_play',{id:args[0],accountId:args[1]?.accountId||null,join:args[1]?.join!==false}));}finally{launchedHere.delete(args[0]);}}
 case 'instances:playtime':return wrap(()=>invoke('game_playtime',{id:args[0]}));
 }
 // Unported writes throw rather than allowing legacy handlers to display false success.
 if(/:(delete|bulk-delete|remove|create|update|upload|save|clean|move|repair|clone|apply-update|set-cape|reset-skin|change-skin|wardrobe-delete|wardrobe-save|wardrobe-rename|wardrobe-set-variant)$/.test(channel))throw Error(pending);
 return fail(pending);
}
window.sg = {
  config: {
    apiBaseUrl: config.apiBaseUrl || '',
    appVersion: config.appVersion || '0.0.0',
    appName: config.appName || 'SG-Client'
  },
  platform: navigator.userAgent.includes('Windows') ? 'win32' : navigator.userAgent.includes('Macintosh') ? 'darwin' : 'linux',
  files: {
    // Electron 32+ ya no expone File.path: la ruta real de un archivo soltado
    // desde el explorador se obtiene acá.
    pathFor: () => '',
    takeDrop: kind => wrap(()=>invoke('upload_take_drop',{kind})),
    onNativeDrop: cb => window.__TAURI__.event.listen('sg-file-drag',e=>cb(e.payload))
  },
  system: {
    info: () => dispatch('system:info'),
    gpu: () => dispatch('system:gpu')
  },
  server: {
    ping: (address, opts) => dispatch('server:ping', address, opts || {})
  },
  live: {
    status: () => dispatch('live:status')
  },
  modrinth: {
    credits: hashes => wrap(()=>invoke('modrinth_credits',{hashes})),
    search: (params) => dispatch('modrinth:search', params),
    install: (params) => dispatch('modrinth:install', params),
    checkUpdates: (params) => dispatch('modrinth:check-updates', params),
    applyUpdate: (params) => dispatch('modrinth:apply-update', params)
  },
  mrpack: {
    import: () => dispatch('mrpack:import'),
    export: (instanceId) => dispatch('mrpack:export', instanceId),
    onProgress: (cb) => subscribe('mrpack:progress', cb)
  },
  maintenance:{performance:()=>dispatch('maintenance:performance'),localStorage:()=>dispatch('maintenance:local-storage'),status:()=>dispatch('maintenance:status'),cleanup:()=>dispatch('maintenance:cleanup'),backup:id=>dispatch('maintenance:backup',id)},
  recovery:{status:()=>dispatch('recovery:status'),selectStorage:id=>dispatch('recovery:select-storage',id),retryStorage:()=>dispatch('recovery:retry-storage'),ready:()=>dispatch('recovery:ready'),restoreSettings:()=>dispatch('recovery:restore-settings'),restart:safe=>dispatch('recovery:restart',safe)},
  support: { hardware:()=>dispatch('support:hardware'), test:()=>dispatch('support:test'), system:()=>dispatch('support:system'), saveLogs:id=>dispatch('support:save-logs',id) },
  reports: {
    sendBug: (params) => dispatch('reports:send-bug', params)
  },
  storage: {
    usage: () => dispatch('storage:usage'),
    clean: (action, instanceId) => dispatch('storage:clean', action, instanceId),
    location: () => dispatch('data:location'),
    move: (opts) => dispatch('data:move', opts || {}),
    onMoveProgress: (callback) => subscribe('data:move-progress', callback)
  },
  lan: {
    status: () => dispatch('lan:status')
  },
  java: {
    status: () => dispatch('java:status'),
    pickExecutable: () => dispatch('java:pick-executable'),
    test: (javaPath) => dispatch('java:test', javaPath)
  },
  window: {
    minimize: () => dispatch('window:minimize'),
    maximize: () => dispatch('window:maximize'),
    close: () => dispatch('window:close'),
    onStateChange: (callback) => subscribe('window:state', callback)
  },
  auth: {
    silentLogin: () => dispatch('auth:silent-login'),
    startLogin: () => dispatch('auth:start-login'),
    listAccounts: () => dispatch('auth:list-accounts'),
    addAccount: () => dispatch('auth:add-account'),
    switchAccount: id => dispatch('auth:switch-account',id),
    removeAccount: id => dispatch('auth:remove-account',id),
    cancelLogin: () => dispatch('auth:cancel-login'),
    logout: () => dispatch('auth:logout'),
    onBanned: (callback) => subscribe('auth:banned', callback)
  },
  instances: {
    list: () => dispatch('instances:list'),
    get: (id) => dispatch('instances:get', id),
    create: (data) => dispatch('instances:create', data),
    update: (id, data) => dispatch('instances:update', id, data),
    remove: (id) => dispatch('instances:delete', id),
    clone: (id) => dispatch('instances:clone', id),
    openFolder: (id) => dispatch('instances:open-folder', id),
    pickImage: () => dispatch('instances:pick-image'),
    uploadImage: (dataUrl) => dispatch('instances:upload-image', dataUrl),
    play: (id, opts) => dispatch('instances:play', id, opts || {}),
    pendingUpdate: (id) => dispatch('instances:pending-update', id),
    stop: (id) => dispatch('instances:stop', id),
    running: () => dispatch('instances:running'),
    playtime: (id) => dispatch('instances:playtime', id),
    openLog: (id) => dispatch('instances:open-log', id),
    openCrashLog: (id) => dispatch('instances:open-crash-log', id),
    estimateSize: (id) => dispatch('instances:estimate-size', id),
    repair: (id) => dispatch('instances:repair', id),
    stats: (id) => dispatch('instances:stats', id),
    copyLibrariesFrom: (targetId, sourceId) => dispatch('instances:copy-libraries-from', targetId, sourceId),
    onLaunchProgress: (callback) => subscribe('launch:progress', callback)
  },
  shell: {
    openExternal: (url) => dispatch('shell:open-external', url)
  },
  meta: {
    mcVersions: () => dispatch('meta:mc-versions'),
    fabricVersions: () => dispatch('meta:fabric-versions'),
    loaderVersions: (loader, mcVersion) => dispatch('meta:loader-versions', loader, mcVersion)
  },
  permissions: {
    list: () => dispatch('permissions:list'),
    create: (data) => dispatch('permissions:create', data),
    remove: (id) => dispatch('permissions:delete', id)
  },
  bans: {
    list: () => dispatch('bans:list'),
    create: (data) => dispatch('bans:create', data),
    remove: (id) => dispatch('bans:delete', id)
  },
  instancePermissions: {
    list: (instanceId) => dispatch('instance-permissions:list', instanceId),
    create: (instanceId, data) => dispatch('instance-permissions:create', instanceId, data),
    remove: (instanceId, id) => dispatch('instance-permissions:delete', instanceId, id)
  },
  configFiles: {
    list: (instanceId) => dispatch('config-files:list', instanceId),
    pickFile: () => dispatch('config-files:pick-file'),
    pickFolder: () => dispatch('config-files:pick-folder'),
    expandDroppedPaths: (paths) => dispatch('config-files:expand-dropped-paths', paths),
    upload: (instanceId, payload) => dispatch('config-files:upload', instanceId, payload),
    getContent: (instanceId, fileId) => dispatch('config-files:get-content', instanceId, fileId),
    updateContent: (instanceId, fileId, content) => dispatch('config-files:update-content', instanceId, fileId, content),
    remove: (instanceId, fileId) => dispatch('config-files:delete', instanceId, fileId),
    removeFolder: (instanceId, folderPath, category) => dispatch('config-files:delete-folder', instanceId, folderPath, category)
  },
  launcherStats: () => dispatch('launcher:stats'),
  auditLog: {
    list: () => dispatch('audit:list')
  },
  whitelist: {
    list: (instanceId) => dispatch('whitelist:list', instanceId),
    add: (instanceId, username) => dispatch('whitelist:add', instanceId, username),
    bulkAdd: (instanceId, usernames) => dispatch('whitelist:bulk-add', instanceId, usernames),
    pickCsv: () => dispatch('whitelist:pick-csv'),
    remove: (instanceId, entryId) => dispatch('whitelist:remove', instanceId, entryId)
  },
  libraries: {
    list: (instanceId) => dispatch('libraries:list', instanceId),
    pickFile: () => dispatch('libraries:pick-file'),
    pickReplacementFile: () => dispatch('libraries:pick-replacement-file'),
    pickFolder: () => dispatch('libraries:pick-folder'),
    pickModFolder: () => wrap(()=>invoke('upload_pick_mod_folder')),
    upload: (instanceId, payload) => dispatch('libraries:upload', instanceId, payload),
    update: (instanceId, libraryId, payload) => dispatch('libraries:update', instanceId, libraryId, payload),
    remove: (instanceId, libraryId) => dispatch('libraries:delete', instanceId, libraryId),
    bulkRemove: (instanceId, ids) => dispatch('libraries:bulk-delete', instanceId, ids),
    inspectFiles: (filePaths) => dispatch('libraries:inspect-files', filePaths)
  },
  settings: {
    get: () => dispatch('settings:get'),
    save: (partial) => dispatch('settings:save', partial)
  },
  account: {
    pickSkin: () => dispatch('account:pick-skin'),
    readSkinFile: (filePath) => dispatch('account:read-skin-file', filePath),
    getProfile: () => dispatch('account:get-profile'),
    changeSkin: ({ filePath, dataUrl, variant }) => dispatch('account:change-skin', { filePath, dataUrl, variant }),
    applyWardrobeSkin: (id, variant) => dispatch('account:apply-wardrobe-skin', { id, variant }),
    resetSkin: () => dispatch('account:reset-skin'),
    setCape: (capeId) => dispatch('account:set-cape', capeId),
    importPlayer: (username) => dispatch('account:import-player', username),
    exportSkin: (dataUrl, suggestedName) => dispatch('account:export-skin', { dataUrl, suggestedName }),
    wardrobe: {
      list: () => dispatch('account:wardrobe-list'),
      save: (payload) => dispatch('account:wardrobe-save', payload),
      rename: (id, name) => dispatch('account:wardrobe-rename', { id, name }),
      setVariant: (id, variant) => dispatch('account:wardrobe-set-variant', { id, variant }),
      remove: (id) => dispatch('account:wardrobe-delete', id)
    }
  },
  startupCatalog:()=>invoke('startup_catalog'),
  warmLastInstance:()=>invoke('warm_last_instance'),
  nativeVersion:()=>invoke('native_version'),
  completeStartup:()=>invoke('bridge_ready'),
  cleanupElectron:()=>invoke('cleanup_electron'),
  updater: {
    install: () => dispatch('update:install'),
    onInstalling: (callback) => subscribe('update:installing', callback)
  },
  app: {
    openLogs: () => dispatch('app:open-logs'),
    openGameFolder: () => dispatch('app:open-game-folder'),
    clearCache: () => dispatch('app:clear-cache')
  }
};
window.sg.nativePreview=true;
window.addEventListener('unhandledrejection',e=>{e.preventDefault();if(typeof showToast==='function')showToast(String(e.reason?.message||e.reason),'error');});
document.addEventListener('DOMContentLoaded',()=>{
 document.body.classList.add('native-preview');

 // Keep familiar controls, explicitly prevent actions that are not native yet.
 const disabled=[];
 document.addEventListener('click',e=>{const target=e.target.closest('button,[data-action]');if(!target)return;if(disabled.includes(target.id)){e.preventDefault();e.stopImmediatePropagation();if(typeof showToast==='function')showToast(pending,'error');}},true);
});
})();
