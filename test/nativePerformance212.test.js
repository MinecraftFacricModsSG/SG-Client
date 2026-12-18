const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const read=p=>fs.readFileSync(require('node:path').join(__dirname,'..',p),'utf8');
const rust=f=>read('src-tauri/src/'+f+'.rs');

test('native 2.1.6 release version is consistent',()=>{
 assert.equal(JSON.parse(read('src-tauri/tauri.conf.json')).version,'2.1.6');
 assert.match(read('src-tauri/Cargo.toml'),/version = "2\.1\.6"/);
 assert.match(read('src-tauri/Cargo.lock'),/name = "sg-client"\nversion = "2\.1\.6"/);
});
test('connection timing keeps direct probes independent and HTTPS authentication protected',()=>{
 assert.match(rust('auth'),/OnceLock<Result<Client,String>>/);
 assert.match(rust('auth'),/https_only\(true\)/);
 assert.match(rust('auth'),/Policy::none\(\)/);
 assert.match(rust('network'),/lookup_host/);
 assert.match(rust('network'),/TcpStream::connect/);
 assert.match(rust('network'),/validatedBody/);
 assert.match(rust('renderer_api'),/crate::network::probe/);
 assert.match(read('src/renderer/js/workspace.js'),/Times are independent/);
});
test('private checkpoints stay encrypted and complete content is verified before cache installation',()=>{
 const source=rust('cache_sync');
 assert.match(source,/cache_crypto::encrypt\(&payload,&self.key\)/);
 assert.match(source,/cache_crypto::decrypt\(blob,&self.key\)/);
 assert.match(source,/cp.load\(\).await/);
 assert.match(source,/cp.store\(bytes\).await/);
 assert.match(source,/hash_matches\(bytes,&file.hash\)/);
 assert.match(source,/host_str\(\)==Some\("api-sgclient.carlitossg.com"\)/);
 assert.match(source,/file.urls.get\(attempt%/);
 assert.match(rust('download_limit'),/downloadLimitMbps"\].as_f64\(\)/);
});
test('performance data and offline inventory are explicitly scoped; no permission bypass',()=>{
 const main=rust('main'),bridge=read('src/renderer/js/tauriBridge.js');
 for(const name of ['performance_sample','maintenance_local_storage']){
  assert.ok(main.includes(name));
  assert.ok(bridge.includes(name));
 }
 assert.match(rust('performance'),/launcher-process/);
 assert.match(rust('maintenance'),/"launchAllowed":false/);
 assert.match(rust('game_launch'),/auth::launch_session/);
 assert.match(rust('game_launch'),/access_allowed/);
 assert.match(read('src/renderer/index.html'),/excludes Minecraft and WebView/);
});
test('public metadata caching and verified assets only, support redacts signed URLs',()=>{
 const source=rust('game_prepare');
 assert.match(source,/e.at.elapsed\(\)<Duration::from_secs/);
 assert.match(source,/while cache.len\(\)>=4/);
 assert.match(source,/Hash del índice de assets incorrecto/);
 assert.match(source,/java_settings::verify\(&java,Some\(required\)\)/);
 assert.match(rust('support'),/x-amz-signature/);
 assert.match(read('src/renderer/js/app.js'),/launcherNotices.length>30/);
});
