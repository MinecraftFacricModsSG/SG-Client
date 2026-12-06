// Todos los archivos de una instancia (mods, resource packs, shaders,
// config) se guardan cacheados con su HASH como nombre — nunca su nombre
// real — en una carpeta oculta ".cache".
//
// Para los MODS específicamente: nunca tocan la carpeta visible "mods/" en
// absoluto, ni siquiera mientras juegas. Se colocan en una carpeta oculta
// ".active-mods", y le decimos a Fabric Loader que busque ahí en vez de en
// "mods/" con la propiedad oficial -Dfabric.modsFolder (documentado en
// docs.fabricmc.net). Así "mods/" nunca se crea ni se puebla, punto.
//
// Resource packs, shaders y config sí necesitan estar en su carpeta real
// (Minecraft/Iris no tienen un flag equivalente para redirigirlas), así que
// esas se colocan con nombre real solo mientras el juego corre, y se borran
// apenas cierra — igual que antes.
//
// Todo se cifra con AES-256-GCM usando la clave de la instancia.
//
// Todo el I/O de esta cadena es ASÍNCRONO a propósito — con instancias que
// tienen decenas/cientos de archivos, usar las versiones sincrónicas de fs
// bloquea el único hilo de JS del proceso principal de Electron, que es
// justo lo que congelaba la ventana ("No responde") durante la descarga.

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFile } = require('child_process');
const paths = require('./paths');
const { safeJoin, safeExtractZip } = require('../utils/safePath');
const { isValidSha1, fetchWithTimeout } = require('./downloader');
const throttle = require('./throttle');

// Cuántos archivos de la instancia se bajan en paralelo (antes: de a uno).
const SYNC_CONCURRENCY = 6;

const ALGORITHM = 'aes-256-gcm';
const VISIBLE_CATEGORY_FOLDERS = ['resourcepacks', 'shaderpacks', 'mods'];
// "config/" NO se vacía al cerrar a propósito — muchos mods guardan su
// propio estado/ajustes ahí durante la partida, y borrarlo cada sesión
// destruiría eso sin que nadie lo pidiera. Los archivos que vos administrás
// desde el launcher (config-files) se colocan/actualizan en cada
// lanzamiento igual, respetando "templateOnly" si corresponde.

function encryptBuffer(buffer, keyHex) {
  const key = Buffer.from(keyHex, 'hex');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(buffer), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return Buffer.concat([iv, authTag, encrypted]);
}

