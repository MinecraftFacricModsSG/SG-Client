// IPC de las funciones nuevas de SG-Client: estado del server, "en vivo",
// Modrinth, reportes, capturas, galería, GPU, almacenamiento, mover datos,
// red local, actualizaciones pendientes y analíticas.

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { nativeImage, clipboard, shell } = require('electron');
const appLog = require('../appLogger');
const { API_BASE_URL } = require('../config');
const backendApi = require('../services/backendApi');
const { currentBackendToken } = require('../auth/tokenStore');
const { pingServer } = require('../services/serverPing');
const modrinth = require('../services/modrinth');
const lanShare = require('../services/lanShare');
const { getGpuReport } = require('../utils/systemInfo');
const storage = require('../utils/storage');
const { buildReport } = require('../utils/reportBuilder');
const { isValidId } = require('../utils/safePath');
const { getDataRoot, isDefaultRoot } = require('../utils/dataLocation');
const paths = require('../launcher/paths');
const os = require('os');
const { findMissingFiles, decryptBuffer } = require('../launcher/fileCache');
const { setVerifiedIndexPath, clearVerifiedIndex, downloadFile } = require('../launcher/downloader');
const { readMrpack, buildMrpack } = require('../services/mrpack');
const {getLoader,assertModernMc} = require('../launcher/loaders');

const SHOT_RE = /^[\w .()[\]-]{1,200}\.(png|jpe?g)$/i;
const thumbCache = new Map(); // file|mtime -> dataURL
let liveCache = null;

function needToken() {
  const token = currentBackendToken();
  if (!token) throw new Error('You are not signed in.');
  return token;
}

