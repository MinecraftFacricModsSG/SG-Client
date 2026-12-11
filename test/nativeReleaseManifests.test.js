const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {manifestFor}=require('../scripts/native-release-manifests');
const {verifyEnvelope}=require('../src/main/nativeBridge');
function keys(){const k=crypto.generateKeyPairSync('ed25519');return {privateKey:k.privateKey.export({format:'pem',type:'pkcs8'}),publicKey:k.publicKey.export({format:'pem',type:'spki'})};}
const input={version:'2.0.0',installer:Buffer.from('test installer'),exe:Buffer.from('test executable'),signature:'test-signature'};
test('signed manifest matches artifacts',()=>{const k=keys();const {bridge,latest}=manifestFor({...input,...k});const m=verifyEnvelope(bridge,k.publicKey);assert.equal(m.size,input.installer.length);assert.equal(m.exeSha256,crypto.createHash('sha256').update(input.exe).digest('hex'));assert.equal(latest.platforms['windows-x86_64'].url,m.url);});
test('rejects mismatched keys and alpha',()=>{const k=keys();assert.throws(()=>manifestFor({...input,...k,publicKey:keys().publicKey}),/keys do not match/);assert.throws(()=>manifestFor({...input,...k,version:'2.0.0-alpha.7'}),/stable/);});
