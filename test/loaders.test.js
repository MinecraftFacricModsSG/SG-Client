require('./helpers/electron-stub');
const test=require('node:test');
const assert=require('node:assert/strict');
const {getLoader}=require('../src/main/launcher/loaders');
const {versionsFor,installerUrl}=require('../src/main/services/forgeApi');
const {mergeVersionJson}=require('../src/main/launcher/playInstance');
test('legacy instances and modern Maven coordinates',()=>{
  assert.deepEqual(getLoader({fabricVersion:'0.17.3'}),{loader:'fabric',loaderVersion:'0.17.3'});
  assert.equal(getLoader({}).loader,'vanilla');
  assert.deepEqual(versionsFor('forge','1.21.1',['1.21.1-52.0.1','1.21-51.0.1']),['52.0.1']);
  assert.deepEqual(versionsFor('neoforge','1.21.1',['21.1.1','21.0.2']),['21.1.1']);
  assert.match(installerUrl('forge','1.21.1','52.0.1'),/1\.21\.1-52\.0\.1-installer\.jar$/);
  assert.throws(()=>installerUrl('neoforge','1.21.1','21.0.2'));
});
test('inherits vanilla arguments and overrides matching libraries',()=>{
 const v={id:'1.21.1',libraries:[{name:'a:b:1'},{name:'x:y:1'}],arguments:{game:['--username','test'],jvm:['-cp','cp']}};
 const f={id:'forge',mainClass:'Main',libraries:[{name:'a:b:2'}],arguments:{game:['--launchTarget','forgeclient'],jvm:['-Dtest=1']}};
 const merged=mergeVersionJson(v,f);
 assert.deepEqual(merged.libraries.map(x=>x.name),['a:b:2','x:y:1']);
 assert.deepEqual(merged.arguments.game,['--username','test','--launchTarget','forgeclient']);
 assert.deepEqual(merged.arguments.jvm,['-cp','cp','-Dtest=1']);
});
