// Estructura de carpetas del juego:
//
// <carpeta de datos>/   (userData por defecto; se puede mover en Ajustes)
//   game/                 <- compartido entre TODAS las instancias (vanilla)
//     versions/<mcVersion>/<mcVersion>.jar
//     libraries/<...>.jar
//     assets/objects/<hash prefix>/<hash>
//   instances/<instanceId>/
//     mods/                <- lo que baja del manifiesto del backend
//     natives/              <- se limpia en cada lanzamiento
//     saves/, config/, etc <- lo genera el propio Minecraft al jugar

const path = require('path');
const fs = require('fs');
const { assertId } = require('../utils/safePath');
const { getDataRoot } = require('../utils/dataLocation');

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function getGameRoot() {
  return ensureDir(path.join(getDataRoot(), 'game'));
}

function getVersionsDir() {
  return ensureDir(path.join(getGameRoot(), 'versions'));
}

function getLibrariesDir() {
  return ensureDir(path.join(getGameRoot(), 'libraries'));
}

function getAssetsDir() {
  return ensureDir(path.join(getGameRoot(), 'assets'));
}

function getAssetsObjectsDir() {
  return ensureDir(path.join(getAssetsDir(), 'objects'));
}

function getInstancesRootDir() {
  return ensureDir(path.join(getDataRoot(), 'instances'));
}

// El id viene del renderer/backend: se valida SIEMPRE antes de armar la ruta
// (un "../.." acá dejaría borrar o escribir fuera de instances/).
function getInstanceDir(instanceId) {
  assertId(instanceId, 'instance id');
  return ensureDir(path.join(getInstancesRootDir(), instanceId));
}

function getInstanceModsDir(instanceId) {
  return ensureDir(path.join(getInstanceDir(instanceId), 'mods'));
}

function getInstanceNativesDir(instanceId) {
  return ensureDir(path.join(getInstanceDir(instanceId), 'natives'));
}

// Caché compartida (version JSONs, índice de archivos verificados, Java).
function getMetaCacheDir() {
  return ensureDir(path.join(getGameRoot(), 'meta'));
}

function getRuntimesDir() {
  return ensureDir(path.join(getGameRoot(), 'runtimes'));
}

function getInstanceLogsDir(instanceId) {
  return ensureDir(path.join(getInstanceDir(instanceId), 'logs'));
}

// Log del LAUNCHER para esta instancia (fases del lanzamiento + todo lo que
// imprime Java). Se llama distinto a "latest.log" a propósito: ese nombre lo
// usa Minecraft mismo en esta misma carpeta, y pisarse el archivo (en
// Windows, con el archivo abierto por los dos) rompía la rotación de logs
// del juego.
function getInstanceLatestLogPath(instanceId) {
  return path.join(getInstanceLogsDir(instanceId), 'sgclient-latest.log');
}

// El log propio de Minecraft (lo escribe el juego).
function getInstanceGameLogPath(instanceId) {
  return path.join(getInstanceLogsDir(instanceId), 'latest.log');
}

module.exports = {
  getGameRoot,
  getVersionsDir,
  getLibrariesDir,
  getAssetsDir,
  getAssetsObjectsDir,
  getInstancesRootDir,
  getInstanceDir,
  getInstanceModsDir,
  getInstanceNativesDir,
  getInstanceLogsDir,
  getInstanceLatestLogPath,
  getInstanceGameLogPath,
  getMetaCacheDir,
  getRuntimesDir
};
