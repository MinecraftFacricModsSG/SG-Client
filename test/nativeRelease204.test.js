const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {manifestFor}=require('../scripts/native-release-manifests');
const {verify}=require('../scripts/verify-native-candidate');
const read=f=>fs.readFileSync(path.join(__dirname,'..',f),'utf8');
test('native version comes from Rust, not a renderer literal',()=>{
 assert.match(read('src-tauri/src/native_update.rs'),/fn native_version\(\).*env!\("CARGO_PKG_VERSION"\)/);
 assert.match(read('src/renderer/js/app.js'),/await window.sg.nativeVersion\(\)/);
 assert.match(read('src-tauri/src/main.rs'),/native_update::native_version/);
 assert.doesNotMatch(read('src/renderer/js/tauriBridge.js'),/appVersion:'2\./);
});
test('updater waits for authentication and does not explicitly relaunch on Windows',()=>{
 const s=read('src-tauri/src/native_update.rs');
 assert.match(s,/timeout\(std::time::Duration::from_secs\(60\),auth.operation.lock\(\)\)/);
 assert.match(s,/#\[cfg\(not\(any\(windows,target_os="macos"\)\)\)\]\s*\{app.restart\(\);\}/);
 assert.match(s,/update.install\(bytes\)/);
});
test('candidate gate refuses altered installer or metadata',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sg-stage-'));
 try{
  const {privateKey,publicKey}=crypto.generateKeyPairSync('ed25519');
  const installer=Buffer.from('installer'),exe=Buffer.from('exe'),signature='example signature',version='2.0.4';
  const {bridge,latest}=manifestFor({version,installer,exe,signature,privateKey:privateKey.export({format:'pem',type:'pkcs8'}),publicKey:publicKey.export({format:'pem',type:'spki'})});
  const key=publicKey.export({format:'pem',type:'spki'});
  for(const [name,data] of Object.entries({'SG-Client-Native-Setup.exe':installer,'SG-Client-Native-Setup.exe.sig':signature,'native-bridge.json':JSON.stringify(bridge),'native-latest.json':JSON.stringify(latest)}))fs.writeFileSync(path.join(dir,name),data);
  verify(dir,key,version);
  fs.writeFileSync(path.join(dir,'SG-Client-Native-Setup.exe'),Buffer.from('altered!'));
  assert.throws(()=>verify(dir,key,version));
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('bridge repairs known shortcuts without forwarding the handoff nonce',()=>{
 const s=read('src/main/nativeBridge.js');
 assert.match(s,/shell\.writeShortcutLink\(link,'create',\{target:exe,cwd:path\.dirname\(exe\),args:''/);
 assert.match(s,/Unexpected shortcut target/);
 assert.ok(s.indexOf('repairNativeShortcuts(app,exe);')<s.indexOf("await fsp.writeFile(path.join(data,'bridge-complete.json')"));
});

test('native Java installer and game launch suppress Windows console creation',()=>{
 const prepare=read('src-tauri/src/game_prepare.rs');
 const game=read('src-tauri/src/game_launch.rs');
 assert.match(prepare,/Command::new\(executable\);\s*#\[cfg\(windows\)\]\s*command\.creation_flags\(0x08000000\);/);
 assert.match(game,/#\[cfg\(windows\)\]\s*command\.creation_flags\(0x08000000\);[\s\S]*?command\.spawn\(\)/);
 assert.match(read('src-tauri/src/java_settings.rs'),/#\[cfg\(windows\)\]\s*\{cmd\.creation_flags\(0x08000000\);\}/);
});

test('macOS uses native traffic lights while Windows and Linux retain custom chrome',()=>{
 const base=JSON.parse(read('src-tauri/tauri.conf.json'));
 const mac=JSON.parse(read('src-tauri/tauri.macos.conf.json'));
 assert.equal(base.app.windows[0].decorations,false);
 const win=mac.app.windows[0];
 for(const key of ['label','title','width','height','minWidth','minHeight','resizable'])assert.equal(win[key],base.app.windows[0][key]);
 assert.equal(win.decorations,true);assert.equal(win.titleBarStyle,'Overlay');assert.equal(win.hiddenTitle,true);
 assert.ok(win.trafficLightPosition.x>=0&&win.trafficLightPosition.y>=0);
 assert.match(read('src/renderer/css/refinement.css'),/body\.platform-mac\.native-preview \.titlebar-drag\{padding-left:88px/);
});
test('explicit native-only push skips Electron build and verification without publishing',()=>{
 const workflow=read('.github/workflows/release.yml');
 assert.equal((workflow.match(/inputs\.native_only != true && \(github\.event_name != 'push' \|\| !contains\(github\.event\.head_commit\.message, '\[native-only\]'\)\)/g)||[]).length,8);
 assert.match(workflow,/github\.event_name == 'workflow_dispatch' && inputs\.publish == true/);assert.match(workflow,/contains\(github\.event\.head_commit\.message, '\[publish-native\]'\)/);
});

test('native-only publisher verifies remote hashes and refuses version downgrade',()=>{
 const {compareVersions,verifyRemote}=require('../scripts/publish-native-only');
 assert.equal(compareVersions('2.0.11','2.0.10'),1);assert.equal(compareVersions('2.0.9','2.0.10'),-1);
 assert.throws(()=>compareVersions('2.0.11-beta','2.0.10'));
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sg-remote-'));
 try{const file=path.join(dir,'file.bin');fs.writeFileSync(file,'test');
 const a={name:'file.bin',size:4,state:'uploaded',digest:'sha256:'+crypto.createHash('sha256').update('test').digest('hex')};
 verifyRemote({assets:[a]},[file]);assert.throws(()=>verifyRemote({assets:[{...a,digest:'sha256:bad'}]},[file]));}
 finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('native-only channel updates manifest last and restores previous files after failure',()=>{
 const {activate}=require('../scripts/publish-native-only');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sg-stable-')),backup=path.join(dir,'old'),next=path.join(dir,'new');
 try{
 fs.mkdirSync(backup);fs.mkdirSync(next);
 const names=['native-bridge.json','native-bridge-darwin-x64.json','native-bridge-darwin-arm64.json','native-bridge-linux-x64.json','native-latest.json'];
 const assets=new Map(),order=[];
 const info=file=>{const b=fs.readFileSync(file);return {name:path.basename(file),size:b.length,state:'uploaded',digest:'sha256:'+crypto.createHash('sha256').update(b).digest('hex')};};
 for(const n of names){fs.writeFileSync(path.join(backup,n),'old '+n);fs.writeFileSync(path.join(next,n),'new '+n);assets.set(n,info(path.join(backup,n)));}
 let fail=true;
 const upload=file=>{const a=info(file);order.push(file);assets.set(a.name,a);if(fail&&file===path.join(next,names[4])){fail=false;throw Error('simulated network failure');}};
 const inspect=()=>({assets:[...assets.values()]});
 const stable=names.map(n=>path.join(next,n));
 assert.throws(()=>activate({stable,backup,upload,inspect}),/previous stable manifests restored/);
 for(const n of names)assert.deepEqual(assets.get(n),info(path.join(backup,n)));
 activate({stable,backup,upload,inspect});assert.equal(order.at(-1),path.join(next,'native-latest.json'));
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('publication recovery explicitly identifies the verified run and draft',()=>{
 const {recoveryMarker}=require('../scripts/recover-native-candidates');
 assert.deepEqual(recoveryMarker('Retry [recover-native:123:456]'),{run:'123',draft:'456'});
 assert.throws(()=>recoveryMarker('[recover-native:abc:456]'));
 assert.throws(()=>recoveryMarker('[recover-native:1:2] [recover-native:3:4]'));
 const publisher=read('scripts/publish-native-only.js');
 assert.match(publisher,/candidate=createDraft\(tag,/);
 assert.match(publisher,/releaseById\(candidate.id,tag\)/);
 assert.match(publisher,/await uploadCandidate\(candidate.id,file\)/);
});

test('macOS shared Electron recovery requires migration and explicit consent without deleting data',()=>{
 const code=read('src-tauri/src/unix_cleanup.rs');
 const section=code.slice(code.indexOf('fn shared_bundle_identity'),code.indexOf('pub fn cleanup(root'));
 assert.match(section,/Path::new\("\/Applications\/SG-Client.app"\)/);
 assert.match(section,/com\.carlitossg\.sgclient/);
 assert.match(section,/CFBundleShortVersionString/);
 assert.match(section,/bridge-complete\.json/);
 assert.match(section,/if !yes/);
 assert.match(section,/shared_bundle_identity\(source\)\?!=id/);
 assert.match(section,/fs::rename\(source,&destination\)/);
 assert.doesNotMatch(section,/remove_dir_all|sudo/);
 assert.match(read('src-tauri/src/electron_cleanup.rs'),/recover_shared_mac\(&root,&cleanup_app\)/);
});

test('rounded glass icon preserves original SG artwork on every native platform',()=>{
 const svg=read('assets/icon-glass.svg');
 assert.equal(svg,read('src/renderer/assets/icon-glass.svg'));
 const png=fs.readFileSync(path.join(__dirname,'../assets/icon.png')).toString('base64');
 assert.ok(svg.includes('data:image/png;base64,'+png));
 assert.match(svg,/<clipPath[^>]*><rect[^>]*rx="196"/);
 const workflow=read('.github/workflows/release.yml');
 assert.equal((workflow.match(/tauri icon assets\/icon-glass\.svg/g)||[]).length,2);
});
test('titlebar uses a single authorized Tauri drag mechanism and legal links stay available',()=>{
 const cap=JSON.parse(read('src-tauri/capabilities/default.json'));
 assert.deepEqual(cap.windows,['main']);
 assert.ok(cap.permissions.includes('core:window:allow-start-dragging'));
 assert.doesNotMatch(read('src/renderer/js/tauriBridge.js'),/titlebar-drag.*addEventListener\('mousedown'/);
 const html=read('src/renderer/index.html');
 assert.match(html,/class="titlebar-drag" data-tauri-drag-region/);
 assert.doesNotMatch(html,/class="ws-home-links"/);
 assert.match(html,/class="settings-legal-links"[^>]*>[\s\S]*data-ws-open="terms"[\s\S]*data-ws-open="privacy"/);
});

test('macOS updates reuse the installed bundle after the old process exits',()=>{
 const s=read('src-tauri/src/native_update.rs');
 const sh=read('src-tauri/src/mac_relaunch.sh');
 assert.match(s,/let bundle=mac_update_bundle\(\)\?;[\s\S]*update\.install\(bytes\)/);
 assert.match(s,/relaunch_macos_after_exit\(&app,&bundle\)/);
 assert.match(s,/\.arg\(std::process::id\(\)\.to_string\(\)\)\.arg\(bundle\)/);
 assert.match(s,/\.process_group\(0\)\.spawn\(\)/);
 assert.match(s,/app\.exit\(0\)/);
 assert.match(sh,/while \/bin\/kill -0 "\$pid"/);
 assert.match(sh,/remaining=\$\(\(remaining - 1\)\)/);
 assert.match(sh,/done[\s\S]*exec \/usr\/bin\/open "\$bundle"/);
 assert.doesNotMatch(sh,/\/usr\/bin\/open\s+-n/);
 assert.doesNotMatch(sh,/defaults write|killall Dock/);
});

test('repair uses verified preparation instead of deleting cache; update precedes login',()=>{
 const bridge=read('src/renderer/js/tauriBridge.js'),app=read('src/renderer/js/app.js');
 assert.match(bridge,/case 'instances:repair':return wrap\(\(\)=>invoke\('game_prepare'/);
 const startup=app.slice(app.indexOf('// Signed updater needs no Microsoft'));
 assert.ok(startup.indexOf('window.sg.updater.install()')<startup.indexOf('await checkSession()'));
 assert.match(read('src-tauri/src/vault.rs'),/SESSION_KEY/);
 assert.match(read('src-tauri/src/game_prepare.rs'),/sync_manifest/);
 const mac=JSON.parse(read('src-tauri/tauri.macos.conf.json'));
 assert.equal(mac.app.windows[0].transparent,true);
 assert.deepEqual(mac.app.windows[0].windowEffects.effects,['liquidGlassRegular','sidebar']);
});

test('background account polling cannot access the keychain before startup update',()=>{
 const app=read('src/renderer/js/app.js'),ws=read('src/renderer/js/workspace.js');
 assert.match(ws,/nativePreview&&!window\.sg\.startupReady\)return/);
 assert.ok(app.indexOf('window.sg.startupReady=true')>app.lastIndexOf('await window.sg.updater.install()'));
});
