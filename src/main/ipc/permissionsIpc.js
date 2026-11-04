const backendApi = require('../services/backendApi');
const { loadSession } = require('../auth/tokenStore');

function currentToken() {
  const session = loadSession();
  return session ? session.bvToken : null;
}

module.exports = function registerPermissionsIpc(deps) {
  const { ipcMain } = deps;

  ipcMain.handle('permissions:list', async () => {
    try {
      const token = currentToken();
      if (!token) throw new Error('You are not signed in.');
      return { ok: true, permissions: await backendApi.listPermissions(token) };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('permissions:create', async (_event, data) => {
    try {
      const token = currentToken();
      if (!token) throw new Error('You are not signed in.');
      return { ok: true, permission: await backendApi.createPermission(token, data) };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('permissions:delete', async (_event, id) => {
    try {
      const token = currentToken();
      if (!token) throw new Error('You are not signed in.');
      await backendApi.deletePermission(token, id);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('instance-permissions:list', async (_event, instanceId) => {
    try {
      const token = currentToken();
      if (!token) throw new Error('You are not signed in.');
      return { ok: true, permissions: await backendApi.listInstancePermissions(token, instanceId) };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('instance-permissions:create', async (_event, instanceId, data) => {
    try {
      const token = currentToken();
      if (!token) throw new Error('You are not signed in.');
      return { ok: true, permission: await backendApi.createInstancePermission(token, instanceId, data) };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('instance-permissions:delete', async (_event, instanceId, id) => {
    try {
      const token = currentToken();
      if (!token) throw new Error('You are not signed in.');
      await backendApi.deleteInstancePermission(token, instanceId, id);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('launcher:stats', async () => {
    try {
      const token = currentToken();
      if (!token) throw new Error('You are not signed in.');
      return { ok: true, stats: await backendApi.getLauncherStats(token) };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('audit:list', async () => {
    try {
      const token = currentToken();
      if (!token) throw new Error('You are not signed in.');
      return { ok: true, entries: await backendApi.getAuditLog(token) };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });
};
