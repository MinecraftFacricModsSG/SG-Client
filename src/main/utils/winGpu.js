// Forzar la GPU dedicada en laptops (Windows).
//
// En portátiles con gráfica híbrida (Intel + NVIDIA/AMD), Windows a veces corre
// Java en la gráfica integrada y el juego va a 20 FPS. Marcando el ejecutable
// de Java como "Alto rendimiento" en las preferencias de gráficos de Windows,
// el sistema usa la dedicada. Es exactamente lo que se hace a mano en
// Configuración > Sistema > Pantalla > Gráficos, pero automático.
//
// Solo se escribe HKEY_CURRENT_USER (no necesita admin) y solo agrega una
// entrada por cada javaw.exe; no cambia nada global del sistema.

const { execFile } = require('child_process');

// Los argumentos de `reg add`. Separado para poder testearlo sin tocar el
// registro de verdad. value = ruta del exe, data = "GpuPreference=2;" (2 = alto
// rendimiento; 1 sería ahorro de energía).
function gpuPrefArgs(exePath) {
  return [
    'add', 'HKCU\\Software\\Microsoft\\DirectX\\UserGpuPreferences',
    '/v', exePath,
    '/t', 'REG_SZ',
    '/d', 'GpuPreference=2;',
    '/f'
  ];
}

// Marca el ejecutable como "alto rendimiento". Best effort: si falla (p. ej.
// reg.exe no disponible), devuelve false y el juego igual se abre.
function setHighPerformanceGpu(exePath) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32' || !exePath) return resolve(false);
    try {
      execFile('reg', gpuPrefArgs(exePath), { windowsHide: true }, (err) => resolve(!err));
    } catch (err) {
      resolve(false);
    }
  });
}

module.exports = { setHighPerformanceGpu, gpuPrefArgs };
