const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const {verifyEnvelope}=require('../src/main/nativeBridge');
function verify(dir,key,version){
 const read=name=>fs.readFileSync(path.join(dir,name));
 const m=verifyEnvelope(JSON.parse(read('native-bridge.json')),key);
 const installer=read('SG-Client-Native-Setup.exe');
 assert.equal(m.version,version);assert.equal(m.size,installer.length);
 assert.equal(m.sha256,crypto.createHash('sha256').update(installer).digest('hex'));
 const latest=JSON.parse(read('native-latest.json'));
 assert.equal(latest.version,version);
 assert.equal(latest.platforms['windows-x86_64'].url,m.url);
 const signature=read('SG-Client-Native-Setup.exe.sig').toString('utf8').trim();
 assert.ok(signature);assert.equal(latest.platforms['windows-x86_64'].signature,signature);
 console.log('Signed bridge and matching installer/update metadata verified; Tauri signature is verified by native updater.');
}
if(require.main===module)verify(process.argv[2],process.env.SG_BRIDGE_PUBLIC_KEY,require('../src-tauri/tauri.conf.json').version);
module.exports={verify};
