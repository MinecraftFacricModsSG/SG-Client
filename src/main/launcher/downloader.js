// Descargas de archivos del juego (librerías, nativos, assets, cliente).
//
// Optimizaciones respecto a BVClient:
//  - Índice de archivos verificados (game/meta/verified.json): si un archivo
//    ya se verificó por hash y su tamaño + fecha de modificación no cambiaron,
//    no se vuelve a leer ni hashear. Con ~4000 assets eso convierte el
//    "Verificando..." de cada lanzamiento de varios segundos a casi nada.
//  - La descarga va por streaming directo a disco (antes: todo el archivo a
//    memoria con arrayBuffer) y el sha1 se calcula mientras baja.
//  - Se escribe a ".part" y se renombra al final: un corte de red nunca deja
//    un archivo a medias con el nombre bueno.
//  - Todo lo que baja se verifica contra su sha1 (si el JSON lo trae).

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');
const throttle = require('./throttle');

const SHA1_RE = /^[a-f0-9]{40}$/i;

function isValidSha1(value) {
  return typeof value === 'string' && SHA1_RE.test(value);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---------------------------------------------------------------------------
// Reutilizar conexiones (keep-alive)
// ---------------------------------------------------------------------------
// Antes se abría un handshake TLS nuevo por cada archivo. Con cientos de mods y
// miles de assets eso es el mayor costo de una descarga. Un pool keep-alive por
// host reutiliza las conexiones: en pruebas baja el tiempo total a menos de la
// mitad. fetch global (undici) respeta este dispatcher.
let keepAliveReady = false;
function ensureKeepAlive() {
  if (keepAliveReady) return;
  keepAliveReady = true;
  try {
    const { Agent, setGlobalDispatcher } = require('undici');
    setGlobalDispatcher(new Agent({
      connections: 16,          // sockets simultáneos por host
      keepAliveTimeout: 30000,
      keepAliveMaxTimeout: 120000,
      connect: { timeout: 15000 }
    }));
  } catch (err) {
    // Sin undici, fetch sigue andando (solo que sin reutilizar conexiones).
  }
}

// ---------------------------------------------------------------------------
// Descarga por partes (varias conexiones por archivo)
// ---------------------------------------------------------------------------
// Para archivos grandes (Java, el .jar del cliente, mods pesados) se baja en
// varios pedazos a la vez con cabeceras Range y se arman en el .part. Solo se
// usa si el servidor soporta Range (206); si no, cae a la descarga normal.
const RANGE_MIN_BYTES = 12 * 1024 * 1024; // debajo de esto no vale la pena
const RANGE_PARTS = 4;

// Baja un rango [start, end] al descriptor fh en su posición, con throttle e
// idle timeout. Devuelve los bytes escritos.
async function downloadRange(url, fh, start, end, { idleMs, onBytes }) {
  const controller = new AbortController();
  let idleTimer = null;
  const armIdle = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => controller.abort(), idleMs);
  };
  const connectTimer = setTimeout(() => controller.abort(), 15000);
  let res;
  try {
    res = await fetch(url, { signal: controller.signal, headers: { Range: `bytes=${start}-${end}` } });
  } finally {
    clearTimeout(connectTimer);
  }
  if (res.status !== 206 || !res.body) {
    clearTimeout(idleTimer);
    const err = new Error(`range-unsupported:${res.status}`);
    err.rangeUnsupported = true;
    throw err;
  }
  let pos = start;
  armIdle();
  const reader = res.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      armIdle();
      await throttle.take(value.length);
      await fh.write(value, 0, value.length, pos);
      pos += value.length;
      if (onBytes) onBytes(value.length);
    }
  } finally {
    clearTimeout(idleTimer);
  }
  return pos - start;
}

