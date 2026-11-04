const backendApi = require('../services/backendApi');
const { loadSession } = require('../auth/tokenStore');

function currentToken() {
  const session = loadSession();
  return session ? session.bvToken : null;
}

// Las carpetas se comprimen a un .zip temporal para subirlas: se borra
// después de subir (antes quedaban para siempre en %TEMP%).
function cleanupTempZip(payload) {
  try {
    const path = require('path');
    const os = require('os');
    const fs = require('fs');
    if (!payload || !payload.isFolder || typeof payload.filePath !== 'string') return;
    const file = path.resolve(payload.filePath);
    if (path.dirname(file) === path.resolve(os.tmpdir()) && /^sgclient-folder-\d+\.zip$/.test(path.basename(file))) {
      fs.rmSync(file, { force: true });
    }
  } catch (err) {
    // no importa
  }
}

module.exports = function registerLibrariesIpc(deps) {
  const { ipcMain, dialog } = deps;

  ipcMain.handle('libraries:list', async (_event, instanceId) => {
    try {
      const token = currentToken();
      if (!token) throw new Error('You are not signed in.');
      return { ok: true, libraries: await backendApi.listLibraries(token, instanceId || null) };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('libraries:pick-file', async () => {
    const result = await dialog.showOpenDialog({
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Files', extensions: ['jar', 'zip', 'json', 'toml', 'cfg', 'properties', 'txt', 'png', 'jpg', 'jpeg'] }]
    });

    if (result.canceled || !result.filePaths.length) return null;

    const path = require('path');
    return result.filePaths.map((filePath) => ({ filePath, fileName: path.basename(filePath), isFolder: false }));
  });

  // Distinta de "libraries:pick-file" (que permite multi-selección para
  // subir varios mods a la vez) — al reemplazar el archivo de UNO ya
  // existente, solo tiene sentido elegir un archivo.
  ipcMain.handle('libraries:pick-replacement-file', async () => {
    const result = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: [{ name: 'Files', extensions: ['jar', 'zip', 'json', 'toml', 'cfg', 'properties', 'txt', 'png', 'jpg', 'jpeg'] }]
    });

    if (result.canceled || !result.filePaths.length) return null;

    const path = require('path');
    const filePath = result.filePaths[0];
    return { filePath, fileName: path.basename(filePath) };
  });

  ipcMain.handle('libraries:pick-folder', async () => {
    const result = await dialog.showOpenDialog({ properties: ['openDirectory'] });
    if (result.canceled || !result.filePaths.length) return null;

    const path = require('path');
    const os = require('os');
    const fs = require('fs');
    const AdmZip = require('adm-zip');

    const folderPath = result.filePaths[0];
    const folderName = path.basename(folderPath);

    // Comprimimos la carpeta completa a un zip temporal — se sube como un
    // archivo más, y al momento de jugar se descomprime en destino.
    const zip = new AdmZip();
    zip.addLocalFolder(folderPath);

    const tempZipPath = path.join(os.tmpdir(), `sgclient-folder-${Date.now()}.zip`);
    zip.writeZip(tempZipPath);

    return { filePath: tempZipPath, fileName: `${folderName}.zip`, isFolder: true, folderName };
  });

  ipcMain.handle('libraries:upload', async (_event, instanceId, payload) => {
    try {
      const token = currentToken();
      if (!token) throw new Error('You are not signed in.');
      const library = await backendApi.uploadLibrary(token, instanceId || null, payload);
      return { ok: true, library };
    } catch (err) {
      return { ok: false, error: err.message };
    } finally {
      cleanupTempZip(payload);
    }
  });

  ipcMain.handle('libraries:update', async (_event, instanceId, libraryId, payload) => {
    try {
      const token = currentToken();
      if (!token) throw new Error('You are not signed in.');
      const library = await backendApi.updateLibrary(token, instanceId || null, libraryId, payload);
      return { ok: true, library };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  // Lee la metadata de cada .jar elegido (nombre real, versión, modId,
  // ícono) para autocompletar el formulario y detectar actualizaciones.
  ipcMain.handle('libraries:inspect-files', async (_event, filePaths) => {
    const fs = require('fs');
    const path = require('path');
    const { readModInfo } = require('../utils/modInfo');

    const list = Array.isArray(filePaths) ? filePaths.slice(0, 200) : [];
    const results = list.map((filePath) => {
      const fileName = path.basename(String(filePath));
      let size = 0;
      try {
        size = fs.statSync(filePath).size;
      } catch (err) {
        return { filePath, fileName, size: 0, info: null, missing: true };
      }

      const info = /\.jar$/i.test(fileName) ? readModInfo(filePath) : null;

      // sha1 para saber si es EXACTAMENTE el mismo archivo que ya está subido
      // (se omite en archivos enormes para no trabar la ventana).
      let sha1 = null;
      if (size <= 150 * 1024 * 1024) {
        try {
          sha1 = require('crypto').createHash('sha1').update(fs.readFileSync(filePath)).digest('hex');
        } catch (err) {
          sha1 = null;
        }
      }
      return { filePath, fileName, size, info, sha1 };
    });

    return { ok: true, files: results };
  });

  ipcMain.handle('libraries:bulk-delete', async (_event, instanceId, ids) => {
    try {
      const token = currentToken();
      if (!token) throw new Error('You are not signed in.');
      const result = await backendApi.bulkDeleteLibraries(token, instanceId || null, ids);
      return { ok: true, ...result };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('libraries:delete', async (_event, instanceId, libraryId) => {
    try {
      const token = currentToken();
      if (!token) throw new Error('You are not signed in.');
      await backendApi.deleteLibrary(token, instanceId || null, libraryId);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });
};
