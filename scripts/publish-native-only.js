// Native-only production publisher. Electron Latest remains untouched.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),os=require('node:os');
const {execFileSync}=require('node:child_process');
const {merge}=require('./merge-native-candidates');
const {fileInfo}=require('./verify-electron-candidate');
const {verifyEnvelope:verifyWindows}=require('../src/main/nativeBridge');
const {verifyEnvelope:verifyUnix,TARGETS}=require('../src/main/nativeUnixBridge');
const repo='MinecraftFacricModsSG/SG-Client-Releases';
const native=require('../src-tauri/tauri.conf.json').version;
const names=['native-bridge.json','native-bridge-darwin-x64.json','native-bridge-darwin-arm64.json','native-bridge-linux-x64.json','native-latest.json'];
function compareVersions(a,b){
 const parse=s=>{assert.match(s,/^2\.\d+\.\d+$/,'Invalid stable version');return s.split('.').map(Number);};
 const x=parse(a),y=parse(b);for(let i=0;i<3;i++)if(x[i]!==y[i])return x[i]<y[i]?-1:1;return 0;
}
function sameAsset(remote,file){const i=fileInfo(file);return remote?.state==='uploaded'&&remote.size===i.size&&remote.digest==='sha256:'+i.hash;}
function verifyRemote(release,files){
 assert.equal(release.assets.length,files.length,'Unexpected release asset count');
 for(const file of files){const matches=release.assets.filter(a=>a.name===path.basename(file));assert.equal(matches.length,1,'Missing/duplicate asset '+path.basename(file));assert.ok(sameAsset(matches[0],file),'Remote SHA-256 mismatch: '+path.basename(file));}
}
function cli(...args){return execFileSync('gh',args,{encoding:'utf8',stdio:['ignore','pipe','pipe'],maxBuffer:8*1024*1024});}
function gh(...args){return cli(...args,'--repo',repo);}
function release(tag,optional=false){
 try{return JSON.parse(cli('api','repos/'+repo+'/releases/tags/'+tag));}
 catch(e){
  if(!/HTTP 404/.test(String(e.stderr)))throw e;
  // The tag endpoint may omit drafts. Authenticated release listing includes them.
  const pages=JSON.parse(cli('api','--paginate','--slurp','repos/'+repo+'/releases?per_page=100'));
  const matches=pages.flat().filter(row=>row.tag_name===tag);
  assert.ok(matches.length<=1,'Duplicate release tag');
  if(matches.length)return matches[0];
  if(optional)return null;
  throw e;
 }
}
function releaseById(id,tag){
 assert.match(String(id),/^\d+$/);
 const row=JSON.parse(cli('api','repos/'+repo+'/releases/'+id));
 assert.equal(row.tag_name,tag,'Release ID does not match requested version');
 assert.equal(String(row.id),String(id));
 return row;
}
function createDraft(tag,notes){
 const row=JSON.parse(cli('api','--method','POST','repos/'+repo+'/releases','-f','tag_name='+tag,'-f','name=SG-Client '+native,'-f','body='+notes,'-F','draft=true','-F','prerelease=false','-f','make_latest=false'));
 assert.equal(row.tag_name,tag);assert.equal(row.draft,true);assert.match(String(row.id),/^\d+$/);
 return row;
}
async function uploadCandidate(id,file){
 assert.match(String(id),/^\d+$/);
 const url='https://uploads.github.com/repos/'+repo+'/releases/'+id+'/assets?name='+encodeURIComponent(path.basename(file));
 const response=await fetch(url,{method:'POST',redirect:'error',headers:{Authorization:'Bearer '+process.env.GH_TOKEN,Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28','Content-Type':'application/octet-stream'},body:fs.readFileSync(file),signal:AbortSignal.timeout(300000)});
 if(!response.ok)throw Error('Release asset upload failed: '+path.basename(file)+' HTTP '+response.status);
 const row=await response.json();assert.ok(sameAsset(row,file),'Uploaded asset digest differs: '+path.basename(file));
}
function latestTag(){return JSON.parse(cli('api','repos/'+repo+'/releases/latest')).tag_name;}
function collect(root,out,version,key){
 const merged=merge(root,key,version,out);
 const verified=path.join(root,'SG-Client-verified-update-manifest-NOT-PUBLISHED','native-latest.json');
 assert.deepEqual(merged,JSON.parse(fs.readFileSync(verified,'utf8')),'Verified manifest differs from current candidates');
 const win=path.join(root,'SG-Client-native-signed');
 const assets=['SG-Client-Native-Setup.exe','SG-Client-Native-Setup.exe.sig'].map(n=>path.join(win,n));
 const stable=[path.join(win,names[0])];
 let adhoc=false;
 for(const [target,spec] of Object.entries(TARGETS)){
  const dir=path.join(root,'SG-Client-native-'+target);
  assets.push(path.join(dir,spec.asset),path.join(dir,spec.asset+'.sig'));
  const ext=target.startsWith('darwin')?'.dmg':'.deb';
  const installers=fs.readdirSync(dir).filter(n=>n.endsWith(ext));
  assert.equal(installers.length,1,'Missing or duplicate platform installer');
  assert.match(installers[0],/^[A-Za-z0-9._+-]+$/);
  assert.ok(installers[0].includes(version),'Wrong platform installer version');
  assets.push(path.join(dir,installers[0]));
  stable.push(path.join(dir,'native-bridge-'+target+'.json'));
  if(target.startsWith('darwin')){
   const status=fs.readFileSync(path.join(dir,'macos-signing-status.txt'),'utf8').trim();
   if(status!=='macOS Gatekeeper assessment passed'){
    assert.equal(status,'macOS ad-hoc signature verified; NOT notarized','Invalid macOS signing status');
    assert.ok(process.env.SG_MAC_ADHOC_REQUESTED==='true'||process.env.SG_MAC_ADHOC_APPROVED===version,'Non-notarized macOS requires explicit approval');
    adhoc=true;
   }
  }
 }
 stable.push(path.join(out,'native-latest.json'));
 assert.equal(assets.length,11);assert.equal(new Set(assets.map(x=>path.basename(x))).size,11);
 assert.deepEqual(stable.map(x=>path.basename(x)).sort(),[...names].sort());
 for(const file of [...assets,...stable])fileInfo(file);
 return {assets,stable,adhoc};
}
function validateBackup(dir,key){
 const get=n=>JSON.parse(fs.readFileSync(path.join(dir,n),'utf8'));
 const old=get('native-latest.json'),w=verifyWindows(get('native-bridge.json'),key);
 assert.equal(w.version,old.version);assert.equal(w.url,old.platforms['windows-x86_64'].url);
 for(const [target,spec] of Object.entries(TARGETS)){const m=verifyUnix(get('native-bridge-'+target+'.json'),key,target);assert.equal(m.version,old.version);assert.equal(m.url,old.platforms[spec.updater].url);}
 return old.version;
}
function activate({stable,backup,upload,inspect}){
 const old=names.map(n=>path.join(backup,n));
 const attempted=[];
 try{
  // Per-platform bridge first; the general updater manifest is the final switch.
  for(const file of stable){attempted.push(path.basename(file));upload(file);const row=inspect().assets.find(a=>a.name===path.basename(file));assert.ok(sameAsset(row,file),'Manifest upload mismatch');}
  verifyRemote(inspect(),stable);
 }catch(e){
  const errors=[];
  for(const n of attempted.reverse())try{upload(path.join(backup,n));}catch(err){errors.push(n);}
  try{verifyRemote(inspect(),old);}catch(err){errors.push('verification');}
  if(errors.length)throw Error('Stable rollback incomplete: '+errors.join(', ')+'. Restore native-stable-recovery artifact manually.',{cause:e});
  throw Error('Publication stopped; previous stable manifests restored.',{cause:e});
 }
}
async function publish(root,backup){
 assert.equal(process.env.SG_NATIVE_AUTO_APPROVED,'true','Explicit native publication marker required');
 assert.equal(process.env.GITHUB_EVENT_NAME,'push');assert.equal(process.env.GITHUB_REF,'refs/heads/dev/rust-tauri');
 assert.ok(process.env.GH_TOKEN&&process.env.SG_BRIDGE_PUBLIC_KEY,'Missing release credentials');
 const key=process.env.SG_BRIDGE_PUBLIC_KEY,tag='native-v'+native,out=fs.mkdtempSync(path.join(os.tmpdir(),'sg-native-publish-'));
 try{
  const {assets,stable,adhoc}=collect(root,out,native,key);
  const before=release('native-stable'),previousLatest=latestTag();
  assert.ok(!before.draft,'Stable channel is not public');
  fs.mkdirSync(backup,{recursive:true});
  gh('release','download','native-stable','--pattern','native-*.json','--dir',backup,'--clobber');
  verifyRemote(before,names.map(n=>path.join(backup,n)));
  const old=validateBackup(backup,key),order=compareVersions(native,old);
  assert.ok(order>=0,'Refusing to downgrade the stable channel');
  let candidate=process.env.SG_NATIVE_DRAFT_ID?releaseById(process.env.SG_NATIVE_DRAFT_ID,tag):release(tag,true);
  if(order===0){verifyRemote(before,stable);assert.ok(candidate&&!candidate.draft&&!candidate.prerelease);verifyRemote(candidate,assets);console.log('Native release already published and verified.');return;}
  if(!candidate){
   candidate=createDraft(tag,'Signed native launcher. '+(adhoc?'macOS ad-hoc signed; NOT notarized by Apple. ':'')+'Build '+(process.env.SG_NATIVE_SOURCE_RUN||process.env.GITHUB_RUN_ID));
  }
  // A rerun may finish a previously created draft, but never replace mismatching binaries.
  for(const row of candidate.assets){const local=assets.find(f=>path.basename(f)===row.name);assert.ok(local&&sameAsset(row,local),'Existing asset differs; refusing to overwrite '+row.name);}
  for(const file of assets)if(!candidate.assets.some(a=>a.name===path.basename(file))){assert.ok(candidate.draft,'Public release is incomplete');await uploadCandidate(candidate.id,file);}
  verifyRemote(releaseById(candidate.id,tag),assets);
  if(candidate.draft)cli('api','--method','PATCH','repos/'+repo+'/releases/'+candidate.id,'-F','draft=false','-F','prerelease=false','-f','make_latest=false');
  const published=releaseById(candidate.id,tag);assert.ok(!published.draft&&!published.prerelease,'Native release not public');verifyRemote(published,assets);
  assert.equal(latestTag(),previousLatest,'Electron Latest changed unexpectedly');
  // Detect external/manual publication since the initial snapshot.
  verifyRemote(release('native-stable'),names.map(n=>path.join(backup,n)));
  activate({stable,backup,upload:file=>gh('release','upload','native-stable',file,'--clobber'),inspect:()=>release('native-stable')});
  console.log('Published '+tag+' and all five stable manifests. Electron Latest preserved.');
 }finally{fs.rmSync(out,{recursive:true,force:true});}
}
if(require.main===module)publish(process.argv[2],process.argv[3]).catch(e=>{console.error(e.message);process.exitCode=1;});
module.exports={compareVersions,sameAsset,verifyRemote,activate,collect};
