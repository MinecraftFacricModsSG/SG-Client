const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto'),fs=require('node:fs'),fsp=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {TARGETS,verifyEnvelope,installCandidate,nativeEnv}=require('../src/main/nativeUnixBridge');
const {make}=require('../scripts/native-unix-manifests');
const {merge}=require('../scripts/merge-native-candidates');
const {manifestFor}=require('../scripts/native-release-manifests');
const {targets}=require('../scripts/native-ci-targets');
const keys=crypto.generateKeyPairSync('ed25519');
const privateKey=keys.privateKey.export({format:'pem',type:'pkcs8'}),publicKey=keys.publicKey.export({format:'pem',type:'spki'});
const version='2.0.4',installer=Buffer.from('test-only package'),signature='synthetic updater signature';
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
function fixture(target){return make({target,version,installer,exe:target==='linux-x64'?installer:Buffer.from('mac binary'),signature,privateKey,publicKey});}
for(const target of Object.keys(TARGETS))test('authenticated Unix platform package '+target,()=>{
 const {bridge,latest}=fixture(target),m=verifyEnvelope(bridge,publicKey,target);assert.equal(m.version,version);assert.equal(m.sha256,sha(installer));assert.equal(latest.platforms[TARGETS[target].updater].url,m.url);
 for(const other of Object.keys(TARGETS).filter(x=>x!==target))assert.throws(()=>verifyEnvelope(bridge,publicKey,other));
 assert.throws(()=>verifyEnvelope({...bridge,signature:Buffer.alloc(64).toString('base64')},publicKey,target));
 const raw=JSON.parse(Buffer.from(bridge.manifest,'base64'));raw.url='https://example.com/foreign';const bytes=Buffer.from(JSON.stringify(raw));assert.throws(()=>verifyEnvelope({manifest:bytes.toString('base64'),signature:crypto.sign(null,bytes,privateKey).toString('base64')},publicKey,target));
});
test('Linux AppImage staging verifies package and never replaces existing application',async()=>{
 const dir=await fsp.mkdtemp(path.join(os.tmpdir(),'sg-unix-test-'));try{
  await assert.rejects(()=>installCandidate(installer,dir,'linux-x64','0'.repeat(64)));assert.deepEqual(await fsp.readdir(dir),[]);
  const dest=await installCandidate(installer,dir,'linux-x64',sha(installer));assert.deepEqual(await fsp.readFile(dest),installer);
  await assert.rejects(()=>installCandidate(Buffer.from('replacement'),dir,'linux-x64',sha(Buffer.from('replacement'))));assert.deepEqual(await fsp.readFile(dest),installer);assert.deepEqual(await fsp.readdir(dir),['SG-Client.AppImage']);
 }finally{await fsp.rm(dir,{recursive:true,force:true});}
});
test('all four platform manifests merge and modified artifacts fail closed',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sg-all-'));try{
  const win=manifestFor({version,installer,exe:Buffer.from('win exe'),signature,privateKey,publicKey});
  function write(sub,files){const p=path.join(dir,sub);fs.mkdirSync(p);for(const [name,data] of Object.entries(files))fs.writeFileSync(path.join(p,name),Buffer.isBuffer(data)||typeof data==='string'?data:JSON.stringify(data));}
  write('SG-Client-native-signed',{'SG-Client-Native-Setup.exe':installer,'SG-Client-Native-Setup.exe.sig':signature,'native-bridge.json':win.bridge,'native-latest.json':win.latest});
  for(const [target,spec] of Object.entries(TARGETS)){const {bridge,latest}=fixture(target);write('SG-Client-native-'+target,{[spec.asset]:installer,[spec.asset+'.sig']:signature,['native-bridge-'+target+'.json']:bridge,['native-latest-'+target+'.json']:latest});}
  const latest=merge(dir,publicKey,version,path.join(dir,'out'));assert.equal(Object.keys(latest.platforms).length,4);
  fs.writeFileSync(path.join(dir,'SG-Client-native-linux-x64',TARGETS['linux-x64'].asset),'corrupt');assert.throws(()=>merge(dir,publicKey,version,path.join(dir,'out')));
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('one CI execution selects all platforms without duplicate Windows/Unix builds',()=>{
 assert.equal(targets('all').matrix.include.length,3);assert.equal(targets('all').windows,true);
 assert.deepEqual(targets('windows').matrix.include,[]);assert.equal(targets('linux').matrix.include.length,1);assert.equal(targets('linux').windows,false);assert.throws(()=>targets('other'));
 const active=fs.readdirSync(path.join(__dirname,'../.github/workflows')).filter(x=>/\.ya?ml$/.test(x));assert.deepEqual(active,['release.yml']);
 const workflow=fs.readFileSync(path.join(__dirname,'../.github/workflows/release.yml'),'utf8');assert.match(workflow,/\[test-native\]/);const boundary=workflow.indexOf('\n  publish:');assert.ok(boundary>0,'Dedicated publication job required');
 const validation=workflow.slice(0,boundary),publication=workflow.slice(boundary);
 assert.doesNotMatch(validation,/gh release (?:create|upload|edit)|--publish always|RELEASES_REPO_TOKEN/);
 assert.doesNotMatch(workflow,/--publish always/);
 assert.match(validation,/publish:\s*\n[^\n]*\n\s*type: boolean\s*\n\s*default: false/);
 assert.match(publication,/needs: \[check, windows, unix, verify\]/);
 assert.match(publication,/if: needs\.verify\.result == 'success' && \(github\.event_name == 'workflow_dispatch' && inputs\.publish == true/);assert.match(publication,/contains\(github\.event\.head_commit\.message, '\[publish-native\]'\)/);
 assert.match(publication,/environment: production-release/);
 assert.match(publication,/GH_TOKEN: \$\{\{ secrets\.RELEASES_REPO_TOKEN \}\}/);
 assert.equal((workflow.match(/RELEASES_REPO_TOKEN/g)||[]).length,1);
 const publisher=fs.readFileSync(path.join(__dirname,'../scripts/publish-approved-release.js'),'utf8');
 assert.match(publisher,/assert\.equal\(process\.env\.SG_RELEASE_APPROVED,native/);
 assert.match(publisher,/macOS Gatekeeper assessment passed/);
 assert.match(publisher,/assert\.deepEqual\(inv,original/);
});
test('native AppImage child does not inherit the old AppImage runtime',()=>{
 const old=process.env.APPIMAGE;try{process.env.APPIMAGE='/old/app';assert.equal(nativeEnv().APPIMAGE,undefined);assert.equal(process.env.APPIMAGE,'/old/app');}finally{if(old===undefined)delete process.env.APPIMAGE;else process.env.APPIMAGE=old;}
});
test('isolated QA feed reads only known artifacts and refuses symlinks and oversized files',async()=>{
 const {localTestArtifact}=require('../src/main/nativeBridge');
 const dir=await fsp.mkdtemp(path.join(os.tmpdir(),'sg-local-'));try{
  const root='https://github.com/MinecraftFacricModsSG/SG-Client-Releases/releases/download/';
  const file='native-bridge-linux-x64.json';await fsp.writeFile(path.join(dir,file),'fixture');
  assert.equal(String(await localTestArtifact(root+'native-stable/'+file,64,dir)),'fixture');
  await assert.rejects(()=>localTestArtifact(root+'native-stable/'+file,2,dir));
  await assert.rejects(()=>localTestArtifact('https://example.com/'+file,64,dir));
  await assert.rejects(()=>localTestArtifact(root+'native-stable/arbitrary.txt',64,dir));
  if(process.platform!=='win32'){await fsp.symlink(path.join(dir,file),path.join(dir,'native-bridge.json'));await assert.rejects(()=>localTestArtifact(root+'native-stable/native-bridge.json',64,dir));}
 }finally{await fsp.rm(dir,{recursive:true,force:true});}
});

test('Unix completion record is atomic and refuses symlink destinations',async()=>{
 const {writeCompletion}=require('../src/main/nativeUnixBridge');const dir=await fsp.mkdtemp(path.join(os.tmpdir(),'sg-marker-'));
 try{await writeCompletion(dir,'2.0.4');const file=path.join(dir,'bridge-complete.json');assert.equal(JSON.parse(await fsp.readFile(file,'utf8')).version,'2.0.4');await assert.rejects(()=>writeCompletion(dir,'alpha'));assert.deepEqual(await fsp.readdir(dir),['bridge-complete.json']);
 if(process.platform!=='win32'){await fsp.unlink(file);const unrelated=path.join(dir,'original');await fsp.writeFile(unrelated,'keep');await fsp.symlink(unrelated,file);await assert.rejects(()=>writeCompletion(dir,'2.0.4'));assert.equal(await fsp.readFile(unrelated,'utf8'),'keep');}
 }finally{await fsp.rm(dir,{recursive:true,force:true});}
});
test('Unix source guards preserve open worlds and package-manager installs',()=>{
 const read=n=>fs.readFileSync(path.join(__dirname,'../src-tauri/src',n),'utf8');
 assert.match(read('legacy_data.rs'),/libc::F_SETLK/);assert.match(read('legacy_data.rs'),/locks.push\(lock_world_unix/);
 assert.match(read('native_update.rs'),/Package-manager installation; AppImage self-update disabled/);
 assert.match(read('settings.rs'),/MemAvailable/);assert.match(read('settings.rs'),/hw.memsize/);
});
test('legacy Electron metadata verifies both Mac architectures and rejects altered payloads',()=>{
 const {verifyMetadata}=require('../scripts/verify-electron-candidate');const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sg-electron-metadata-'));
 try{const allowed=['SG-Client-x64.zip','SG-Client-arm64.zip'];const files=allowed.map(url=>{const bytes=Buffer.from(url);fs.writeFileSync(path.join(dir,url),bytes);return {url,size:bytes.length,sha512:crypto.createHash('sha512').update(bytes).digest('base64')};});
 const meta={version:'1.3.2',files,path:files[0].url,sha512:files[0].sha512};assert.equal(verifyMetadata(meta,dir,'1.3.2',allowed,allowed).size,2);assert.throws(()=>verifyMetadata({...meta,files:files.slice(0,1)},dir,'1.3.2',allowed,allowed));fs.writeFileSync(path.join(dir,allowed[1]),'tampered');assert.throws(()=>verifyMetadata(meta,dir,'1.3.2',allowed,allowed));
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('cleanup provenance only permits known personal Electron installations',()=>{
 const {eligible}=require('../src/main/nativeUnixCleanup');const h=path.resolve('fixture-home');
 assert.equal(eligible(path.join(h,'Applications','SG-Client.app'),h,'darwin'),true);
 for(const d of ['Applications','Downloads','Desktop','.local/bin'])assert.equal(eligible(path.join(h,d,'SG-Client-1.3.2.AppImage'),h,'linux'),true);
 assert.equal(eligible(path.join(h,'SG-Client.AppImage'),h,'linux'),true);
 for(const p of [path.resolve('Applications','SG-Client.app'),path.join(h,'Applications','SG-Client Native','SG-Client.app'),path.join(h,'Applications','Other.app'),path.join(h,'Downloads','SG-Client-2.0.4.AppImage'),path.join(h,'.local','share','SG-Client Native','SG-Client.AppImage'),path.join(h,'Downloads','Other.AppImage')]){
  assert.equal(eligible(p,h,'linux'),false);assert.equal(eligible(p,h,'darwin'),false);
 }
});
test('Unix cleanup requires authenticated normal start and a completed handoff before retiring',()=>{
 const read=p=>fs.readFileSync(path.join(__dirname,'..',p),'utf8');const bridge=read('src/main/nativeUnixBridge.js'),cmd=read('src-tauri/src/electron_cleanup.rs'),cleanup=read('src-tauri/src/unix_cleanup.rs');
 assert.match(bridge,/await writeCompletion\(data,m.version\);\s*await prepareCleanup\(\)/);assert.match(cmd,/signing_key\(\).is_none\(\).*--bridge-ready=/);assert.match(cmd,/auth.session.lock\(\).await.*s.profile.id==id/);
 assert.match(cleanup,/migration confirmation missing/);assert.match(cleanup,/state.pid==std::process::id\(\)/);assert.match(cleanup,/retire_with\(&plan.source,&backup/);assert.match(cleanup,/redirect validation failed/);
});
test('Unix cleanup scopes cache removal and protects system installs, data and symlinks',()=>{
 const source=fs.readFileSync(path.join(__dirname,'../src-tauri/src/unix_cleanup.rs'),'utf8');
 assert.match(source,/cache.join\("sg-client-updater"\)/);assert.match(source,/\["Cache","Code Cache","GPUCache"\]/);assert.doesNotMatch(source,/remove_dir_all\(&plan.source\)|remove_dir_all\(&root\)|remove_dir_all\(&home\)/);assert.match(source,/non-private or foreign-owned path/);assert.match(source,/legacy process may be running/);assert.match(source,/legacy executable checksum changed/);
});