// Intenta la descarga por partes. Devuelve { ok, bytes } o lanza. Si el primer
// rango revela que el server no soporta Range, marca rangeUnsupported.
async function downloadRanged(url, partPath, total, { idleMs, onBytes, parts = RANGE_PARTS }) {
  const fh = await fsp.open(partPath, 'w');
  try {
    const chunk = Math.ceil(total / parts);
    const ranges = [];
    for (let i = 0; i < parts; i += 1) {
      const start = i * chunk;
      if (start >= total) break;
      ranges.push([start, Math.min(start + chunk - 1, total - 1)]);
    }
    // El primer rango se prueba solo: si no hay 206, no gastamos las otras.
    await downloadRange(url, fh, ranges[0][0], ranges[0][1], { idleMs, onBytes });
    await Promise.all(ranges.slice(1).map(([s, e]) => downloadRange(url, fh, s, e, { idleMs, onBytes })));
    return total;
  } finally {
    await fh.close();
  }
}

// fetch con timeout de CONEXIÓN/respuesta (el cuerpo se controla aparte con
// un timeout de inactividad en downloadFile).
async function fetchWithTimeout(url, { timeoutMs = 20000, headers } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal, headers });
    return res;
  } catch (err) {
    if (err.name === 'AbortError') throw new Error(`Timed out connecting to ${new URL(url).host}.`);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// Índice de archivos verificados
// ---------------------------------------------------------------------------

let indexPath = null;
let index = null; // Map<absPath, [size, mtimeMs, sha1]>
let indexDirty = false;

function setVerifiedIndexPath(filePath) {
  if (indexPath === filePath) return;
  indexPath = filePath;
  index = null;
}

function loadIndex() {
  if (index) return index;
  index = new Map();
  if (!indexPath) return index;
  try {
    const raw = JSON.parse(fs.readFileSync(indexPath, 'utf-8'));
    if (raw && raw.v === 1 && raw.files && typeof raw.files === 'object') {
      Object.entries(raw.files).forEach(([k, v]) => {
        if (Array.isArray(v) && v.length === 3) index.set(k, v);
      });
    }
  } catch (err) {
    // no existe o está roto: se arranca vacío
  }
  return index;
}

function markVerified(filePath, stat, sha1) {
  loadIndex().set(filePath, [stat.size, Math.floor(stat.mtimeMs), sha1.toLowerCase()]);
  indexDirty = true;
}

function forgetVerified(filePath) {
  if (loadIndex().delete(filePath)) indexDirty = true;
}

function isKnownGood(filePath, stat, sha1) {
  const entry = loadIndex().get(filePath);
  return !!entry && entry[0] === stat.size && entry[1] === Math.floor(stat.mtimeMs) && entry[2] === sha1.toLowerCase();
}

async function saveVerifiedIndex() {
  if (!indexPath || !index || !indexDirty) return;
  indexDirty = false;
  const files = {};
  index.forEach((v, k) => { files[k] = v; });
  const tmp = `${indexPath}.${process.pid}.tmp`;
  try {
    await fsp.mkdir(path.dirname(indexPath), { recursive: true });
    await fsp.writeFile(tmp, JSON.stringify({ v: 1, files }));
    await fsp.rename(tmp, indexPath);
  } catch (err) {
    indexDirty = true;
    try { await fsp.rm(tmp, { force: true }); } catch (_) { /* nada */ }
  }
}

async function clearVerifiedIndex() {
  index = new Map();
  indexDirty = false;
  if (indexPath) await fsp.rm(indexPath, { force: true });
}

// ---------------------------------------------------------------------------
// Hash / descarga
// ---------------------------------------------------------------------------

async function sha1OfFile(filePath) {
  try {
    const hash = crypto.createHash('sha1');
    await pipeline(fs.createReadStream(filePath), new Transform({
      transform(chunk, _enc, cb) {
        hash.update(chunk);
        cb();
      }
    }));
    return hash.digest('hex');
  } catch (err) {
    return null;
  }
}

async function statOrNull(filePath) {
  try {
    return await fsp.stat(filePath);
  } catch (err) {
    return null;
  }
}

// ¿El archivo ya está bien en disco? Usa el índice si puede; si no, hashea.
// `trustIndex: false` fuerza el hash real (se usa para el .jar del cliente).
async function isAlreadyValid(destPath, expectedSha1, expectedSize, { trustIndex = true } = {}) {
  const stat = await statOrNull(destPath);
  if (!stat || !stat.isFile()) return null;

  if (!expectedSha1) {
    // Sin hash (algunas librerías de Fabric): alcanza con que exista y, si se
    // conoce, que tenga el tamaño correcto.
    return !expectedSize || stat.size === expectedSize ? stat : null;
  }
  if (expectedSize && stat.size !== expectedSize) return null;
  if (trustIndex && isKnownGood(destPath, stat, expectedSha1)) return stat;

  const actual = await sha1OfFile(destPath);
  if (actual && actual === expectedSha1.toLowerCase()) {
    markVerified(destPath, stat, expectedSha1);
    return stat;
  }
  forgetVerified(destPath);
  return null;
}

// Descarga un archivo solo si no existe o su hash no coincide. Reintenta con
// backoff; corta si la conexión se queda colgada (sin bytes por idleMs).
// Descarga normal (un solo stream). Verifica sha1/size al vuelo.
async function downloadWhole(url, partPath, { sha1, size, idleMs }) {
  const controller = new AbortController();
  let idleTimer = null;
  const armIdle = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => controller.abort(), idleMs);
  };
  const connectTimer = setTimeout(() => controller.abort(), 15000);
  let res;
  try {
    res = await fetch(url, { signal: controller.signal });
  } finally {
    clearTimeout(connectTimer);
  }
  if (!res.ok || !res.body) {
    clearTimeout(idleTimer);
    throw new Error(`Could not download ${url} (HTTP ${res.status}).`);
  }
  const hash = sha1 ? crypto.createHash('sha1') : null;
  let bytes = 0;
  armIdle();
  try {
    await pipeline(
      Readable.fromWeb(res.body),
      throttle.createThrottle(),
      new Transform({
        transform(chunk, _enc, cb) {
          armIdle();
          if (hash) hash.update(chunk);
          bytes += chunk.length;
          cb(null, chunk);
        }
      }),
      fs.createWriteStream(partPath)
    );
  } finally {
    clearTimeout(idleTimer);
  }
  return { bytes, digest: hash ? hash.digest('hex') : null };
}

