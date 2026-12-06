const backendApi = require('../services/backendApi');
const { getHardwareId } = require('../utils/hardwareId');

module.exports = function registerIpc(deps) {
  const {
    ipcMain,
    getWindow,
    saveSession,
    loadSession,
    clearSession,
    silentLogin,
    startExternalLogin
  } = deps;

  // --- Controles de la ventana (titlebar custom) ---
  ipcMain.handle('window:minimize', () => {
    const win = getWindow();
    if (win) win.minimize();
  });

  ipcMain.handle('window:maximize', () => {
    const win = getWindow();
    if (!win) return;
    if (win.isMaximized()) {
      win.unmaximize();
    } else {
      win.maximize();
    }
  });

  ipcMain.handle('window:close', () => {
    const win = getWindow();
    if (win) win.close();
  });

  // --- Autenticacion ---
  ipcMain.handle('auth:silent-login', async () => {
    const session = loadSession();
    if (!session || !session.msRefreshToken) return { ok: false };

    try {
      const result = await silentLogin(session.msRefreshToken);

      let backendSession;
      try {
        backendSession = await backendApi.createSession(result.mcAccessToken, getHardwareId());
      } catch (err) {
        if (err.code === 'BANNED') {
          clearSession();
          return { ok: false, banned: true, error: err.message, reason: err.reason };
        }
        // El backend no respondió, pero Microsoft sí: se guarda el refresh
        // token nuevo (Microsoft lo rota) para no perder la sesión.
        saveSession({ msRefreshToken: result.msRefreshToken, mcAccessToken: result.mcAccessToken, mcExpiresAt: result.mcExpiresAt, profile: result.profile });
        return { ok: false, offline: err.code === 'NETWORK', error: err.message };
      }

      saveSession({
        msRefreshToken: result.msRefreshToken,
        mcAccessToken: result.mcAccessToken,
        mcExpiresAt: result.mcExpiresAt,
        profile: result.profile,
        bvToken: backendSession.token,
        permissions: backendSession.permissions
      });

      return { ok: true, profile: result.profile, permissions: backendSession.permissions };
    } catch (err) {
      // Solo se borra la sesión si Microsoft la rechazó de verdad. Un corte de
      // internet al abrir el launcher ya no te desloguea.
      if (err.code === 'AUTH_EXPIRED') {
        clearSession();
        return { ok: false, error: err.message };
      }
      return { ok: false, offline: true, error: 'Could not reach Microsoft / Minecraft servers. Check your connection and retry.' };
    }
  });

  ipcMain.handle('auth:start-login', async () => {
    try {
      const result = await startExternalLogin();

      let backendSession;
      try {
        backendSession = await backendApi.createSession(result.mcAccessToken, getHardwareId());
      } catch (err) {
        if (err.code === 'BANNED') {
          clearSession();
          return { ok: false, banned: true, error: err.message, reason: err.reason };
        }
        // Retain the rotated Microsoft refresh token, but never grant backend access.
        saveSession({ msRefreshToken: result.msRefreshToken, mcAccessToken: result.mcAccessToken, mcExpiresAt: result.mcExpiresAt, profile: result.profile });
        return { ok: false, error: err.message };
      }

      saveSession({
        msRefreshToken: result.msRefreshToken,
        mcAccessToken: result.mcAccessToken,
        mcExpiresAt: result.mcExpiresAt,
        profile: result.profile,
        bvToken: backendSession.token,
        permissions: backendSession.permissions
      });

      return { ok: true, profile: result.profile, permissions: backendSession.permissions };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('auth:cancel-login', () => {
    require('../auth/msAuth').cancelExternalLogin();
    return { ok: true };
  });

  ipcMain.handle('auth:logout', async () => {
    // Avisa al backend (para el log de actividad) mientras el token sigue
    // disponible; si falla, no importa, igual se cierra sesión localmente.
    try {
      const session = loadSession();
      if (session && session.bvToken) await backendApi.logout(session.bvToken).catch(() => {});
    } catch (err) { /* nada */ }
    clearSession();
    return { ok: true };
  });
};
