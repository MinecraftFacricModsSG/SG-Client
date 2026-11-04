// Lee la metadata de un .jar de mod (Fabric, Quilt, Forge/NeoForge) ANTES de
// subirlo, para autocompletar nombre/versión y detectar si es una
// actualización de un mod que ya está subido. Es la misma lógica que usa el
// backend al guardar (src/utils/modInfo.js del backend) -- el backend sigue
// siendo la fuente de verdad; esto es solo para la vista previa del launcher.

const AdmZip = require('adm-zip');

const MAX_ICON_BYTES = 300 * 1024;
const MAX_JSON_BYTES = 512 * 1024;

function readEntryText(zip, entryName) {
  const entry = zip.getEntry(entryName);
  if (!entry || entry.isDirectory) return null;
  if (entry.header && entry.header.size > MAX_JSON_BYTES) return null;
  try {
    return entry.getData().toString('utf-8').replace(/^﻿/, '');
  } catch (err) {
    return null;
  }
}

function readEntryBuffer(zip, entryName) {
  const entry = zip.getEntry(entryName);
  if (!entry || entry.isDirectory) return null;
  if (entry.header && entry.header.size > MAX_ICON_BYTES) return null;
  try {
    return entry.getData();
  } catch (err) {
    return null;
  }
}

function pickIconPath(icon) {
  if (!icon) return null;
  if (typeof icon === 'string') return icon;
  if (typeof icon === 'object') {
    // { "16": "a.png", "128": "b.png" } -> el más grande
    const sizes = Object.keys(icon).map(Number).filter((n) => !Number.isNaN(n)).sort((a, b) => b - a);
    return sizes.length ? icon[String(sizes[0])] : null;
  }
  return null;
}

function normalizeAuthors(authors) {
  if (!Array.isArray(authors)) return [];
  return authors
    .map((a) => (typeof a === 'string' ? a : a && a.name))
    .filter(Boolean)
    .slice(0, 6);
}

function parseFabricLike(json, loader) {
  // Quilt guarda todo bajo "quilt_loader"
  const root = loader === 'quilt' ? json.quilt_loader || {} : json;
  const meta = loader === 'quilt' ? root.metadata || {} : root;

  const modId = loader === 'quilt' ? root.id : json.id;
  if (!modId) return null;

  return {
    loader,
    modId: String(modId),
    name: meta.name ? String(meta.name) : String(modId),
    version: root.version ? String(root.version) : '',
    description: meta.description ? String(meta.description).slice(0, 300) : '',
    authors: normalizeAuthors(meta.authors || meta.contributors),
    iconPath: pickIconPath(meta.icon)
  };
}

function tomlString(block, key) {
  const match = block.match(new RegExp(`^\\s*${key}\\s*=\\s*(?:"""([\\s\\S]*?)"""|"([^"\\n]*)"|'([^'\\n]*)')`, 'm'));
  if (!match) return null;
  return (match[1] || match[2] || match[3] || '').trim();
}

function parseForgeToml(text, loader) {
  const blockStart = text.search(/\[\[mods\]\]/);
  if (blockStart === -1) return null;
  const rest = text.slice(blockStart + 8);
  const nextBlock = rest.search(/\n\s*\[\[/);
  const block = nextBlock === -1 ? rest : rest.slice(0, nextBlock);

  const modId = tomlString(block, 'modId');
  if (!modId) return null;

  return {
    loader,
    modId,
    name: tomlString(block, 'displayName') || modId,
    version: tomlString(block, 'version') || '',
    description: (tomlString(block, 'description') || '').slice(0, 300),
    authors: (tomlString(block, 'authors') || '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 6),
    iconPath: tomlString(block, 'logoFile')
  };
}

function manifestVersion(zip) {
  const text = readEntryText(zip, 'META-INF/MANIFEST.MF');
  if (!text) return '';
  const match = text.match(/^Implementation-Version:\s*(.+)$/m);
  return match ? match[1].trim() : '';
}

// Devuelve { loader, modId, name, version, description, authors, iconDataUrl }
// o null si no se pudo leer nada útil.
function readModInfo(jarPath) {
  let zip;
  try {
    zip = new AdmZip(jarPath);
  } catch (err) {
    return null;
  }

  let info = null;

  try {
    const fabricText = readEntryText(zip, 'fabric.mod.json');
    const quiltText = readEntryText(zip, 'quilt.mod.json');
    const neoText = readEntryText(zip, 'META-INF/neoforge.mods.toml');
    const forgeText = readEntryText(zip, 'META-INF/mods.toml');

    if (fabricText) info = parseFabricLike(JSON.parse(fabricText), 'fabric');
    else if (quiltText) info = parseFabricLike(JSON.parse(quiltText), 'quilt');
    else if (neoText) info = parseForgeToml(neoText, 'neoforge');
    else if (forgeText) info = parseForgeToml(forgeText, 'forge');
  } catch (err) {
    info = null;
  }

  if (!info) return null;

  // Forge a veces deja "${file.jarVersion}" como versión: se resuelve con el
  // MANIFEST.MF, que es de donde el build la saca.
  if (!info.version || info.version.includes('${')) {
    info.version = manifestVersion(zip) || (info.version.includes('${') ? '' : info.version);
  }

  let iconBuffer = null;
  if (info.iconPath) {
    iconBuffer = readEntryBuffer(zip, info.iconPath.replace(/^\/+/, ''));
    // Solo PNG: es lo que el launcher sabe mostrar de forma segura.
    if (iconBuffer && !(iconBuffer.length > 8 && iconBuffer.readUInt32BE(0) === 0x89504e47)) iconBuffer = null;
  }
  delete info.iconPath;
  info.iconDataUrl = iconBuffer ? `data:image/png;base64,${iconBuffer.toString('base64')}` : null;

  return info;
}

module.exports = { readModInfo };