// Envuelve un handler: siempre devuelve { ok, ... } y nunca tira al renderer.
function safe(handler) {
  return async (...args) => {
    try {
      const result = await handler(...args);
      return { ok: true, ...(result || {}) };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  };
}

function screenshotsDir(instanceId) {
  if (!isValidId(instanceId)) throw new Error('Invalid instance.');
  return path.join(paths.getInstanceDir(instanceId), 'screenshots');
}

function screenshotPath(instanceId, name) {
  if (typeof name !== 'string' || !SHOT_RE.test(name) || name !== path.basename(name)) throw new Error('Invalid file.');
  const file = path.join(screenshotsDir(instanceId), name);
  if (!fs.existsSync(file)) throw new Error('That screenshot no longer exists.');
  return file;
}

function toDataUrl(file, width, quality = 82) {
  const img = nativeImage.createFromPath(file);
  if (img.isEmpty()) return null;
  const size = img.getSize();
  const scaled = size.width > width ? img.resize({ width, quality: 'good' }) : img;
  return `data:image/jpeg;base64,${scaled.toJPEG(quality).toString('base64')}`;
}

async function scopeMetadata(token, scope, fallback) {
  if (!scope) return {mcVersion:fallback || null,loader:'fabric'};
  const instance = await backendApi.getInstance(token,scope);
  if(!instance)throw new Error('Invalid instance.');
  return {mcVersion:instance.mcVersion || fallback || null,loader:getLoader(instance).loader};
}

module.exports = function registerFeaturesIpc({ ipcMain, dialog, getWindow, getRunningIds }) {
  const send = (channel, data) => {
    const win = getWindow();
    if (win && !win.isDestroyed()) win.webContents.send(channel, data);
  };

  // --- Estado del servidor de Minecraft -----------------------------------------
  ipcMain.handle('server:ping', safe(async (_e, address, opts = {}) => {
    if (typeof address !== 'string' || !address.trim() || address.length > 260) throw new Error('No server address.');
    return { status: await pingServer(address, { useCache: !opts.force }) };
  }));

  // --- ¿Carlitos_sg en vivo? --------------------------------------------------------
  ipcMain.handle('live:status', safe(async () => {
    if (liveCache && Date.now() - liveCache.at < 60000) return { live: liveCache.data };
    const data = await backendApi.getLive(needToken());
    liveCache = { at: Date.now(), data };
    return { live: data };
  }));

  // --- Modrinth ----------------------------------------------------------------------
  ipcMain.handle('modrinth:search', safe(async (_e, params = {}) => {
    const token = needToken();
    const {mcVersion,loader} = await scopeMetadata(token, params.scope, params.mcVersion);
    return { mcVersion, ...(await modrinth.search({ ...params, mcVersion, loader })) };
  }));

  ipcMain.handle('modrinth:install', safe(async (_e, { scope = null, projectId, category = 'mod', mcVersion: requested, withDependencies = true }) => {
    const token = needToken();
    if (scope && !isValidId(scope)) throw new Error('Invalid instance.');
    const {mcVersion,loader} = await scopeMetadata(token, scope, requested);

    // Qué proyectos ya están (para no duplicar dependencias como Fabric API).
    const existing = await backendApi.listLibraries(token, scope);
    const currentByHash = await modrinth.currentVersionsByHash(existing.map((l) => l.sha1).filter(Boolean)).catch(() => ({}));
    const installedProjects = new Set(Object.values(currentByHash).map((v) => v.project_id));

    const installed = [];
    const skipped = [];
    const queue = [{ projectId, category, depth: 0 }];
    const seen = new Set();

    while (queue.length) {
      const item = queue.shift();
      if (seen.has(item.projectId)) continue;
      seen.add(item.projectId);
      if (installedProjects.has(item.projectId)) {
        if (item.depth === 0) throw new Error('That project is already in this list.');
        continue;
      }

      const version = await modrinth.bestVersion(item.projectId, { category: item.category, mcVersion, loader });
      if (!version) {
        if (item.depth === 0) throw new Error(`No version for Minecraft ${mcVersion || '?'} with this loader.`);
        skipped.push(item.projectId);
        continue;
      }

      const [project] = await modrinth.getProjects([item.projectId]);
      const file = await modrinth.downloadVersionFile(version);
      try {
        await backendApi.uploadLibrary(token, scope, {
          filePath: file.filePath,
          fileName: file.fileName,
          name: project ? project.title : file.fileName,
          version: version.version_number || '',
          tags: item.depth > 0 ? ['dependency'] : [],
          category: item.category
        });
        installed.push({ name: project ? project.title : file.fileName, version: version.version_number, dependency: item.depth > 0 });
        installedProjects.add(item.projectId);
      } finally {
        fsp.rm(file.dir, { recursive: true, force: true }).catch(() => {});
      }

      if (withDependencies && item.depth < 3) {
        (version.dependencies || [])
          .filter((d) => d.dependency_type === 'required' && d.project_id)
          .forEach((d) => queue.push({ projectId: d.project_id, category: 'mod', depth: item.depth + 1 }));
      }
    }
    appLog.info(`[modrinth] Instalado en ${scope || 'global'}: ${installed.map((i) => i.name).join(', ')}`);
    return { installed, skipped, mcVersion };
  }));

  ipcMain.handle('modrinth:check-updates', safe(async (_e, { scope = null, mcVersion: requested } = {}) => {
    const token = needToken();
    const {mcVersion,loader} = await scopeMetadata(token, scope, requested);
    const libraries = await backendApi.listLibraries(token, scope);
    const { updates } = await modrinth.checkUpdates(libraries, { mcVersion, loader });
    return { updates, mcVersion, checked: libraries.length };
  }));

  ipcMain.handle('modrinth:apply-update', safe(async (_e, { scope = null, libraryId, versionId }) => {
    const token = needToken();
    if (!isValidId(libraryId)) throw new Error('Invalid file.');
    const version = await modrinth.getVersion(versionId);
    if (scope) {
      const {mcVersion,loader} = await scopeMetadata(token,scope);
      const libraries = await backendApi.listLibraries(token,scope);
      const target = libraries.find(l=>l.id===libraryId);
      if (!target || (mcVersion && !version.game_versions?.includes(mcVersion)) || ((target.category || 'mod')==='mod' && !version.loaders?.includes(loader))) throw new Error('This update is not compatible with the instance.');
    }
    const file = await modrinth.downloadVersionFile(version);
    try {
      await backendApi.updateLibrary(token, scope, libraryId, { filePath: file.filePath, fileName: file.fileName, version: version.version_number || '' });
    } finally {
      fsp.rm(file.dir, { recursive: true, force: true }).catch(() => {});
    }
    return { version: version.version_number };
  }));

  // --- Modpacks de Modrinth (.mrpack) --------------------------------------------
  // Importar crea una instancia nueva (solo admin) con todos los mods del pack.
  ipcMain.handle('mrpack:import', safe(async () => {
    const token = needToken();
    const picked = await dialog.showOpenDialog(getWindow(), {
      title: 'Import a Modrinth modpack', properties: ['openFile'],
      filters: [{ name: 'Modrinth modpack', extensions: ['mrpack'] }]
    });
    if (picked.canceled || !picked.filePaths.length) return { canceled: true };

    const pack = readMrpack(picked.filePaths[0]);
    if (!pack.mcVersion) throw new Error('The modpack does not say which Minecraft version it needs.');
    if (pack.loader && !['fabric','forge','neoforge'].includes(pack.loader)) throw new Error(`Unsupported modpack loader: ${pack.loader}.`);

    if (['forge','neoforge'].includes(pack.loader)) assertModernMc(pack.loader,pack.mcVersion);
    const instance = await backendApi.createInstance(token, {
      displayName: pack.name,
      description: pack.summary || `Imported from ${path.basename(picked.filePaths[0])}`,
      mcVersion: pack.mcVersion,
      loader: pack.loader || 'vanilla',
      loaderVersion: pack.loaderVersion || '',
      fabricVersion: pack.loader === 'fabric' ? pack.loaderVersion : '',
      isPublic: false
    });

    const clientFiles = pack.files.filter((f) => f.clientSupported);
    const total = clientFiles.length + pack.overrides.length;
    let done = 0;
    const tick = (phase) => {
      done += 1;
      const w = getWindow && getWindow();
      if (w && !w.isDestroyed()) w.webContents.send('mrpack:progress', { done, total, phase });
    };

    const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'sg-mrpack-'));
    try {
      for (const f of clientFiles) {
        const dest = path.join(tmpRoot, path.basename(f.path));
        await downloadFile(f.url, dest, f.sha1, { size: f.size, fallbackUrl: f.mirrors[0] || null });
        await backendApi.uploadLibrary(token, instance.id, {
          filePath: dest, fileName: path.basename(f.path), name: path.basename(f.path), category: f.category, active: true
        });
        await fsp.rm(dest, { force: true }).catch(() => {});
        tick('files');
      }
      for (const o of pack.overrides) {
        const dest = path.join(tmpRoot, `ovr-${done}-${path.basename(o.path)}`);
        await fsp.writeFile(dest, o.data);
        if (o.category === 'mod' || o.category === 'resourcepack' || o.category === 'shaderpack') {
          await backendApi.uploadLibrary(token, instance.id, {
            filePath: dest, fileName: path.basename(o.path), name: path.basename(o.path), category: o.category, active: true
          });
        } else {
          const folder = o.category === 'config' ? path.posix.dirname(o.path).replace(/^config\/?/, '').replace(/^\.$/, '') : '';
          await backendApi.uploadConfigFile(token, instance.id, {
            filePath: dest, fileName: path.basename(o.path), folder, templateOnly: false, category: o.category === 'config' ? 'config' : 'extra'
          });
        }
        await fsp.rm(dest, { force: true }).catch(() => {});
        tick('overrides');
      }
    } finally {
      await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
    }
    appLog.info(`[mrpack] Importado "${pack.name}" -> instancia ${instance.id} (${clientFiles.length} mods, ${pack.overrides.length} overrides)`);
    return { instanceId: instance.id, name: pack.name, files: clientFiles.length, overrides: pack.overrides.length };
  }));

  // Exportar arma un .mrpack portable (todo va en overrides/, sin depender de
  // URLs externas) con los mods/resource packs/shaders/config de la instancia.
  ipcMain.handle('mrpack:export', safe(async (_e, instanceId) => {
    const token = needToken();
    if (!isValidId(instanceId)) throw new Error('Invalid instance.');
    const instance = await backendApi.getInstance(token, instanceId);
    const saveTo = await dialog.showSaveDialog(getWindow(), {
      title: 'Export as a Modrinth modpack',
      defaultPath: `${(instance.displayName || 'instance').replace(/[^\w.-]+/g, '_')}.mrpack`,
      filters: [{ name: 'Modrinth modpack', extensions: ['mrpack'] }]
    });
    if (saveTo.canceled || !saveTo.filePath) return { canceled: true };

    const manifest = await backendApi.getInstanceManifest(token, instanceId);
    const keyData = await backendApi.getEncryptionKey(token, instanceId).catch(() => null);
    const keyHex = keyData ? keyData.key : null;

    const entries = (manifest.files || []).filter((f) => !f.isFolder && f.path);
    const files = [];
    for (const f of entries) {
      const url = typeof f.downloadUrl === 'string' && /^https:\/\//.test(f.downloadUrl) ? f.downloadUrl : `${API_BASE_URL}${f.downloadPath}`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`Could not read "${f.path}" from the server.`);
      let buf = Buffer.from(await res.arrayBuffer());
      if (keyHex) buf = decryptBuffer(buf, keyHex);
      // mods/resourcepacks/shaderpacks/config ya vienen como ruta relativa.
      files.push({ path: f.path, data: buf });
    }

    const packBuf = buildMrpack({
      name: instance.displayName,
      summary: instance.description || '',
      versionId: '1.0.0',
      mcVersion: instance.mcVersion,
      loader: getLoader(instance).loader,
      loaderVersion: getLoader(instance).loaderVersion
    }, files);
    await fsp.writeFile(saveTo.filePath, packBuf);
    return { path: saveTo.filePath, files: files.length };
  }));

  // --- Reportar un problema ------------------------------------------------------
  ipcMain.handle('reports:send-bug', safe(async (_e, { instanceId = null, description = '', includeLogs = true } = {}) => {
    const token = needToken();
    if (!String(description).trim()) throw new Error('Describe what happened.');
    let instance = null;
    if (instanceId && isValidId(instanceId)) instance = await backendApi.getInstance(token, instanceId).catch(() => null);
    const report = await buildReport({ type: 'bug', instance, description, includeLogs });
    const res = await backendApi.sendReport(token, report);
    return { id: res.id };
  }));

  // --- Capturas de pantalla --------------------------------------------------------
  ipcMain.handle('screenshots:list', safe(async (_e, instanceId) => {
    const dir = screenshotsDir(instanceId);
    let names = [];
    try {
      names = (await fsp.readdir(dir)).filter((n) => SHOT_RE.test(n));
    } catch (err) {
      return { items: [], dir };
    }
    const stats = await Promise.all(names.map(async (n) => ({ name: n, stat: await fsp.stat(path.join(dir, n)) })));
    stats.sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs);
    const items = stats.slice(0, 150).map(({ name, stat }) => {
      const key = `${dir}|${name}|${stat.mtimeMs}`;
      if (!thumbCache.has(key)) thumbCache.set(key, toDataUrl(path.join(dir, name), 360, 70));
      return { name, size: stat.size, takenAt: stat.mtimeMs, thumb: thumbCache.get(key) };
    });
    return { items, total: names.length, dir };
  }));

  ipcMain.handle('screenshots:view', safe(async (_e, instanceId, name) => ({ image: toDataUrl(screenshotPath(instanceId, name), 1920, 90) })));
  ipcMain.handle('screenshots:open', safe(async (_e, instanceId, name) => { await shell.openPath(screenshotPath(instanceId, name)); }));
  ipcMain.handle('screenshots:open-folder', safe(async (_e, instanceId) => {
    const dir = screenshotsDir(instanceId);
    await fsp.mkdir(dir, { recursive: true });
    await shell.openPath(dir);
  }));
  ipcMain.handle('screenshots:copy', safe(async (_e, instanceId, name) => {
    clipboard.writeImage(nativeImage.createFromPath(screenshotPath(instanceId, name)));
  }));
  ipcMain.handle('screenshots:delete', safe(async (_e, instanceId, name) => {
    await shell.trashItem(screenshotPath(instanceId, name)).catch(async () => fsp.rm(screenshotPath(instanceId, name), { force: true }));
  }));
  ipcMain.handle('screenshots:share', safe(async (_e, instanceId, name, { caption = '', discord = true, instanceName = '' } = {}) => {
    const token = needToken();
    const item = await backendApi.uploadGallery(token, { filePath: screenshotPath(instanceId, name), caption, instanceId, instanceName, discord });
    return { item };
  }));

  ipcMain.handle('gallery:list', safe(async (_e, { before } = {}) => ({ items: await backendApi.listGallery(needToken(), { limit: 60, before }) })));
  ipcMain.handle('gallery:delete', safe(async (_e, id) => {
    if (!isValidId(id)) throw new Error('Invalid id.');
    await backendApi.deleteGallery(needToken(), id);
  }));

  // --- Sistema / GPU ------------------------------------------------------------------
  ipcMain.handle('system:gpu', safe(async () => ({ report: await getGpuReport() })));

  // --- Almacenamiento -------------------------------------------------------------------
  async function knownInstances() {
    const token = currentBackendToken();
    if (!token) return [];
    try {
      return (await backendApi.listInstances(token)).map((i) => ({ id: i.id, displayName: i.displayName }));
    } catch (err) {
      return null; // sin conexión: no se puede saber cuáles sobran
    }
  }

  ipcMain.handle('storage:usage', safe(async () => {
    const known = await knownInstances();
    const usage = await storage.getUsage(known || []);
    if (!known) usage.instances.forEach((i) => { i.orphan = false; });
    return { usage, isDefaultLocation: isDefaultRoot() };
  }));

  ipcMain.handle('storage:clean', safe(async (_e, action, instanceId) => {
    const known = await knownInstances();
    if (action === 'orphans' && !known) throw new Error('Connect to the internet first, so SG-Client knows which instances still exist.');
    if (action === 'meta' || action === 'instance-cache' || action === 'instance-all') await clearVerifiedIndex();
    return storage.clean(action, { instanceId, knownIds: (known || []).map((i) => i.id), runningIds: getRunningIds() });
  }));

  // --- Mover la carpeta del juego --------------------------------------------------------
  ipcMain.handle('data:location', safe(async () => ({ path: getDataRoot(), isDefault: isDefaultRoot() })));

  ipcMain.handle('data:move', safe(async (_e, { reset = false } = {}) => {
    if (getRunningIds().length) throw new Error('Close Minecraft before moving the game folder.');
    let target;
    if (reset) {
      target = require('electron').app.getPath('userData');
    } else {
      const res = await dialog.showOpenDialog(getWindow(), { title: 'Choose where to keep the game files', properties: ['openDirectory', 'createDirectory'] });
      if (res.canceled || !res.filePaths.length) return { canceled: true };
      target = path.join(res.filePaths[0], 'SG-Client');
    }
    await clearVerifiedIndex();
    const result = await storage.moveDataRoot(target, (p) => send('data:move-progress', p));
    setVerifiedIndexPath(path.join(paths.getMetaCacheDir(), 'verified.json'));
    appLog.info(`Datos del juego movidos de ${result.from} a ${result.to}`);
    return result;
  }));

  // --- Red local ------------------------------------------------------------------------------
  ipcMain.handle('lan:status', safe(async () => ({ status: lanShare.status() })));

  // --- Actualización pendiente de una instancia (delta) ------------------------------------
  ipcMain.handle('instances:pending-update', safe(async (_e, instanceId) => {
    if (!isValidId(instanceId)) throw new Error('Invalid instance.');
    const manifest = await backendApi.getInstanceManifest(needToken(), instanceId);
    const files = (manifest.files || []).map((f) => ({ sha1: f.sha1, size: f.size || 0 }));
    return await findMissingFiles(instanceId, files);
  }));

  // --- Analíticas (admin) -----------------------------------------------------------------------
  ipcMain.handle('analytics:get', safe(async (_e, { days = 30 } = {}) => {
    const tz = new Date().getTimezoneOffset();
    return { analytics: await backendApi.getAnalytics(needToken(), { days, tz }) };
  }));
};
