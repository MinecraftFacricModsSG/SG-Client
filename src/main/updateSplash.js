// Ventanita chica que se muestra SOLO cuando hay que esperar por un update
// (el chequeo tardó, o se está descargando/instalando). Si no hay update, el
// usuario nunca la ve y el launcher abre directo.

const { BrowserWindow } = require('electron');
const path = require('path');

function createSplashController() {
  let win = null;
  let ready = false;
  let pending = [];

  function run(js) {
    if (!win || win.isDestroyed()) return;
    if (!ready) {
      pending.push(js);
      return;
    }
    win.webContents.executeJavaScript(js).catch(() => {});
  }

  function ensureWindow() {
    if (win && !win.isDestroyed()) return;

    win = new BrowserWindow({
      width: 340,
      height: 230,
      frame: false,
      resizable: false,
      maximizable: false,
      fullscreenable: false,
      center: true,
      show: false,
      backgroundColor: '#15171e',
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, devTools: false }
    });

    ready = false;
    pending = [];
    win.webContents.once('did-finish-load', () => {
      ready = true;
      pending.forEach((js) => win.webContents.executeJavaScript(js).catch(() => {}));
      pending = [];
    });
    win.once('ready-to-show', () => {
      if (win && !win.isDestroyed()) win.show();
    });
    win.loadFile(path.join(__dirname, '../renderer/splash.html'));
  }

  return {
    // Muestra la ventana (si no estaba) con un texto y progreso opcional.
    show(text, percent = null) {
      ensureWindow();
      run(`window.setStatus(${JSON.stringify(String(text))}); window.setProgress(${percent === null ? 'null' : Number(percent)});`);
    },
    update(text, percent = null) {
      if (!win || win.isDestroyed()) return;
      run(`window.setStatus(${JSON.stringify(String(text))}); window.setProgress(${percent === null ? 'null' : Number(percent)});`);
    },
    isOpen() {
      return !!win && !win.isDestroyed();
    },
    close() {
      if (win && !win.isDestroyed()) win.destroy();
      win = null;
    }
  };
}

module.exports = { createSplashController };
