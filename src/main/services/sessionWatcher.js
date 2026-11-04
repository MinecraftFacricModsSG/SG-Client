// Mientras hay una sesión abierta, revisamos cada tanto contra el backend
// que el token siga siendo válido. Antes de esto, si te baneaban a mitad
// de sesión seguías jugando tranquilo hasta que cerraras y reabrieras el
// launcher (el ban solo se chequeaba en el login) -- con esto se corta al
// toque, en la próxima vuelta del intervalo.

const backendApi = require('./backendApi');
const { loadSession, clearSession } = require('../auth/tokenStore');

const CHECK_INTERVAL_MS = 60 * 1000;

let timer = null;

function startSessionWatcher(getWindow) {
  if (timer) return; // ya está corriendo, no duplicar

  timer = setInterval(async () => {
    const session = loadSession();
    if (!session || !session.bvToken) return; // no hay sesión activa, nada que chequear

    try {
      await backendApi.verifySession(session.bvToken);
    } catch (err) {
      if (err.code !== 'BANNED') return; // error de red u otra cosa transitoria: no es un ban, lo dejamos seguir

      clearSession();
      const win = getWindow();
      if (win && !win.isDestroyed()) {
        win.webContents.send('auth:banned', { reason: err.reason || null });
      }
    }
  }, CHECK_INTERVAL_MS);
}

function stopSessionWatcher() {
  if (timer) clearInterval(timer);
  timer = null;
}

module.exports = { startSessionWatcher, stopSessionWatcher };
