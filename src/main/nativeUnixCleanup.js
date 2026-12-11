// Record only the Electron installation actually running the verified bridge.
// Native code independently validates this record before retiring anything.
const fs=require('node:fs'),fsp=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {execFile}=require('node:child_process');const exec=require('node:util').promisify(execFile);
const LEGACY=/^1\.\d+\.\d+$/;
function eligible(source,home,platform){
 if(typeof source!=='string'||!path.isAbsolute(source)||path.normalize(source)!==source||/[\r\n\0]/.test(source))return false;
 const parent=path.dirname(source),name=path.basename(source);
 const allowed=platform==='darwin'?['Applications','Downloads','Desktop']:platform==='linux'?['Applications','Downloads','Desktop','.local/bin']:[];
 if(!allowed.map(x=>path.join(home,x)).includes(parent)&&!(platform==='linux'&&parent===home))return false;
 return platform==='darwin'?name==='SG-Client.app':platform==='linux'&&/^SG-Client(?:-1\.\d+\.\d+)?\.AppImage$/.test(name);
}
async function shaFile(p){const h=crypto.createHash('sha256');for await(const chunk of fs.createReadStream(p))h.update(chunk);return h.digest('hex');}
async function plainOwned(p,home,uid){
 if(await fsp.realpath(p)!==p)throw Error('Legacy path traverses an alias');
 for(let cur=p;;cur=path.dirname(cur)){const st=await fsp.lstat(cur);if(st.isSymbolicLink()||st.uid!==uid)throw Error('Legacy path not owned by current user');if(cur===home)break;if(!cur.startsWith(home+path.sep))throw Error('Legacy path outside home');}
}
async function recordCleanup(app,data,version){
 const platform=process.platform,home=os.homedir();
 if(!app.isPackaged||!LEGACY.test(app.getVersion())||!/^2\.\d+\.\d+$/.test(version)||typeof process.getuid!=='function'||process.getuid()===0)return false;
 const uid=process.getuid();let source,binary;
 if(platform==='darwin'){
  binary=process.execPath;const suffix='/Contents/MacOS/SG-Client';if(!binary.endsWith(suffix))return false;source=binary.slice(0,-suffix.length);
  if(!eligible(source,home,platform))return false;
  await plainOwned(source,home,uid);await plainOwned(binary,home,uid);
  if(app.getAppPath()!==path.join(source,'Contents','Resources','app.asar'))return false;
  const plist=path.join(source,'Contents','Info.plist');await plainOwned(plist,home,uid);
  const id=await exec('/usr/libexec/PlistBuddy',['-c','Print :CFBundleIdentifier',plist],{timeout:5000});
  if(id.stdout.trim()!=='com.carlitossg.sgclient')return false;
 }else if(platform==='linux'){
  source=process.env.APPIMAGE;const mount=process.env.APPDIR;
  if(!source||!mount||!path.isAbsolute(mount)||!app.getAppPath().startsWith(mount+path.sep)||!eligible(source,home,platform))return false;
  await plainOwned(source,home,uid);binary=source;
  const f=await fsp.open(source,'r');try{const b=Buffer.alloc(11);if((await f.read(b,0,11,0)).bytesRead!==11||!b.subarray(0,4).equals(Buffer.from([0x7f,0x45,0x4c,0x46]))||!b.subarray(8,11).equals(Buffer.from([0x41,0x49,0x02])))return false;}finally{await f.close();}
 }else return false;
 const st=await fsp.lstat(source,{bigint:true});if(platform==='darwin'?!st.isDirectory():!st.isFile())return false;
 const record={platform,source,device:String(st.dev),inode:String(st.ino),sha256:await shaFile(binary),legacyVersion:app.getVersion(),version,pid:process.pid};
 const dest=path.join(data,'unix-electron-cleanup.json');
 // Never replace an existing provenance record (including symlinks).
 const temp=path.join(data,'.cleanup-plan-'+crypto.randomBytes(16).toString('hex'));
 try{const f=await fsp.open(temp,'wx',0o600);try{await f.writeFile(JSON.stringify(record));await f.sync();}finally{await f.close();}try{await fsp.link(temp,dest);}catch(e){if(e.code!=='EEXIST')throw e;}}
 finally{await fsp.unlink(temp).catch(()=>{});}
 return true;
}
module.exports={eligible,recordCleanup};
