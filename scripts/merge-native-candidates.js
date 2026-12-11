const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {TARGETS,verifyEnvelope}=require('../src/main/nativeUnixBridge');
const {verify}=require('./verify-native-candidate');
function merge(root,key,version,out){
 const win=path.join(root,'SG-Client-native-signed');verify(win,key,version);
 const latest=JSON.parse(fs.readFileSync(path.join(win,'native-latest.json'),'utf8'));
 for(const [target,spec] of Object.entries(TARGETS)){
  const dir=path.join(root,'SG-Client-native-'+target),read=n=>fs.readFileSync(path.join(dir,n));
  const m=verifyEnvelope(JSON.parse(read('native-bridge-'+target+'.json')),key,target),bin=read(spec.asset);
  assert.equal(m.version,version);assert.equal(m.size,bin.length);assert.equal(m.sha256,crypto.createHash('sha256').update(bin).digest('hex'));
  const part=JSON.parse(read('native-latest-'+target+'.json'));assert.equal(part.version,version);
  assert.deepEqual(Object.keys(part.platforms),[spec.updater]);const update=part.platforms[spec.updater];assert.equal(update.url,m.url);assert.ok(update.signature);assert.equal(update.signature,read(spec.asset+'.sig').toString('utf8').trim());
  latest.platforms[spec.updater]=update;
 }
 fs.mkdirSync(out,{recursive:true});fs.writeFileSync(path.join(out,'native-latest.json'),JSON.stringify(latest,null,2)+'\n');
 return latest;
}
if(require.main===module)merge(process.argv[2],process.env.SG_BRIDGE_PUBLIC_KEY,require('../src-tauri/tauri.conf.json').version,process.argv[3]);module.exports={merge};
