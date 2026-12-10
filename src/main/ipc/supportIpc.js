const {clipboard}=require('electron');
const {API_BASE_URL}=require('../config');
const {buildReport,readTail}=require('../utils/reportBuilder');
const {getAppLogPath,getLogsDir}=require('../appLogger');
const {isValidId}=require('../utils/safePath');
const {findLatestCrashReport}=require('../launcher/crashReports');
const paths=require('../launcher/paths');
const {redactText}=require('../utils/redact');
const path=require('path'),os=require('os'),fs=require('fs/promises');
const AdmZip=require('adm-zip');
const targets=[
 ['SG-Client API',API_BASE_URL+'/api/health','health'],
 ['SG-Client login',API_BASE_URL+'/api/auth/session','auth'],
 ['Microsoft login','https://login.microsoftonline.com/consumers/v2.0/.well-known/openid-configuration'],
 ['Xbox Live','https://user.auth.xboxlive.com/user/authenticate'],
 ['XSTS','https://xsts.auth.xboxlive.com/xsts/authorize'],
 ['Minecraft services','https://api.minecraftservices.com/minecraft/profile'],
 ['Mojang sessions','https://sessionserver.mojang.com/'],
 ['Mojang metadata','https://piston-meta.mojang.com/mc/game/version_manifest_v2.json'],
 ['Minecraft assets','https://resources.download.minecraft.net/'],
 ['Minecraft libraries','https://libraries.minecraft.net/'],
 ['Fabric','https://meta.fabricmc.net/v2/versions/loader'],
 ['Forge','https://maven.minecraftforge.net/net/minecraftforge/forge/maven-metadata.xml'],
 ['NeoForge','https://maven.neoforged.net/releases/net/neoforged/neoforge/maven-metadata.xml']
];
async function probe([name,url,type]){
 const start=Date.now();
 try{
  const r=await fetch(url,{method:type==='auth'?'POST':'GET',...(type==='auth'?{body:'{}',headers:{'Content-Type':'application/json'}}:{}),redirect:'manual',signal:AbortSignal.timeout(9000)});
  let ok=r.ok||[400,401,403,404,405].includes(r.status);
  if(type){const json=await r.json().catch(()=>null);ok=type==='health'?r.status===200&&json?.ok===true&&json?.service==='sg-client-backend':r.status===400&&typeof json?.error==='string';}
  else if(r.body)await r.body.cancel().catch(()=>{});
  return {name,ok,ms:Date.now()-start,status:r.status};
 }catch{return {name,ok:false,ms:Date.now()-start,status:0};}
}
function safe(fn){return async(...args)=>{try{return {ok:true,...await fn(...args)};}catch(err){return {ok:false,error:err.message};}};}
async function systemText(){const r=await buildReport({type:'bug',includeLogs:false});return redactText(['SG-Client '+r.launcherVersion,r.os,os.cpus()[0]?.model||'', 'RAM: '+r.ramMb+' MB / allocated '+r.allocatedMb+' MB','GPU: '+r.gpu].join('\n'));}
module.exports=({ipcMain,dialog,getWindow})=>{
 ipcMain.handle('support:test',safe(async()=>({results:await Promise.all(targets.map(probe))})));
 ipcMain.handle('support:system',safe(async()=>{const text=await systemText();clipboard.writeText(text);return {text};}));
 ipcMain.handle('support:save-logs',safe(async(_e,id)=>{
  if(id!=null&&!isValidId(id))throw new Error('Invalid instance.');
  const picked=await dialog.showSaveDialog(getWindow(),{defaultPath:'SG-Client-support.zip',filters:[{name:'ZIP',extensions:['zip']}]});
  if(picked.canceled||!picked.filePath)return {canceled:true};
  const zip=new AdmZip();
  function add(name,file,max){const s=readTail(file,max);if(s)zip.addFile(name,Buffer.from(s));}
  add('launcher/app.log',getAppLogPath(),524288);add('launcher/app.old.log',path.join(getLogsDir(),'app.old.log'),524288);
  if(id){add('minecraft/latest.log',paths.getInstanceGameLogPath(id),786432);add('minecraft/launcher.log',paths.getInstanceLatestLogPath(id),524288);const crash=findLatestCrashReport(paths.getInstanceDir(id),0);if(crash)add('minecraft/crash.txt',crash,1048576);}
  zip.addFile('system.txt',Buffer.from(await systemText()));
  await fs.writeFile(picked.filePath,zip.toBuffer());return {};
 }));
};
