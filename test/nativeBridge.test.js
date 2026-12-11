const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const bridge=fs.readFileSync(path.join(__dirname,'../src/renderer/js/tauriBridge.js'),'utf8');
function setup(handler,existing){
 const calls=[],events=new Map();
 const win={sg:existing,__TAURI__:{core:{invoke:async(c,a)=>{calls.push([c,a]);return handler(c,a);}},event:{listen:async(n,f)=>{events.set(n,f);return()=>events.delete(n);}}},addEventListener(){}};
 new Function('window','document','navigator',bridge)(win,{addEventListener(){}},{userAgent:'Windows'});
 return {sg:win.sg,calls,events};
}
test('Electron preload is preserved',()=>{const old={original:true};assert.equal(setup(()=>{},old).sg,old);});
test('native launch uses chosen account and reports failures',async()=>{
 const {sg,calls}=setup(async()=>{throw Error('Unsupported manifest');});
 const result=await sg.instances.play('abc',{accountId:'def'});
 assert.equal(result.ok,false);assert.match(result.error,/Unsupported manifest/);
 assert.deepEqual(calls[0],['game_play',{id:'abc',accountId:'def',join:true}]);
});
test('native account metadata only',async()=>{
 const {sg}=setup(async(c)=>c==='account_status'?{prepared:true,activeId:'abc',accounts:[{id:'abc',name:'Player'}]}:{prepared:true,activeId:'abc',signedIn:true,accounts:[{id:'abc',name:'Player'}],permissions:[]});
 assert.deepEqual(await sg.auth.silentLogin(),{ok:true,profile:{id:'abc',name:'Player'},permissions:[]});
});
test('admin maps fixed operations and never invents success after rejection',async()=>{
 const {sg,calls}=setup(async()=>{throw Error('Forbidden');});
 const r=await sg.whitelist.add('abc','Player');assert.equal(r.ok,false);
 assert.equal(calls[0][0],'renderer_mutate');assert.equal(calls[0][1].op,'whitelist-add');
});
test('actual running records and playtime pass through',async()=>{
 const {sg}=setup(async(c)=>c==='game_running'?{running:[{id:'abc',username:'Player'}],launching:[]}:{totalMs:3000,runningSince:42});
 assert.equal((await sg.instances.running()).running[0].username,'Player');
 assert.equal((await sg.instances.playtime('abc')).totalMs,3000);
});
test('unported operations fail explicitly',async()=>{const {sg}=setup(async()=>{throw Error('unexpected');});await assert.rejects(sg.storage.move({}),/aún no está migrada/);});

test('removed screenshot and analytics features are not exposed by native bridge',()=>{const {sg}=setup(()=>{});assert.equal(sg.screenshots,undefined);assert.equal(sg.analytics,undefined);});

test('settings and maintenance reach native commands',async()=>{const {sg,calls}=setup(async(c)=>c==='java_status'?{installed:[]}:{});assert.equal((await sg.java.status()).ok,true);await sg.instances.repair('abc');assert.deepEqual(calls[1],['storage_clean',{action:'instance-cache',id:'abc'}]);});
