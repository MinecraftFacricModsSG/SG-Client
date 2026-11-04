const { autoUpdater } = require('../updater');

// El update ahora se aplica solo al abrir el launcher (ver updater.js). Este
// handler queda por compatibilidad con preload.js (bv.updater.install): en
// Windows/Linux fuerza la instalación de un update ya descargado; en macOS no
// hace nada (allá el reemplazo lo hace macUpdater.js).
module.exports = function registerUpdaterIpc(deps) {
  const { ipcMain } = deps;

  ipcMain.handle('update:install', () => {
    if (process.platform === 'darwin') return false;
    autoUpdater.quitAndInstall(true, true);
    return true;
  });
};
