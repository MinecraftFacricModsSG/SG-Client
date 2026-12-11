const { app, BrowserWindow, ipcMain, shell, dialog, session } = require('electron');
const path = require('path');

// Fija el nombre de la app ANTES que cualquier otra cosa lea app.getPath().
// Sin esto, "npm start" (dev) y la build empaquetada pueden resolver
// userData a carpetas distintas. SG-Client usa su propia carpeta
// (%APPDATA%/SG-Client), así que puede convivir con BVClient sin pisarse.
app.setName('SG-Client');

// Esto va primero que cualquier otra cosa: si algo revienta más abajo
// (incluso durante los requires), queremos que quede en el log de todos modos.
const { initAppLogger, log, getLogsDir } = require('./appLogger');
initAppLogger();

// Todos los renderers corren en sandbox de Chromium (el preload ya no
// necesita Node: recibe la config por argumentos, ver preload.js).
app.enableSandbox();

const { API_BASE_URL, APP_NAME } = require('./config');
const { version: APP_VERSION } = require('../../package.json');
const { silentLogin, startExternalLogin } = require('./auth/msAuth');
const { saveSession, loadSession, clearSession } = require('./auth/tokenStore');
const { createSecureIpc } = require('./ipc/secureIpc');
const registerIpc = require('./ipc/registerIpc');
const registerInstancesIpc = require('./ipc/instancesIpc');
const registerMetaIpc = require('./ipc/metaIpc');
const registerLaunchIpc = require('./ipc/launchIpc');
const registerPermissionsIpc = require('./ipc/permissionsIpc');
const registerBansIpc = require('./ipc/bansIpc');
const registerWhitelistIpc = require('./ipc/whitelistIpc');
const registerLibrariesIpc = require('./ipc/librariesIpc');
const registerConfigFilesIpc = require('./ipc/configFilesIpc');
const registerSettingsIpc = require('./ipc/settingsIpc');
const registerAccountIpc = require('./ipc/accountIpc');
const registerUpdaterIpc = require('./ipc/updaterIpc');
const registerFeaturesIpc = require('./ipc/featuresIpc');
const { runStartupUpdate } = require('./updater');
const { hideElectronCacheFolders, repairWindowsSingleton } = require('./utils/hideCacheFolders');
const { startSessionWatcher } = require('./services/sessionWatcher');

const RENDERER_INDEX = path.join(__dirname, '../renderer/index.html');

// La Content-Security-Policy se arma acá a partir de API_BASE_URL (una sola
// fuente de verdad). script-src 'self' => ningún script inline ni externo
// puede correr aunque algún texto del backend se colara como HTML.
function applyContentSecurityPolicy() {
  const csp = [
    "default-src 'self'",
    "script-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    "frame-src 'none'",
    `img-src 'self' data: blob: https://minotar.net https://crafatar.com https://mc-heads.net https://cdn.modrinth.com ${API_BASE_URL}`,
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:",
    `connect-src 'self' ${API_BASE_URL}`
  ].join('; ');

  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...(details.responseHeaders || {}),
        'Content-Security-Policy': [csp]
      }
    });
  });

  // El launcher no usa cámara, micrófono, notificaciones web, geolocalización...
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
}

// Ninguna ventana puede navegar a otro lado ni abrir popups: los links http(s)
// se mandan al navegador del sistema, todo lo demás se descarta.
//
// Allowlist: solo se abren links de dominios conocidos (Discord, Twitch/Kick,
// Modrinth, páginas de drivers, Microsoft, GitHub y el propio dominio/backend).
// Así, aunque un texto del backend o de una instancia trajera un link raro, no
// se abre nada inesperado en el navegador del usuario.
const ALLOWED_EXTERNAL_DOMAINS = [
  'discord.gg', 'discord.com', 'discordapp.com',
  'twitch.tv', 'kick.com',
  'modrinth.com',
  'nvidia.com', 'amd.com', 'intel.com', 'intel.la',
  'microsoft.com', 'microsoftonline.com', 'live.com', 'xbox.com',
  'minecraft.net', 'mojang.com',
  'github.com',
  'carlitossg.com'
];

