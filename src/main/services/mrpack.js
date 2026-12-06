// Importar y exportar modpacks de Modrinth (.mrpack).
//
// Un .mrpack es un ZIP con:
//   - modrinth.index.json : nombre, versión del pack, dependencias (minecraft,
//     fabric-loader) y una lista de archivos con su hash, tamaño y URL(s).
//   - overrides/          : archivos que van tal cual a la instancia (configs,
//     a veces mods sin URL pública). También client-overrides/ y server-overrides/.
//
// Aquí solo se LEE y se ARMA el pack (parsing y empaquetado). La orquestación
// (crear la instancia en el backend y subir los archivos) vive en el IPC, que
// usa estas funciones.

const path = require('path');
const crypto = require('crypto');
const AdmZip = require('adm-zip');

const SHA1_RE = /^[a-f0-9]{40}$/i;
const SHA512_RE = /^[a-f0-9]{128}$/i;

// Carpeta del pack (mods/resourcepacks/...) -> categoría de SG-Client.
function categoryForPath(p) {
  const norm = String(p).replace(/\\/g, '/').toLowerCase();
  if (norm.startsWith('mods/')) return 'mod';
  if (norm.startsWith('resourcepacks/')) return 'resourcepack';
  if (norm.startsWith('shaderpacks/')) return 'shaderpack';
  if (norm.startsWith('config/')) return 'config';
  return 'extra';
}

// Protege contra rutas tipo "../../etc": el pack no puede escribir fuera de la
// instancia. Devuelve la ruta relativa normalizada o null si es peligrosa.
function safeRelPath(p) {
  const norm = path.posix.normalize(String(p).replace(/\\/g, '/'));
  if (norm.startsWith('../') || norm === '..' || path.posix.isAbsolute(norm) || norm.includes('/../')) return null;
  return norm.replace(/^\.\//, '');
}

function sha1OfBuffer(buf) {
  return crypto.createHash('sha1').update(buf).digest('hex');
}

// Lee un .mrpack y devuelve lo necesario para crear la instancia.
// {
//   name, summary, versionId,
//   mcVersion, loader ('fabric'|'quilt'|'forge'|'neoforge'|null), loaderVersion,
//   files:   [{ path, category, url, sha1, sha512, size, clientSupported }],
//   overrides: [{ path, category, data(Buffer) }]
// }
function readMrpack(zipPath) {
  const zip = new AdmZip(zipPath);
  const indexEntry = zip.getEntry('modrinth.index.json');
  if (!indexEntry) throw new Error('This is not a valid .mrpack (no modrinth.index.json).');

  let index;
  try {
    index = JSON.parse(indexEntry.getData().toString('utf-8').replace(/^﻿/, ''));
  } catch (err) {
    throw new Error('The .mrpack index is corrupted.');
  }
  if (!index || index.game !== 'minecraft') throw new Error('This .mrpack is not for Minecraft.');

  const deps = index.dependencies || {};
  let loader = null;
  let loaderVersion = null;
  if (deps['fabric-loader']) { loader = 'fabric'; loaderVersion = String(deps['fabric-loader']); }
  else if (deps['quilt-loader']) { loader = 'quilt'; loaderVersion = String(deps['quilt-loader']); }
  else if (deps.forge) { loader = 'forge'; loaderVersion = String(deps.forge); }
  else if (deps.neoforge) { loader = 'neoforge'; loaderVersion = String(deps.neoforge); }

  const files = [];
  for (const f of Array.isArray(index.files) ? index.files : []) {
    const rel = safeRelPath(f.path || '');
    if (!rel) continue;
    const downloads = Array.isArray(f.downloads) ? f.downloads.filter((u) => typeof u === 'string' && /^https:\/\//.test(u)) : [];
    if (!downloads.length) continue;
    const hashes = f.hashes || {};
    // env.client === 'unsupported' => el archivo es solo de servidor.
    const clientSupported = !(f.env && f.env.client === 'unsupported');
    files.push({
      path: rel,
      category: categoryForPath(rel),
      url: downloads[0],
      mirrors: downloads.slice(1),
      sha1: SHA1_RE.test(hashes.sha1 || '') ? hashes.sha1.toLowerCase() : null,
      sha512: SHA512_RE.test(hashes.sha512 || '') ? hashes.sha512.toLowerCase() : null,
      size: Number(f.fileSize) || 0,
      clientSupported
    });
  }

  // overrides/ y client-overrides/ -> archivos directos. Los de servidor se ignoran.
  const overrides = [];
  for (const entry of zip.getEntries()) {
    if (entry.isDirectory) continue;
    const name = entry.entryName.replace(/\\/g, '/');
    let rel = null;
    if (name.startsWith('overrides/')) rel = name.slice('overrides/'.length);
    else if (name.startsWith('client-overrides/')) rel = name.slice('client-overrides/'.length);
    else continue;
    rel = safeRelPath(rel);
    if (!rel) continue;
    overrides.push({ path: rel, category: categoryForPath(rel), data: entry.getData() });
  }

  return {
    name: typeof index.name === 'string' && index.name.trim() ? index.name.trim() : 'Imported modpack',
    summary: typeof index.summary === 'string' ? index.summary.trim() : '',
    versionId: typeof index.versionId === 'string' ? index.versionId : '',
    mcVersion: deps.minecraft ? String(deps.minecraft) : null,
    loader,
    loaderVersion,
    files,
    overrides
  };
}

// Arma un .mrpack en disco a partir de los archivos de una instancia.
//   meta:  { name, summary, versionId, mcVersion, loader, loaderVersion }
//   files: [{ path, data(Buffer) }]  -> van a overrides/ (portable, sin depender
//          de URLs externas). Minecraft y el loader se anotan en dependencies.
// Devuelve el Buffer del .mrpack.
function buildMrpack(meta, files) {
  const zip = new AdmZip();
  const dependencies = {};
  if (meta.mcVersion) dependencies.minecraft = String(meta.mcVersion);
  if (meta.loader === 'fabric' && meta.loaderVersion) dependencies['fabric-loader'] = String(meta.loaderVersion);
  if (meta.loader === 'quilt' && meta.loaderVersion) dependencies['quilt-loader'] = String(meta.loaderVersion);
  if (['forge','neoforge'].includes(meta.loader) && meta.loaderVersion) dependencies[meta.loader] = String(meta.loaderVersion);

  const index = {
    formatVersion: 1,
    game: 'minecraft',
    versionId: meta.versionId || '1.0.0',
    name: meta.name || 'SG-Client pack',
    summary: meta.summary || '',
    files: [], // todo va en overrides/ (no asumimos URLs públicas)
    dependencies
  };
  zip.addFile('modrinth.index.json', Buffer.from(JSON.stringify(index, null, 2), 'utf-8'));

  for (const f of files) {
    const rel = safeRelPath(f.path);
    if (!rel || !Buffer.isBuffer(f.data)) continue;
    zip.addFile(`overrides/${rel}`, f.data);
  }
  return zip.toBuffer();
}

module.exports = { readMrpack, buildMrpack, categoryForPath, safeRelPath, sha1OfBuffer };
