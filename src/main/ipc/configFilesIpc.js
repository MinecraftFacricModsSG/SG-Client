const { loadSession } = require('../auth/tokenStore');
const backendApi = require('../services/backendApi');

function currentToken() {
  const session = loadSession();
  return session ? session.bvToken : null;
}

// Recorre una carpeta recursivamente y devuelve cada archivo encontrado con
// la ruta relativa a esa carpeta (incluyendo el nombre de la carpeta misma
// como primer segmento) — así, al soltar/elegir "MyModConfig" con
// "nested/file.txt" adentro, el archivo termina en
// config/MyModConfig/nested/file.txt en vez de perder la estructura.
function walkFilesRecursively(dir, baseDir) {
  const fs = require('fs');
  const path = require('path');
  const results = [];

  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    return results;
  }

  entries.forEach((entry) => {
    if (entry.name.startsWith('.')) return; // .DS_Store, .git, etc.

    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFilesRecursively(fullPath, baseDir));
    } else if (entry.isFile()) {
      const relativeFolder = path.relative(baseDir, dir).split(path.sep).join('/');
      results.push({ filePath: fullPath, fileName: entry.name, relativeFolder });
    }
  });

  return results;
}

// Un mismo path suelto/elegido puede ser un archivo O una carpeta — esto
// normaliza cualquiera de los dos al mismo shape de salida.
function expandPath(inputPath) {
  const fs = require('fs');
  const path = require('path');

  let stat;
  try {
    stat = fs.statSync(inputPath);
  } catch (err) {
    return [];
  }

  if (stat.isDirectory()) {
    return walkFilesRecursively(inputPath, path.dirname(inputPath));
  }

  if (stat.isFile()) {
    return [{ filePath: inputPath, fileName: path.basename(inputPath), relativeFolder: '' }];
  }

  return [];
}

module.exports = function registerConfigFilesIpc(deps) {
  const { ipcMain, dialog } = deps;

  ipcMain.handle('config-files:list', async (_event, instanceId) => {
    try {
      const token = currentToken();
      if (!token) throw new Error('You are not signed in.');
      return { ok: true, files: await backendApi.listConfigFiles(token, instanceId) };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('config-files:pick-file', async () => {
    const result = await dialog.showOpenDialog({ properties: ['openFile', 'multiSelections'] });
    if (result.canceled || !result.filePaths.length) return null;

    const path = require('path');
    return result.filePaths.map((filePath) => ({ filePath, fileName: path.basename(filePath), relativeFolder: '' }));
  });

  ipcMain.handle('config-files:pick-folder', async () => {
    const result = await dialog.showOpenDialog({ properties: ['openDirectory'] });
    if (result.canceled || !result.filePaths.length) return null;

    return expandPath(result.filePaths[0]);
  });

  // Para drag & drop: el renderer no tiene fs, así que le manda los paths
  // crudos que soltó (archivos o carpetas mezclados) y este handler los
  // normaliza/expande todos igual que pick-file / pick-folder.
  ipcMain.handle('config-files:expand-dropped-paths', async (_event, paths) => {
    const flat = (paths || []).flatMap((p) => expandPath(p));
    return flat;
  });

  ipcMain.handle('config-files:upload', async (_event, instanceId, payload) => {
    try {
      const token = currentToken();
      if (!token) throw new Error('You are not signed in.');
      return { ok: true, ...(await backendApi.uploadConfigFile(token, instanceId, payload)) };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('config-files:get-content', async (_event, instanceId, fileId) => {
    try {
      const token = currentToken();
      if (!token) throw new Error('You are not signed in.');
      return { ok: true, ...(await backendApi.getConfigFileContent(token, instanceId, fileId)) };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('config-files:update-content', async (_event, instanceId, fileId, content) => {
    try {
      const token = currentToken();
      if (!token) throw new Error('You are not signed in.');
      await backendApi.updateConfigFileContent(token, instanceId, fileId, content);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('config-files:delete', async (_event, instanceId, fileId) => {
    try {
      const token = currentToken();
      if (!token) throw new Error('You are not signed in.');
      await backendApi.deleteConfigFile(token, instanceId, fileId);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('config-files:delete-folder', async (_event, instanceId, folderPath, category) => {
    try {
      const token = currentToken();
      if (!token) throw new Error('You are not signed in.');
      const result = await backendApi.deleteConfigFilesFolder(token, instanceId, folderPath, category);
      return { ok: true, deleted: result.deleted };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });
};