function backendHost() {
  try { return new URL(API_BASE_URL).hostname.toLowerCase(); } catch (err) { return null; }
}

function isAllowedExternal(rawUrl) {
  let u;
  try { u = new URL(rawUrl); } catch (err) { return false; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
  if (u.username || u.password) return false; // nada de user:pass@host
  const host = u.hostname.toLowerCase();
  if (host === backendHost()) return true;
  return ALLOWED_EXTERNAL_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`));
}

function lockDownWebContents(contents) {
  contents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternal(url)) shell.openExternal(url);
    else log(`Bloqueado openExternal a un dominio no permitido: ${url}`);
    return { action: 'deny' };
  });

  contents.on('will-navigate', (event, url) => {
    if (url !== contents.getURL()) event.preventDefault();
  });

  contents.on('will-attach-webview', (event) => event.preventDefault());
}

app.on('web-contents-created', (_event, contents) => lockDownWebContents(contents));

// Índice de archivos ya verificados por hash (ver launcher/downloader.js).
function initGameCaches() {
  const paths = require('./launcher/paths');
  const { setVerifiedIndexPath } = require('./launcher/downloader');
  setVerifiedIndexPath(path.join(paths.getMetaCacheDir(), 'verified.json'));

  // Ajustes con efecto en el proceso principal: límite de descarga y red local.
  const { applyRuntimeSettings } = require('./ipc/settingsIpc');
  applyRuntimeSettings(require('./store/settingsStore').getSettings());
}

let mainWindow = null;
let bootstrapping = true; // true hasta que se crea la ventana principal (ver whenReady)

const isMac = process.platform === 'darwin';

// F12, Ctrl/Cmd+Shift+I (inspect), +J (console), +C (element picker), Ctrl+R.
function isBlockedShortcut(input) {
  const key = (input.key || '').toLowerCase();
  if (key === 'f12' || key === 'f5') return true;

  const cmdOrCtrl = input.control || input.meta;
  if (cmdOrCtrl && key === 'r') return true;
  if (!cmdOrCtrl || !input.shift) return false;

  return ['i', 'j', 'c'].includes(key);
}

// La config que necesita el renderer viaja como argumento (el preload está en
// sandbox y no puede hacer require() de archivos de la app).
function rendererConfigArg() {
  const payload = { apiBaseUrl: API_BASE_URL, appVersion: APP_VERSION, appName: APP_NAME };
  return `--sg-config=${Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64')}`;
}

function createWindow() {
  log('Creating main window...');

  const windowOptions = {
    width: 1180,
    height: 740,
    minWidth: 940,
    minHeight: 620,
    backgroundColor: '#15171e',
    show: false,
    icon: path.join(__dirname, '../../assets/icon.png'),
    webPreferences: {
      preload: path.join(__dirname, '../preload/preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: false,
      additionalArguments: [rendererConfigArg()],
      // Sin DevTools en producción. Siguen disponibles con "npm start".
      devTools: !app.isPackaged
    }
  };

  if (isMac) {
    windowOptions.titleBarStyle = 'hiddenInset';
    windowOptions.trafficLightPosition = { x: 16, y: 14 };
  } else {
    windowOptions.frame = false;
  }

  mainWindow = new BrowserWindow(windowOptions);
  mainWindow.removeMenu();
  mainWindow.loadFile(RENDERER_INDEX);

  // Segunda barrera además de devTools:false, por si algún atajo se cuela.
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (app.isPackaged && isBlockedShortcut(input)) event.preventDefault();
  });

  mainWindow.webContents.on('devtools-opened', () => {
    if (app.isPackaged) mainWindow.webContents.closeDevTools();
  });

  // Si el renderer muere (GPU, memoria), se recarga en vez de quedar en negro.
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    log(`Renderer gone (${details.reason}); reloading.`);
    if (details.reason !== 'clean-exit' && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.loadFile(RENDERER_INDEX);
    }
  });

  mainWindow.once('ready-to-show', () => {
    log('Main window ready to show.');
    mainWindow.show();
  });

  mainWindow.on('maximize', () => mainWindow.webContents.send('window:state', 'maximized'));
  mainWindow.on('unmaximize', () => mainWindow.webContents.send('window:state', 'normal'));

  mainWindow.on('close', (event) => {
    if(registerLaunchIpc.getRunningIds().length){event.preventDefault();mainWindow.hide();log('Launcher hidden while Minecraft is running. Open SG-Client again to manage games.');}
  });
  mainWindow.on('closed', () => {
    log('Main window closed.');
    mainWindow = null;
  });
}

