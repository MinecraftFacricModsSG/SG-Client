const { getMinecraftVersions } = require('../services/mojangApi');
const { getFabricLoaderVersions } = require('../services/fabricApi');
const { getForgeVersions } = require('../services/forgeApi');

module.exports = function registerMetaIpc(deps) {
  const { ipcMain } = deps;

  ipcMain.handle('meta:mc-versions', async () => {
    try {
      return { ok: true, versions: await getMinecraftVersions() };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('meta:loader-versions', async (_event, loader, mcVersion) => {
    try {
      const versions = loader === 'vanilla' ? [] : loader === 'fabric' ? await getFabricLoaderVersions() : await getForgeVersions(loader, mcVersion);
      return {ok:true,versions};
    } catch (err) { return {ok:false,error:err.message}; }
  });

  ipcMain.handle('meta:fabric-versions', async () => {
    try {
      return { ok: true, versions: await getFabricLoaderVersions() };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });
};
