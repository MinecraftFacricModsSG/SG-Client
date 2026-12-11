// Artifact-only release review. No GitHub token, no uploads, no release API.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const MAX=1024*1024*1024;
function fileInfo(file,algorithm='sha256'){
 const stat=fs.lstatSync(file);assert.ok(stat.isFile()&&!stat.isSymbolicLink()&&stat.size>0&&stat.size<=MAX,'Missing/unsafe artifact: '+path.basename(file));
 const h=crypto.createHash(algorithm),buffer=Buffer.allocUnsafe(1024*1024),fd=fs.openSync(file,'r');let size=0;
 try{for(;;){const n=fs.readSync(fd,buffer,0,buffer.length,null);if(!n)break;size+=n;assert.ok(size<=MAX);h.update(buffer.subarray(0,n));}}finally{fs.closeSync(fd);}
 assert.equal(size,stat.size);return {size,hash:h.digest(algorithm==='sha512'?'base64':'hex')};
}
function verifyMetadata(meta,dir,version,allowed,required){
 assert.equal(meta.version,version,'Wrong Electron bridge version');assert.ok(Array.isArray(meta.files)&&meta.files.length>0&&meta.files.length<=allowed.length,'Invalid Electron update file list');
 const seen=new Map();
 for(const row of meta.files){assert.ok(row&&typeof row.url==='string'&&allowed.includes(row.url)&&!seen.has(row.url),'Unknown or duplicate update filename');const info=fileInfo(path.join(dir,row.url),'sha512');assert.equal(row.size,info.size,'Electron updater size mismatch');assert.equal(row.sha512,info.hash,'Electron updater SHA-512 mismatch');seen.set(row.url,row);}
 for(const name of required)assert.ok(seen.has(name),'Missing Electron updater entry: '+name);
 assert.ok(seen.has(meta.path),'Invalid primary Electron update asset');assert.equal(meta.sha512,seen.get(meta.path).sha512,'Invalid primary Electron update hash');
 return seen;
}
function verifyAll(root,out,commit,run){
 const yaml=require('js-yaml');const version=require('../package.json').version,nativeVersion=require('../src-tauri/tauri.conf.json').version;
 const groups=[
  {name:'SG-Client-electron-migration-bridge',metadata:'latest.yml',allowed:['SG-Client-Setup.exe'],required:['SG-Client-Setup.exe'],extra:['SG-Client-Setup.exe.blockmap']},
  {name:'SG-Client-electron-darwin-arm64',metadata:'latest-mac.yml',allowed:['SG-Client-x64.zip','SG-Client-arm64.zip','SG-Client-x64.dmg','SG-Client-arm64.dmg'],required:['SG-Client-x64.zip','SG-Client-arm64.zip'],extra:['SG-Client-x64.dmg','SG-Client-arm64.dmg']},
  {name:'SG-Client-electron-linux-x64',metadata:'latest-linux.yml',allowed:['SG-Client.AppImage'],required:['SG-Client.AppImage'],extra:[]}
 ];
 for(const g of groups){const dir=path.join(root,g.name),f=path.join(dir,g.metadata);assert.ok(fs.lstatSync(f).isFile()&&fs.statSync(f).size<=65536);verifyMetadata(yaml.load(fs.readFileSync(f,'utf8'),{schema:yaml.JSON_SCHEMA}),dir,version,g.allowed,g.required);for(const n of g.extra)fileInfo(path.join(dir,n));}
 const nativeGroups=['SG-Client-native-signed','SG-Client-native-darwin-x64','SG-Client-native-darwin-arm64','SG-Client-native-linux-x64'];
 for(const name of nativeGroups.slice(1)){const files=fs.readdirSync(path.join(root,name));const ext=name.includes('darwin')?'.dmg':'.deb';assert.equal(files.filter(n=>n.endsWith(ext)).length,1,'Missing native installer: '+name);}
 const inventory=[];for(const name of [...nativeGroups,...groups.map(g=>g.name)]){const dir=path.join(root,name);for(const n of fs.readdirSync(dir).sort()){assert.match(n,/^[A-Za-z0-9._+-]+$/,'Unexpected asset name');const info=fileInfo(path.join(dir,n));inventory.push({artifact:name,name:n,size:info.size,sha256:info.hash});}}
 assert.match(commit,/^[a-f0-9]{40}$/);assert.match(run,/^[0-9]+$/);
 fs.mkdirSync(out,{recursive:true});const merged=fileInfo(path.join(out,'native-latest.json'));
 const result={schema:1,sourceCommit:commit,validationRun:run,nativeVersion,electronVersion:version,mergedManifestSha256:merged.hash,assets:inventory,publicReleaseApproved:false,requiresRealPlatformTests:true};
 fs.writeFileSync(path.join(out,'candidate-inventory.json'),JSON.stringify(result,null,2)+'\n');console.log('Verified Electron updater metadata for Windows, both Mac ZIPs and Linux. Candidate inventory only; no release published.');return result;
}
if(require.main===module)verifyAll(process.argv[2],process.argv[3],process.env.GITHUB_SHA,process.env.GITHUB_RUN_ID);
module.exports={verifyMetadata,fileInfo,verifyAll};
