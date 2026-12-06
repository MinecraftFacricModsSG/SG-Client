// Bloquea trampas: si un jugador mete en su instancia un xray, un freecam o un
// cliente de hacks (Wurst, Meteor, Impact, Baritone...), el launcher lo detecta
// ANTES de abrir el juego, no lo deja entrar y avisa al staff.
//
// Cómo detecta (todo local, sin ejecutar el jar):
//   - por nombre de archivo (x-ray.jar, freecam-1.2.jar...)
//   - por el modId/nombre real adentro del fabric.mod.json
//
// Solo revisa jars que el jugador agregó por su cuenta — los mods oficiales de
// la instancia (los que bajó del backend) se saltan por nombre.

const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');
const {readModInfo} = require('../utils/modInfo');

// Cada regla: patrón (regex) + etiqueta legible. Se prueba contra el nombre de
// archivo Y contra el modId/nombre interno.
const RULES = [
  { re: /x[\s_-]?ray/i, label: 'X-Ray' },
  { re: /\bfree[\s_-]?cam\b/i, label: 'Freecam' },
  { re: /\bwurst\b/i, label: 'Wurst' },
  { re: /meteor[\s_-]?client/i, label: 'Meteor Client' },
  { re: /\bimpact(client)?\b/i, label: 'Impact' },
  { re: /\baristois\b/i, label: 'Aristois' },
  { re: /\bbaritone\b/i, label: 'Baritone' },
  { re: /seed[\s_-]?cracker/i, label: 'SeedCracker' },
  { re: /kill[\s_-]?aura/i, label: 'KillAura' },
  { re: /\baimbot\b/i, label: 'Aimbot' },
  { re: /auto[\s_-]?crystal/i, label: 'AutoCrystal' },
  { re: /\bnofall\b/i, label: 'NoFall' },
  { re: /\bfly[\s_-]?hack|hack[\s_-]?fly\b/i, label: 'Fly hack' },
  { re: /\bnuker\b/i, label: 'Nuker' },
  { re: /\bbhop\b|bunny[\s_-]?hop/i, label: 'Bhop' },
  { re: /\bautofish(er)?\b/i, label: 'AutoFish' }
];

// modIds exactos de clientes/mods conocidos (más fiable que el nombre suelto).
const BANNED_IDS = new Set([
  'xray', 'xraymod', 'simplexray', 'freecam', 'wurst', 'meteor-client', 'meteorclient',
  'impact', 'aristois', 'baritone', 'seedcracker', 'seedcrackerx', 'killaura',
  'autocrystal', 'nofall', 'nuker', 'autofish'
]);

function matchText(text) {
  if (!text) return null;
  for (const rule of RULES) {
    if (rule.re.test(text)) return rule.label;
  }
  return null;
}

// Lee modId y nombre del jar sin ejecutarlo. Best effort.
function readJarIdentity(jarPath) {
  try {
    const zip = new AdmZip(jarPath);
    const entry = zip.getEntry('fabric.mod.json') || zip.getEntry('quilt.mod.json');
    if (!entry) { const info=readModInfo(jarPath); return info ? {id: String(info.modId).toLowerCase(),name: info.name} : {}; }
    const json = JSON.parse(entry.getData().toString('utf-8').replace(/^﻿/, ''));
    const root = json.quilt_loader || json;
    const meta = (json.quilt_loader && json.quilt_loader.metadata) || json;
    return { id: String(root.id || '').toLowerCase(), name: String(meta.name || '') };
  } catch (err) {
    return {};
  }
}

function inspectJar(jarPath) {
  const base = path.basename(jarPath);
  // 1) por nombre de archivo
  const byName = matchText(base);
  if (byName) return byName;
  // 2) por metadata interna
  const { id, name } = readJarIdentity(jarPath);
  if (id && BANNED_IDS.has(id)) return name || id;
  return matchText(id) || matchText(name);
}

// Revisa las carpetas de mods de una instancia y devuelve los prohibidos.
//   knownModFiles: Set de nombres de archivo que el launcher colocó (oficiales).
// Devuelve [{ file, label }].
function scanForBannedMods(dirs, knownModFiles = new Set()) {
  const found = [];
  const seen = new Set();
  for (const dir of dirs) {
    let entries = [];
    try {
      entries = fs.readdirSync(dir);
    } catch (err) {
      continue;
    }
    for (const name of entries) {
      if (!/\.jar$/i.test(name)) continue;
      if (knownModFiles.has(name) || seen.has(name)) continue;
      seen.add(name);
      const label = inspectJar(path.join(dir, name));
      if (label) found.push({ file: name, label });
    }
  }
  return found;
}

module.exports = { scanForBannedMods, inspectJar, matchText };
