const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { hideElectronCacheFolders, repairWindowsSingleton } = require('../src/main/utils/hideCacheFolders');

test('only known cache directories are hidden; singleton and other files are never hidden', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-lock-test-'));
  try {
    for (const name of ['Cache', 'GPUCache', 'instances', 'unknown']) fs.mkdirSync(path.join(dir, name));
    for (const name of ['lockfile', 'Preferences', 'settings.json']) fs.writeFileSync(path.join(dir, name), '');
    const calls = [];
    hideElectronCacheFolders(dir, { platform: 'win32', run: (_cmd,args) => calls.push(args) });
    assert.deepEqual(calls.map(a=>path.basename(a[1])).sort(), ['Cache','GPUCache']);
    assert.ok(calls.every(a=>a[0]==='+H'));
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});
test('repairs existing lockfile attributes without deleting it or touching other files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-lock-test-'));
  try {
    const calls = [];
    const opts = {platform:'win32',run:(_cmd,args)=>calls.push(args)};
    assert.equal(repairWindowsSingleton(dir,opts),false);
    const lock = path.join(dir,'lockfile');
    fs.writeFileSync(lock,'test');
    assert.equal(repairWindowsSingleton(dir,opts),true);
    assert.deepEqual(calls,[['-H','-S','-R',lock]]);
    assert.equal(fs.readFileSync(lock,'utf8'),'test');
    assert.equal(repairWindowsSingleton(dir,{...opts,platform:'linux'}),false);
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});
