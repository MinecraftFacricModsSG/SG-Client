// Windows: hide only disposable Chromium cache directories, never lock files
// or browser databases. Hidden files can cause CreateFile to fail with 0x5.
const fs = require('fs');
const path = require('path');
const { execFile, execFileSync } = require('child_process');

const CACHE_DIRS = new Set([
  'Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache',
  'GrShaderCache', 'ShaderCache', 'GraphiteDawnCache'
]);

function attribPath() {
  return path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'attrib.exe');
}

// Repair the exact Windows singleton file hidden by earlier SG-Client builds.
// Never delete it or bypass Electron's single-instance protection. A live
// instance still owns its OS lock; the attribute change cannot release it.
function repairWindowsSingleton(userDataPath, { platform = process.platform, run = execFileSync } = {}) {
  if (platform !== 'win32') return false;
  const lock = path.join(userDataPath, 'lockfile');
  let stat;
  try { stat = fs.lstatSync(lock); }
  catch (err) { if (err.code === 'ENOENT') return false; throw err; }
  if (!stat.isFile() || stat.isSymbolicLink()) return false;
  run(attribPath(), ['-H', '-S', '-R', lock], { windowsHide: true, timeout: 3000, stdio: 'ignore' });
  return true;
}

function hideElectronCacheFolders(userDataPath, { platform = process.platform, run = execFile } = {}) {
  if (platform !== 'win32') return;
  let entries;
  try { entries = fs.readdirSync(userDataPath, { withFileTypes: true }); }
  catch { return; }
  for (const entry of entries) {
    if (!entry.isDirectory() || !CACHE_DIRS.has(entry.name)) continue;
    run(attribPath(), ['+H', path.join(userDataPath, entry.name)], { windowsHide: true, timeout: 3000 }, () => {});
  }
}

module.exports = { hideElectronCacheFolders, repairWindowsSingleton };
