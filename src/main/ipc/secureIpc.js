// Envoltorio de ipcMain.handle que valida QUIÉN está llamando.
//
// Electron recomienda validar el "sender" de cada mensaje IPC: si algún día
// una página externa llegara a cargarse dentro de una ventana (un link, un
// iframe, un bug de navegación), sin esto podría llamar a TODO lo que expone
// el preload (lanzar Java, leer archivos, cambiar la skin...). Con esto solo
// responde a páginas que vienen de la carpeta del renderer empaquetada.

const path = require('path');
const { pathToFileURL } = require('url');
const appLog = require('../appLogger');

const RENDERER_DIR_URL = pathToFileURL(path.join(__dirname, '..', '..', 'renderer') + path.sep).href;

function isTrustedSender(event) {
  const frame = event && event.senderFrame;
  if (!frame || typeof frame.url !== 'string') return false;
  // Solo el frame principal (nada de iframes).
  if (frame.parent) return false;
  return frame.url.startsWith(RENDERER_DIR_URL);
}

function createSecureIpc(ipcMain) {
  return {
    handle(channel, handler) {
      ipcMain.handle(channel, async (event, ...args) => {
        if (!isTrustedSender(event)) {
          appLog.warn(`IPC bloqueado: "${channel}" desde un origen no confiable (${event && event.senderFrame ? event.senderFrame.url : '?'}).`);
          throw new Error('Untrusted IPC sender.');
        }
        return handler(event, ...args);
      });
    },
    removeHandler(channel) {
      ipcMain.removeHandler(channel);
    }
  };
}

module.exports = { createSecureIpc, isTrustedSender, RENDERER_DIR_URL };
