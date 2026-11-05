// "Almacenamiento" en Ajustes: cuánto ocupa cada cosa y limpiar lo que sobra.
// Nunca borra mundos sin que el jugador elija explícitamente esa instancia.

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const paths = require('../launcher/paths');
const { getDataRoot } = require('./dataLocation');
const { isValidId } = require('./safePath');

async function dirSize(dir) {
  let total = 0;
  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch (err) {
    return 0;
  }
  // En paralelo por tandas: rápido sin abrir miles de archivos a la vez.
  for (let i = 0; i < entries.length; i += 64) {
    const sizes = await Promise.all(entries.slice(i, i + 64).map(async (e) => {
      const full = path.join(dir, e.name);
      if (e.isSymbolicLink()) return 0;
      if (e.isDirectory()) return dirSize(full);
      try {
        return (await fsp.stat(full)).size;
      } catch (err) {
        return 0;
      }
    }));
    total += sizes.reduce((a, b) => a + b, 0);
  }
  return total;
}

// knownInstances: [{ id, displayName }] (las que el jugador ve hoy).
async function getUsage(knownInstances = []) {
  const game = paths.getGameRoot();
  const names = new Map(knownInstances.map((i) => [i.id, i.displayName]));
  const shared = {
    assets: await dirSize(path.join(game, 'assets')),
    libraries: await dirSize(path.join(game, 'libraries')),
    versions: await dirSize(path.join(game, 'versions')),
    java: await dirSize(path.join(game, 'runtimes')),
    cache: await dirSize(path.join(game, 'meta'))
  };

  const instancesRoot = paths.getInstancesRootDir();
  let dirs = [];
  try {
    dirs = (await fsp.readdir(instancesRoot, { withFileTypes: true })).filter((d) => d.isDirectory() && isValidId(d.name));
  } catch (err) {
    dirs = [];
  }

  const instances = [];
  for (const d of dirs) {
    const dir = path.join(instancesRoot, d.name);
    const [total, cache, saves, logs, screenshots] = await Promise.all([
      dirSize(dir),
      dirSize(path.join(dir, '.cache')),
      dirSize(path.join(dir, 'saves')),
      Promise.all(['logs', 'crash-reports'].map((x) => dirSize(path.join(dir, x)))).then((a) => a[0] + a[1]),
      dirSize(path.join(dir, 'screenshots'))
    ]);
    instances.push({ id: d.name, name: names.get(d.name) || null, orphan: !names.has(d.name), total, cache, saves, logs, screenshots });
  }
  instances.sort((a, b) => b.total - a.total);

  const instancesTotal = instances.reduce((n, i) => n + i.total, 0);
  return {
    dataRoot: getDataRoot(),
    shared,
    instances,
    total: Object.values(shared).reduce((a, b) => a + b, 0) + instancesTotal,
    reclaimable: {
      orphans: instances.filter((i) => i.orphan).reduce((n, i) => n + i.total, 0),
      logs: instances.reduce((n, i) => n + i.logs, 0),
      cache: shared.cache
    }
  };
}

async function rm(target) {
  await fsp.rm(target, { recursive: true, force: true, maxRetries: 3 });
}

// action: 'orphans' | 'logs' | 'meta' | 'java' | 'instance-cache' | 'instance-all'
async function clean(action, { instanceId, knownIds = [], runningIds = [] } = {}) {
  const root = paths.getInstancesRootDir();
  const running = new Set(runningIds);
  if (action === 'orphans') {
    const keep = new Set(knownIds);
    const dirs = (await fsp.readdir(root, { withFileTypes: true })).filter((d) => d.isDirectory() && isValidId(d.name) && !keep.has(d.name) && !running.has(d.name));
    for (const d of dirs) await rm(path.join(root, d.name));
    return { removed: dirs.length };
  }
  if (action === 'logs') {
    const dirs = (await fsp.readdir(root, { withFileTypes: true })).filter((d) => d.isDirectory() && isValidId(d.name));
    for (const d of dirs) {
      await rm(path.join(root, d.name, 'crash-reports'));
      // logs/: se borran los viejos, no el último (lo usa "Ver log").
      const logsDir = path.join(root, d.name, 'logs');
      try {
        for (const f of await fsp.readdir(logsDir)) {
          if (!/latest\.log$/.test(f)) await rm(path.join(logsDir, f));
        }
      } catch (err) {
        // sin logs
      }
    }
    return { ok: true };
  }
  if (action === 'meta') {
    await rm(paths.getMetaCacheDir());
    return { ok: true };
  }
  if (action === 'java') {
    await rm(paths.getRuntimesDir());
    return { ok: true };
  }
  if (action === 'instance-cache' || action === 'instance-all') {
    if (!isValidId(instanceId)) throw new Error('Invalid instance.');
    if (running.has(instanceId)) throw new Error('Close the game first.');
    const dir = path.join(root, instanceId);
    if (action === 'instance-all') await rm(dir);
    else {
      await rm(path.join(dir, '.cache'));
      await rm(path.join(dir, '.active-mods'));
    }
    return { ok: true };
  }
  throw new Error('Unknown action.');
}

// Mueve game/ e instances/ a otra carpeta (otro disco). Copia, verifica que
// llegó todo (cantidad y tamaño) y recién ahí borra lo viejo.
async function moveDataRoot(target, onProgress) {
  const from = getDataRoot();
  const to = path.resolve(target);
  if (path.resolve(from) === to) throw new Error('That is already the current folder.');
  const rel = path.relative(from, to);
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) throw new Error('Choose a folder outside the current one.');

  await fsp.mkdir(to, { recursive: true });
  const probe = path.join(to, `.sgclient-write-test-${process.pid}`);
  await fsp.writeFile(probe, 'ok');
  await fsp.rm(probe, { force: true });

  for (const name of ['game', 'instances']) {
    const dest = path.join(to, name);
    if (fs.existsSync(dest) && (await fsp.readdir(dest)).length) {
      throw new Error(`The folder already has a "${name}" folder. Choose an empty folder.`);
    }
  }

  const parts = ['game', 'instances'].filter((n) => fs.existsSync(path.join(from, n)));
  const totalBytes = (await Promise.all(parts.map((n) => dirSize(path.join(from, n))))).reduce((a, b) => a + b, 0);
  let copied = 0;

  async function copyDir(src, dest) {
    await fsp.mkdir(dest, { recursive: true });
    for (const e of await fsp.readdir(src, { withFileTypes: true })) {
      const s = path.join(src, e.name);
      const d = path.join(dest, e.name);
      if (e.isDirectory()) await copyDir(s, d);
      else if (e.isFile()) {
        await fsp.copyFile(s, d);
        copied += (await fsp.stat(s)).size;
        if (onProgress) onProgress({ copied, totalBytes });
      }
    }
  }

  for (const n of parts) await copyDir(path.join(from, n), path.join(to, n));

  const after = (await Promise.all(parts.map((n) => dirSize(path.join(to, n))))).reduce((a, b) => a + b, 0);
  if (after < totalBytes) throw new Error('The copy is incomplete (not enough space?). Nothing was deleted.');

  const { setDataRoot } = require('./dataLocation');
  setDataRoot(to);
  for (const n of parts) await rm(path.join(from, n)).catch(() => {});
  return { from, to, bytes: totalBytes };
}

module.exports = { dirSize, getUsage, clean, moveDataRoot };
