// Tiempo jugado por instancia (local, por PC). Se guarda al cerrar el juego.
const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const { isValidId } = require('../utils/safePath');

let cache = null;

function filePath() {
  return path.join(app.getPath('userData'), 'playtime.json');
}

function load() {
  if (cache) return cache;
  try {
    const data = JSON.parse(fs.readFileSync(filePath(), 'utf-8'));
    cache = data && typeof data === 'object' ? data : {};
  } catch (err) {
    cache = {};
  }
  return cache;
}

function save() {
  const tmp = `${filePath()}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(cache));
    fs.renameSync(tmp, filePath());
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch (_) { /* nada */ }
  }
}

function recordSession(instanceId, startedAt, endedAt = Date.now()) {
  if (!isValidId(instanceId)) return;
  const ms = Math.max(0, endedAt - startedAt);
  // Sesiones de menos de 10 s son crashes al arrancar: no cuentan.
  if (ms < 10000) return;
  const data = load();
  const entry = data[instanceId] || { totalMs: 0, sessions: 0, lastPlayedAt: 0 };
  entry.totalMs += ms;
  entry.sessions += 1;
  entry.lastPlayedAt = endedAt;
  data[instanceId] = entry;
  save();
}

function getPlaytime(instanceId) {
  const entry = load()[instanceId];
  return entry ? { ...entry } : { totalMs: 0, sessions: 0, lastPlayedAt: 0 };
}

module.exports = { recordSession, getPlaytime };
