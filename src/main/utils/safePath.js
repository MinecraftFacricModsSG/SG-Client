// Validaciones de rutas e identificadores que llegan "de afuera" (renderer o
// backend) y terminan tocando el disco. Sin esto, un id como "../../x" o una
// ruta de manifiesto como "../../../AppData/..." podría leer/borrar/escribir
// fuera de la carpeta de la instancia.

const path = require('path');

// Ids de instancia/librería/skin: uuid, nanoid, slug... pero nunca separadores
// de ruta ni "..".
const ID_RE = /^[A-Za-z0-9_-]{1,80}$/;

function isValidId(id) {
  return typeof id === 'string' && ID_RE.test(id);
}

function assertId(id, label = 'id') {
  if (!isValidId(id)) {
    const err = new Error(`Invalid ${label}.`);
    err.code = 'INVALID_ID';
    throw err;
  }
  return id;
}

// true si `target` queda DENTRO de `baseDir` (o es baseDir mismo).
function isInside(baseDir, target) {
  const base = path.resolve(baseDir);
  const resolved = path.resolve(target);
  const rel = path.relative(base, resolved);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

// Une baseDir + una ruta relativa que viene de afuera, y tira error si el
// resultado se escapa de baseDir (.., rutas absolutas, C:\, \\server, etc.).
function safeJoin(baseDir, relativePath) {
  const rel = String(relativePath || '').replace(/\\/g, '/');
  if (!rel || rel.includes('\0') || path.isAbsolute(rel) || /^[A-Za-z]:/.test(rel)) {
    throw new Error(`Refusing unsafe path: ${relativePath}`);
  }
  const full = path.resolve(baseDir, rel);
  if (!isInside(baseDir, full) || full === path.resolve(baseDir)) {
    throw new Error(`Refusing path outside the instance folder: ${relativePath}`);
  }
  return full;
}

// Extrae un zip (AdmZip) entrada por entrada verificando que ninguna se salga
// de destDir ("zip slip"). Devuelve la cantidad de archivos extraídos.
function safeExtractZip(zip, destDir, { maxEntries = 20000, maxTotalBytes = 4 * 1024 * 1024 * 1024 } = {}) {
  const fs = require('fs');
  const entries = zip.getEntries();
  if (entries.length > maxEntries) throw new Error('Archive has too many entries.');

  let total = 0;
  let count = 0;
  for (const entry of entries) {
    const target = safeJoin(destDir, entry.entryName);
    if (entry.isDirectory) {
      fs.mkdirSync(target, { recursive: true });
      continue;
    }
    total += entry.header ? entry.header.size : 0;
    if (total > maxTotalBytes) throw new Error('Archive is too large once extracted.');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, entry.getData());
    count += 1;
  }
  return count;
}

module.exports = { isValidId, assertId, isInside, safeJoin, safeExtractZip };
