const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const read=p=>fs.readFileSync(path.join(__dirname,'..',p),'utf8');
const rust=n=>read('src-tauri/src/'+n+'.rs');
test('startup selects only one complete native root and never aborts solely on a failed migration when data is intact',()=>{
 const s=rust('layout');
 assert.match(s,/ACTIVE_ROOT.get\(\)/);
 assert.match(s,/if \(n as u8\)\+\(d as u8\)\+\(f as u8\)>1\{return Ok\(None\);\}/);
 assert.match(s,/ready_native_root\(&nested\)/);
 assert.match(s,/recover_root\(base,preview,previous,untouched\)/);
 assert.match(s,/DEFERRED.set\(reason\)/);
 assert.doesNotMatch(s,/tauri::async_runtime::block_on/);
 assert.match(rust('electron_cleanup'),/if crate::layout::migration_deferred\(\)\{return Ok\(false\);\}/);
});
test('Windows startup uses native process enumeration and external early diagnostics',()=>{
 const s=rust('stage_recovery').split('pub fn migration_busy()')[1].split('#[cfg(not(windows))]')[0];
 assert.match(s,/CreateToolhelp32Snapshot/);
 assert.match(s,/Process32FirstW/);
 assert.match(s,/CloseHandle/);
 assert.doesNotMatch(s,/tasklist.exe|tokio::process/);
 assert.match(rust('startup_diagnostics'),/dirs::cache_dir\(\)/);
 assert.match(rust('startup_diagnostics'),/SG-Client-startup.log/);
 assert.match(rust('startup_diagnostics'),/MessageBoxW/);
 assert.match(rust('main'),/startup_diagnostics::fatal\(&e\)/);
});
test('release workflow runs real Windows startup against synthetic old and new storage before artifact publication',()=>{
 const s=read('.github/workflows/release.yml');
 const smoke=s.indexOf('Smoke test actual Windows startup');
 assert.ok(smoke>s.indexOf('Create authenticated manifests'));
 assert.ok(smoke<s.indexOf('name: SG-Client-native-signed'));
 assert.match(s,/Launcher exited during startup smoke test/);
 assert.match(s,/previous-electron\/session.dat/);
 assert.match(s,/Native world not preserved/);
});

test('recovery keeps launcher open without selecting or initializing an ambiguous data copy',()=>{
 const main=rust('main'),layout=rust('layout'),app=read('src/renderer/js/app.js');
 assert.match(main,/layout::enter_recovery\(e\)/);
 assert.match(layout,/pub fn app_root[^]*?require_active\(\)\?/);
 assert.match(layout,/pub fn select_storage[^]*?blocked\(\).is_none\(\)/);
 assert.match(layout,/Invalid storage choice/);
 const boot=app.split("document.addEventListener('DOMContentLoaded', async () => {")[1];
 assert.ok(boot.indexOf('showStorageRecovery(recovery||{})')<boot.indexOf('initLogin()'));
 assert.match(app,/path.textContent=copy.path/);
 assert.match(rust('native_update'),/if crate::layout::blocked\(\).is_none\(\)/);
 assert.match(read('.github/workflows/release.yml'),/Storage recovery available; all copies preserved/);
});
