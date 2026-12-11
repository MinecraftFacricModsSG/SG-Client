// Explicit production gate; never runs on a normal push or a validation run.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),os=require('node:os');
const {execFileSync}=require('node:child_process');
const {merge}=require('./merge-native-candidates');
const {verifyAll}=require('./verify-electron-candidate');
const repo='MinecraftFacricModsSG/SG-Client-Releases';
const native=require('../src-tauri/tauri.conf.json').version,electron=require('../package.json').version;
const gh=(...args)=>execFileSync('gh',[...args,'--repo',repo],{stdio:'inherit'});
function publish(root){
 assert.equal(process.env.SG_RELEASE_APPROVED,native,'Set environment approval variable to the exact native version after real platform QA');
 assert.ok(process.env.GH_TOKEN&&process.env.SG_BRIDGE_PUBLIC_KEY,'Missing release credentials');
 const out=fs.mkdtempSync(path.join(os.tmpdir(),'sg-publish-'));
 try{
  merge(root,process.env.SG_BRIDGE_PUBLIC_KEY,native,out);
  const inv=verifyAll(root,out,process.env.GITHUB_SHA,process.env.GITHUB_RUN_ID);
  const original=JSON.parse(fs.readFileSync(path.join(root,'SG-Client-verified-update-manifest-NOT-PUBLISHED','candidate-inventory.json'),'utf8'));
  assert.deepEqual(inv,original,'Artifacts differ from verified run');
  let adhoc=false;
  for(const target of ['darwin-x64','darwin-arm64']){
   const status=fs.readFileSync(path.join(root,'SG-Client-native-'+target,'macos-signing-status.txt'),'utf8').trim();
   if(status==='macOS Gatekeeper assessment passed')continue;
   assert.equal(status,'macOS ad-hoc signature verified; NOT notarized','Unrecognized or invalid Mac signature');
   assert.equal(process.env.SG_MAC_ADHOC_APPROVED,native,'Explicit version-specific approval required for non-notarized macOS distribution');
   adhoc=true;
  }
  const macNotice=adhoc?' macOS builds use ad-hoc signing and are NOT notarized by Apple. macOS may block initial launch; use the normal system approval flow only if you trust the downloaded release.':'';
  const nativeAssets=[],electronAssets=[],stable=[path.join(out,'native-latest.json')];
  for(const item of inv.assets){
   const file=path.join(root,item.artifact,item.name);
   if(item.artifact.startsWith('SG-Client-electron-'))electronAssets.push(file);
   else if(item.name.startsWith('native-bridge')&&item.name.endsWith('.json'))stable.push(file);
   else if(!item.name.startsWith('native-latest')&&!item.name.endsWith('status.txt'))nativeAssets.push(file);
  }
  for(const list of [nativeAssets,electronAssets])assert.equal(new Set(list.map(x=>path.basename(x))).size,list.length,'Duplicate release asset name');
  // Drafts receive all binaries first. No update manifest points at missing binaries.
  const ntag='native-v'+native,etag='v'+electron;
  gh('release','create',ntag,'--draft','--title','SG-Client '+native,'--notes','Signed native launcher.'+macNotice,...nativeAssets);
  gh('release','create',etag,'--draft','--title','SG-Client migration '+electron,'--notes','Migration to SG-Client Native.'+macNotice,...electronAssets);
  gh('release','edit',ntag,'--draft=false','--prerelease');
  gh('release','upload','native-stable',...stable,'--clobber');
  gh('release','edit',etag,'--draft=false','--latest');
 }finally{fs.rmSync(out,{recursive:true,force:true});}
}
if(require.main===module)publish(process.argv[2]);module.exports={publish};
