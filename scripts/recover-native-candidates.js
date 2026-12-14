// Recovery is intentionally limited to already verified binaries from this repository.
const assert=require('node:assert/strict'),fs=require('node:fs');
const {execFileSync}=require('node:child_process');
const repo='MinecraftFacricModsSG/SG-Client';
const cli=(cmd,args)=>execFileSync(cmd,args,{encoding:'utf8',stdio:['ignore','pipe','pipe'],maxBuffer:8*1024*1024});
const api=endpoint=>JSON.parse(cli('gh',['api',endpoint]));
function recoveryMarker(message){
 const rows=[...message.matchAll(/\[recover-native:(\d+):(\d+)\]/g)];
 assert.equal(rows.length,1,'Exactly one recovery marker is required');
 return {run:rows[0][1],draft:rows[0][2]};
}
function recover(){
 assert.equal(process.env.GITHUB_REPOSITORY,repo);assert.equal(process.env.GITHUB_REF,'refs/heads/dev/rust-tauri');
 const {run,draft}=recoveryMarker(process.env.SG_RECOVERY_MESSAGE||'');
 assert.ok((process.env.SG_RECOVERY_MESSAGE||'').includes('[publish-native]'));
 const source=api('repos/'+repo+'/actions/runs/'+run);
 assert.equal(source.repository.full_name,repo);assert.equal(source.head_branch,'dev/rust-tauri');assert.equal(source.event,'push');
 assert.equal(source.status,'completed');assert.ok(['success','failure'].includes(source.conclusion));assert.equal(source.path,'.github/workflows/release.yml');
 assert.match(source.head_sha,/^[0-9a-f]{40}$/);
 cli('git',['fetch','--depth=1','origin',source.head_sha]);
 const changed=cli('git',['diff','--name-only',source.head_sha,'HEAD']).trim().split('\n').filter(Boolean);
 const allowed=new Set(['.github/workflows/release.yml','scripts/publish-native-only.js','scripts/recover-native-candidates.js','test/nativeRelease204.test.js','test/nativeUnixBridge.test.js']);
 assert.ok(changed.every(p=>allowed.has(p)),'Launcher sources differ from verified build; a new build is required');
 const jobs=api('repos/'+repo+'/actions/runs/'+run+'/jobs?filter=latest&per_page=100').jobs;
 for(const name of ['check','windows','verify'])assert.ok(jobs.some(j=>j.name===name&&j.conclusion==='success'),'Required successful job missing: '+name);
 for(const target of ['darwin-x64','darwin-arm64','linux-x64'])assert.ok(jobs.some(j=>j.name.includes(target)&&j.conclusion==='success'),'Missing verified target '+target);
 const expected=['SG-Client-native-signed','SG-Client-native-darwin-x64','SG-Client-native-darwin-arm64','SG-Client-native-linux-x64','SG-Client-verified-update-manifest-NOT-PUBLISHED'];
 const artifacts=api('repos/'+repo+'/actions/runs/'+run+'/artifacts?per_page=100').artifacts;
 for(const name of expected){const rows=artifacts.filter(a=>a.name===name&&!a.expired);assert.equal(rows.length,1,'Missing or duplicate artifact '+name);}
 cli('gh',['run','download',run,'--repo',repo,'--dir','candidates',...expected.flatMap(n=>['--name',n])]);
 fs.appendFileSync(process.env.GITHUB_OUTPUT,'run='+run+'\ndraft='+draft+'\n');
 console.log('Reusing verified native candidates from run '+run+' at '+source.head_sha);
}
if(require.main===module)recover();
module.exports={recoveryMarker};
