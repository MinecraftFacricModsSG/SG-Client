// Offline metadata generator. Never publishes or logs private keys.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const ROOT='https://github.com/MinecraftFacricModsSG/SG-Client-Releases/releases/download/';
function manifestFor({version,installer,exe,signature,privateKey,publicKey}){
 if(!/^2\.\d+\.\d+$/.test(version))throw Error('Expected stable native version');
 for(const b of [installer,exe])if(!Buffer.isBuffer(b)||!b.length||b.length>200*1024*1024)throw Error('Invalid artifact');
 if(typeof signature!=='string'||!signature.trim()||signature.length>16384)throw Error('Missing Tauri signature');
 const key=crypto.createPrivateKey(privateKey),pub=crypto.createPublicKey(publicKey);
 if(key.asymmetricKeyType!=='ed25519'||pub.asymmetricKeyType!=='ed25519')throw Error('Expected Ed25519');
 const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
 const url=ROOT+'native-v'+version+'/SG-Client-Native-Setup.exe';
 const m={version,platform:'win32',arch:'x64',url,size:installer.length,sha256:hash(installer),exeSha256:hash(exe)};
 const raw=Buffer.from(JSON.stringify(m)),sig=crypto.sign(null,raw,key);
 if(!crypto.verify(null,raw,pub,sig))throw Error('Bridge keys do not match');
 return {bridge:{manifest:raw.toString('base64'),signature:sig.toString('base64')},latest:{version,notes:'SG-Client '+version,pub_date:new Date().toISOString(),platforms:{'windows-x86_64':{signature:signature.trim(),url}}}};
}
function main(){
 const [installer,exe,signature,out]=process.argv.slice(2);
 if(!installer||!exe||!signature||!out)throw Error('Expected installer, exe, signature, output directory');
 const version=require('../src-tauri/tauri.conf.json').version;
 const {bridge,latest}=manifestFor({version,installer:fs.readFileSync(installer),exe:fs.readFileSync(exe),signature:fs.readFileSync(signature,'utf8'),privateKey:process.env.SG_BRIDGE_PRIVATE_KEY,publicKey:process.env.SG_BRIDGE_PUBLIC_KEY});
 fs.mkdirSync(out,{recursive:true});
 fs.copyFileSync(installer,path.join(out,'SG-Client-Native-Setup.exe'));
 fs.copyFileSync(signature,path.join(out,'SG-Client-Native-Setup.exe.sig'));
 for(const [name,value] of [['native-bridge.json',bridge],['native-latest.json',latest]])fs.writeFileSync(path.join(out,name),JSON.stringify(value,null,2)+'\n');
 console.log('Signed metadata generated for '+version+'; no release published.');
}
if(require.main===module)main();
module.exports={manifestFor};
