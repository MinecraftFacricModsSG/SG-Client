const store=require('./tokenStore');
const {silentLogin}=require('./msAuth');
const backend=require('../services/backendApi');
const {getHardwareId}=require('../utils/hardwareId');
const inflight=new Map();
async function ensureFreshSession(session,{force=false}={}){
 if(!session||!session.msRefreshToken)return session;
 const id=store.idOf(session);
 if(!id)throw new Error('Invalid Minecraft account ID.');
 const latest=store.loadSession(id);if(!latest)throw new Error('Account not found.');
 if(!force && latest.bvToken && latest.mcExpiresAt-Date.now()>600000)return latest;
 if(inflight.has(id))return inflight.get(id);
 const work=(async()=>{
   let result;
   try{result=await silentLogin(latest.msRefreshToken);}
   catch(err){if(err.code==='AUTH_EXPIRED')store.clearSession(id,latest);throw err;}
   if(store.idOf(result)!==id)throw new Error('Microsoft returned a different account.');
   const updated={msRefreshToken:result.msRefreshToken,mcAccessToken:result.mcAccessToken,mcExpiresAt:result.mcExpiresAt,profile:result.profile};
   let remote;
   try{remote=await backend.createSession(updated.mcAccessToken,getHardwareId());}
   catch(err){if(err.code==='BANNED')store.clearSession(id,latest);else store.saveSession(updated,{activate:false,expected:latest});throw err;}
   const next={...updated,bvToken:remote.token,permissions:remote.permissions};
   store.saveSession(next,{activate:false,expected:latest});return next;
 })().finally(()=>inflight.delete(id));
 inflight.set(id,work);return work;
}
async function getFreshSession(){return ensureFreshSession(store.loadSession());}
module.exports={ensureFreshSession,getFreshSession};
