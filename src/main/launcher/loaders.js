const LOADERS = ['vanilla', 'fabric', 'forge', 'neoforge'];
const VERSION = /^[A-Za-z0-9][A-Za-z0-9._+\-]{0,79}$/;
function getLoader(instance = {}) {
  const loader = instance.loader || (instance.fabricVersion ? 'fabric' : 'vanilla');
  const version = instance.loaderVersion || (loader === 'fabric' ? instance.fabricVersion : '') || '';
  if (!LOADERS.includes(loader)) throw new Error('Unsupported mod loader.');
  if (loader !== 'vanilla' && (typeof version !== 'string' || !VERSION.test(version) || version.includes('..'))) throw new Error('Invalid or missing mod loader version.');
  return { loader, loaderVersion: loader === 'vanilla' ? '' : version };
}
function label(loader) { return ({vanilla:'Vanilla',fabric:'Fabric',forge:'Forge',neoforge:'NeoForge'})[loader] || loader; }
function assertModernMc(loader, mc) {
  const m = /^1\.(\d+)(?:\.(\d+))?$/.exec(mc);
  if (!m || Number(m[1]) < 20 || (Number(m[1]) === 20 && Number(m[2] || 0) < (loader === 'forge' ? 1 : 2))) {
    throw new Error(loader + ' support requires Minecraft ' + (loader === 'forge' ? '1.20.1' : '1.20.2') + ' or newer in the 1.x series.');
  }
}
module.exports = { getLoader, label, assertModernMc, VERSION };
