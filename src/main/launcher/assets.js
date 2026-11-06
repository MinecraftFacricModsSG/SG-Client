const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const { getAssetsDir, getAssetsObjectsDir } = require('./paths');
const { fetchWithTimeout } = require('./downloader');

function indexPathFor(assetIndexId) {
  return path.join(getAssetsDir(), 'indexes', `${assetIndexId}.json`);
}

// El índice de assets se reusa del disco si su sha1 coincide con el que trae
// el JSON de la versión (antes se bajaba y se reescribía en cada lanzamiento).
async function getAssetIndex(vanillaVersionJson) {
  const meta = vanillaVersionJson.assetIndex;
  if (!meta || !/^[A-Za-z0-9._-]{1,64}$/.test(String(meta.id))) throw new Error('Invalid asset index in the version JSON.');
  const localPath = indexPathFor(meta.id);

  try {
    const text = await fsp.readFile(localPath, 'utf-8');
    if (!meta.sha1 || crypto.createHash('sha1').update(text).digest('hex') === meta.sha1) {
      return { id: meta.id, index: JSON.parse(text), fromCache: true };
    }
  } catch (err) {
    // no está, se baja
  }

  const res = await fetchWithTimeout(meta.url, { timeoutMs: 15000 }).catch(() => null);
  if (!res || !res.ok) throw new Error('Could not fetch the asset index.');
  const text = await res.text();
  if (meta.sha1 && crypto.createHash('sha1').update(text).digest('hex') !== meta.sha1) {
    throw new Error('The asset index arrived corrupted.');
  }
  await fsp.mkdir(path.dirname(localPath), { recursive: true });
  await fsp.writeFile(localPath, text);
  return { id: meta.id, index: JSON.parse(text), fromCache: false };
}

// Convierte el índice de assets en una lista de descargas { url, destPath, sha1, size }.
// assetsBase: si el backend tiene un CDN de assets (Cloudflare/R2), se baja de
// ahí y Mojang queda como respaldo. Desde LatAm el CDN suele ser más rápido.
function buildAssetDownloadList(assetIndexData, { assetsBase = null } = {}) {
  const files = [];
  const objectsDir = getAssetsObjectsDir();
  const base = typeof assetsBase === 'string' && /^https:\/\//.test(assetsBase) ? assetsBase.replace(/\/+$/, '') : null;

  for (const obj of Object.values(assetIndexData.objects || {})) {
    const hash = String(obj.hash || '');
    if (!/^[a-f0-9]{40}$/.test(hash)) continue;
    const prefix = hash.slice(0, 2);
    const mojang = `https://resources.download.minecraft.net/${prefix}/${hash}`;

    files.push({
      url: base ? `${base}/${prefix}/${hash}` : mojang,
      fallbackUrl: base ? mojang : null,
      destPath: path.join(objectsDir, prefix, hash),
      sha1: hash,
      size: obj.size,
      lanKey: { kind: 'asset', a: hash }
    });
  }

  return files;
}

// Se mantiene por compatibilidad: getAssetIndex ya guarda el archivo.
function saveAssetIndexFile(assetIndexId) {
  return indexPathFor(assetIndexId);
}

module.exports = { getAssetIndex, buildAssetDownloadList, saveAssetIndexFile };
