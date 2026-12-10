const fs = require('fs');
const os = require('os');
const path = require('path');
const localStore = require('../store/instancesStore');
const backendApi = require('../services/backendApi');
const { loadSession } = require('../auth/tokenStore');

function currentToken() {
  const session = loadSession();
  return session ? session.bvToken : null;
}

module.exports = function registerInstancesIpc(deps) {
  const { ipcMain, dialog } = deps;

  ipcMain.handle('instances:list', async () => {
    const token = currentToken();
    if (!token) return localStore.listInstances();

    try {
      return await backendApi.listInstances(token);
    } catch (err) {
      console.error('Error listing instances from the backend:', err.message);
      return [];
    }
  });

  ipcMain.handle('instances:get', async (_event, id) => {
    const token = currentToken();
    if (!token) return localStore.getInstance(id);

    try {
      return await backendApi.getInstance(token, id);
    } catch (err) {
      console.error('Error fetching instance from the backend:', err.message);
      return null;
    }
  });

  ipcMain.handle('instances:create', async (_event, data) => {
    const token = currentToken();

    try {
      const instance = token
        ? await backendApi.createInstance(token, data)
        : localStore.createInstance(data);
      return { ok: true, instance };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('instances:update', async (_event, id, data) => {
    const token = currentToken();

    try {
      const instance = token
        ? await backendApi.updateInstance(token, id, data)
        : localStore.updateInstance(id, data);
      return { ok: true, instance };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('instances:delete', async (_event, id) => {
    const token = currentToken();

    try {
      if(require('./launchIpc').getRunningIds().includes(id))throw new Error('Close the instance before deleting it.');
      if (token) {
        await backendApi.deleteInstance(token, id);
      } else {
        localStore.deleteInstance(id);
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('instances:clone', async (_event, id) => {
    const token = currentToken();

    try {
      const instance = token
        ? await backendApi.cloneInstance(token, id)
        : localStore.cloneInstance(id);
      return { ok: true, instance };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  // Esto siempre es local: es la carpeta en TU pc donde se guardan los
  // archivos de juego de la instancia, sin importar si los metadatos viven
  // en el backend o en modo de prueba.
  ipcMain.handle('instances:open-folder', (_event, id) => {
    localStore.openInstanceFolder(id);
  });

  // Solo ELIGE la imagen y la devuelve cruda. El renderer la reduce y la pasa
  // a WebP (Chromium lo hace nativo) y recién ahí la sube con 'upload-image'.
  ipcMain.handle('instances:pick-image', async () => {
    const result = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] }]
    });

    if (result.canceled || !result.filePaths.length) return null;

    const filePath = result.filePaths[0];
    const buffer = fs.readFileSync(filePath);
    if (buffer.length > 16 * 1024 * 1024) return { error: 'That image is too large (16 MB max).' };
    const ext = path.extname(filePath).slice(1).toLowerCase();
    const mime = ext === 'jpg' ? 'jpeg' : ext;
    return { dataUrl: `data:image/${mime};base64,${buffer.toString('base64')}` };
  });

  // Recibe el WebP ya reducido (data URL), lo escribe a un temporal y lo sube.
  // La instancia solo guarda la URL chiquita que devuelve el backend, no la
  // imagen entera en base64.
  ipcMain.handle('instances:upload-image', async (_event, dataUrl) => {
    const token = currentToken();
    if (!token) return { error: 'You are not signed in.' };
    const match = /^data:image\/(webp|png|jpeg);base64,(.+)$/.exec(String(dataUrl || ''));
    if (!match) return { error: 'Invalid image.' };
    const buffer = Buffer.from(match[2], 'base64');
    if (buffer.length > 8 * 1024 * 1024) return { error: 'That image is too large.' };
    const tmp = path.join(os.tmpdir(), `sg-img-${Date.now()}-${Math.random().toString(36).slice(2)}.${match[1] === 'jpeg' ? 'jpg' : match[1]}`);
    try {
      fs.writeFileSync(tmp, buffer);
      const { url } = await backendApi.uploadInstanceImage(token, tmp);
      return { url };
    } catch (err) {
      return { error: err.message };
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  });
};
