const os = require('os');

function currentOsName() {
  const platform = os.platform();
  if (platform === 'win32') return 'windows';
  if (platform === 'darwin') return 'osx';
  return 'linux';
}

function currentArch() {
  const arch = os.arch();
  if (arch === 'arm64') return 'arm64';
  if (arch === 'ia32') return 'x86';
  return 'x64';
}

// El formato de "rules" de Mojang: una lista de
// { action: allow|disallow, os?: {name, arch}, features?: {...} }.
// Se evalúan en orden y la última que matchea gana. Si no hay rules, se
// permite siempre. "features" son cosas como demo de usuario o quick-play,
// que nunca activamos, así que cualquier regla que las pida queda excluida
// por defecto (que es el comportamiento correcto de un launcher normal).
function rulesAllow(rules, activeFeatures = {}) {
  if (!rules || rules.length === 0) return true;

  let allowed = false;

  for (const rule of rules) {
    let matches = true;

    if (rule.os) {
      if (rule.os.name && rule.os.name !== currentOsName()) matches = false;
      if (rule.os.arch && rule.os.arch !== currentArch()) matches = false;
    }

    if (rule.features) {
      for (const [key, expectedValue] of Object.entries(rule.features)) {
        if (Boolean(activeFeatures[key]) !== Boolean(expectedValue)) matches = false;
      }
    }

    if (matches) allowed = rule.action === 'allow';
  }

  return allowed;
}

module.exports = { currentOsName, currentArch, rulesAllow };
