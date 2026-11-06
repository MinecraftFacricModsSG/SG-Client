const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const TOTAL_MB = Math.floor(os.totalmem() / 1024 / 1024);

// Por defecto: la mitad de la RAM de la PC, entre 2 y 6 GB (antes era 4-6 GB
// fijo, que en una PC de 8 GB dejaba al sistema sin aire).
function defaultMaxMemory() {
  const half = Math.floor((TOTAL_MB * 0.5) / 512) * 512;
  return Math.max(2048, Math.min(6144, half));
}

const DEFAULTS = Object.freeze({
  minMemoryMb: 1024,
  maxMemoryMb: defaultMaxMemory(),
  jvmArgs: '',
  javaMode: 'auto', // 'auto' (Java oficial de Mojang, recomendado) | 'custom'
  javaPath: '',
  gameWidth: 0, // 0 = tamaño por defecto de Minecraft
  gameHeight: 0,
  fullscreen: false,
  onLaunch: 'minimize', // 'keep' | 'minimize' | 'hide'
  reduceMotion: false,
  language: 'auto', // 'auto' (el del sistema) | 'es' | 'en'
  downloadLimitMbps: 0, // 0 = sin límite
  lanSharing: false, // compartir descargas con otros SG-Client de la red local
  autoReportCrashes: true, // mandar el crash report al staff automáticamente
  dismissedGpuWarning: '', // versión de driver cuyo aviso ya se cerró
  lightMode: 'auto', // interfaz: 'auto' (según la PC) | 'on' (liviana) | 'off' (completa)
  forceDedicatedGpu: true, // Windows: correr Java en la GPU dedicada (laptops híbridas)
  fasterStartup: true // AppCDS: caché de clases de Java para abrir el juego más rápido
});

// Flags de la JVM que ejecutan comandos/código arbitrario. Se bloquean: si
// algo llegara a inyectar ajustes (o un "tutorial" le hace pegar esto a
// alguien), no se convierte en ejecución de programas ni en inyección de
// hacks dentro de los mods protegidos.
const BLOCKED_JVM_FLAGS = [
  /^-javaagent:/i,
  /^-agentpath:/i,
  /^-agentlib:/i,
  /^-XX:OnError=/i,
  /^-XX:OnOutOfMemoryError=/i,
  /^-Djava\.security\.manager/i,
  /^-Dfabric\.modsFolder=/i,
  /^-Dfabric\.addMods=/i,
  /^-Dfabric\.loadMods=/i,
  /^-cp$/i,
  /^-classpath$/i,
  /^--class-path$/i,
  /^-jar$/i,
  /^@/ // archivos de argumentos
];

function clampInt(value, min, max, fallback) {
  const n = parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function sanitizeJvmArgs(raw) {
  const tokens = String(raw || '').replace(/[\r\n\t]+/g, ' ').slice(0, 2000).split(' ').filter(Boolean);
  const kept = [];
  const rejected = [];
  tokens.forEach((t) => {
    if (BLOCKED_JVM_FLAGS.some((re) => re.test(t)) || /^-Xm[sx]/i.test(t)) rejected.push(t);
    else kept.push(t);
  });
  return { value: kept.join(' '), rejected };
}

// Normaliza TODO lo que llega del renderer: solo claves conocidas, tipos
// correctos y valores dentro de rango.
function sanitize(input, base = DEFAULTS) {
  const s = { ...base };
  const src = input && typeof input === 'object' ? input : {};
  const maxAllowed = Math.max(1024, TOTAL_MB - 512);

  if ('maxMemoryMb' in src) s.maxMemoryMb = clampInt(src.maxMemoryMb, 512, maxAllowed, base.maxMemoryMb);
  if ('minMemoryMb' in src) s.minMemoryMb = clampInt(src.minMemoryMb, 256, maxAllowed, base.minMemoryMb);
  if (s.minMemoryMb > s.maxMemoryMb) s.minMemoryMb = s.maxMemoryMb;

  if ('jvmArgs' in src) s.jvmArgs = sanitizeJvmArgs(src.jvmArgs).value;
  if ('javaMode' in src) s.javaMode = src.javaMode === 'custom' ? 'custom' : 'auto';
  if ('javaPath' in src) s.javaPath = typeof src.javaPath === 'string' ? src.javaPath.slice(0, 1024) : '';
  if ('gameWidth' in src) s.gameWidth = clampInt(src.gameWidth, 0, 7680, 0);
  if ('gameHeight' in src) s.gameHeight = clampInt(src.gameHeight, 0, 4320, 0);
  if ('fullscreen' in src) s.fullscreen = !!src.fullscreen;
  if ('onLaunch' in src) s.onLaunch = ['keep', 'minimize', 'hide'].includes(src.onLaunch) ? src.onLaunch : 'minimize';
  if ('reduceMotion' in src) s.reduceMotion = !!src.reduceMotion;
  if ('language' in src) s.language = ['auto', 'es', 'en'].includes(src.language) ? src.language : 'auto';
  if ('downloadLimitMbps' in src) s.downloadLimitMbps = Math.max(0, Math.min(1000, Number(src.downloadLimitMbps) || 0));
  if ('lanSharing' in src) s.lanSharing = !!src.lanSharing;
  if ('autoReportCrashes' in src) s.autoReportCrashes = !!src.autoReportCrashes;
  if ('dismissedGpuWarning' in src) s.dismissedGpuWarning = typeof src.dismissedGpuWarning === 'string' ? src.dismissedGpuWarning.slice(0, 200) : '';
  if ('lightMode' in src) s.lightMode = ['auto', 'on', 'off'].includes(src.lightMode) ? src.lightMode : 'auto';
  if ('forceDedicatedGpu' in src) s.forceDedicatedGpu = !!src.forceDedicatedGpu;
  if ('fasterStartup' in src) s.fasterStartup = !!src.fasterStartup;
  return s;
}

function getSettingsPath() {
  return path.join(app.getPath('userData'), 'settings.json');
}

let cache = null;

function getSettings() {
  if (cache) return { ...cache };
  const filePath = getSettingsPath();
  let saved = {};
  try {
    if (fs.existsSync(filePath)) saved = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  } catch (err) {
    saved = {};
  }
  cache = sanitize(saved, DEFAULTS);
  return { ...cache };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Escritura atómica (tmp + rename) con reintentos: el EPERM de Windows acá
// casi siempre es un lock transitorio (antivirus, OneDrive, indexador).
async function writeJsonAtomic(filePath, data, attempts = 5) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  const tmpPath = path.join(dir, `.${path.basename(filePath)}.${process.pid}.tmp`);
  const payload = JSON.stringify(data, null, 2);

  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      fs.writeFileSync(tmpPath, payload, 'utf-8');
      fs.renameSync(tmpPath, filePath);
      return;
    } catch (err) {
      try { fs.unlinkSync(tmpPath); } catch (_) { /* nada que limpiar */ }

      const retryable = err.code === 'EPERM' || err.code === 'EBUSY' || err.code === 'EACCES';
      if (!retryable || attempt === attempts - 1) throw err;

      await sleep(80 * (attempt + 1));
    }
  }
}

async function saveSettings(partial) {
  const updated = sanitize(partial, getSettings());
  await writeJsonAtomic(getSettingsPath(), updated);
  cache = updated;
  return { ...updated };
}

module.exports = { getSettings, saveSettings, sanitizeJvmArgs, DEFAULTS, TOTAL_MB, writeJsonAtomic };
