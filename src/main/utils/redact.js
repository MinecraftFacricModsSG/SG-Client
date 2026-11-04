// Tapa datos sensibles antes de que lleguen a un log, a la consola de la app
// o al portapapeles. Los logs se comparten con frecuencia ("pásame tu log"),
// y antes el comando de Java completo —con el accessToken de Minecraft— se
// escribía tal cual en el archivo.

const MASK = '********';

// Argumentos de línea de comandos cuyo valor es un secreto.
const SECRET_ARGS = new Set(['--accessToken', '--session', '--xuid', '--clientId']);

// Recibe el array de argumentos y devuelve una copia con los secretos tapados.
function redactArgs(args) {
  const out = [];
  for (let i = 0; i < args.length; i += 1) {
    out.push(args[i]);
    if (SECRET_ARGS.has(args[i]) && i + 1 < args.length) {
      out.push(MASK);
      i += 1;
    }
  }
  return out;
}

// Para texto libre: tokens en cabeceras, argumentos pegados en una línea, JWT.
function redactText(text) {
  return String(text)
    .replace(/(--(?:accessToken|session|xuid|clientId)[ =])\S+/g, `$1${MASK}`)
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi, `$1${MASK}`)
    .replace(/((?:access_?token|refresh_?token|mcAccessToken|bvToken)["']?\s*[:=]\s*["']?)[A-Za-z0-9._~+/=-]{12,}/gi, `$1${MASK}`)
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, MASK);
}

module.exports = { redactArgs, redactText, MASK };
