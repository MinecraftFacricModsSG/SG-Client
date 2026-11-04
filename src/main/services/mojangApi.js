// Lista de versiones "release" para el formulario de instancias. Reusa el
// manifiesto cacheado del launcher (memoria + disco).
const { listReleaseVersions } = require('../launcher/versionResolver');

async function getMinecraftVersions() {
  try {
    return await listReleaseVersions();
  } catch (err) {
    throw new Error('Could not fetch the list of Minecraft versions.');
  }
}

module.exports = { getMinecraftVersions };
