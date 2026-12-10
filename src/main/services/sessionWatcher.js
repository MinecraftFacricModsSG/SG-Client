const backend=require('./backendApi');
const store=require('../auth/tokenStore');
let timer=null,checking=false;
function startSessionWatcher(getWindow){
 if(timer)return;
 timer=setInterval(async()=>{
  if(checking)return;checking=true;
  try{
   const launch=require('../ipc/launchIpc');
   for(const session of store.listSessions()){
    const id=store.idOf(session);
    if(!session.bvToken || (id!==store.activeAccountId()&&!launch.isAccountInUse(id)))continue;
    try{await backend.verifySession(session.bvToken);}
    catch(err){
     if(err.code!=='BANNED'||store.loadSession(id)!==session)continue;
     const active=store.activeAccountId()===id;
     store.clearSession(id,session);launch.stopAccount(id);
     const win=getWindow();if(active&&win&&!win.isDestroyed())win.webContents.send('auth:banned',{reason:err.reason||null});
    }
   }
  }catch(err){require('../appLogger').warn('Session verification: '+err.message);}finally{checking=false;}
 },60000);
}
function stopSessionWatcher(){if(timer)clearInterval(timer);timer=null;}
module.exports={startSessionWatcher,stopSessionWatcher};
