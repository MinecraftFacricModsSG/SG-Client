const fs = require('fs');
const path = require('path');

// Minecraft escribe sus propios crash reports acá, dentro del game_directory
// (que en SG-Client es la carpeta de la instancia) -- no hay que configurar
// nada especial, el juego ya los genera solo cuando revienta feo.
function getCrashReportsDir(instanceDir) {
  return path.join(instanceDir, 'crash-reports');
}

// Busca el .txt más reciente en crash-reports/, y opcionalmente descarta
// cualquiera de ANTES de este lanzamiento (sinceTimestamp) -- así no
// confundimos un crash viejo que el jugador nunca borró con el de ahora.
function findLatestCrashReport(instanceDir, sinceTimestamp) {
  const dir = getCrashReportsDir(instanceDir);

  let entries;
  try {
    entries = fs.readdirSync(dir);
  } catch (err) {
    return null;
  }

  const candidates = entries
    .filter((name) => name.toLowerCase().endsWith('.txt'))
    .map((name) => {
      const fullPath = path.join(dir, name);
      try {
        return { fullPath, mtimeMs: fs.statSync(fullPath).mtimeMs };
      } catch (err) {
        return null;
      }
    })
    .filter((c) => c && (!sinceTimestamp || c.mtimeMs >= sinceTimestamp));

  if (!candidates.length) return null;

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return candidates[0].fullPath;
}

// Saca la línea "Description: ..." del reporte -- es el resumen corto que
// Minecraft ya genera (ej: "Rendering overlay", "Ticking entity", "Watching
// Level"). Si el archivo tiene un formato raro (algún mod pisa el formato
// normal del crash report) y no la encuentra, devuelve null y el que llama
// cae a un mensaje genérico con el exit code.
function extractCrashReason(crashReportPath) {
  try {
    const content = fs.readFileSync(crashReportPath, 'utf-8');
    const match = content.match(/^Description:\s*(.+)$/m);
    return match ? match[1].trim() : null;
  } catch (err) {
    return null;
  }
}

module.exports = { getCrashReportsDir, findLatestCrashReport, extractCrashReason };