const secureIpc = createSecureIpc(ipcMain);
const getWindow = () => mainWindow;

registerIpc({
  ipcMain: secureIpc,
  shell,
  getWindow,
  saveSession,
  loadSession,
  clearSession,
  silentLogin,
  startExternalLogin
});

registerInstancesIpc({ ipcMain: secureIpc, dialog, getWindow });
registerMetaIpc({ ipcMain: secureIpc });
registerLaunchIpc({ ipcMain: secureIpc, getWindow, shell, dialog });
registerPermissionsIpc({ ipcMain: secureIpc });
registerBansIpc({ ipcMain: secureIpc });
registerWhitelistIpc({ ipcMain: secureIpc, dialog, getWindow });
registerLibrariesIpc({ ipcMain: secureIpc, dialog, getWindow });
registerConfigFilesIpc({ ipcMain: secureIpc, dialog, getWindow });
registerSettingsIpc({ ipcMain: secureIpc, dialog, shell, getWindow });
registerAccountIpc({ ipcMain: secureIpc, dialog, getWindow });
registerUpdaterIpc({ ipcMain: secureIpc });
registerFeaturesIpc({ ipcMain: secureIpc, dialog, getWindow, getRunningIds: registerLaunchIpc.getRunningIds });
require('./ipc/supportIpc')({ipcMain:secureIpc,dialog,getWindow});
secureIpc.handle('app:open-logs', () => shell.openPath(getLogsDir()));

// Una sola instancia del launcher: la segunda le pasa el foco a la primera
// (si no, las dos pelean por settings.json / session.dat).
try {
  if (repairWindowsSingleton(app.getPath('userData'))) log('Windows singleton file attributes repaired.');
} catch (err) {
  require('./appLogger').logError('repairWindowsSingleton', err);
}
log('Requesting single-instance lock...');
const gotLock = app.requestSingleInstanceLock();
log(`Single-instance lock acquired: ${gotLock}`);

if (!gotLock) {
  log('Startup stopped: another instance may be running or Windows denied access to the singleton lock.');
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    log('App ready.');
    applyContentSecurityPolicy();
    initGameCaches();

    // El update se chequea ANTES de abrir la ventana principal (ver updater.js).
    const updateOutcome = await runStartupUpdate();
    if (updateOutcome === 'installing') {
      log('Update en curso: la app se reinicia sola, no se abre la ventana principal.');
      return;
    }

    const migrationSplash=require('./updateSplash').createSplashController();
    let migrated=false;
    try { migrated=await require('./nativeBridge').runNativeBridge(app,log,(text,percent)=>migrationSplash.show(text,percent??null)); }
    finally {if(migrated)migrationSplash.close();}
    if(migrated){app.quit();return;}
    createWindow();
    if(mainWindow)mainWindow.once('ready-to-show',()=>migrationSplash.close());
    bootstrapping = false;
    hideElectronCacheFolders(app.getPath('userData'));
    startSessionWatcher(getWindow);

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (bootstrapping) return;
    if (process.platform !== 'darwin') app.quit();
  });
}
