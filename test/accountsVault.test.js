require('./helpers/electron-stub');
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),path=require('path');
const {userData}=require('./helpers/electron-stub');
const ids=['11111111111111111111111111111111','22222222222222222222222222222222'];
function session(i){return {profile:{id:ids[i],name:'Player'+i},msRefreshToken:'refresh'+i,bvToken:'backend'+i};}
test('migrates legacy session and keeps account refresh and switching isolated',()=>{
 const file=path.join(userData,'session.dat');fs.writeFileSync(file,'enc:'+JSON.stringify(session(0)));
 const store=require('../src/main/auth/tokenStore');
 assert.equal(store.loadSession().profile.id,ids[0]);
 store.saveSession(session(1));assert.equal(store.activeAccountId(),ids[1]);
 const previous=store.loadSession(ids[0]);store.saveSession({...previous,bvToken:'new'},{activate:false,expected:previous});
 assert.equal(store.activeAccountId(),ids[1]);assert.equal(store.loadSession(ids[0]).bvToken,'new');
 store.activateSession(ids[0]);assert.equal(store.currentBackendToken(),'new');
 store.clearSession(ids[0]);assert.equal(store.loadSession(),null);assert.equal(store.listSessions().length,1);
 assert.throws(()=>store.saveSession(previous,{expected:previous}),/Account changed/);
 assert.ok(fs.readFileSync(file,'utf8').startsWith('enc:'));
});
