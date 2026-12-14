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
test('failed update requests fail explicitly',async()=>{const {sg}=setup(async()=>{throw Error('unexpected');});assert.equal((await sg.modrinth.checkUpdates({})).ok,false);});

test('removed screenshot and analytics features are not exposed by native bridge',()=>{const {sg}=setup(()=>{});assert.equal(sg.screenshots,undefined);assert.equal(sg.analytics,undefined);});

test('settings and maintenance reach native commands',async()=>{const {sg,calls}=setup(async(c)=>c==='java_status'?{installed:[]}:{});assert.equal((await sg.java.status()).ok,true);await sg.instances.repair('abc');assert.deepEqual(calls[1],['storage_clean',{action:'instance-cache',id:'abc'}]);});

test('native transfer events preserve real network metrics and cache totals',async()=>{
 let finish;const {sg,events}=setup(()=>new Promise(resolve=>{finish=resolve;}));const got=[];
 const off=sg.instances.onLaunchProgress(p=>got.push(p));
 const launching=sg.instances.play('test',{accountId:'abc'});
 events.get('native-game-progress')({payload:{id:'test',stage:'Java',done:4,total:10,receivedBytes:2048,bytesPerSecond:1024,totalBytes:10000,verifiedBytes:6000,reusedBytes:4000,etaSeconds:4}});
 assert.equal(got[0].bytesPerSecond,1024);assert.equal(got[0].receivedBytes,2048);assert.equal(got[0].verifiedBytes,6000);assert.equal(got[0].instanceId,'test');
 events.get('native-cache-progress')({payload:{id:'other',done:1,total:2}});assert.equal(got.length,1);
 finish();await launching;off();
});

test('instance menu flips up and stays within viewport with internal scroll',()=>{
 const app=fs.readFileSync(path.join(__dirname,'../src/renderer/js/app.js'),'utf8');
 const start=app.indexOf('function contextMenuPosition('),end=app.indexOf('function openContextMenu(',start);
 const place=new Function(app.slice(start,end)+';return contextMenuPosition')();
 const below=place(100,100,248,300,900,700);assert.equal(below.top,100);
 const above=place(850,660,248,300,900,700);assert.equal(above.top,360);assert.equal(above.left,644);
 const scroll=place(100,130,248,500,900,300);assert.equal(scroll.top,52);assert.equal(scroll.maxHeight,240);
});

test('modrinth update commands are connected',async()=>{const {sg,calls}=setup(async()=>({updates:[]}));await sg.modrinth.checkUpdates({scope:'abc'});await sg.modrinth.applyUpdate({scope:'abc',libraryId:'def',versionId:'ghi'});assert.equal(calls[0][0],'modrinth_check_updates');assert.equal(calls[1][0],'modrinth_apply_update');});

test('fresh native login opens normally without a migrated vault',async()=>{const {sg,calls}=setup(async c=>c==='account_restore'?{prepared:false,accounts:[],activeId:null}:{prepared:true,activeId:'abc',signedIn:true,accounts:[{id:'abc',name:'Player'}],permissions:[]});assert.deepEqual(await sg.auth.silentLogin(),{ok:false});assert.equal((await sg.auth.startLogin()).ok,true);assert.deepEqual(calls.map(c=>c[0]),['account_restore','account_login']);});

test('concurrent sign-in does not dispatch two native operations',async()=>{let finish;const {sg,calls}=setup(()=>new Promise(r=>{finish=r;}));const first=sg.auth.startLogin();assert.equal((await sg.auth.startLogin()).ok,false);assert.equal(calls.length,1);finish({prepared:true,signedIn:true,activeId:'abc',accounts:[{id:'abc',name:'Player'}],permissions:[]});assert.equal((await first).ok,true);});