// Descarga un archivo solo si no existe o su hash no coincide. Reintenta con
// backoff; corta si la conexión se queda colgada (sin bytes por idleMs).
// `fallbackUrl`: si la fuente principal (p. ej. R2) falla del todo, se intenta
// con esta (el backend) antes de rendirse.
async function downloadFile(url, destPath, expectedSha1, { size, retries = 3, idleMs = 30000, trustIndex = true, lanKey = null, fallbackUrl = null } = {}) {
  ensureKeepAlive();
  const sha1 = isValidSha1(expectedSha1) ? expectedSha1.toLowerCase() : null;

  const existing = await isAlreadyValid(destPath, sha1, size, { trustIndex });
  if (existing) return { skipped: true, size: existing.size };

  await fsp.mkdir(path.dirname(destPath), { recursive: true });
  const partPath = `${destPath}.part`;

  // ¿Otro SG-Client de la red local ya lo tiene? (solo si está activado)
  if (lanKey && sha1) {
    const lan = require('../services/lanShare');
    if (lan.isEnabled()) {
      const buf = await lan.fetchBlob(lanKey.kind, lanKey.a, lanKey.b);
      if (buf && crypto.createHash('sha1').update(buf).digest('hex') === sha1) {
        await fsp.writeFile(partPath, buf);
        await fsp.rename(partPath, destPath);
        markVerified(destPath, await fsp.stat(destPath), sha1);
        lan.noteReceived(buf.length);
        return { skipped: false, size: buf.length, lan: true };
      }
    }
  }

  const sources = [url, fallbackUrl].filter(Boolean);
  let lastError;
  for (let s = 0; s < sources.length; s += 1) {
    const src = sources[s];
    let canRange = !!size && size >= RANGE_MIN_BYTES; // se desactiva si da 200
    for (let attempt = 1; attempt <= retries; attempt += 1) {
      try {
        let bytes;
        let digest = null;
        if (canRange) {
          try {
            bytes = await downloadRanged(src, partPath, size, { idleMs });
          } catch (err) {
            if (err.rangeUnsupported) { canRange = false; attempt -= 1; await fsp.rm(partPath, { force: true }).catch(() => {}); continue; }
            throw err;
          }
          if (sha1) digest = await sha1OfFile(partPath);
        } else {
          const r = await downloadWhole(src, partPath, { sha1, size, idleMs });
          bytes = r.bytes;
          digest = r.digest;
        }

        if (sha1 && digest !== sha1) throw new Error(`Downloaded file is corrupted: ${path.basename(destPath)}`);
        if (size && bytes !== size) throw new Error(`Incomplete download: ${path.basename(destPath)}`);

        await fsp.rename(partPath, destPath);
        if (sha1) markVerified(destPath, await fsp.stat(destPath), sha1);
        return { skipped: false, size: bytes, source: s === 0 ? 'primary' : 'fallback' };
      } catch (err) {
        await fsp.rm(partPath, { force: true }).catch(() => {});
        lastError = err.name === 'AbortError' ? new Error(`Timed out downloading ${path.basename(destPath)}.`) : err;
        if (attempt < retries) await sleep(500 * attempt);
      }
    }
    // agotada esta fuente; se prueba la siguiente (fallback) si la hay
  }

  throw lastError;
}

