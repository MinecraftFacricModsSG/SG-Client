// Auto-update de SG-Client.
//
// FLUJO (al abrir el launcher, ANTES de mostrar la ventana principal):
//   1. chequea si hay versión nueva (un request chico a GitHub, ~0.3s normalmente)
//   2. si NO hay -> sigue de largo y abre el launcher normal (el usuario ni ve nada)
//   3. si HAY    -> muestra una ventanita con progreso, descarga, e instala y
//                   reabre AL INSTANTE. Sin esperas fijas, sin clics.
//   4. si el chequeo falla o tarda demasiado (sin internet, GitHub caído) ->
//      abre el launcher igual con la versión actual. Un update nunca bloquea el uso.
//
// PLATAFORMAS:
//   - Windows / Linux(AppImage): electron-updater normal (instalación silenciosa
//     + relanzado automático).
//   - macOS: macUpdater.js (updater propio; el nativo exige firma Developer ID).
//
// Solo funciona en un build empaquetado, no con "npm start". Para saltarlo a
// mano: abrir la app con el argumento --skip-update.

const { app } = require('electron');
const { autoUpdater } = require('electron-updater');
const appLog = require('./appLogger');
const { createSplashController } = require('./updateSplash');

const isMac = process.platform === 'darwin';

const CHECK_TIMEOUT_MS = 5000; // tope de espera por el chequeo antes de abrir igual
const SPLASH_AFTER_MS = 900; // si el chequeo tarda más que esto, mostramos la ventanita

function toText(value) {
  if (value instanceof Error) return value.message;
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch (err) {
    return String(value);
  }
}

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} (timeout ${ms}ms)`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function configureAutoUpdater() {
  autoUpdater.autoDownload = false; // descargamos nosotros, con progreso
  autoUpdater.autoInstallOnAppQuit = !isMac; // en Windows, red de seguridad extra
  autoUpdater.allowPrerelease = false;
  autoUpdater.allowDowngrade = false;

  autoUpdater.logger = {
    info: (m) => appLog.log(`[updater] ${toText(m)}`),
    warn: (m) => appLog.warn(`[updater] ${toText(m)}`),
    error: (m) => appLog.error(`[updater] ${toText(m)}`),
    debug: (m) => appLog.debug(`[updater] ${toText(m)}`)
  };

  // Sin esto, un 'error' sin listener tira excepción no atrapada.
  autoUpdater.on('error', (err) => appLog.error(`[updater] error: ${toText(err)}`));
}

function shouldSkip() {
  if (!app.isPackaged) return 'modo dev (npm start)';
  if (process.argv.includes('--skip-update')) return '--skip-update';
  if (process.platform === 'linux' && !process.env.APPIMAGE) return 'Linux sin AppImage';
  return null;
}

// Devuelve:
//   'installing' -> hay update y se está instalando; la app se cierra sola.
//                   El que llama NO debe abrir la ventana principal.
//   'none'       -> no hay update.
//   'skipped'    -> no corresponde chequear (dev, flag).
//   'error'      -> falló el chequeo/descarga; seguir con la versión actual.
async function runStartupUpdate() {
  const skipReason = shouldSkip();
  if (skipReason) {
    appLog.log(`[updater] omitido: ${skipReason}`);
    return 'skipped';
  }

  configureAutoUpdater();
  const splash = createSplashController();
  const slowTimer = setTimeout(() => splash.show('Checking for updates…'), SPLASH_AFTER_MS);
  let outcome = 'none';

  try {
    let updateAvailable = false;
    autoUpdater.once('update-available', () => {
      updateAvailable = true;
    });

    const result = await withTimeout(autoUpdater.checkForUpdates(), CHECK_TIMEOUT_MS, 'checkForUpdates');
    clearTimeout(slowTimer);

    // En electron-updater 6.x, cancellationToken solo viene si hay update.
    updateAvailable = updateAvailable || !!(result && result.cancellationToken);
    if (!updateAvailable || !result || !result.updateInfo) {
      appLog.log('[updater] ya estás en la última versión.');
      return 'none';
    }

    const info = result.updateInfo;
    appLog.log(`[updater] update disponible: ${app.getVersion()} -> ${info.version}`);
    splash.show(`Updating to v${info.version}…`, 0);

    const onProgress = (p) => {
      const pct = typeof p.percent === 'number' ? Math.round(p.percent) : null;
      splash.update(pct === null ? `Downloading v${info.version}…` : `Downloading v${info.version}… ${pct}%`, pct);
    };
    const onStatus = (s) => {
      if (s.phase === 'installing') splash.update('Installing update…', null);
    };

    if (isMac) {
      await require('./macUpdater').downloadAndInstall(info, { onProgress, onStatus });
    } else {
      autoUpdater.on('download-progress', (p) => onProgress({ percent: p.percent }));
      await autoUpdater.downloadUpdate();
      onStatus({ phase: 'installing' });
      // (isSilent = true, isForceRunAfter = true): instala sin asistente y reabre.
      setImmediate(() => autoUpdater.quitAndInstall(true, true));
    }

    outcome = 'installing';
    return outcome;
  } catch (err) {
    appLog.warn(`[updater] no se pudo actualizar, se abre la versión actual: ${toText(err)}`);
    outcome = 'error';
    return outcome;
  } finally {
    clearTimeout(slowTimer);
    // Si se está instalando, la ventanita se queda hasta que la app se cierre.
    if (outcome !== 'installing') splash.close();
  }
}

module.exports = { runStartupUpdate, autoUpdater };
