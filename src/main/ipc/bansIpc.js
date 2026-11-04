const backendApi = require('../services/backendApi');
const { loadSession } = require('../auth/tokenStore');

function currentToken() {
  const session = loadSession();
  return session ? session.bvToken : null;
}

module.exports = function registerBansIpc(deps) {
  const { ipcMain } = deps;

  ipcMain.handle('bans:list', async () => {
    try {
      const token = currentToken();
      if (!token) throw new Error('You are not signed in.');
      return { ok: true, bans: await backendApi.listBans(token) };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('bans:create', async (_event, data) => {
    try {
      const token = currentToken();
      if (!token) throw new Error('You are not signed in.');
      return { ok: true, ban: await backendApi.createBan(token, data) };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('bans:delete', async (_event, id) => {
    try {
      const token = currentToken();
      if (!token) throw new Error('You are not signed in.');
      await backendApi.deleteBan(token, id);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });
};
