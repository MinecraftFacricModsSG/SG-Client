// The renderer is shared with Electron. Never replace its real preload bridge.
(function(){
'use strict';
if(window.sg || !window.__TAURI__)return;
const invoke=window.__TAURI__.core.invoke;
const config={apiBaseUrl:'https://api-sgclient.carlitossg.com',appVersion:'2.0.0-alpha.5',appName:'SG-Client'};
const pending='Esta función aún no está migrada a Rust. Utiliza SG-Client Electron para esta operación.';
const fail=e=>({ok:false,error:String(e?.message||e)});
const wrap=async(fn,key)=>{try{const v=await fn();return key?{ok:true,[key]:v}:{ok:true,...v};}catch(e){return fail(e);}};
const read=(op,id,secondary)=>invoke('renderer_read',{op,id:id??null,secondary:secondary??null});
const status=()=>invoke('account_status');
const launchedHere=new Set();
async function account(command,args){try{const s=await invoke(command,args);const profile=s.accounts.find(a=>a.id===s.activeId);return s.signedIn&&profile?{ok:true,profile,permissions:s.permissions}:{ok:false,error:s.prepared?'No hay una sesión activa.':'Importa las cuentas desde Electron antes de usar esta alpha.'};}catch(e){const msg=String(e);return {ok:false,error:msg,banned:msg.includes('bloqueados por SG-Client'),offline:!msg.includes('bloqueados por SG-Client')};}}
// No Minecraft process events are emitted by this alpha. Cache progress is separate.
function subscribe(channel,cb){
 if(channel!=='launch:progress')return()=>{};
 let offs=[],done=false;
 const listen=(name,fn)=>window.__TAURI__.event.listen(name,e=>fn(e.payload)).then(off=>{if(done)off();else offs.push(off);}).catch(()=>{});
 listen('native-launch-progress',p=>{cb(p);if(['playing','exited','error'].includes(p.phase))launchedHere.delete(p.instanceId);});
 for(const [name,stage] of [['native-game-progress','Minecraft'],['native-cache-progress','Archivos cifrados']])listen(name,p=>{if(launchedHere.has(p.id))cb({instanceId:p.id,phase:'downloading',done:p.done,total:p.total,message:(p.stage||stage)+' · '+p.done+'/'+p.total});});
 return()=>{done=true;offs.forEach(off=>off());offs=[];};
}

const reads={'permissions:list':['permissions','permissions'],'bans:list':['bans','bans'],'audit:list':['audit','entries'],'launcher:stats':['stats','stats'],'instance-permissions:list':['instance-permissions','permissions'],'whitelist:list':['whitelist','entries'],'libraries:list':['libraries','libraries'],'config-files:list':['config-files','files'],'instances:stats':['instance-stats','stats'],'live:status':['live','live']};
async function mutate(op,first,second,body,key){const v=await invoke('renderer_mutate',{op,first:first??null,second:second??null,body:body??null});return key?{ok:true,[key]:v}:{ok:true,...v};}
async function dispatch(channel,...args){
 if(reads[channel]){const [op,key]=reads[channel];return wrap(()=>read(op,args[0]),key);}
 switch(channel){
 case 'auth:silent-login':try{const s=await status();if(!s.prepared)return fail('Importa tus cuentas desde Electron para preparar esta versión de prueba.');if(!s.activeId)return {ok:false};return account('account_switch',{id:s.activeId});}catch(e){return fail(e);}
 case 'auth:start-login':case 'auth:add-account':return account('account_login');
 case 'auth:switch-account':return account('account_switch',{id:args[0]});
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
 case 'gallery:delete':return wrap(()=>mutate('gallery-delete',args[0]));
 case 'analytics:get':return wrap(()=>invoke('renderer_analytics',{days:args[0]?.days||30,tz:new Date().getTimezoneOffset()}),'analytics');
 case 'gallery:list':return wrap(()=>invoke('renderer_gallery',{before:args[0]?.before??null}),'items');
 case 'reports:send-bug':return wrap(()=>invoke('renderer_bug_report',{id:args[0]?.instanceId||null,description:args[0]?.description||'',includeLogs:args[0]?.includeLogs!==false}));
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
    pathFor: () => ''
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
  support: { test:()=>dispatch('support:test'), system:()=>dispatch('support:system'), saveLogs:id=>dispatch('support:save-logs',id) },
  reports: {
    sendBug: (params) => dispatch('reports:send-bug', params)
  },
  screenshots: {
    list: (instanceId) => dispatch('screenshots:list', instanceId),
    view: (instanceId, name) => dispatch('screenshots:view', instanceId, name),
    open: (instanceId, name) => dispatch('screenshots:open', instanceId, name),
    openFolder: (instanceId) => dispatch('screenshots:open-folder', instanceId),
    copy: (instanceId, name) => dispatch('screenshots:copy', instanceId, name),
    remove: (instanceId, name) => dispatch('screenshots:delete', instanceId, name),
    share: (instanceId, name, opts) => dispatch('screenshots:share', instanceId, name, opts || {})
  },
  gallery: {
    list: (opts) => dispatch('gallery:list', opts || {}),
    remove: (id) => dispatch('gallery:delete', id)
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
  analytics: {
    get: (params) => dispatch('analytics:get', params || {})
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
 const tag=document.createElement('span');tag.className='native-alpha-label';tag.textContent='RUST · ALPHA';document.querySelector('.titlebar-drag')?.append(tag);
 document.querySelector('.titlebar-drag')?.addEventListener('mousedown',e=>{if(e.button===0)invoke('renderer_window',{action:'drag'}).catch(()=>{});});
 const play=document.querySelector('#btn-play');
 if(play){const b=document.createElement('button');b.type='button';b.className='btn btn-ghost btn-small';b.textContent='Preparar archivos (prueba)';play.after(b);const hint=document.createElement('p');hint.className='native-cache-hint';hint.textContent='Alpha: Play inicia una copia de prueba aislada (Minecraft 1.20+). Forge/NeoForge y algunos manifiestos siguen en validación. No usa tus mundos anteriores.';b.after(hint);b.addEventListener('click',async()=>{if(b.disabled||!state.playingInstance)return;b.disabled=true;let off;const id=state.playingInstance.id;try{off=await window.__TAURI__.event.listen('native-cache-progress',event=>{const p=event.payload;if(p.id===id)b.textContent='Preparando '+p.done+'/'+p.total;});const r=await invoke('prepare_cache',{id});showToast(r.files+' archivos preparados · '+r.reused+' reutilizados','success');}catch(e){showToast(String(e),'error');}finally{off?.();b.textContent='Preparar archivos (prueba)';b.disabled=false;}});}
 const prepare=document.createElement('button');prepare.type='button';prepare.className='btn btn-ghost btn-small';prepare.textContent='Preparar Java y Minecraft (prueba)';if(play){play.after(prepare);prepare.addEventListener('click',async()=>{if(prepare.disabled||!state.playingInstance)return;const id=state.playingInstance.id;prepare.disabled=true;let off;try{off=await window.__TAURI__.event.listen('native-game-progress',e=>{const p=e.payload;if(p.id===id)prepare.textContent=p.stage+' · '+p.done+'/'+p.total;});const r=await invoke('game_prepare',{id});showToast(r.files+' archivos verificados · '+r.reused+' reutilizados'+(r.installerDownloaded?' · Instalador oficial procesado':''),'success');}catch(e){showToast(String(e),'error');}finally{off?.();prepare.textContent='Preparar Java y Minecraft (prueba)';prepare.disabled=false;}});}
 const nativeTools=document.createElement('div');nativeTools.className='sg-preview-tools';if(play){play.after(nativeTools);for(const b of [...play.parentElement.querySelectorAll('button')].filter(x=>x.textContent.includes('(prueba)')))nativeTools.append(b);}
 // Keep familiar controls, explicitly prevent actions that are not native yet.
 const disabled=['btn-config-file-upload','btn-lib-edit-submit','btn-lib-submit','btn-config-upload-confirm','btn-home-import'];
 document.addEventListener('click',e=>{const target=e.target.closest('button,[data-action]');if(!target)return;if(disabled.includes(target.id)||['repair'].includes(target.dataset.action)){e.preventDefault();e.stopImmediatePropagation();if(typeof showToast==='function')showToast(pending,'error');}},true);
});
})();
