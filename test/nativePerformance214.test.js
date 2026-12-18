const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const read=p=>fs.readFileSync(path.join(__dirname,'..',p),'utf8');
const rust=n=>read('src-tauri/src/'+n+'.rs');
test('direct root migration archives the retired root and refuses existing native conflicts',()=>{
 const layout=rust('layout').split('#[cfg(test)]')[0];
 assert.match(layout,/base.join\(app_name\(preview\)\)/);
 assert.match(layout,/if target_native\|\|\(target_present&&held\)/);
 assert.match(layout,/relocate\(&target,&pending\)/);
 assert.match(layout,/relocate\(&nested,&target\)/);
 assert.match(layout,/relocate\(&pending,&dest\)/);
 assert.match(layout,/rebase_native_location\(&nested,&target\)/);
 assert.match(layout,/migration_busy\(\)/);
 assert.doesNotMatch(layout,/remove_dir_all/);
 const ps=read('src-tauri/src/electron_cleanup.ps1');
 assert.match(ps,/SG-Client\\config/);
 assert.doesNotMatch(ps,/Move-Item -LiteralPath \$source -Destination \$destination/);
 assert.match(rust('vault'),/electron_root_at\(config\)/);
});
test('launch overlaps independent downloads and preserves fresh permissions and manifest verification',()=>{
 const s=rust('game_launch');
 assert.match(s,/tokio::try_join!\(official,managed\)/);
 assert.match(s,/fingerprint\(&manifest\)!=fingerprint\(&final_manifest\)/);
 const part=s.slice(s.indexOf('async fn prepare_and_start'),s.indexOf('pub async fn game_play'));
 assert.ok(part.lastIndexOf('auth::launch_session')>part.indexOf('materialize(id,&stage'));
 assert.ok(part.lastIndexOf('auth::launch_session')<part.indexOf('command.spawn()'));
 assert.doesNotMatch(part,/scan_managed\(/);
 assert.match(s,/diag.inspect\(&plain,&loader\)/);
 assert.match(s,/cache_crypto::hash_matches\(&plain,&hash\)/);
 assert.match(s,/Total launch preparation ms/);
});
test('shared I/O cap and local workload adaptation keep full integrity checks',()=>{
 assert.match(rust('download_limit'),/freeMemoryMb/);
 assert.match(rust('download_limit'),/Semaphore::new\(hardware_cap\(\)\)/);
 for(const f of ['cache_sync','game_prepare']){
  assert.match(rust(f),/io_slot\(\).await\?/);
  assert.match(rust(f),/local_pace.workers/);
 }
 assert.match(rust('cache_sync'),/verified_blob\(&from/);
 assert.match(rust('game_prepare'),/valid_file\(&partial,&h,d.size\)/);
});
test('startup catalog remains account-bound display-only and prefetch is permission checked',()=>{
 const api=rust('renderer_api');
 assert.match(api,/rows\["account"\].as_str\(\)!=Some\(id.as_str\(\)\)/);
 assert.match(api,/pub async fn startup_catalog\(\)->Vec<String>/);
 const ui=read('src/renderer/js/app.js');
 assert.match(ui,/new IntersectionObserver/);
 assert.match(ui,/instanceListFlight/);
 assert.match(ui,/row.textContent=name/);
 const prep=rust('game_prepare').split('pub async fn warm_last_instance')[1].split('pub async fn prepare_for')[0];
 assert.match(prep,/access_allowed/);
 assert.match(prep,/state.operation.try_lock\(\)/);
 assert.match(prep,/games.has_jobs\(\)/);
 assert.doesNotMatch(prep,/command.spawn|sync_manifest|install_forge/);
});
