// Versioned encrypted account vault; migrates the original session.dat in place.
const {app,safeStorage}=require('electron');
const fs=require('fs'), path=require('path');
const log=require('../appLogger');
let cache;
function file(){return path.join(app.getPath('userData'),'session.dat');}
function encrypted(){try{return safeStorage.isEncryptionAvailable() && !(process.platform==='linux' && safeStorage.getSelectedStorageBackend?.()==='basic_text');}catch{return false;}}
function idOf(s){const id=s?.profile?.id;return typeof id==='string' && /^(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i.test(id)?id.toLowerCase():null;}
function read(){
 if(cache)return cache;
 let raw=null;
 try{const b=fs.readFileSync(file());raw=JSON.parse(safeStorage.isEncryptionAvailable()?safeStorage.decryptString(b):b.toString('utf8'));}catch{}
 if(raw?.version===2 && Array.isArray(raw.accounts)){cache={version:2,activeId:raw.activeId||null,accounts:raw.accounts.filter(s=>idOf(s))};}
 else {const id=idOf(raw);cache={version:2,activeId:id,accounts:id?[raw]:[]};}
 return cache;
}
function persist(next){
 const json=JSON.stringify(next), dest=file(), tmp=dest+'.'+process.pid+'.tmp';
 if(!encrypted() && next.accounts.length>1)throw new Error('Secure account storage is unavailable on this computer.');
 const data=safeStorage.isEncryptionAvailable()?safeStorage.encryptString(json):json;
 if(!encrypted() && next.accounts.length)log.warn('OS secure storage unavailable; single-account session uses existing local storage policy.');
 try{fs.writeFileSync(tmp,data,{mode:0o600});fs.renameSync(tmp,dest);}finally{try{fs.rmSync(tmp,{force:true});}catch{}}
 cache=next;
}
function loadSession(id=read().activeId){const v=read();return v.accounts.find(s=>idOf(s)===id)||null;}
function saveSession(s,{activate=true,expected}={}){
 const id=idOf(s);if(!id)throw new Error('Invalid Minecraft account ID.');
 const v=read(), previous=loadSession(id);
 if(expected && previous!==expected)throw new Error('Account changed during authentication.');
 persist({version:2,activeId:activate?id:v.activeId,accounts:[...v.accounts.filter(x=>idOf(x)!==id),s]});
}
function activateSession(id){const s=loadSession(id);if(!s||idOf(s)!==id)throw new Error('Account not found.');persist({...read(),activeId:id});return s;}
function clearSession(id=read().activeId,expected){
 if(!id)return;
 if(expected && loadSession(id)!==expected)return;
 const v=read(), accounts=v.accounts.filter(s=>idOf(s)!==id);
 persist({version:2,activeId:v.activeId===id?null:v.activeId,accounts});
}
function listSessions(){return read().accounts.slice();}
function activeAccountId(){return read().activeId;}
function currentBackendToken(){return loadSession()?.bvToken||null;}
module.exports={saveSession,loadSession,clearSession,currentBackendToken,listSessions,activateSession,activeAccountId,idOf};
