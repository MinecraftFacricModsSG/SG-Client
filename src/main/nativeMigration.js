const {app,safeStorage}=require('electron');
const fs=require('fs'),path=require('path');
const {spawnSync}=require('child_process');
const {getHardwareId}=require('./utils/hardwareId');
async function exportVault({preview=false}={}){
 const target=path.join(app.getPath('appData'),preview?'SG-Client-Native-Preview':'SG-Client-Native','native-vault.bin');
 if(process.platform!=='win32')throw Error('This migration is Windows only.');
 if(fs.existsSync(target)){return {existing:true};}
 let original=null;const old=path.join(app.getPath('userData'),'session.dat');
 if(fs.existsSync(old)){
  if(!safeStorage.isEncryptionAvailable())throw Error('Secure storage unavailable. Original session unchanged.');
  const data=fs.readFileSync(old);
  // Refuse an unreadable credential file instead of silently overwriting it.
  original=JSON.parse(safeStorage.decryptString(data));
 }
 const source=original?.version===2?original.accounts:original?[original]:[];
 const accounts=source.filter(s=>typeof s?.msRefreshToken==='string'&&s.msRefreshToken&&/^[a-f0-9]{32}$/i.test(s?.profile?.id||'')).map(s=>({profile:{id:s.profile.id.toLowerCase(),name:s.profile.name},refreshToken:s.msRefreshToken}));
 const active=String(original?.activeId||original?.profile?.id||'').toLowerCase();
 const payload={version:1,hwid:getHardwareId(),activeId:accounts.some(a=>a.profile.id===active)?active:null,accounts};
 // DPAPI CurrentUser; plaintext only in stdin (never in arguments, files or logs).
 const ps=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 const cmd="Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd()); $e=[Security.Cryptography.ProtectedData]::Protect($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Write([Convert]::ToBase64String($e))";
 const result=spawnSync(ps,['-NoProfile','-NonInteractive','-Command',cmd],{input:Buffer.from(JSON.stringify(payload)).toString('base64'),encoding:'utf8',windowsHide:true,maxBuffer:4*1024*1024,timeout:20000});
 if(result.status!==0||!result.stdout?.trim())throw Error('Windows DPAPI export failed.');
 const encrypted=Buffer.from(result.stdout.trim(),'base64');
 if(encrypted.length<32)throw Error('Invalid protected export.');
 fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,encrypted,{flag:'wx',mode:0o600});
 return {accounts:accounts.length};
}

module.exports={exportVault};
