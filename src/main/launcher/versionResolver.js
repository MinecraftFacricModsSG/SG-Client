// Resuelve los JSON de versión de Minecraft (Mojang) y de Fabric.
//
// Antes se pedían a internet en CADA lanzamiento (manifiesto de versiones +
// JSON de la versión + perfil de Fabric). Ahora:
//  - el manifiesto de versiones se cachea en memoria 10 min y en disco;
//  - el JSON de la versión se guarda en versions/<id>/<id>.json y se reusa si
//    su sha1 coincide con el del manifiesto (Mojang publica el hash);
//  - el perfil de Fabric para (mc, loader) es inmutable: se cachea en disco.
// Bonus: si no hay internet pero ya jugaste esa versión, arranca igual.

const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const paths = require('./paths');
const { fetchWithTimeout } = require('./downloader');

const VERSION_MANIFEST_URL = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';
const FABRIC_META_BASE = 'https://meta.fabricmc.net/v2/versions/loader';
const MANIFEST_TTL_MS = 10 * 60 * 1000;

const VERSION_ID_RE = /^[A-Za-z0-9._+-]{1,64}$/;

let manifestMemo = null; // { at, data }

function sha1(text) {
  return crypto.createHash('sha1').update(text).digest('hex');
}

async function readJsonIfExists(filePath) {
  try {
    return JSON.parse(await fsp.readFile(filePath, 'utf-8'));
  } catch (err) {
    return null;
  }
}

async function writeFileAtomic(filePath, text) {
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, text);
  await fsp.rename(tmp, filePath);
}

function assertVersionId(value, label) {
  if (typeof value !== 'string' || !VERSION_ID_RE.test(value)) {
    throw new Error(`Invalid ${label}: "${value}".`);
  }
}

async function getVersionManifest() {
  if (manifestMemo && Date.now() - manifestMemo.at < MANIFEST_TTL_MS) return manifestMemo.data;

  const cachePath = path.join(paths.getMetaCacheDir(), 'version_manifest_v2.json');
  try {
    const res = await fetchWithTimeout(VERSION_MANIFEST_URL, { timeoutMs: 10000 });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    const data = JSON.parse(text);
    manifestMemo = { at: Date.now(), data };
    writeFileAtomic(cachePath, text).catch(() => {});
    return data;
  } catch (err) {
    const cached = await readJsonIfExists(cachePath);
    if (cached) {
      manifestMemo = { at: Date.now(), data: cached };
      return cached;
    }
    throw new Error('Could not fetch the Minecraft version manifest (are you offline?).');
  }
}

async function getVanillaVersionJson(mcVersion) {
  assertVersionId(mcVersion, 'Minecraft version');
  const localPath = path.join(paths.getVersionsDir(), mcVersion, `${mcVersion}.json`);

  let manifest = null;
  try {
    manifest = await getVersionManifest();
  } catch (err) {
    // Sin manifiesto (offline y sin caché): si la versión ya está guardada, se usa.
    const local = await readJsonIfExists(localPath);
    if (local) return local;
    throw err;
  }

  const entry = manifest.versions.find((v) => v.id === mcVersion);
  if (!entry) throw new Error(`Minecraft version "${mcVersion}" does not exist.`);

  // ¿Ya la tenemos y está intacta?
  try {
    const text = await fsp.readFile(localPath, 'utf-8');
    if (!entry.sha1 || sha1(text) === entry.sha1) return JSON.parse(text);
  } catch (err) {
    // no está, se baja
  }

  try {
    const res = await fetchWithTimeout(entry.url, { timeoutMs: 15000 });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    if (entry.sha1 && sha1(text) !== entry.sha1) throw new Error('hash mismatch');
    await writeFileAtomic(localPath, text);
    return JSON.parse(text);
  } catch (err) {
    const local = await readJsonIfExists(localPath);
    if (local) return local;
    throw new Error(`Could not fetch the Minecraft ${mcVersion} version JSON.`);
  }
}

async function getFabricVersionJson(mcVersion, fabricLoaderVersion) {
  assertVersionId(mcVersion, 'Minecraft version');
  assertVersionId(fabricLoaderVersion, 'Fabric Loader version');

  const cachePath = path.join(paths.getMetaCacheDir(), 'fabric', `${mcVersion}__${fabricLoaderVersion}.json`);
  const cached = await readJsonIfExists(cachePath);
  if (cached && cached.mainClass) return cached;

  const url = `${FABRIC_META_BASE}/${encodeURIComponent(mcVersion)}/${encodeURIComponent(fabricLoaderVersion)}/profile/json`;
  const res = await fetchWithTimeout(url, { timeoutMs: 15000 }).catch(() => null);
  if (!res || !res.ok) throw new Error('Could not fetch the Fabric profile for that version combination.');

  const text = await res.text();
  const data = JSON.parse(text);
  if (!data.mainClass) throw new Error('Fabric returned an invalid profile.');
  writeFileAtomic(cachePath, text).catch(() => {});
  return data;
}

// Para la lista de versiones del formulario (usa el mismo caché).
async function listReleaseVersions() {
  const manifest = await getVersionManifest();
  return manifest.versions.filter((v) => v.type === 'release').map((v) => v.id);
}

module.exports = { getVanillaVersionJson, getFabricVersionJson, getVersionManifest, listReleaseVersions, writeFileAtomic, readJsonIfExists };
