// Candidate migration for macOS/Linux. A separate signed envelope per platform
// prevents accepting an installer for the wrong architecture. No release is activated here.
const fs=require('node:fs'),fsp=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {spawn,execFile}=require('node:child_process');
const {promisify}=require('node:util');const exec=promisify(execFile);
const ROOT='https://github.com/MinecraftFacricModsSG/SG-Client-Releases/releases/download/';
const TARGETS={ 'darwin-x64':{asset:'SG-Client-Native-macOS-x64.app.tar.gz',updater:'darwin-x86_64'},'darwin-arm64':{asset:'SG-Client-Native-macOS-arm64.app.tar.gz',updater:'darwin-aarch64'},'linux-x64':{asset:'SG-Client-Native-linux-x64.AppImage',updater:'linux-x86_64'}};
const MAX=200*1024*1024;
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
function verifyEnvelope(envelope,key,target){
 const spec=TARGETS[target];if(!spec||typeof envelope?.manifest!=='string'||typeof envelope?.signature!=='string'||envelope.manifest.length>24000||envelope.signature.length>256)throw Error('Invalid Unix bridge metadata');
 const raw=Buffer.from(envelope.manifest,'base64'),sig=Buffer.from(envelope.signature,'base64');
 if(sig.length!==64||!crypto.verify(null,raw,key,sig))throw Error('Unix bridge signature invalid');
 const m=JSON.parse(raw.toString('utf8'));
 if(!/^2\.\d+\.\d+$/.test(m.version)||`${m.platform}-${m.arch}`!==target||!Number.isSafeInteger(m.size)||m.size<=0||m.size>MAX||!(/^[a-f0-9]{64}$/i.test(m.sha256))||!(/^[a-f0-9]{64}$/i.test(m.exeSha256))||m.url!==ROOT+'native-v'+m.version+'/'+spec.asset)throw Error('Unsupported Unix bridge package');
 return m;
}
function compare(a,b){const x=a.split('.').map(Number),y=b.split('.').map(Number);for(let i=0;i<3;i++)if(x[i]!==y[i])return x[i]-y[i];return 0;}
async function exists(p){try{await fsp.lstat(p);return true;}catch(e){if(e.code==='ENOENT')return false;throw e;}}
async function safeDirectory(dir){await fsp.mkdir(dir,{recursive:true,mode:0o700});const st=await fsp.lstat(dir);if(!st.isDirectory()||st.isSymbolicLink())throw Error('Unsafe native installation directory');}
async function matches(p,hash){try{const st=await fsp.lstat(p);return st.isFile()&&st.size<=MAX&&sha(await fsp.readFile(p))===hash.toLowerCase();}catch{return false;}}
function nativeEnv(){const env={...process.env};for(const k of ['APPIMAGE','APPDIR','OWD','ARGV0','LD_LIBRARY_PATH','LD_PRELOAD','DYLD_LIBRARY_PATH','DYLD_INSERT_LIBRARIES','ELECTRON_RUN_AS_NODE'])delete env[k];return env;}
function childReady(exe,data,version,argv=[]){
 const nonce=crypto.randomBytes(16).toString('hex'),ack=path.join(data,'handoff-'+nonce+'.json');
 return new Promise((resolve,reject)=>{
  const child=spawn(exe,[...argv,'--bridge-ready='+nonce],{cwd:path.dirname(exe),stdio:'ignore',detached:true,env:nativeEnv()});let settled=false,poll,timer;
  const finish=(err)=>{if(settled)return;settled=true;clearInterval(poll);clearTimeout(timer);if(err){try{child.kill();}catch{}}else child.unref();fsp.rm(ack,{force:true}).catch(()=>{}).finally(()=>err?reject(err):resolve());};
  child.once('error',()=>finish(Error('Native launcher could not start')));child.once('exit',()=>finish(Error('Native launcher exited before confirmation')));
  poll=setInterval(async()=>{try{const x=JSON.parse(await fsp.readFile(ack,'utf8'));if(x.nonce===nonce&&x.version===version)finish();}catch{}},250);
  timer=setTimeout(()=>finish(Error('Native launcher did not confirm startup')),120000);
 });
}
async function importVault(exe,payload){
 return new Promise((resolve,reject)=>{
  const child=spawn(exe,['--import-legacy-vault'],{cwd:path.dirname(exe),stdio:['pipe','ignore','ignore'],env:nativeEnv()});
  const timer=setTimeout(()=>{child.kill();reject(Error('Credential import timed out'));},60000);
  child.once('error',()=>{clearTimeout(timer);reject(Error('Credential import failed'));});
  child.once('exit',code=>{clearTimeout(timer);code===0?resolve():reject(Error('Credential import failed; original preserved'));});
  child.stdin.on('error',()=>{});child.stdin.end(Buffer.from(JSON.stringify(payload)));
 });
}
async function installCandidate(pkg,dir,target,hash){
 const temp=await fsp.mkdtemp(path.join(dir,'.candidate-'));let staged;
 try{
  if(target.startsWith('darwin-')){
   const archive=path.join(temp,'candidate.tar.gz');await fsp.writeFile(archive,pkg,{flag:'wx',mode:0o600});
   // Archive originates from the Ed25519-verified release; extract only into a new staging directory.
   const unpack=path.join(temp,'unpack');await fsp.mkdir(unpack,{mode:0o700});
   await exec('/usr/bin/tar',['-xzf',archive,'-C',unpack],{timeout:120000,maxBuffer:1024*1024});
   const names=await fsp.readdir(unpack);if(names.length!==1||names[0]!=='SG-Client.app')throw Error('Unexpected application bundle');
   staged=path.join(unpack,'SG-Client.app');const info=await fsp.lstat(staged);if(!info.isDirectory()||info.isSymbolicLink())throw Error('Invalid application bundle');
   if(!await matches(path.join(staged,'Contents','MacOS','sg-client'),hash))throw Error('Native executable checksum mismatch');
  }else{
   staged=path.join(temp,'SG-Client.AppImage');await fsp.writeFile(staged,pkg,{flag:'wx',mode:0o700});if(!await matches(staged,hash))throw Error('Native AppImage checksum mismatch');
  }
  // Never overwrite an existing installation during the Electron handoff.
  const final=path.join(dir,target.startsWith('darwin-')?'SG-Client.app':'SG-Client.AppImage');
  if(await exists(final))throw Error('Existing native installation differs; preserve it and use its updater');
  if(target==='linux-x64'){await fsp.link(staged,final);await fsp.unlink(staged);}else await fsp.rename(staged,final);return final;
 }finally{await fsp.rm(temp,{recursive:true,force:true});}
}
// Add a new per-user application entry without overwriting unrelated shortcuts.
async function repairLinuxShortcut(exe){
 if(/[\r\n\0]/.test(exe))throw Error('Invalid launcher path');
 const base=process.env.XDG_DATA_HOME&&path.isAbsolute(process.env.XDG_DATA_HOME)?process.env.XDG_DATA_HOME:path.join(os.homedir(),'.local','share');
 const dir=path.join(base,'applications');await safeDirectory(dir);
 const link=path.join(dir,'sg-client-native.desktop');
 // Desktop Entry quoting and percent field-code escaping (never a shell command).
 const quoted=exe.replace(/[%]/g,'%%').replace(/[\\"$`]/g,x=>'\\'+x);
 const body='[Desktop Entry]\nType=Application\nName=SG-Client\nExec="'+quoted+'"\nTerminal=false\nCategories=Game;\n';
 if(await exists(link)){const st=await fsp.lstat(link);if(!st.isFile()||st.isSymbolicLink()||await fsp.readFile(link,'utf8')!==body)throw Error('Existing desktop entry preserved');return;}
 await fsp.writeFile(link,body,{flag:'wx',mode:0o644});
}
// Preserve the existing record on write errors. Never follow an existing
// marker symlink or leave a partially written completion record.
async function writeCompletion(data,version){
 if(!/^2\.\d+\.\d+$/.test(version))throw Error('Invalid migration version');
 const dest=path.join(data,'bridge-complete.json');
 if(await exists(dest)){const st=await fsp.lstat(dest);if(!st.isFile()||st.isSymbolicLink())throw Error('Unsafe migration record');}
 const tmp=path.join(data,'.bridge-complete-'+crypto.randomBytes(16).toString('hex'));
 try{const f=await fsp.open(tmp,'wx',0o600);try{await f.writeFile(JSON.stringify({version,completedAt:Date.now()}));await f.sync();}finally{await f.close();}await fsp.rename(tmp,dest);}finally{await fsp.rm(tmp,{force:true});}
}
async function runUnixBridge(app,log,progress,{download}){
 const target=`${process.platform}-${process.arch}`,spec=TARGETS[target];
 if(!app.isPackaged||!spec||process.argv.includes('--skip-native-bridge'))return false;
 let key;try{key=fs.readFileSync(path.join(__dirname,'native-bridge-public.pem'));}catch{return false;}
 let lock;
 try{
  progress('Checking secure launcher migration…');
  const m=verifyEnvelope(JSON.parse((await download(ROOT+'native-stable/native-bridge-'+target+'.json',32768)).toString('utf8')),key,target);
  // Electron appData and Rust dirs::config_dir agree on the usual platform paths.
  const data=path.join(app.getPath('appData'),'SG-Client-Native');await safeDirectory(data);
  const lockPath=path.join(data,'unix-bridge.lock');
  // The outer Electron single-instance guard serializes launches; also retain
  // a PID guard in case an old bridge crashed while importing credentials.
  try{lock=await fsp.open(lockPath,'wx',0o600);}catch(e){
   if(e.code!=='EEXIST')throw e;
   const st=await fsp.lstat(lockPath);if(!st.isFile()||st.isSymbolicLink()||st.size>1024)throw Error('Unsafe bridge lock');
   let prior;try{prior=JSON.parse(await fsp.readFile(lockPath,'utf8'));}catch{}
   if(!Number.isSafeInteger(prior?.pid)||prior.pid<=0){if(Date.now()-st.mtimeMs<300000)throw Error('Another bridge may be active');}
   else{try{process.kill(prior.pid,0);throw Error('Another bridge is active');}catch(err){if(err.code!=='ESRCH')throw err;}}
   await fsp.unlink(lockPath);lock=await fsp.open(lockPath,'wx',0o600);
  }
  await lock.writeFile(JSON.stringify({pid:process.pid}));
  let previous;try{previous=JSON.parse(await fsp.readFile(path.join(data,'bridge-complete.json'),'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
  if(previous&&(!/^2\.\d+\.\d+$/.test(previous.version)||compare(previous.version,m.version)>0))throw Error('Native migration record is newer or invalid');
  const dir=process.platform==='darwin'?path.join(os.homedir(),'Applications','SG-Client Native'):path.join(os.homedir(),'.local','share','SG-Client Native');await safeDirectory(dir);
  const final=path.join(dir,process.platform==='darwin'?'SG-Client.app':'SG-Client.AppImage');
  const exe=process.platform==='darwin'?path.join(final,'Contents','MacOS','sg-client'):final;
  if(!await matches(exe,m.exeSha256)){
   if(await exists(final))throw Error('Existing native installation preserved; use its updater');
   progress('Downloading new launcher…');const pkg=await download(m.url,m.size,(n,total)=>progress('Downloading new launcher…',Math.floor(n/total*100)),3);if(pkg.length!==m.size||sha(pkg)!==m.sha256.toLowerCase())throw Error('Native package checksum mismatch');
   progress('Installing new launcher…');await installCandidate(pkg,dir,target,m.exeSha256);
  }
  if(!await matches(exe,m.exeSha256))throw Error('Native executable verification failed');
  async function prepareCleanup(){try{await require('./nativeUnixCleanup').recordCleanup(app,data,m.version);}catch{log('Unix cleanup provenance unavailable; original Electron preserved.');}}
  if(previous&&previous.version===m.version&&await exists(path.join(data,'native-vault.bin'))){
   // Revalidate a handoff from the old icon; no reinstall or account export.
   await childReady(exe,data,m.version);
   if(process.platform==='linux'){try{await repairLinuxShortcut(exe);}catch{log('Native desktop entry deferred; existing entry preserved.');}}
   await prepareCleanup();return true;
  }
  progress('Protecting accounts…');await importVault(exe,require('./nativeMigration').readLegacyPayload());
  progress('Validating new launcher…');await childReady(exe,data,m.version);
  if(process.platform==='linux'){try{await repairLinuxShortcut(exe);}catch(e){log('Native desktop entry deferred; existing entry preserved.');}}
  await writeCompletion(data,m.version);
  await prepareCleanup();
  log('Unix native migration confirmed; original Electron retained for recovery.');return true;
 }catch(e){log('Unix bridge unavailable; preserving Electron fallback. '+String(e.message).slice(0,160));return false;}
 finally{if(lock){await lock.close().catch(()=>{});await fsp.rm(path.join(app.getPath('appData'),'SG-Client-Native','unix-bridge.lock'),{force:true}).catch(()=>{});}}
}
module.exports={TARGETS,verifyEnvelope,runUnixBridge,installCandidate,nativeEnv,writeCompletion,repairLinuxShortcut};
