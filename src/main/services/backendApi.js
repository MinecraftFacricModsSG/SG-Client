// Cliente HTTP hacia el backend de SG-Client. Todas las funciones devuelven la
// respuesta ya parseada, o lanzan un Error con el mensaje que mandó el
// backend (o uno genérico si no hay conexión).

const fs = require('fs');
const pathLib = require('path');
const { API_BASE_URL, APP_NAME } = require('../config');
const { version: APP_VERSION } = require('../../../package.json');

const REQUEST_TIMEOUT_MS = 20000;
const UPLOAD_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_RETRIES = 2;
const MAX_RETRY_WAIT_MS = 15000;
const USER_AGENT = `${APP_NAME}/${APP_VERSION}`;

// Los ids van dentro de la URL: se escapan siempre.
const e = (value) => encodeURIComponent(String(value));

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// El backend contesta 429 (rate limit) o 503 (Mojang lento) con Retry-After:
// se espera ese tiempo (con tope) y se reintenta solo, en vez de mostrarle un
// error al jugador por algo transitorio.
function retryDelayMs(res, data, attempt) {
  const header = Number(res.headers.get('retry-after'));
  const body = data && Number(data.retryAfter);
  const seconds = Number.isFinite(header) && header > 0 ? header : (Number.isFinite(body) && body > 0 ? body : attempt + 1);
  return Math.min(seconds * 1000, MAX_RETRY_WAIT_MS);
}

async function rawFetch(path, { method = 'GET', token, headers = {}, body, timeoutMs = REQUEST_TIMEOUT_MS }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(`${API_BASE_URL}${path}`, {
      method,
      headers: {
        'User-Agent': USER_AGENT,
        'X-SG-Multi-Loader': '1',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers
      },
      body,
      signal: controller.signal
    });
  } catch (err) {
    const wrapped = new Error(err.name === 'AbortError'
      ? `The ${APP_NAME} server took too long to answer.`
      : `Could not connect to the ${APP_NAME} server.`);
    wrapped.code = 'NETWORK';
    throw wrapped;
  } finally {
    clearTimeout(timer);
  }
}

async function parseResponse(res) {
  let data = null;
  try {
    data = await res.json();
  } catch (err) {
    data = null;
  }
  return data;
}

function toError(res, data) {
  const err = new Error((data && data.error) || `Server error (HTTP ${res.status}).`);
  err.status = res.status;
  if (data && data.code) err.code = data.code;
  if (data && data.reason) err.reason = data.reason;
  return err;
}

async function request(path, { method = 'GET', token, body, retries = MAX_RETRIES } = {}) {
  const isJson = body !== undefined;
  for (let attempt = 0; ; attempt += 1) {
    const res = await rawFetch(path, {
      method,
      token,
      headers: isJson ? { 'Content-Type': 'application/json' } : {},
      body: isJson ? JSON.stringify(body) : undefined
    });
    const data = await parseResponse(res);

    if (res.ok) return data;
    if ((res.status === 429 || res.status === 503) && attempt < retries) {
      await sleep(retryDelayMs(res, data, attempt));
      continue;
    }
    throw toError(res, data);
  }
}

// Subidas multipart. fs.openAsBlob no lee el archivo entero a memoria de una
// (antes readFileSync de un mod de 200 MB congelaba la ventana).
async function fileBlob(filePath) {
  if (typeof fs.openAsBlob === 'function') return fs.openAsBlob(filePath);
  return new Blob([await fs.promises.readFile(filePath)]);
}

async function upload(path, { method = 'POST', token, form }) {
  const res = await rawFetch(path, { method, token, body: form, timeoutMs: UPLOAD_TIMEOUT_MS });
  const data = await parseResponse(res);
  if (!res.ok) throw toError(res, data);
  return data;
}

// --- Auth ---
async function createSession(mcAccessToken, hwid) {
  const data = await request('/api/auth/session', { method: 'POST', body: { mcAccessToken, hwid } });
  if (data && data.code === 'BANNED') {
    throw toError({ status: 403 }, data);
  }
  if (!data || typeof data.token !== 'string' || !data.token.trim()) {
    const err = new Error('The SG-Client server did not return a valid session. Please try again.');
    err.code = 'BACKEND_SESSION_INVALID';
    throw err;
  }
  return { ...data, permissions: Array.isArray(data.permissions) ? data.permissions : [] };
}

function verifySession(token) {
  return request('/api/auth/verify', { token });
}

// Avisa al backend que se cerró sesión (solo para el log de actividad).
function logout(token) {
  return request('/api/auth/logout', { method: 'POST', token });
}

// Config pública del backend (sin auth): base del CDN de assets, etc.
function getServerConfig() {
  return request('/api/config', {});
}

// --- Instancias ---
function listInstances(token) {
  return request('/api/instances', { token });
}

function getInstance(token, id) {
  return request(`/api/instances/${e(id)}`, { token });
}

function createInstance(token, data) {
  return request('/api/instances', { method: 'POST', token, body: data });
}

