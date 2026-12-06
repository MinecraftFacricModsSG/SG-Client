const {fetchWithTimeout} = require('../launcher/downloader');
const {assertModernMc, VERSION} = require('../launcher/loaders');
const roots = {
  forge: 'https://maven.minecraftforge.net/net/minecraftforge/forge',
  neoforge: 'https://maven.neoforged.net/releases/net/neoforged/neoforge'
};
const memo = new Map();
function versionsFor(loader, mc, versions) {
  assertModernMc(loader, mc);
  if (loader === 'forge') return versions.filter(v => v.startsWith(mc + '-')).map(v => v.slice(mc.length + 1)).reverse();
  const parts = mc.split('.');
  const prefix = parts[1] + '.' + (parts[2] || '0') + '.';
  return versions.filter(v => v.startsWith(prefix)).reverse();
}
async function getForgeVersions(loader, mc) {
  if (!roots[loader]) throw new Error('Unsupported mod loader.');
  assertModernMc(loader, mc);
  let cached = memo.get(loader);
  if (!cached || Date.now() - cached.at > 600000) {
    const res = await fetchWithTimeout(roots[loader] + '/maven-metadata.xml', {timeoutMs: 15000});
    if (!res.ok) throw new Error('Could not fetch ' + loader + ' versions.');
    const xml = await res.text();
    const versions = Array.from(xml.matchAll(/<version>([^<]+)<\/version>/g), m=>m[1]).filter(v=>VERSION.test(v) && !v.includes('..'));
    if (!versions.length) throw new Error('Invalid loader version metadata.');
    cached = {at:Date.now(), versions}; memo.set(loader,cached);
  }
  return versionsFor(loader, mc, cached.versions);
}
function installerUrl(loader, mc, version) {
  if (!roots[loader] || typeof version !== 'string' || !VERSION.test(version) || version.includes('..')) throw new Error('Invalid loader version.');
  assertModernMc(loader, mc);
  const full = loader === 'forge' ? mc + '-' + version : version;
  if (loader === 'neoforge' && !versionsFor(loader, mc, [version]).length) throw new Error('NeoForge version does not match Minecraft.');
  return roots[loader] + '/' + full + '/' + loader + '-' + full + '-installer.jar';
}
module.exports = {getForgeVersions, installerUrl, versionsFor};
