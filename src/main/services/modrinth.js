// Modrinth (https://docs.modrinth.com): buscar mods / resource packs / shaders
// para la versión de la instancia, instalarlos (con sus dependencias
// obligatorias) y avisar cuando hay actualización.
//
// Todo se descarga acá, se verifica por hash y se sube al backend con el
// mismo flujo de "Upload file(s)" (así queda igual que si lo subieras a mano).

const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { version: APP_VERSION } = require('../../../package.json');
const throttle = require('../launcher/throttle');

const API = 'https://api.modrinth.com/v2';
const USER_AGENT = `MinecraftFacricModsSG/SG-Client/${APP_VERSION} (carlitossg.com)`;

const PROJECT_TYPES = { mod: 'mod', resourcepack: 'resourcepack', shaderpack: 'shader' };

function loadersFor(category, loader = 'fabric') {
  if (category === 'resourcepack') return ['minecraft'];
  if (category === 'shaderpack') return ['iris', 'optifine'];
  return ['fabric','forge','neoforge'].includes(loader) ? [loader] : [];
}

async function api(pathname, { method = 'GET', body } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(`${API}${pathname}`, {
      method,
      headers: { 'User-Agent': USER_AGENT, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal
    });
    if (res.status === 429) throw new Error('Modrinth is rate limiting us, try again in a minute.');
    if (!res.ok) throw new Error(`Modrinth error (HTTP ${res.status}).`);
    return res.json();
  } catch (err) {
    if (err.name === 'AbortError') throw new Error('Modrinth took too long to answer.');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function search({ query = '', category = 'mod', mcVersion, loader = 'fabric', offset = 0, limit = 20, sort = 'relevance' }) {
  const facets = [[`project_type:${PROJECT_TYPES[category] || 'mod'}`]];
  if (mcVersion) facets.push([`versions:${mcVersion}`]);
  if (category === 'mod') {
    if (!loadersFor(category, loader).length) return {total:0,hits:[]};
    facets.push(loadersFor(category, loader).map(l=>'categories:'+l));
  }
  if (category === 'shaderpack') facets.push(['categories:iris']);
  const index = ['relevance', 'downloads', 'follows', 'newest', 'updated'].includes(sort) ? sort : 'relevance';
  const params = new URLSearchParams({ query: String(query).slice(0, 100), facets: JSON.stringify(facets), limit: String(Math.min(limit, 50)), offset: String(Math.max(0, offset)), index });
  const data = await api(`/search?${params}`);
  return {
    total: data.total_hits,
    hits: data.hits.map((h) => ({
      projectId: h.project_id,
      slug: h.slug,
      title: h.title,
      description: h.description,
      author: h.author,
      downloads: h.downloads,
      follows: h.follows,
      icon: h.icon_url || null,
      categories: h.display_categories || h.categories || [],
      updatedAt: h.date_modified
    }))
  };
}

// Mejor versión compatible: la release más nueva (o la beta más nueva si no hay release).
async function bestVersion(projectId, { category, mcVersion, loader = 'fabric' }) {
  if (!loadersFor(category,loader).length) return null;
  const params = new URLSearchParams({ loaders: JSON.stringify(loadersFor(category,loader)) });
  if (mcVersion) params.set('game_versions', JSON.stringify([mcVersion]));
  const versions = await api(`/project/${encodeURIComponent(projectId)}/version?${params}`);
  if (!versions.length) return null;
  return versions.find((v) => v.version_type === 'release') || versions[0];
}

function primaryFile(version) {
  return version.files.find((f) => f.primary) || version.files[0];
}

async function downloadVersionFile(version) {
  const file = primaryFile(version);
  if (!file) throw new Error('That version has no file.');
  if (!/^https:\/\/cdn\.modrinth\.com\//.test(file.url)) throw new Error('Unexpected download host.');
  const safeName = path.basename(file.filename).replace(/[^\w.+\-() ]/g, '_');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5 * 60 * 1000);
  let buffer;
  try {
    const res = await fetch(file.url, { headers: { 'User-Agent': USER_AGENT }, signal: controller.signal });
    if (!res.ok) throw new Error(`Download failed (HTTP ${res.status}).`);
    buffer = await throttle.readBody(res);
  } finally {
    clearTimeout(timer);
  }

  if (file.hashes && file.hashes.sha512 && crypto.createHash('sha512').update(buffer).digest('hex') !== file.hashes.sha512) {
    throw new Error(`${safeName} arrived corrupted (hash mismatch).`);
  }
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'sgclient-modrinth-'));
  const filePath = path.join(dir, safeName);
  await fsp.writeFile(filePath, buffer);
  return { filePath, fileName: safeName, dir, sha1: crypto.createHash('sha1').update(buffer).digest('hex'), size: buffer.length };
}

async function currentVersionsByHash(sha1s) {
  const hashes = sha1s.filter((h) => /^[a-f0-9]{40}$/.test(h));
  if (!hashes.length) return {};
  return api('/version_files', { method: 'POST', body: { hashes, algorithm: 'sha1' } });
}

// libraries: [{ id, sha1, category, name }] ya subidas a esa instancia/global.
// Devuelve las que tienen una versión más nueva en Modrinth.
async function checkUpdates(libraries, { mcVersion, loader = 'fabric' }) {
  const byCategory = new Map();
  libraries.forEach((lib) => {
    const c = lib.category || 'mod';
    if (!PROJECT_TYPES[c] || !lib.sha1) return;
    if (!byCategory.has(c)) byCategory.set(c, []);
    byCategory.get(c).push(lib);
  });

  const updates = [];
  const known = {}; // sha1 -> { projectId, versionNumber }
  for (const [category, libs] of byCategory) {
    if (!loadersFor(category,loader).length) continue;
    const hashes = libs.map((l) => l.sha1);
    for (let i = 0; i < hashes.length; i += 200) {
      const chunk = hashes.slice(i, i + 200);
      const [current, latest] = await Promise.all([
        currentVersionsByHash(chunk),
        api('/version_files/update', {
          method: 'POST',
          body: { hashes: chunk, algorithm: 'sha1', loaders: loadersFor(category,loader), ...(mcVersion ? { game_versions: [mcVersion] } : {}) }
        })
      ]);
      chunk.forEach((sha1) => {
        const cur = current[sha1];
        const next = latest[sha1];
        if (cur) known[sha1] = { projectId: cur.project_id, versionNumber: cur.version_number };
        if (!cur || !next || next.id === cur.id) return;
        const nextFile = primaryFile(next);
        if (nextFile && nextFile.hashes && nextFile.hashes.sha1 === sha1) return;
        const lib = libs.find((l) => l.sha1 === sha1);
        updates.push({
          libraryId: lib.id,
          name: lib.name,
          category,
          projectId: cur.project_id,
          from: cur.version_number,
          to: next.version_number,
          versionId: next.id,
          changelog: (next.changelog || '').slice(0, 2000)
        });
      });
    }
  }
  return { updates, known };
}

async function getVersion(versionId) {
  return api(`/version/${encodeURIComponent(versionId)}`);
}

async function getProjects(ids) {
  if (!ids.length) return [];
  return api(`/projects?ids=${encodeURIComponent(JSON.stringify(ids))}`);
}

module.exports = { search, bestVersion, downloadVersionFile, checkUpdates, getVersion, getProjects, currentVersionsByHash, primaryFile, PROJECT_TYPES };
