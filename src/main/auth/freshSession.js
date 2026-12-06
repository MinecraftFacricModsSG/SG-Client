// Mantiene la sesión de Microsoft/Minecraft siempre vigente. Antes vivía
// dentro de launchIpc.js; se sacó acá para que lo usen también las
// funciones de cuenta (skins, capas), que hablan con la API de Minecraft y
// fallaban con 401 si el token ya había vencido.

const { loadSession, saveSession } = require('./tokenStore');
const { silentLogin } = require('./msAuth');
const backendApi = require('../services/backendApi');
const { getHardwareId } = require('../utils/hardwareId');

// Se refresca solo si falta menos de esto para que expire — así nunca se
// usa un token vencido (o a punto de vencer a mitad de operación), sin
// andar refrescando de más en cada clic si el token sigue fresco.
const TOKEN_REFRESH_MARGIN_MS = 10 * 60 * 1000; // 10 minutos

// Si dos operaciones caen casi al mismo tiempo con el token vencido, las dos
// esperan el MISMO refresh en vez de dispararle dos veces a Microsoft (eso sí
// puede gatillar rate limiting de su lado).
let refreshInFlight = null;

async function ensureFreshSession(session) {
  if (!session || !session.msRefreshToken) return session;

  const expiresAt = session.mcExpiresAt || 0;
  const stillFresh = expiresAt - Date.now() > TOKEN_REFRESH_MARGIN_MS;
  if (stillFresh && session.bvToken) return session;

  if (!refreshInFlight) {
    refreshInFlight = (async () => {
      const result = await silentLogin(session.msRefreshToken);
      let backendSession;
      try {
        backendSession = await backendApi.createSession(result.mcAccessToken, getHardwareId());
      } catch (err) {
        if (err.code === 'BANNED') require('./tokenStore').clearSession();
        else saveSession({ msRefreshToken: result.msRefreshToken, mcAccessToken: result.mcAccessToken, mcExpiresAt: result.mcExpiresAt, profile: result.profile });
        throw err;
      }
      // (antes el refresh no mandaba el hwid: el backend no podía chequear el
      // ban por PC en sesiones largas)

      const updatedSession = {
        msRefreshToken: result.msRefreshToken,
        mcAccessToken: result.mcAccessToken,
        mcExpiresAt: result.mcExpiresAt,
        profile: result.profile,
        bvToken: backendSession.token,
        permissions: backendSession.permissions
      };

      saveSession(updatedSession);
      return updatedSession;
    })().finally(() => {
      refreshInFlight = null;
    });
  }

  return refreshInFlight;
}

// Atajo: carga la sesión guardada y la devuelve ya refrescada.
async function getFreshSession() {
  return ensureFreshSession(loadSession());
}

module.exports = { ensureFreshSession, getFreshSession };