function decryptBuffer(fileBuffer, keyHex) {
  const key = Buffer.from(keyHex, 'hex');
  const iv = fileBuffer.subarray(0, 12);
  const authTag = fileBuffer.subarray(12, 28);
  const ciphertext = fileBuffer.subarray(28);
  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

function hideOnWindows(dir) {
  if (os.platform() === 'win32') execFile('attrib', ['+h', dir], { windowsHide: true }, () => {});
}

async function getCacheDir(instanceId) {
  const dir = path.join(paths.getInstanceDir(instanceId), '.cache');
  if (!fs.existsSync(dir)) await fsp.mkdir(dir, { recursive: true });
  hideOnWindows(dir);
  return dir;
}

async function getCachedPath(instanceId, sha1) {
  return path.join(await getCacheDir(instanceId), sha1);
}

// Carpeta oculta real donde viven los mods mientras juegas — nunca "mods/".
async function getActiveModsDir(instanceId) {
  const dir = path.join(paths.getInstanceDir(instanceId), '.active-mods');
  if (!fs.existsSync(dir)) await fsp.mkdir(dir, { recursive: true });
  hideOnWindows(dir);
  return dir;
}

// "mods/" sí existe (se ve normal, como cualquier instancia de Minecraft),
// pero nunca se escribe nada ahí — se queda vacía para siempre a propósito.
async function ensureEmptyVisibleModsFolder(instanceId) {
  const dir = path.join(paths.getInstanceDir(instanceId), 'mods');
  if (!fs.existsSync(dir)) await fsp.mkdir(dir, { recursive: true });
  return dir;
}

async function pathExists(p) {
  try {
    await fsp.access(p);
    return true;
  } catch (err) {
    return false;
  }
}

function sha1OfBuffer(buffer) {
  return crypto.createHash('sha1').update(buffer).digest('hex');
}

// El nombre del archivo cacheado ES su hash esperado, pero eso solo prueba
// que en algún momento se descargó bien -- si alguien edita el contenido a
// mano después (para, por ejemplo, activar hacks en un mod cliente) el
// nombre se queda igual y el archivo tocado pasaría colado. Acá se
// desencripta (si aplica) y se recalcula el SHA1 real del contenido,
// comparándolo contra lo que dice el manifiesto -- esto corre en CADA
// lanzamiento, no solo la primera vez que se descarga.
async function isCachedFileValid(cachedPath, expectedSha1, keyHex) {
  try {
    const raw = await fsp.readFile(cachedPath);
    const buffer = keyHex ? decryptBuffer(raw, keyHex) : raw;
    return sha1OfBuffer(buffer) === expectedSha1;
  } catch (err) {
    return false; // corrupto, cifrado roto, lo que sea -- se trata como inválido
  }
}

// Descarga solo lo que falte o esté corrupto/alterado (verificado por
// hash real de contenido, no solo por nombre). Si hay clave, cifra el
// contenido antes de guardarlo. Ahora va en paralelo (SYNC_CONCURRENCY) y
// con timeout/reintentos: antes era secuencial y una conexión colgada
// trababa el lanzamiento para siempre.
async function syncOne(instanceId, file, keyHex, onIntegrityFail) {
  const cachedPath = await getCachedPath(instanceId, file.sha1);

  if (await pathExists(cachedPath)) {
    if (await isCachedFileValid(cachedPath, file.sha1, keyHex)) return;
    if (onIntegrityFail) onIntegrityFail(file);
    await fsp.rm(cachedPath, { force: true });
  }

  // Red local primero (si está activado): el blob viene cifrado igual que el
  // nuestro; se verifica descifrando y comparando el hash antes de usarlo.
  const lan = require('../services/lanShare');
  if (lan.isEnabled()) {
    const blob = await lan.fetchBlob('inst', instanceId, file.sha1);
    if (blob) {
      let plain = null;
      try {
        plain = keyHex ? decryptBuffer(blob, keyHex) : blob;
      } catch (err) {
        plain = null;
      }
      if (plain && sha1OfBuffer(plain) === file.sha1) {
        const tmp = `${cachedPath}.part`;
        await fsp.writeFile(tmp, keyHex ? blob : plain);
        await fsp.rename(tmp, cachedPath);
        lan.noteReceived(blob.length);
        return;
      }
    }
  }

  // Fuente principal (R2/CDN si lo trae) con respaldo al backend.
  const sources = [file.url, file.fallbackUrl].filter(Boolean);
  let lastError;
  for (const src of sources) {
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        const res = await fetchWithTimeout(src, { timeoutMs: 60000 });
        if (!res.ok) throw new Error(`Could not download "${file.path}" (HTTP ${res.status}).`);

        let buffer = await throttle.readBody(res);
        // Lo que bajó tiene que ser EXACTAMENTE lo que dice el manifiesto.
        if (sha1OfBuffer(buffer) !== file.sha1) throw new Error(`"${file.path}" arrived corrupted (hash mismatch).`);
        if (keyHex) buffer = encryptBuffer(buffer, keyHex);

        const tmp = `${cachedPath}.part`;
        await fsp.writeFile(tmp, buffer);
        await fsp.rename(tmp, cachedPath);
        return;
      } catch (err) {
        lastError = err;
        if (attempt < 3) await new Promise((r) => setTimeout(r, 600 * attempt));
      }
    }
  }
  throw lastError;
}

// Qué archivos del manifiesto todavía NO están en la caché local (para avisar
// "3 archivos nuevos, 12 MB" sin hashear nada: solo se mira si existen).
async function findMissingFiles(instanceId, files) {
  let count = 0;
  let bytes = 0;
  const dir = await getCacheDir(instanceId);
  await Promise.all(files.filter((f) => f.sha1 && isValidSha1(f.sha1)).map(async (f) => {
    if (!(await pathExists(path.join(dir, f.sha1)))) {
      count += 1;
      bytes += f.size || 0;
    }
  }));
  return { count, bytes, total: files.length };
}

async function syncFileCache(instanceId, files, keyHex, onIntegrityFail, onFileDone) {
  const queue = files.filter((f) => f.sha1 && isValidSha1(f.sha1));
  // Lo esencial primero (mods/config antes que resource packs y shaders).
  queue.sort((a, b) => (a.priority || 0) - (b.priority || 0));
  await getCacheDir(instanceId);

  async function worker() {
    while (queue.length) {
      const file = queue.shift();
      await syncOne(instanceId, file, keyHex, onIntegrityFail);
      if (onFileDone) onFileDone(file);
    }
  }

  const count = Math.max(1, Math.min(SYNC_CONCURRENCY, queue.length));
  await Promise.all(Array.from({ length: count }, worker));
}

