// Generate separate authenticated Unix handoff metadata and Tauri platform entry.
// The workflow only packages artifacts; never changes a public channel.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {TARGETS,verifyEnvelope}=require('../src/main/nativeUnixBridge');
const ROOT='https://github.com/MinecraftFacricModsSG/SG-Client-Releases/releases/download/';
function make({target,version,installer,exe,signature,privateKey,publicKey}){
 const spec=TARGETS[target];if(!spec||!/^2\.\d+\.\d+$/.test(version))throw Error('Unsupported target/version');
 for(const b of [installer,exe])if(!Buffer.isBuffer(b)||!b.length||b.length>200*1024*1024)throw Error('Invalid package');
 if(!signature?.trim()||signature.length>16384)throw Error('Missing Tauri updater signature');
 if(target==='linux-x64'&&!installer.equals(exe))throw Error('Linux installer and executable must be the same AppImage');
 const key=crypto.createPrivateKey(privateKey),pub=crypto.createPublicKey(publicKey);
 if(key.asymmetricKeyType!=='ed25519'||pub.asymmetricKeyType!=='ed25519')throw Error('Expected Ed25519');
 const sha=b=>crypto.createHash('sha256').update(b).digest('hex'),[platform,arch]=target.split('-');
 const url=ROOT+'native-v'+version+'/'+spec.asset;
 const m={version,platform,arch,url,size:installer.length,sha256:sha(installer),exeSha256:sha(exe)};
 const raw=Buffer.from(JSON.stringify(m)),bridge={manifest:raw.toString('base64'),signature:crypto.sign(null,raw,key).toString('base64')};
 verifyEnvelope(bridge,pub,target);
 return {bridge,latest:{version,platforms:{[spec.updater]:{url,signature:signature.trim()}}}};
}
function main(){
 const [target,installer,exe,signature,out]=process.argv.slice(2);if(!TARGETS[target]||!installer||!exe||!signature||!out)throw Error('Expected target, installer, executable, signature, output directory');
 const version=require('../src-tauri/tauri.conf.json').version;
 const {bridge,latest}=make({target,version,installer:fs.readFileSync(installer),exe:fs.readFileSync(exe),signature:fs.readFileSync(signature,'utf8'),privateKey:process.env.SG_BRIDGE_PRIVATE_KEY,publicKey:process.env.SG_BRIDGE_PUBLIC_KEY});
 const asset=TARGETS[target].asset;fs.mkdirSync(out,{recursive:true});fs.copyFileSync(installer,path.join(out,asset));fs.copyFileSync(signature,path.join(out,asset+'.sig'));
 fs.writeFileSync(path.join(out,'native-bridge-'+target+'.json'),JSON.stringify(bridge,null,2)+'\n');fs.writeFileSync(path.join(out,'native-latest-'+target+'.json'),JSON.stringify(latest,null,2)+'\n');
 console.log('Authenticated candidate prepared for '+target+'; no release published.');
}
if(require.main===module)main();module.exports={make};
