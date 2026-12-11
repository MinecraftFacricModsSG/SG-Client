// Opt-in build-time Windows bridge. No key = no migration, no network request.
const fs=require('node:fs'),fsp=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {spawn}=require('node:child_process');
const ROOT='https://github.com/MinecraftFacricModsSG/SG-Client-Releases/releases/download/';
const MANIFEST=ROOT+'native-stable/native-bridge.json';
const HOSTS=new Set(['github.com','release-assets.githubusercontent.com','objects.githubusercontent.com']);
const MAX=200*1024*1024;
function verifyEnvelope(envelope,key){
 if(!envelope||typeof envelope.manifest!=='string'||typeof envelope.signature!=='string'||envelope.manifest.length>24000||envelope.signature.length>256)throw Error('Invalid bridge metadata');
 const raw=Buffer.from(envelope.manifest,'base64'),sig=Buffer.from(envelope.signature,'base64');
 if(sig.length!==64||!crypto.verify(null,raw,key,sig))throw Error('Bridge signature invalid');
 const m=JSON.parse(raw.toString('utf8'));
 if(!/^2\.\d+\.\d+$/.test(m.version)||m.platform!=='win32'||m.arch!=='x64'||!Number.isSafeInteger(m.size)||m.size<=0||m.size>MAX||!(/^[a-f0-9]{64}$/i.test(m.sha256))||!(/^[a-f0-9]{64}$/i.test(m.exeSha256)))throw Error('Unsupported bridge package');
 if(m.url!==ROOT+'native-v'+m.version+'/SG-Client-Native-Setup.exe')throw Error('Bridge package origin invalid');
 return m;
}
// Explicit isolated QA feed. The metadata must still verify with the embedded
// Ed25519 key and the installer must still match the signed checksum. It is
// never selected automatically; the public URLs in manifests are unchanged.
async function localTestArtifact(url,limit,root){
 if(!path.isAbsolute(root))throw Error('Test feed must be an absolute directory');
 const parsed=new URL(url);
 if(parsed.origin!=='https://github.com'||!parsed.href.startsWith(ROOT)||parsed.search||parsed.hash)throw Error('Test feed origin invalid');
 const name=path.posix.basename(parsed.pathname);
 if(!/^(?:native-bridge(?:-(?:darwin-x64|darwin-arm64|linux-x64))?\.json|SG-Client-Native-Setup\.exe|SG-Client-Native-macOS-(?:x64|arm64)\.app\.tar\.gz|SG-Client-Native-linux-x64\.AppImage)$/.test(name))throw Error('Test artifact not permitted');
 const file=path.join(root,name),stat=await fsp.lstat(file);
 if(!stat.isFile()||stat.isSymbolicLink()||stat.size>limit)throw Error('Invalid test artifact');
 const bytes=await fsp.readFile(file);if(bytes.length>limit)throw Error('Invalid test artifact size');return bytes;
}
async function downloadOnce(url,limit,onProgress=()=>{}){
 const testFeed=process.env.SG_NATIVE_TEST_FEED;
 if(testFeed)return localTestArtifact(url,limit,testFeed);
 const signal=AbortSignal.timeout(180000);
 for(let n=0;n<6;n++){
  const u=new URL(url);
  if(u.protocol!=='https:'||u.port||u.username||u.password||!HOSTS.has(u.hostname))throw Error('Untrusted bridge host');
  const response=await fetch(u,{redirect:'manual',signal});
  if([301,302,303,307,308].includes(response.status)){const next=response.headers.get('location');await response.body?.cancel();if(!next)throw Error('Invalid bridge redirect');url=new URL(next,u).href;continue;}
  if(!response.ok||!response.body)throw Error('Bridge unavailable');
  const parts=[];let size=0,lastPercent=-1;
  for await(const chunk of response.body){size+=chunk.length;if(size>limit)throw Error('Bridge download too large');parts.push(Buffer.from(chunk));const percent=Math.floor(size/limit*100);if(percent!==lastPercent){lastPercent=percent;onProgress(size,limit); }}
  return Buffer.concat(parts,size);
 }
 throw Error('Too many redirects');
}
async function download(url,limit,onProgress=()=>{},attempts=1,onRetry=()=>{}){
 for(let attempt=1;;attempt++){try{return await downloadOnce(url,limit,onProgress);}catch(e){if(attempt>=attempts||process.env.SG_NATIVE_TEST_FEED)throw e;onRetry(attempt+1);await new Promise(r=>setTimeout(r,500*attempt));}}
}
function digest(data){return crypto.createHash('sha256').update(data).digest('hex');}
async function matches(file,sha){try{const stat=await fsp.lstat(file);if(!stat.isFile()||stat.size>MAX)return false;const h=crypto.createHash('sha256');for await(const chunk of fs.createReadStream(file))h.update(chunk);return h.digest('hex')===sha.toLowerCase();}catch{return false;}}
function runInstaller(exe,dir){
 return new Promise((resolve,reject)=>{
  // NSIS /D must be the last argument and unquoted, even with spaces.
  if(dir.includes('"')||!path.isAbsolute(dir))return reject(Error('Invalid install location'));
  const child=spawn(exe,['/S','/D='+dir],{windowsVerbatimArguments:true,windowsHide:true,stdio:'ignore'});
  const timer=setTimeout(()=>{child.kill();reject(Error('Native installer timed out'));},300000);
  child.once('error',e=>{clearTimeout(timer);reject(e);});
  child.once('exit',code=>{clearTimeout(timer);if(code===0)resolve();else reject(Error('Native installer failed'));});
 });
}
async function handoff(exe,m,dir){
 const nonce=crypto.randomBytes(16).toString('hex'),ack=path.join(dir,'handoff-'+nonce+'.json');
 const child=spawn(exe,['--bridge-ready='+nonce],{cwd:path.dirname(exe),stdio:'ignore',windowsHide:false,detached:true});
 let exited=false;child.once('error',()=>{exited=true;});child.once('exit',()=>{exited=true;});
 try{
  for(let i=0;i<480&&!exited;i++){
   await new Promise(r=>setTimeout(r,250));
   try{const v=JSON.parse(await fsp.readFile(ack,'utf8'));if(v.nonce===nonce&&v.version===m.version){await new Promise(r=>setTimeout(r,1000));if(exited)return false;child.unref();return nonce;}}catch{}
  }
  // If it did not confirm startup, keep the old launcher available.
  if(!exited)child.kill();return false;
 }finally{await fsp.rm(ack,{force:true}).catch(()=>{});}
}
// Only change our known shortcuts. Do not overwrite another application's link.
function repairNativeShortcuts(app,exe){
 const {shell}=require('electron');
 const legacy=path.join(process.env.LOCALAPPDATA,'Programs','sg-client','SG-Client.exe');
 const dirs=[app.getPath('desktop'),path.join(app.getPath('appData'),'Microsoft','Windows','Start Menu','Programs')];
 for(const dir of dirs){
  if(!fs.existsSync(dir))continue;
  const link=path.join(dir,'SG-Client.lnk');
  if(fs.existsSync(link)){
   const old=shell.readShortcutLink(link);
   if(![exe,legacy].some(p=>path.normalize(p).toLowerCase()===path.normalize(old.target||'').toLowerCase()))throw Error('Unexpected shortcut target; original preserved');
  }
  if(!shell.writeShortcutLink(link,'create',{target:exe,cwd:path.dirname(exe),args:'',icon:exe,iconIndex:0,description:'SG-Client'}))throw Error('Could not repair launcher shortcut');
 }
}
async function runNativeBridge(app,log=()=>{},progress=()=>{}){
 if(process.platform==='darwin'||process.platform==='linux')return require('./nativeUnixBridge').runUnixBridge(app,log,progress,{download});
 if(!app.isPackaged||process.platform!=='win32'||process.arch!=='x64'||process.argv.includes('--skip-native-bridge'))return false;
 let key;try{key=fs.readFileSync(path.join(__dirname,'native-bridge-public.pem'));}catch{return false;}
 let tmp=null,stage='manifest',started=Date.now();
 const step=(name,message,percent=null)=>{stage=name;log('Native migration stage: '+name+' ('+(Date.now()-started)+'ms)');progress(message,percent);};
 try{
  step('manifest','Checking secure launcher migration…');
  const m=verifyEnvelope(JSON.parse((await download(MANIFEST,32768)).toString('utf8')),key);
  const local=process.env.LOCALAPPDATA;if(!local||!path.isAbsolute(local))throw Error('Local AppData unavailable');
  const dir=path.join(local,'SG-Client Native'),exe=path.join(dir,'sg-client.exe');
  const data=path.join(app.getPath('appData'),'SG-Client-Native');
  const {exportVault}=require('./nativeMigration');
  step('vault','Protecting accounts…');
  await exportVault();
  if(!await matches(exe,m.exeSha256)){
   // Never reinstall an older bridge over a newer recorded native installation.
   try{const prev=JSON.parse(await fsp.readFile(path.join(data,'bridge-complete.json'),'utf8'));const cmp=(a,b)=>{const x=a.split('.').map(Number),y=b.split('.').map(Number);for(let i=0;i<3;i++)if(x[i]!==y[i])return x[i]-y[i];return 0;};if(cmp(prev.version,m.version)>0)throw Error('Native manifest is older than installed version');}catch(e){if(e.code!=='ENOENT')throw e;}
   step('download','Downloading new launcher…',0);
   // Reuse only a previously authenticated complete installer, never a partial download.
   const cache=path.join(data,'bridge-installer-'+m.sha256.toLowerCase()+'.exe');
   let bytes;
   if(await matches(cache,m.sha256)){bytes=await fsp.readFile(cache);log('Native migration: verified installer cache hit');}
   else bytes=await download(m.url,m.size,(n,total)=>progress('Downloading new launcher…',Math.floor(n/total*100)),3,n=>log('Native migration: download retry '+n+'/3'));
   if(bytes.length!==m.size||digest(bytes)!==m.sha256.toLowerCase())throw Error('Native installer checksum mismatch');
   if(!process.env.SG_NATIVE_TEST_FEED){try{await fsp.writeFile(cache,bytes,{flag:'wx',mode:0o600});}catch{}}
   tmp=await fsp.mkdtemp(path.join(os.tmpdir(),'sg-native-bridge-'));
   const installer=path.join(tmp,'SG-Client-Native-Setup.exe');await fsp.writeFile(installer,bytes,{flag:'wx'});
   step('install','Installing new launcher…');
   await runInstaller(installer,dir);
   if(!await matches(exe,m.exeSha256))throw Error('Installed executable does not match signed manifest');
  }
  step('handoff','Opening and validating new launcher…');
  const nonce=await handoff(exe,m,data);
  if(!nonce)throw Error('Native client did not confirm startup');
  try{repairNativeShortcuts(app,exe);}catch(e){log('Shortcut repair deferred; native cleanup will retry. '+String(e.message).slice(0,120));}
  await fsp.writeFile(path.join(data,'bridge-complete.json'),JSON.stringify({version:m.version,completedAt:Date.now(),nonce}));
  await fsp.rm(path.join(data,'bridge-installer-'+m.sha256.toLowerCase()+'.exe'),{force:true}).catch(()=>{});
  log('Native migration confirmed; original Electron installation retained. Total '+(Date.now()-started)+'ms');return true;
 }catch(e){log('Native bridge unavailable; preserving Electron fallback. Stage='+stage+' elapsed='+ (Date.now()-started)+'ms '+String(e.message).replace(/https?:\/\/\S+/g,'[url]').slice(0,160));progress('Migration unavailable. Opening your current launcher…');return false;}
 finally{if(tmp)await fsp.rm(tmp,{recursive:true,force:true}).catch(()=>{});}
}
module.exports={verifyEnvelope,runNativeBridge,localTestArtifact};