function updateInstance(token, id, data) {
  return request(`/api/instances/${e(id)}`, { method: 'PUT', token, body: data });
}

function deleteInstance(token, id) {
  return request(`/api/instances/${e(id)}`, { method: 'DELETE', token });
}

function cloneInstance(token, id) {
  return request(`/api/instances/${e(id)}/clone`, { method: 'POST', token });
}

function getInstanceManifest(token, id) {
  return request(`/api/instances/${e(id)}/manifest`, { token });
}

function getEncryptionKey(token, id) {
  return request(`/api/instances/${e(id)}/encryption-key`, { token });
}

async function uploadInstanceImage(token, filePath) {
  const form = new FormData();
  form.append('file', await fileBlob(filePath), pathLib.basename(filePath));
  return upload('/api/instance-images', { token, form });
}

function reportPresence(token, id, status) {
  return request(`/api/instances/${e(id)}/presence`, { method: 'POST', token, body: { status } });
}

function recordLaunch(token, id) {
  return request(`/api/instances/${e(id)}/launch-event`, { method: 'POST', token });
}

function getInstanceStats(token, id) {
  return request(`/api/instances/${e(id)}/stats`, { token });
}

function copyLibrariesFrom(token, targetId, sourceId) {
  return request(`/api/instances/${e(targetId)}/libraries/copy-from/${e(sourceId)}`, { method: 'POST', token });
}

// --- Archivos de config navegables/editables ---
function listConfigFiles(token, instanceId) {
  return request(`/api/instances/${e(instanceId)}/config-files`, { token });
}

async function uploadConfigFile(token, instanceId, { filePath, fileName, folder, templateOnly, category }) {
  const form = new FormData();
  form.append('file', await fileBlob(filePath), fileName || pathLib.basename(filePath));
  form.append('folder', folder || '');
  form.append('templateOnly', templateOnly ? 'true' : 'false');
  form.append('category', category === 'extra' ? 'extra' : 'config');

  return upload(`/api/instances/${encodeURIComponent(instanceId)}/config-files`, { token, form });
}

function getConfigFileContent(token, instanceId, fileId) {
  return request(`/api/instances/${e(instanceId)}/config-files/${e(fileId)}/content`, { token });
}

function updateConfigFileContent(token, instanceId, fileId, content) {
  return request(`/api/instances/${e(instanceId)}/config-files/${e(fileId)}/content`, {
    method: 'PUT',
    token,
    body: { content }
  });
}

function deleteConfigFile(token, instanceId, fileId) {
  return request(`/api/instances/${e(instanceId)}/config-files/${e(fileId)}`, { method: 'DELETE', token });
}

function deleteConfigFilesFolder(token, instanceId, folderPath, category) {
  return request(`/api/instances/${e(instanceId)}/config-files/by-folder`, {
    method: 'DELETE',
    token,
    body: { folderPath, category }
  });
}

// --- Permisos globales ---
function getLauncherStats(token) {
  return request('/api/admin/stats', { token });
}

function getAuditLog(token) {
  return request('/api/admin/audit-log', { token });
}

function listPermissions(token) {
  return request('/api/permissions', { token });
}

function createPermission(token, data) {
  return request('/api/permissions', { method: 'POST', token, body: data });
}

function deletePermission(token, id) {
  return request(`/api/permissions/${e(id)}`, { method: 'DELETE', token });
}

// --- Blacklist / baneos ---
function listBans(token) {
  return request('/api/bans', { token });
}

function createBan(token, data) {
  return request('/api/bans', { method: 'POST', token, body: data });
}

function deleteBan(token, id) {
  return request(`/api/bans/${e(id)}`, { method: 'DELETE', token });
}

// --- Permisos por instancia (scoped a una sola instancia) ---
function listInstancePermissions(token, instanceId) {
  return request(`/api/instances/${e(instanceId)}/permissions`, { token });
}

function createInstancePermission(token, instanceId, data) {
  return request(`/api/instances/${e(instanceId)}/permissions`, { method: 'POST', token, body: data });
}

function deleteInstancePermission(token, instanceId, id) {
  return request(`/api/instances/${e(instanceId)}/permissions/${e(id)}`, { method: 'DELETE', token });
}

// --- Whitelist por instancia ---
function listWhitelist(token, instanceId) {
  return request(`/api/instances/${e(instanceId)}/whitelist`, { token });
}

function addWhitelist(token, instanceId, username) {
  return request(`/api/instances/${e(instanceId)}/whitelist`, { method: 'POST', token, body: { username } });
}

function bulkAddWhitelist(token, instanceId, usernames) {
  return request(`/api/instances/${e(instanceId)}/whitelist/bulk`, { method: 'POST', token, body: { usernames } });
}

function removeWhitelist(token, instanceId, entryId) {
  return request(`/api/instances/${e(instanceId)}/whitelist/${e(entryId)}`, { method: 'DELETE', token });
}

