// Guarda la sesión (refresh token, token de Minecraft, perfil) cifrada en
// disco con electron.safeStorage (DPAPI en Windows, Llavero en macOS,
// libsecret/kwallet en Linux).
//
// Optimización: antes CADA llamada IPC (listar instancias, abrir una, cada
// permiso...) leía y descifraba session.dat de nuevo. Ahora se descifra una
// sola vez y queda en memoria; el disco solo se toca al guardar o borrar.

const { app, safeStorage } = require('electron');
const fs = require('fs');
const path = require('path');
const appLog = require('../appLogger');

let cache; // undefined = todavía no se leyó; null = no hay sesión
let warnedPlaintext = false;

function getSessionPath() {
  return path.join(app.getPath('userData'), 'session.dat');
}

function encryptionAvailable() {
  try {
    return safeStorage.isEncryptionAvailable();
  } catch (err) {
    return false;
  }
}

function writeAtomic(filePath, data) {
  const tmp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data, { mode: 0o600 });
  fs.renameSync(tmp, filePath);
  try {
    fs.chmodSync(filePath, 0o600);
  } catch (err) {
    // en Windows chmod no aplica; DPAPI ya ata el archivo al usuario
  }
}

function saveSession(data) {
  const json = JSON.stringify(data);
  const sessionPath = getSessionPath();

  if (encryptionAvailable()) {
    writeAtomic(sessionPath, safeStorage.encryptString(json));
  } else {
    // Linux sin llavero (raro). No reventamos el login, pero queda anotado.
    if (!warnedPlaintext) {
      warnedPlaintext = true;
      appLog.warn('safeStorage no disponible: la sesión se guarda sin cifrar del sistema (solo permisos 0600).');
    }
    writeAtomic(sessionPath, json);
  }

  cache = data;
}

function loadSession() {
  if (cache !== undefined) return cache;

  const sessionPath = getSessionPath();
  if (!fs.existsSync(sessionPath)) {
    cache = null;
    return cache;
  }

  try {
    const raw = fs.readFileSync(sessionPath);
    cache = encryptionAvailable() ? JSON.parse(safeStorage.decryptString(raw)) : JSON.parse(raw.toString('utf-8'));
  } catch (err) {
    // Archivo corrupto o cifrado con otra cuenta de Windows: se descarta.
    cache = null;
  }
  return cache;
}

function clearSession() {
  cache = null;
  const sessionPath = getSessionPath();
  try {
    if (fs.existsSync(sessionPath)) fs.unlinkSync(sessionPath);
  } catch (err) {
    appLog.warn(`No se pudo borrar session.dat: ${err.message}`);
  }
}

// Atajo: el token del backend de la sesión actual (o null).
function currentBackendToken() {
  const session = loadSession();
  return session ? session.bvToken || null : null;
}

module.exports = { saveSession, loadSession, clearSession, currentBackendToken };
