// Guarda las instancias en un JSON local dentro de userData. Las funciones
// están separadas a propósito (listInstances, createInstance, etc.) para que
// cuando montemos el backend en Pterodactyl, solo haya que cambiar el
// contenido de estas funciones por llamadas fetch() a la API, sin tocar el
// resto de la app (IPC y renderer quedan iguales).

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { app, shell } = require('electron');
const { assertId } = require('../utils/safePath');
const { getLoader } = require('../launcher/loaders');

function getStorePath() {
  return path.join(app.getPath('userData'), 'instances.json');
}

function getInstancesRootDir() {
  const dir = path.join(require('../utils/dataLocation').getDataRoot(), 'instances');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function readAll() {
  const storePath = getStorePath();
  if (!fs.existsSync(storePath)) return [];

  try {
    return JSON.parse(fs.readFileSync(storePath, 'utf-8'));
  } catch (err) {
    return [];
  }
}

function writeAll(instances) {
  fs.writeFileSync(getStorePath(), JSON.stringify(instances, null, 2), 'utf-8');
}

function listInstances() {
  return readAll();
}

function getInstance(id) {
  return readAll().find((instance) => instance.id === id) || null;
}

function createInstance(data) {
  const instances = readAll();
  const id = crypto.randomUUID();

  const instance = {
    id,
    displayName: data.displayName,
    description: data.description || '',
    mcVersion: data.mcVersion,
    ...getLoader(data),
    fabricVersion: getLoader(data).loader === 'fabric' ? getLoader(data).loaderVersion : '',
    icon: data.icon || null,
    thumbnail: data.thumbnail || null,
    isPublic: !!data.isPublic,
    archived: !!data.archived,
    encrypted: !!data.encrypted,
    createdAt: Date.now()
  };

  instances.push(instance);
  writeAll(instances);

  const instanceDir = path.join(getInstancesRootDir(), assertId(id, 'instance id'));
  if (!fs.existsSync(instanceDir)) fs.mkdirSync(instanceDir, { recursive: true });

  return instance;
}

function updateInstance(id, data) {
  const instances = readAll();
  const idx = instances.findIndex((instance) => instance.id === id);
  if (idx === -1) throw new Error('The instance does not exist.');

  const updated = { ...instances[idx], ...data, id };
  const metadata = getLoader(updated);
  instances[idx] = { ...updated, ...metadata, fabricVersion: metadata.loader === 'fabric' ? metadata.loaderVersion : '' };
  writeAll(instances);
  return instances[idx];
}

function deleteInstance(id) {
  const instances = readAll().filter((instance) => instance.id !== id);
  writeAll(instances);

  const instanceDir = path.join(getInstancesRootDir(), assertId(id, 'instance id'));
  if (fs.existsSync(instanceDir)) fs.rmSync(instanceDir, { recursive: true, force: true });
}

function cloneInstance(id) {
  const original = getInstance(id);
  if (!original) throw new Error('The instance does not exist.');

  return createInstance({
    ...original,
    displayName: `${original.displayName} (copia)`
  });
}

function openInstanceFolder(id) {
  const dir = path.join(getInstancesRootDir(), assertId(id, 'instance id'));
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  shell.openPath(dir);
}

module.exports = {
  listInstances,
  getInstance,
  createInstance,
  updateInstance,
  deleteInstance,
  cloneInstance,
  openInstanceFolder,
  getInstancesRootDir
};
