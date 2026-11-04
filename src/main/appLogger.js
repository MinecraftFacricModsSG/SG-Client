// Log general de la app (distinto al log por-instancia de cada lanzamiento).
// Sirve específicamente para diagnosticar cosas que el log de instancia no
// puede: crashes del proceso principal, errores no atrapados, o el momento
// exacto en que la app se quedó "sin responder" — cosas donde la UI ya no
// puede mostrarte nada porque está congelada.
//
// - Niveles: DEBUG / INFO / WARN / ERROR.
// - Al arrancar NO se borra el log de la sesión anterior: se guarda como
//   app.old.log (así, si la app murió, el motivo sigue ahí al reabrirla).
// - Si crece de más durante la sesión, rota solo.
// - Las últimas entradas quedan en memoria para mostrarlas EN VIVO en la
//   pestaña "Launcher" de la consola, sin leer el archivo.
// - Todo pasa por redactText(): ningún token llega al archivo.

const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const { redactText } = require('./utils/redact');

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_MEMORY_ENTRIES = 1500;

const memory = [];
let nextId = 1;
const listeners = new Set();
let bytesWritten = 0;

function getLogsDir() {
  const dir = path.join(app.getPath('userData'), 'logs');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function getAppLogPath() {
  return path.join(getLogsDir(), 'app.log');
}

function getOldAppLogPath() {
  return path.join(getLogsDir(), 'app.old.log');
}

function rotate() {
  try {
    fs.rmSync(getOldAppLogPath(), { force: true });
    if (fs.existsSync(getAppLogPath())) fs.renameSync(getAppLogPath(), getOldAppLogPath());
  } catch (err) {
    // si no se puede rotar, seguimos escribiendo en el mismo archivo
  }
  bytesWritten = 0;
}

function write(level, message) {
  const clean = redactText(message);
  const now = new Date();
  const entry = { id: nextId++, at: now.getTime(), level, message: clean };

  memory.push(entry);
  if (memory.length > MAX_MEMORY_ENTRIES) memory.splice(0, memory.length - MAX_MEMORY_ENTRIES);

  const line = `[${now.toISOString()}] ${level.toUpperCase().padEnd(5)} ${clean}\n`;
  try {
    if (bytesWritten > MAX_FILE_BYTES) rotate();
    fs.appendFileSync(getAppLogPath(), line);
    bytesWritten += Buffer.byteLength(line);
  } catch (err) {
    // Si ni esto funciona, no hay mucho más que hacer.
  }

  const consoleFn = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log;
  consoleFn(clean);

  listeners.forEach((cb) => {
    try {
      cb(entry);
    } catch (err) {
      // un listener roto no debe tirar el logger
    }
  });
}

const debug = (message) => write('debug', message);
const info = (message) => write('info', message);
const warn = (message) => write('warn', message);
const error = (message) => write('error', message);

// Compatibilidad: el resto del código llama log(mensaje).
const log = info;

function logError(context, err) {
  const detail = err && err.stack ? err.stack : String(err);
  write('error', `(${context}) ${detail}`);
}

function initAppLogger() {
  // Se conserva el log anterior como app.old.log en vez de pisarlo.
  rotate();
  try {
    fs.writeFileSync(getAppLogPath(), '');
  } catch (err) {
    // ignorar
  }

  info(`=== SG-Client started — ${new Date().toISOString()} ===`);
  info(`Electron ${process.versions.electron} · Node ${process.versions.node} · ${process.platform} ${process.arch} · packaged=${app.isPackaged}`);

  process.on('uncaughtException', (err) => {
    logError('uncaughtException', err);
  });

  process.on('unhandledRejection', (reason) => {
    logError('unhandledRejection', reason);
  });
}

function getEntries() {
  return memory.slice();
}

function onEntry(callback) {
  listeners.add(callback);
  return () => listeners.delete(callback);
}

module.exports = {
  initAppLogger,
  log,
  debug,
  info,
  warn,
  error,
  logError,
  getEntries,
  onEntry,
  getAppLogPath,
  getOldAppLogPath,
  getLogsDir
};
