// Static integration checks complement the Rust filesystem tests in layout.rs/app_log.rs.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const read=p=>fs.readFileSync(require('node:path').join(__dirname,'..',p),'utf8');
const rust=f=>read('src-tauri/src/'+f+'.rs');
test('native version and new layout are consistent',()=>{
 assert.equal(JSON.parse(read('src-tauri/tauri.conf.json')).version,'2.1.4');
 assert.match(read('src-tauri/Cargo.toml'),/version = "2\.1\.4"/);
 assert.match(rust('layout'),/direct_root\(base:&Path,preview:bool\)->PathBuf\{base.join\(app_name\(preview\)\)\}/);
 assert.match(rust('vault'),/crate::layout::config_root\(\)/);
 assert.match(rust('storage'),/crate::layout::default_data\(\)/);
 assert.match(rust('main'),/layout::initialize\(\)/);
 for(const path of ['assets/indexes','assets/objects','assets/skins','libraries','versions','runtimes','installers'])assert.ok(rust('layout').includes(path));
});
test('game, cache and support share the layout resolver',()=>{
 for(const [file,fn] of [['game_launch','instances_root'],['game_prepare','game_root'],['cache_sync','cache_root'],['support','instances_root'],['java_settings','game_root'],['mrpack','cache_root']])assert.match(rust(file),new RegExp('storage::'+fn+'\\('));
 assert.match(rust('support'),/layout::logs\(\)/);
 assert.match(rust('app_log'),/app\.log/);
 assert.match(rust('main'),/app_log::start\(\)/);
});
test('published Electron bridge protocol is kept and migrations do not recursively remove old data',()=>{
 assert.match(rust('layout'),/bridge_invocation\(\)/);
 assert.match(rust('native_update'),/layout::legacy_root\(\)/);
 assert.match(rust('layout'),/Storage migration conflict; both copies preserved/);
 assert.doesNotMatch(rust('layout').split('#[cfg(test)]')[0],/remove_dir_all/);
 assert.match(rust('layout'),/Reconnect the selected game drive/);
 assert.match(rust('layout'),/native-vault\.bin/);
});
test('logs are bounded and avoid raw secrets',()=>{
 assert.match(rust('app_log'),/MAX_BYTES:u64=2\*1024\*1024/);
 assert.match(rust('app_log'),/RETAIN:usize=10/);
 assert.match(rust('app_log'),/event:&'static str/);
 assert.match(rust('support'),/archive_name/);
 assert.match(rust('support'),/safe_tail\(&p,128\*1024\)/);
});
test('recovery and diagnostics are local, and normal startup retains signed updates',()=>{
 assert.match(rust('recovery'),/attempts>=3/);
 assert.match(rust('recovery'),/native_settings_save\(v\)/);
 assert.match(rust('native_update'),/recovery::active\(\)/);
 assert.match(rust('main'),/recovery::begin\(\)/);
 assert.match(rust('maintenance'),/storage::copy_verified/);
 assert.match(rust('maintenance'),/INCOMPLETE/);
 assert.doesNotMatch(rust('maintenance'),/refresh_token|mc_token|backend_token/);
 assert.match(read('src/renderer/js/tauriBridge.js'),/maintenance_status/);
 assert.match(read('src/renderer/js/workspace.js'),/document\.hidden\|\|refreshInFlight/);
 assert.match(rust('game_prepare'),/local_pace.workers/);
 assert.match(rust('cache_sync'),/local_pace.workers/);
});
test('Electron archival is now performed by the native root migration, not the detached cleanup worker',()=>{
 const cleanup=read('src-tauri/src/electron_cleanup.ps1');
 assert.match(cleanup,/function Archive-LegacyData \{ return \}/);
 assert.doesNotMatch(cleanup,/Move-Item -LiteralPath \$source -Destination \$destination/);
 assert.match(rust('layout'),/relocate\(&target,&pending\)/);
 assert.match(rust('layout'),/relocate\(&pending,&dest\)/);
 assert.match(rust('stage_recovery'),/migration_busy/);
 assert.match(rust('legacy_data'),/layout::electron_root\(\)/);
 assert.match(rust('cache_sync'),/legacy_data::legacy_data_root\(\)/);
});