// --- Librerías (globales o por instancia) ---
function listLibraries(token, instanceId) {
  const path = instanceId ? `/api/instances/${e(instanceId)}/libraries` : '/api/libraries';
  return request(path, { token });
}

async function uploadLibrary(token, instanceId, { filePath, fileName, name, version, tags, category, isFolder, active }) {
  const form = new FormData();
  form.append('file', await fileBlob(filePath), fileName || pathLib.basename(filePath));
  form.append('name', name);
  form.append('version', version);
  form.append('tags', JSON.stringify(tags || []));
  form.append('category', category || 'mod');
  form.append('isFolder', isFolder ? 'true' : 'false');
  form.append('active', active ? 'true' : 'false');

  const path = instanceId ? `/api/instances/${encodeURIComponent(instanceId)}/libraries` : '/api/libraries';
  return upload(path, { token, form });
}

// Reemplaza el archivo y/o actualiza metadata de una librería existente sin
// borrar el registro (mantiene id, orden, etc). filePath es opcional: si no
// se manda, solo se actualiza metadata.
async function updateLibrary(token, instanceId, libraryId, { filePath, fileName, name, version, tags, category, active }) {
  const form = new FormData();

  if (filePath) {
    form.append('file', await fileBlob(filePath), fileName || pathLib.basename(filePath));
  }

  if (name !== undefined) form.append('name', name);
  if (version !== undefined) form.append('version', version);
  if (tags !== undefined) form.append('tags', JSON.stringify(tags || []));
  if (category !== undefined) form.append('category', category);
  if (active !== undefined) form.append('active', active ? 'true' : 'false');

  const path = instanceId
    ? `/api/instances/${encodeURIComponent(instanceId)}/libraries/${encodeURIComponent(libraryId)}`
    : `/api/libraries/${encodeURIComponent(libraryId)}`;
  return upload(path, { method: 'PUT', token, form });
}

function deleteLibrary(token, instanceId, libraryId) {
  const path = instanceId ? `/api/instances/${e(instanceId)}/libraries/${e(libraryId)}` : `/api/libraries/${e(libraryId)}`;
  return request(path, { method: 'DELETE', token });
}

// Borra varios archivos de una sola vez (selección múltiple).
function bulkDeleteLibraries(token, instanceId, ids) {
  const path = instanceId ? `/api/instances/${e(instanceId)}/libraries/bulk-delete` : '/api/libraries/bulk-delete';
  return request(path, { method: 'POST', token, body: { ids } });
}

// --- Reportes, galería, en vivo, analíticas ---

function sendReport(token, report) {
  return request('/api/reports', { method: 'POST', token, body: report, retries: 1 });
}

function getLive(token) {
  return request('/api/live', { token, retries: 0 });
}

function listGallery(token, { limit = 60, before } = {}) {
  const q = new URLSearchParams({ limit: String(limit) });
  if (before) q.set('before', String(before));
  return request(`/api/gallery?${q}`, { token });
}

async function uploadGallery(token, { filePath, caption, instanceId, instanceName, discord }) {
  const form = new FormData();
  form.append('file', await fileBlob(filePath), pathLib.basename(filePath));
  if (caption) form.append('caption', String(caption).slice(0, 300));
  if (instanceId) form.append('instanceId', instanceId);
  if (instanceName) form.append('instanceName', instanceName);
  form.append('discord', discord === false ? 'false' : 'true');
  return upload('/api/gallery', { token, form });
}

function deleteGallery(token, id) {
  return request(`/api/gallery/${e(id)}`, { method: 'DELETE', token });
}

function getAnalytics(token, { days = 30, tz = 0 } = {}) {
  return request(`/api/admin/analytics?days=${e(days)}&tz=${e(tz)}`, { token });
}

function listReports(token, limit = 100) {
  return request(`/api/admin/reports?limit=${e(limit)}`, { token });
}

module.exports = {
  sendReport,
  getLive,
  listGallery,
  uploadGallery,
  deleteGallery,
  getAnalytics,
  listReports,
  createSession,
  verifySession,
  logout,
  getServerConfig,
  listInstances,
  getInstance,
  createInstance,
  updateInstance,
  deleteInstance,
  cloneInstance,
  getEncryptionKey,
  getInstanceManifest,
  uploadInstanceImage,
  getLauncherStats,
  getAuditLog,
  reportPresence,
  recordLaunch,
  getInstanceStats,
  copyLibrariesFrom,
  listConfigFiles,
  uploadConfigFile,
  getConfigFileContent,
  updateConfigFileContent,
  deleteConfigFile,
  deleteConfigFilesFolder,
  listPermissions,
  createPermission,
  deletePermission,
  listBans,
  createBan,
  deleteBan,
  listInstancePermissions,
  createInstancePermission,
  deleteInstancePermission,
  listWhitelist,
  addWhitelist,
  bulkAddWhitelist,
  removeWhitelist,
  listLibraries,
  uploadLibrary,
  updateLibrary,
  deleteLibrary,
  bulkDeleteLibraries
};
