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
async function download(url,limit){
 const signal=AbortSignal.timeout(180000);
 for(let n=0;n<6;n++){
  const u=new URL(url);
  if(u.protocol!=='https:'||u.port||u.username||u.password||!HOSTS.has(u.hostname))throw Error('Untrusted bridge host');
  const response=await fetch(u,{redirect:'manual',signal});
  if([301,302,303,307,308].includes(response.status)){const next=response.headers.get('location');await response.body?.cancel();if(!next)throw Error('Invalid bridge redirect');url=new URL(next,u).href;continue;}
  if(!response.ok||!response.body)throw Error('Bridge unavailable');
  const parts=[];let size=0;
  for await(const chunk of response.body){size+=chunk.length;if(size>limit)throw Error('Bridge download too large');parts.push(Buffer.from(chunk));}
  return Buffer.concat(parts,size);
 }
 throw Error('Too many redirects');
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
 const child=spawn(exe,['--bridge-ready='+nonce],{stdio:'ignore',windowsHide:false});
 let exited=false;child.once('error',()=>{exited=true;});child.once('exit',()=>{exited=true;});
 try{
  for(let i=0;i<120&&!exited;i++){
   await new Promise(r=>setTimeout(r,250));
   try{const v=JSON.parse(await fsp.readFile(ack,'utf8'));if(v.nonce===nonce&&v.version===m.version){child.unref();return true;}}catch{}
  }
  // If it did not confirm startup, keep the old launcher available.
  if(!exited)child.kill();return false;
 }finally{await fsp.rm(ack,{force:true}).catch(()=>{});}
}
async function runNativeBridge(app,log=()=>{}){
 if(!app.isPackaged||process.platform!=='win32'||process.arch!=='x64'||process.argv.includes('--skip-native-bridge'))return false;
 let key;try{key=fs.readFileSync(path.join(__dirname,'native-bridge-public.pem'));}catch{return false;}
 let tmp=null;
 try{
  const m=verifyEnvelope(JSON.parse((await download(MANIFEST,32768)).toString('utf8')),key);
  const local=process.env.LOCALAPPDATA;if(!local||!path.isAbsolute(local))throw Error('Local AppData unavailable');
  const dir=path.join(local,'SG-Client Native'),exe=path.join(dir,'sg-client-native-preview.exe');
  const data=path.join(app.getPath('appData'),'SG-Client-Native');
  const {exportVault}=require('./nativeMigration');
  await exportVault();
  if(!await matches(exe,m.exeSha256)){
   // Never reinstall an older bridge over a newer recorded native installation.
   try{const prev=JSON.parse(await fsp.readFile(path.join(data,'bridge-complete.json'),'utf8'));const cmp=(a,b)=>{const x=a.split('.').map(Number),y=b.split('.').map(Number);for(let i=0;i<3;i++)if(x[i]!==y[i])return x[i]-y[i];return 0;};if(cmp(prev.version,m.version)>0)throw Error('Native manifest is older than installed version');}catch(e){if(e.code!=='ENOENT')throw e;}
   const bytes=await download(m.url,m.size);if(bytes.length!==m.size||digest(bytes)!==m.sha256.toLowerCase())throw Error('Native installer checksum mismatch');
   tmp=await fsp.mkdtemp(path.join(os.tmpdir(),'sg-native-bridge-'));
   const installer=path.join(tmp,'SG-Client-Native-Setup.exe');await fsp.writeFile(installer,bytes,{flag:'wx'});
   await runInstaller(installer,dir);
   if(!await matches(exe,m.exeSha256))throw Error('Installed executable does not match signed manifest');
  }
  if(!await handoff(exe,m,data))throw Error('Native client did not confirm startup');
  await fsp.writeFile(path.join(data,'bridge-complete.json'),JSON.stringify({version:m.version,completedAt:Date.now()}));
  log('Native migration confirmed; original Electron installation retained.');return true;
 }catch(e){log('Native bridge unavailable; preserving Electron fallback. '+String(e.message).slice(0,160));return false;}
 finally{if(tmp)await fsp.rm(tmp,{recursive:true,force:true}).catch(()=>{});}
}
module.exports={verifyEnvelope,runNativeBridge};