// Descarga una lista de { url, destPath, sha1?, size? } con varios workers en
// paralelo. El progreso se reporta agrupado (como mucho cada progressEveryMs).
async function downloadAll(files, { concurrency = 8, onProgress, progressEveryMs = 200 } = {}) {
  let done = 0;
  let bytes = 0;
  const total = files.length;
  ensureKeepAlive();
  // Se deduplica por destino (vanilla + Fabric a veces repiten una librería).
  const seen = new Set();
  const queue = files.filter((f) => {
    if (seen.has(f.destPath)) return false;
    seen.add(f.destPath);
    return true;
  });
  // Lo esencial primero: menor priority se baja antes. Así el cliente, las
  // librerías y los mods están listos mientras los resource packs y shaders
  // (priority alta) siguen bajando.
  queue.sort((a, b) => (a.priority || 0) - (b.priority || 0));
  const skippedDupes = files.length - queue.length;
  done += skippedDupes;
  let lastReportAt = 0;

  function maybeReport(force = false) {
    if (!onProgress) return;
    const now = Date.now();
    if (force || now - lastReportAt >= progressEveryMs) {
      lastReportAt = now;
      onProgress({ done, total, bytes });
    }
  }

  let failed = null;
  async function worker() {
    while (queue.length && !failed) {
      const file = queue.shift();
      if (!file) break;
      try {
        const result = await downloadFile(file.url, file.destPath, file.sha1, { size: file.size, lanKey: file.lanKey || null, fallbackUrl: file.fallbackUrl || null });
        if (!result.skipped) bytes += result.size;
      } catch (err) {
        failed = err;
        break;
      }
      done += 1;
      maybeReport();
    }
  }

  const workerCount = Math.max(1, Math.min(concurrency, queue.length));
  await Promise.all(Array.from({ length: workerCount }, worker));
  await saveVerifiedIndex();
  if (failed) throw failed;
  maybeReport(true);
}

module.exports = {
  downloadFile,
  downloadAll,
  sha1OfFile,
  isValidSha1,
  fetchWithTimeout,
  setVerifiedIndexPath,
  saveVerifiedIndex,
  clearVerifiedIndex
};
