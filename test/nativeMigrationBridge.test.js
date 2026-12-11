const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {verifyEnvelope}=require('../src/main/nativeBridge');
const pair=crypto.generateKeyPairSync('ed25519');
function sign(m){const raw=Buffer.from(JSON.stringify(m));return {manifest:raw.toString('base64'),signature:crypto.sign(null,raw,pair.privateKey).toString('base64')};}
const manifest={version:'2.0.0',platform:'win32',arch:'x64',url:'https://github.com/MinecraftFacricModsSG/SG-Client-Releases/releases/download/native-v2.0.0/SG-Client-Native-Setup.exe',size:100,sha256:'a'.repeat(64),exeSha256:'b'.repeat(64)};
test('accepts an authenticated stable package',()=>assert.equal(verifyEnvelope(sign(manifest),pair.publicKey).version,'2.0.0'));
test('rejects modified manifest',()=>{const e=sign(manifest);e.manifest=Buffer.from(JSON.stringify({...manifest,size:200})).toString('base64');assert.throws(()=>verifyEnvelope(e,pair.publicKey),/signature/);});
test('rejects even signed foreign origins or unstable releases',()=>{assert.throws(()=>verifyEnvelope(sign({...manifest,url:'https://example.org/installer.exe'}),pair.publicKey));assert.throws(()=>verifyEnvelope(sign({...manifest,version:'2.0.0-alpha.6'}),pair.publicKey));});
