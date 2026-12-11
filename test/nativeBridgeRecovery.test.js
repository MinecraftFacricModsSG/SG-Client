const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),fsp=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),vm=require('node:vm');
const {EventEmitter}=require('node:events');
const source=fs.readFileSync(path.join(__dirname,'../src/main/nativeBridge.js'),'utf8');
const rootUrl='https://github.com/MinecraftFacricModsSG/SG-Client-Releases/releases/download/';
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
// Exercise the production bridge control flow with synthetic data and processes.
// No real installer, Electron, user credentials or network is used.
async function scenario(mode){
 const temp=await fsp.mkdtemp(path.join(os.tmpdir(),'sg-recovery-'));
 try{
  const local=path.join(temp,'local'),data=path.join(temp,'appdata','SG-Client-Native'),legacy=path.join(temp,'appdata','SG-Client');
  const bin=path.join(local,'SG-Client Native','sg-client.exe');
  await fsp.mkdir(legacy,{recursive:true});await fsp.mkdir(data,{recursive:true});
  const old=path.join(legacy,'session.dat');await fsp.writeFile(old,'synthetic legacy data');
  const keys=crypto.generateKeyPairSync('ed25519');
  const installer=Buffer.from('fixture installer'),exe=Buffer.from('fixture executable');
  const manifest={version:'2.0.4',platform:'win32',arch:'x64',size:installer.length,sha256:hash(installer),exeSha256:hash(exe),url:rootUrl+'native-v2.0.4/SG-Client-Native-Setup.exe'};
  const raw=Buffer.from(JSON.stringify(manifest));const envelope={manifest:raw.toString('base64'),signature:crypto.sign(null,raw,keys.privateKey).toString('base64')};
  if(mode==='bad-signature')envelope.signature=Buffer.alloc(64).toString('base64');
  let installs=0,launches=0,exported=0,logs=[];
  const fakeFs={...fs,readFileSync:(p,...a)=>p.endsWith('native-bridge-public.pem')?keys.publicKey:fs.readFileSync(p,...a)};
  const fakeApp={isPackaged:true,getPath:k=>k==='appData'?path.dirname(data):path.join(temp,'desktop')};
  function spawn(file,args){const child=new EventEmitter();child.kill=()=>{};child.unref=()=>{};
   if(args[0]==='/S'){
    installs++;setImmediate(async()=>{if(mode==='installer-failure'){child.emit('exit',1);return;}
     await fsp.mkdir(path.dirname(bin),{recursive:true});await fsp.writeFile(bin,mode==='wrong-executable'?'wrong bytes':exe);child.emit('exit',0);});
   }else{
    launches++;if(mode==='handoff-failure'){setImmediate(()=>child.emit('exit',1));}else{const nonce=args[0].split('=')[1];fs.writeFileSync(path.join(data,'handoff-'+nonce+'.json'),JSON.stringify({nonce,version:manifest.version}));if(mode==='exit-after-ack')setTimeout(()=>child.emit('exit',1),1);}
   }return child;
  }
  const module={exports:{}};
  const customRequire=n=>n==='node:fs'?fakeFs:n==='node:os'?{...os,tmpdir:()=>temp}:n==='node:child_process'?{spawn}:n==='./nativeMigration'?{exportVault:async()=>{exported++;if(mode==='vault-failure')throw Error('Synthetic unavailable vault');}}:n==='electron'?{shell:{}}:require(n);
  const fakeFetch=async url=>{if(mode==='offline')throw Error('Synthetic network unavailable');if(String(url).endsWith('native-bridge.json'))return new Response(JSON.stringify(envelope));if(mode==='interrupted-download')return new Response(new ReadableStream({start(c){c.enqueue(installer.subarray(0,2));c.error(Error('Synthetic interruption'));}}));return new Response(mode==='bad-package'?Buffer.alloc(installer.length):installer);};
  vm.runInNewContext(source,{require:customRequire,module,exports:module.exports,__dirname:temp,process:{platform:'win32',arch:'x64',argv:[],env:{LOCALAPPDATA:local}},Buffer,URL,AbortSignal,fetch:fakeFetch,setTimeout:(fn,ms)=>setTimeout(fn,ms===250||ms===1000||ms===500?1:ms),clearTimeout});
  const result=await module.exports.runNativeBridge(fakeApp,x=>logs.push(x));
  assert.equal(await fsp.readFile(old,'utf8'),'synthetic legacy data');
  assert.equal(fs.existsSync(path.join(data,'bridge-complete.json')),result);
  if(result){const record=JSON.parse(await fsp.readFile(path.join(data,'bridge-complete.json'),'utf8'));assert.match(record.nonce,/^[a-f0-9]{32}$/);assert.equal(record.version,manifest.version);}
  assert.equal((await fsp.readdir(temp)).some(x=>x.startsWith('sg-native-bridge-')),false);
  return {result,installs,launches,exported,logs};
 }finally{await fsp.rm(temp,{recursive:true,force:true});}
}
for(const [mode,installs,launches,exported] of [['offline',0,0,0],['bad-signature',0,0,0],['vault-failure',0,0,1],['interrupted-download',0,0,1],['bad-package',0,0,1],['installer-failure',1,0,1],['wrong-executable',1,0,1],['handoff-failure',1,1,1],['exit-after-ack',1,1,1]]){
 test('bridge preserves Electron fallback: '+mode,async()=>{const r=await scenario(mode);assert.equal(r.result,false);assert.equal(r.installs,installs);assert.equal(r.launches,launches);assert.equal(r.exported,exported);assert.ok(r.logs.some(x=>x.includes('preserving Electron fallback')));});
}
test('bridge commits only after matching installer, executable and handoff',async()=>{const r=await scenario('success');assert.equal(r.result,true);assert.equal(r.installs,1);assert.equal(r.launches,1);});