// Copia (descifrando si aplica) desde la caché oculta hacia donde
// corresponda: los mods van a la carpeta oculta ".active-mods" (NUNCA a
// "mods/") CON SU NOMBRE HASH — Fabric identifica los mods leyendo el
// contenido del .jar, no por el nombre del archivo, así que ni siquiera
// mientras juegas queda un archivo con el nombre real en disco.
//
// Los resource packs TAMBIÉN se renombran a su hash — Minecraft no tiene
// forma de redirigir "resourcepacks/" a otro lado (a diferencia de Fabric
// con los mods), así que técnicamente siguen viviendo en esa carpeta real
// mientras juegas, pero al menos no delatan el nombre real del pack.
//
// Shaders / config sí necesitan su nombre real, porque Minecraft/Iris los
// recuerdan por nombre (si no, se te desactivarían solos cada vez que
// juegues).
async function placeFilesForLaunch(instanceId, files, keyHex, {loader='fabric'} = {}) {
  const instanceDir = paths.getInstanceDir(instanceId);
  const activeModsDir = await getActiveModsDir(instanceId);
  const visibleModsDir = await ensureEmptyVisibleModsFolder(instanceId);
  const modsDir = loader === 'forge' || loader === 'neoforge' ? visibleModsDir : activeModsDir;

  for (const file of files) {
    if (!file.sha1 || !isValidSha1(file.sha1)) continue;

    const cachedPath = await getCachedPath(instanceId, file.sha1);
    if (!(await pathExists(cachedPath))) continue;

    let buffer = await fsp.readFile(cachedPath);
    if (keyHex) buffer = decryptBuffer(buffer, keyHex);

    const isMod = file.path.startsWith('mods/');
    const isResourcePack = file.path.startsWith('resourcepacks/');

    if (isMod) {
      await fsp.writeFile(path.join(modsDir, `${file.sha1}.jar`), buffer);
      continue;
    }

    if (isResourcePack) {
      const resourcePacksDir = path.join(instanceDir, 'resourcepacks');
      if (!(await pathExists(resourcePacksDir))) await fsp.mkdir(resourcePacksDir, { recursive: true });

      if (file.isFolder) {
        const AdmZip = require('adm-zip');
        const folderDest = path.join(resourcePacksDir, file.sha1);
        if (!(await pathExists(folderDest))) await fsp.mkdir(folderDest, { recursive: true });
        safeExtractZip(new AdmZip(buffer), folderDest);
      } else {
        await fsp.writeFile(path.join(resourcePacksDir, `${file.sha1}.zip`), buffer);
      }
      continue;
    }

    // La ruta viene del manifiesto del backend: nunca puede salirse de la
    // carpeta de la instancia (ni "../", ni rutas absolutas).
    const destPath = safeJoin(instanceDir, file.path);

    if (file.templateOnly && (await pathExists(destPath))) {
      continue; // ya existe (el jugador probablemente lo modificó) — no lo pisamos
    }

    if (file.isFolder) {
      // El buffer es un .zip con el contenido de la carpeta subida —
      // se descomprime directo en destino, como carpeta real. AdmZip es
      // sincrónico por dentro, pero es una sola operación puntual por
      // carpeta (no miles de archivos sueltos), así que no congela nada.
      const AdmZip = require('adm-zip');
      if (!(await pathExists(destPath))) await fsp.mkdir(destPath, { recursive: true });
      safeExtractZip(new AdmZip(buffer), destPath);
      continue;
    }

    const destDir = path.dirname(destPath);
    if (!(await pathExists(destDir))) await fsp.mkdir(destDir, { recursive: true });
    await fsp.writeFile(destPath, buffer);
  }
}

// Se llama en TODOS los lanzamientos, tenga o no resource packs activos.
// Solo toca options.txt si todavía no existe (primer lanzamiento real de
// esta instancia) — si ya existe, es porque el jugador ya jugó antes y
// puede haber cambiado el volumen él mismo, así que no se lo pisamos.
async function applyDefaultGameOptions(instanceId) {
  const instanceDir = paths.getInstanceDir(instanceId);
  const optionsPath = path.join(instanceDir, 'options.txt');

  if (await pathExists(optionsPath)) return;

  await fsp.writeFile(optionsPath, 'soundCategory_music:0.0\n', 'utf-8');
}

