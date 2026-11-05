const os = require('os');
const fs = require('fs');
const path = require('path');
const { getSettings, saveSettings, sanitizeJvmArgs, TOTAL_MB } = require('../store/settingsStore');
const { getJavaStatus, probeJava, preferWindowless } = require('../launcher/javaRuntime');
const { clearVerifiedIndex } = require('../launcher/downloader');
const paths = require('../launcher/paths');
const { logError } = require('../appLogger');

// Ajustes que cambian algo en el proceso principal al toque.
function applyRuntimeSettings(settings) {
  require('../launcher/throttle').setLimitMbps(settings.downloadLimitMbps);
  require('../services/lanShare').setEnabled(!!settings.lanSharing);
}

function registerSettingsIpc(deps) {
  const { ipcMain, dialog, shell, getWindow } = deps;

  ipcMain.handle('settings:get', () => {
    try {
      return { ok: true, settings: getSettings() };
    } catch (err) {
      logError('settings:get', err);
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('settings:save', async (_event, partial) => {
    try {
      const rejected = partial && typeof partial.jvmArgs === 'string' ? sanitizeJvmArgs(partial.jvmArgs).rejected : [];
      const saved = await saveSettings(partial);
      applyRuntimeSettings(saved);
      return { ok: true, settings: saved, rejectedJvmArgs: rejected };
    } catch (err) {
      logError('settings:save', err);
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('system:info', () => ({
    ok: true,
    totalMemoryMb: TOTAL_MB,
    freeMemoryMb: Math.floor(os.freemem() / 1024 / 1024),
    cpus: os.cpus().length,
    platform: process.platform,
    arch: os.arch()
  }));

  ipcMain.handle('java:status', async () => {
    try {
      return { ok: true, ...(await getJavaStatus()) };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('java:pick-executable', async () => {
    const win = getWindow ? getWindow() : undefined;
    const result = await dialog.showOpenDialog(win, {
      title: 'Choose a Java executable',
      properties: ['openFile'],
      filters: process.platform === 'win32' ? [{ name: 'Java', extensions: ['exe'] }] : []
    });
    if (result.canceled || !result.filePaths.length) return { ok: true, canceled: true };
    const picked = preferWindowless(result.filePaths[0]);
    const probe = probeJava(picked);
    if (!probe.ok) return { ok: false, error: 'That file is not a working Java executable.' };
    return { ok: true, path: picked, version: probe.line, major: probe.major };
  });

  ipcMain.handle('java:test', (_event, javaPath) => {
    if (typeof javaPath !== 'string' || !javaPath || !fs.existsSync(javaPath)) {
      return { ok: false, error: 'File not found.' };
    }
    const probe = probeJava(javaPath);
    return probe.ok ? { ok: true, version: probe.line, major: probe.major } : { ok: false, error: 'Java did not respond.' };
  });

  ipcMain.handle('app:open-game-folder', () => shell.openPath(paths.getGameRoot()));

  // Borra cachés regenerables (JSONs de versión, índice de verificación).
  // NO toca mundos, instancias ni el Java instalado.
  ipcMain.handle('app:clear-cache', async () => {
    try {
      await clearVerifiedIndex();
      fs.rmSync(path.join(paths.getMetaCacheDir()), { recursive: true, force: true });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });
}

module.exports = registerSettingsIpc;
module.exports.applyRuntimeSettings = applyRuntimeSettings;
