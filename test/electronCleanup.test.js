const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = name => fs.readFileSync(path.join(__dirname,'..',name),'utf8');
const ps = read('src-tauri/src/electron_cleanup.ps1');
const rust = read('src-tauri/src/electron_cleanup.rs');
test('worker waits for native exit before invoking legacy uninstaller', () => {
  const wait = ps.indexOf('WaitForExit(');
  const active = ps.indexOf('Deferred: launcher active');
  const uninstall = ps.indexOf('Start-Process -FilePath $uninstaller');
  assert.ok(wait >= 0 && wait < active && active < uninstall);
  assert.doesNotMatch(ps, /\b(?:Stop-Process|taskkill)\b/i);
  assert.match(rust, /\.spawn\(\)/);
});
test('cleanup only explicitly removes fixed local updater cache', () => {
  assert.match(ps, /Join-Path \$env:LOCALAPPDATA 'sg-client-updater'/);
  const removals = ps.match(/Remove-Item[^\r\n]*/g);
  assert.deepEqual(removals, ['Remove-Item -LiteralPath $cache -Recurse -Force']);
  assert.match(ps, /Assert-PlainTree \$cache/);
  assert.match(ps, /737350b6-a099-5eb2-b461-2c340e129327/);
});
test('completion marker follows uninstall and shortcut repair', () => {
  assert.ok(ps.indexOf('Move-Item -LiteralPath $tmp -Destination $marker') > ps.lastIndexOf('Repair-Shortcuts'));
  assert.match(rust, /account not validated/);
  assert.match(rust, /migration handoff/);
  assert.match(rust, /unsigned build/);
});

test('first Windows startup waits for the exact bridge nonce before scheduling cleanup',()=>{
 const bridge=read('src/main/nativeBridge.js');
 assert.match(bridge,/completedAt:Date.now\(\),nonce/);
 assert.match(rust,/v\["nonce"\].as_str\(\)==Some\(nonce.as_str\(\)\)/);
 assert.match(rust,/Migration handoff confirmed on first startup/);
 assert.ok(rust.indexOf('Migration handoff confirmed on first startup')<rust.indexOf('Cleanup worker scheduled for normal exit'));
 assert.ok(ps.indexOf('Migration confirmation missing')<ps.indexOf('Start-Process -FilePath $uninstaller'));
});
