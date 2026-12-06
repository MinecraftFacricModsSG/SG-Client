// Uses the official client installer; its processors create patched libraries.
const fs = require('fs/promises');
const path = require('path');
const { spawn } = require('child_process');
const crypto = require('crypto');
const {createReadStream} = require('fs');
const AdmZip = require('adm-zip');
const paths = require('./paths');
const { fetchWithTimeout, downloadFile } = require('./downloader');
const { installerUrl } = require('../services/forgeApi');
const { readJsonIfExists, writeFileAtomic } = require('./versionResolver');
const { resolveLibraries } = require('./libraries');
const { VERSION } = require('./loaders');
let queue = Promise.resolve();
function runInstaller(java, jar, root, log, flag) {
  return new Promise((resolve, reject) => {
    const exe = process.platform === 'win32' ? java.replace(/javaw(\.exe)?$/i, 'java$1') : java;
    const proc = spawn(exe, ['-Djava.awt.headless=true','-jar',jar,flag,root], {cwd:path.dirname(jar),windowsHide:true,stdio:['ignore','pipe','pipe']});
    let last = '';
    const output = chunk => { last = (last + chunk.toString()).slice(-4000); if (log) log(chunk.toString().trimEnd()); };
    proc.stdout.on('data',output); proc.stderr.on('data',output);
    let timedOut = false;
    const timer = setTimeout(()=>{timedOut=true;proc.kill('SIGKILL');}, 15*60*1000);
    proc.once('error',err=>{clearTimeout(timer);reject(err);});
    proc.once('close',code=>{clearTimeout(timer); if(timedOut)reject(new Error('Mod loader installation timed out.')); else if(code===0)resolve(); else reject(new Error('Mod loader installer failed (exit '+code+'): '+last.slice(-1000)));});
  });
}
async function generatedFilesPresent(profile) {
  const {classpathEntries} = resolveLibraries(profile.libraries);
  for (const lib of classpathEntries.filter(e=>!e.url)) {
    try {
      const s=await fs.stat(lib.destPath);
      if(!s.isFile() || !s.size || (lib.size && s.size!==lib.size))return false;
      if(lib.sha1 && /^[a-f0-9]{40}$/i.test(lib.sha1)) {
        const hash=crypto.createHash('sha1');
        for await (const chunk of createReadStream(lib.destPath)) hash.update(chunk);
        if(hash.digest('hex')!==lib.sha1.toLowerCase())return false;
      }
    }
    catch {return false;}
  }
  return true;
}
async function install({loader, mcVersion, loaderVersion, javaPath, log}) {
  const url = installerUrl(loader, mcVersion, loaderVersion);
  const root = paths.getGameRoot();
  const dir = path.join(paths.getMetaCacheDir(),'installers',loader,mcVersion,loaderVersion);
  await fs.mkdir(dir,{recursive:true});
  const marker = path.join(dir,'installed.json');
  const saved = await readJsonIfExists(marker);
  if(saved && VERSION.test(saved.id) && !saved.id.includes('..')) {
    const profile = await readJsonIfExists(path.join(paths.getVersionsDir(),saved.id,saved.id+'.json'));
    if(profile?.mainClass && profile.inheritsFrom===mcVersion && await generatedFilesPresent(profile))return profile;
  }
  const jar=path.join(dir,'installer.jar');
  const checksum = await fetchWithTimeout(url+'.sha1',{timeoutMs:15000});
  if(!checksum.ok)throw new Error('Could not verify official mod loader installer.');
  const sha=(await checksum.text()).trim().split(/\s+/)[0];
  if(!/^[a-f0-9]{40}$/i.test(sha))throw new Error('Invalid mod loader installer checksum.');
  await downloadFile(url,jar,sha.toLowerCase(),{trustIndex:false});
  const zip=new AdmZip(jar);
  const expected=JSON.parse(zip.readAsText('version.json'));
  const installProfile=JSON.parse(zip.readAsText('install_profile.json'));
  if(installProfile.minecraft && installProfile.minecraft!==mcVersion)throw new Error('Installer Minecraft version mismatch.');
  if(!expected || !VERSION.test(expected.id) || expected.id.includes('..') || expected.inheritsFrom!==mcVersion || !expected.mainClass)throw new Error('Installer profile does not match this Minecraft version.');
  const profiles=path.join(root,'launcher_profiles.json');
  try{await fs.access(profiles);}catch{await writeFileAtomic(profiles,JSON.stringify({profiles:{},settings:{}}));}
  const target=path.join(paths.getVersionsDir(),expected.id,expected.id+'.json');
  await fs.rm(target,{force:true});
  // LegacyInstaller and Forge 2.0 accept --installClient; some NeoForge builds use --install-client.
  try { await runInstaller(javaPath,jar,root,log,'--installClient'); }
  catch (err) { if(loader!=='neoforge' || !/option|recogniz|argument/i.test(err.message))throw err; await runInstaller(javaPath,jar,root,log,'--install-client'); }
  const profile=await readJsonIfExists(target);
  if(!profile?.mainClass || profile.id!==expected.id || profile.inheritsFrom!==mcVersion || !(await generatedFilesPresent(profile)))throw new Error('The installer did not produce a complete client profile.');
  await writeFileAtomic(marker,JSON.stringify({id:profile.id}));
  return profile;
}
function getForgeProfile(options) {
  const work = queue.then(()=>install(options));
  queue = work.catch(()=>{});
  return work;
}
module.exports = {getForgeProfile};
