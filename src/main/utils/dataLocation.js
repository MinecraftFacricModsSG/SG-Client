// Dónde viven los datos pesados del juego (game/ + instances/). Por defecto en
// userData (%APPDATA%\SG-Client), pero el jugador lo puede mover a otro disco
// desde Ajustes. La elección se guarda en userData/location.json (que nunca
// se mueve, así el launcher siempre sabe dónde buscar).

const fs = require('fs');
const path = require('path');
const { app } = require('electron');

let cached = null;

function locationFile() {
  return path.join(app.getPath('userData'), 'location.json');
}

function getDataRoot() {
  if (cached) return cached;
  let root = app.getPath('userData');
  try {
    const saved = JSON.parse(fs.readFileSync(locationFile(), 'utf-8'));
    if (saved && typeof saved.dataDir === 'string' && path.isAbsolute(saved.dataDir) && fs.existsSync(saved.dataDir)) {
      root = saved.dataDir;
    }
  } catch (err) {
    // sin archivo: ubicación por defecto
  }
  cached = root;
  return cached;
}

function setDataRoot(dir) {
  const isDefault = path.resolve(dir) === path.resolve(app.getPath('userData'));
  if (isDefault) fs.rmSync(locationFile(), { force: true });
  else fs.writeFileSync(locationFile(), JSON.stringify({ dataDir: path.resolve(dir) }));
  cached = path.resolve(dir);
}

function isDefaultRoot() {
  return path.resolve(getDataRoot()) === path.resolve(app.getPath('userData'));
}

module.exports = { getDataRoot, setDataRoot, isDefaultRoot };
