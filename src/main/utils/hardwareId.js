// Un username de Minecraft se puede cambiar, y una cuenta nueva es gratis
// de crear -- esto genera un identificador estable de la PC (no perfecto,
// no es anti-cheat de nivel kernel, pero alcanza para frenar el caso común
// de "me banean y entro con otra cuenta desde la misma compu"). Se manda
// en cada login junto con el username; el backend lo guarda la primera vez
// y lo usa para banear por hardware además de por cuenta.

const os = require('os');
const crypto = require('crypto');

function getPrimaryMac() {
  const interfaces = os.networkInterfaces();

  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name] || []) {
      if (!iface.internal && iface.mac && iface.mac !== '00:00:00:00:00:00') {
        return iface.mac;
      }
    }
  }

  return '';
}

// Se calcula una sola vez por ejecución (es estable y se manda en cada login).
// OJO: el algoritmo es el MISMO que el de BVClient a propósito -- si los dos
// launchers usan el mismo backend, los baneos por PC siguen valiendo.
let cachedId = null;

function getHardwareId() {
  if (cachedId) return cachedId;
  const cpuModel = (os.cpus()[0] && os.cpus()[0].model) || '';

  const raw = [os.hostname(), os.platform(), os.arch(), cpuModel, getPrimaryMac()].join('|');

  cachedId = crypto.createHash('sha256').update(raw).digest('hex');
  return cachedId;
}

module.exports = { getHardwareId };
