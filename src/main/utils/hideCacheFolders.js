// Chromium (el motor debajo de Electron) crea solo, sin que lo pidamos,
// varias carpetas de caché internas (Cache, GPUCache, blob_storage, etc.)
// dentro de la carpeta de datos de la app. Le pasa a TODAS las apps de
// Electron (Discord, VS Code, Slack...), no es algo que podamos evitar que
// se creen, pero sí podemos ocultarlas en Windows para que no ensucien la
// vista al abrir la carpeta.

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');

// Todo lo que SÍ es nuestro se queda visible.
const OWN_ENTRIES = new Set(['instances', 'game', 'session.dat', 'settings.json', 'logs', 'skins', 'playtime.json', 'instances.json', 'location.json']);

function hideElectronCacheFolders(userDataPath) {
  if (os.platform() !== 'win32') return; // El atributo "oculto" es cosa de Windows.

  let entries;
  try {
    entries = fs.readdirSync(userDataPath);
  } catch (err) {
    return;
  }

  entries.forEach((entry) => {
    if (OWN_ENTRIES.has(entry)) return;

    const fullPath = path.join(userDataPath, entry);
    // execFile (sin shell) + windowsHide: evita que Windows abra una ventana
    // de consola por cada carpeta.
    execFile('attrib', ['+h', fullPath], { windowsHide: true }, () => {
      // Si falla, no pasa nada grave, solo queda visible. No hace falta
      // molestar al usuario por esto.
    });
  });
}

module.exports = { hideElectronCacheFolders };
