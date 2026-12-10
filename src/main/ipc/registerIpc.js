const backendApi = require('../services/backendApi');
const { getHardwareId } = require('../utils/hardwareId');

module.exports = function registerIpc(deps) {
  const {
    ipcMain,
    getWindow,
    saveSession,
    loadSession,
    clearSession,
    silentLogin,
    startExternalLogin
  } = deps;

  // --- Controles de la ventana (titlebar custom) ---
  ipcMain.handle('window:minimize', () => {
    const win = getWindow();
    if (win) win.minimize();
  });

  ipcMain.handle('window:maximize', () => {
    const win = getWindow();
    if (!win) return;
    if (win.isMaximized()) {
      win.unmaximize();
    } else {
      win.maximize();
    }
  });

  ipcMain.handle('window:close', () => {
    const win = getWindow();
    if (win) win.close();
  });

  // Account operations are serialized; tokens never leave the main process.
  const store=require('../auth/tokenStore');
  const {ensureFreshSession}=require('../auth/freshSession');
  let busy=false;
  function operation(fn){return async (...args)=>{
    if(busy)return {ok:false,error:'An account operation is already in progress.'};
    busy=true;try{return await fn(...args);}catch(err){return {ok:false,banned:err.code==='BANNED',reason:err.reason,error:err.message};}finally{busy=false;}
  };}
  function publicSession(s){return {ok:true,profile:s.profile,permissions:s.permissions||[]};}
  ipcMain.handle('auth:list-accounts',()=>({ok:true,activeId:store.activeAccountId(),accounts:store.listSessions().map(s=>({id:store.idOf(s),name:s.profile.name}))}));
  ipcMain.handle('auth:silent-login',operation(async()=>{
    const s=store.loadSession();if(!s?.msRefreshToken)return {ok:false};
    try{return publicSession(await ensureFreshSession(s,{force:true}));}
    catch(err){return {ok:false,banned:err.code==='BANNED',reason:err.reason,offline:!['AUTH_EXPIRED','BANNED'].includes(err.code),error:err.message};}
  }));
  async function signIn(add){
    const result=await startExternalLogin({chooseAccount:add});
    const s={msRefreshToken:result.msRefreshToken,mcAccessToken:result.mcAccessToken,mcExpiresAt:result.mcExpiresAt,profile:result.profile};
    const id=store.idOf(s);if(!id)throw new Error('Invalid Minecraft account ID.');
    let remote;
    try{remote=await backendApi.createSession(s.mcAccessToken,getHardwareId());}
    catch(err){
      if(err.code==='BANNED')store.clearSession(id);
      else if(!add && !store.activeAccountId())store.saveSession(s);
      throw err;
    }
    const next={...s,bvToken:remote.token,permissions:remote.permissions};
    store.saveSession(next);return publicSession(next);
  }
  ipcMain.handle('auth:start-login',operation(()=>signIn(false)));
  ipcMain.handle('auth:add-account',operation(()=>signIn(true)));
  ipcMain.handle('auth:switch-account',operation(async(_e,id)=>{
    if(typeof id!=='string')throw new Error('Account not found.');
    const s=store.loadSession(id);if(!s || store.idOf(s)!==id)throw new Error('Account not found.');
    const next=await ensureFreshSession(s,{force:true});
    store.activateSession(id);return publicSession(next);
  }));
  ipcMain.handle('auth:cancel-login',()=>{require('../auth/msAuth').cancelExternalLogin();return {ok:true};});
  async function remove(id){
    if(!id)return {ok:true};
    const s=store.loadSession(id);if(!s)return {ok:true};
    const accountId=store.idOf(s);
    if(require('./launchIpc').isAccountInUse(accountId))throw new Error('Close games using this account before removing it.');
    // Revoke the local reference first so an in-flight refresh cannot resurrect it.
    store.clearSession(accountId,s);
    if(s.bvToken)await backendApi.logout(s.bvToken).catch(()=>{});return {ok:true};
  }
  ipcMain.handle('auth:remove-account',operation(async(_e,id)=>{
    if(typeof id!=='string'||!id)throw new Error('Account not found.');
    if(!store.loadSession(id))throw new Error('Account not found.');
    return remove(id);
  }));
  ipcMain.handle('auth:logout',operation(async()=>remove(store.activeAccountId())));
};