// Edita options.txt (resource packs) y config/iris.properties (shader)
// directamente, para que los packs marcados "Enable automatically" al
// subirlos ya aparezcan activados en el juego sin que el jugador tenga que
// ir a activarlos manualmente.
async function applyActivePacks(instanceId, files) {
  const instanceDir = paths.getInstanceDir(instanceId);

  await applyDefaultGameOptions(instanceId);

  const activeResourcePacks = files
    .filter((f) => f.category === 'resourcepack' && f.active)
    .map((f) => (f.isFolder ? f.sha1 : `${f.sha1}.zip`));

  if (activeResourcePacks.length) {
    await applyActiveResourcePacks(instanceDir, activeResourcePacks);
  }

  // Solo puede haber UN shader activo a la vez en Iris — si el usuario
  // marcó varios como "auto-enable" por error, usamos el primero nomás.
  const activeShader = files.find((f) => f.category === 'shaderpack' && f.active);
  if (activeShader) {
    await applyActiveShader(instanceDir, path.basename(String(activeShader.path)).replace(/[\r\n=]/g, ''));
  }
}

async function applyActiveResourcePacks(instanceDir, packNames) {
  const optionsPath = path.join(instanceDir, 'options.txt');

  let lines = [];
  let currentPacks = ['vanilla'];

  if (await pathExists(optionsPath)) {
    const content = await fsp.readFile(optionsPath, 'utf-8');
    lines = content.split('\n');

    const rpLineIndex = lines.findIndex((l) => l.startsWith('resourcePacks:'));
    if (rpLineIndex !== -1) {
      try {
        currentPacks = JSON.parse(lines[rpLineIndex].slice('resourcePacks:'.length));
      } catch (err) {
        currentPacks = ['vanilla'];
      }
    }
  }

  packNames.forEach((name) => {
    const identifier = `file/${name}`;
    if (!currentPacks.includes(identifier)) currentPacks.push(identifier);
  });

  const newLine = `resourcePacks:${JSON.stringify(currentPacks)}`;
  const rpLineIndex = lines.findIndex((l) => l.startsWith('resourcePacks:'));

  if (rpLineIndex !== -1) {
    lines[rpLineIndex] = newLine;
  } else {
    lines.push(newLine);
  }

  await fsp.writeFile(optionsPath, lines.join('\n'), 'utf-8');
}

async function applyActiveShader(instanceDir, packName) {
  const configDir = path.join(instanceDir, 'config');
  if (!(await pathExists(configDir))) await fsp.mkdir(configDir, { recursive: true });

  const irisPath = path.join(configDir, 'iris.properties');

  const props = {};
  if (await pathExists(irisPath)) {
    const content = await fsp.readFile(irisPath, 'utf-8');
    content.split('\n').forEach((line) => {
      const idx = line.indexOf('=');
      if (idx === -1) return;
      props[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
    });
  }

  props.shaderPack = packName;
  props.enableShaders = 'true';

  const output = Object.entries(props).map(([k, v]) => `${k}=${v}`).join('\n');
  await fsp.writeFile(irisPath, output, 'utf-8');
}

// Vacía TODO (resourcepacks/, shaderpacks/, config/, la carpeta oculta de
// mods activos, y "mods/" visible por si acaso Fabric la llega a crear
// vacía sola) apenas cierra el juego. Solo sobrevive la caché oculta.
// Borra tanto archivos como carpetas (las carpetas subidas se descomprimen
// como directorios reales, no solo archivos sueltos).
async function wipeCategoryFolders(instanceId) {
  const instanceDir = paths.getInstanceDir(instanceId);

  for (const folder of VISIBLE_CATEGORY_FOLDERS) {
    const dir = path.join(instanceDir, folder);
    if (!(await pathExists(dir))) continue;

    const entries = await fsp.readdir(dir);
    await Promise.all(entries.map((entryName) => fsp.rm(path.join(dir, entryName), { recursive: true, force: true })));
  }

  const activeModsDir = path.join(instanceDir, '.active-mods');
  if (await pathExists(activeModsDir)) {
    const entries = await fsp.readdir(activeModsDir);
    await Promise.all(entries.map((fileName) => fsp.rm(path.join(activeModsDir, fileName), { recursive: true, force: true })));
  }

  await ensureEmptyVisibleModsFolder(instanceId);
}

module.exports = {
  findMissingFiles, syncFileCache, placeFilesForLaunch, wipeCategoryFolders, getActiveModsDir, ensureEmptyVisibleModsFolder, applyActivePacks, decryptBuffer };
