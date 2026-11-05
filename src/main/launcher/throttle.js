// Límite de velocidad de descarga GLOBAL (todas las descargas juntas: juego,
// mods, Java, Modrinth). Se configura en Ajustes (Mbps, 0 = sin límite), para
// no matar el internet mientras transmites o estás en llamada.
//
// Token bucket: cada chunk "gasta" bytes del balde; si no alcanza, espera.

const { Transform } = require('stream');

let bytesPerSec = 0; // 0 = sin límite
let tokens = 0;
let last = Date.now();

function setLimitMbps(mbps) {
  const n = Number(mbps) || 0;
  bytesPerSec = n > 0 ? Math.round((n * 1000 * 1000) / 8) : 0;
  tokens = bytesPerSec; // arranca con 1 s de "crédito"
  last = Date.now();
}

function refill() {
  const now = Date.now();
  tokens = Math.min(bytesPerSec, tokens + ((now - last) / 1000) * bytesPerSec);
  last = now;
}

async function take(bytes) {
  if (!bytesPerSec) return;
  let remaining = bytes;
  while (remaining > 0) {
    refill();
    if (tokens >= 1) {
      const used = Math.min(tokens, remaining);
      tokens -= used;
      remaining -= used;
      if (remaining <= 0) return;
    }
    const wait = Math.max(5, Math.ceil((Math.min(remaining, bytesPerSec) / bytesPerSec) * 1000));
    await new Promise((r) => setTimeout(r, Math.min(wait, 250)));
  }
}

function createThrottle() {
  return new Transform({
    transform(chunk, _enc, cb) {
      if (!bytesPerSec) return cb(null, chunk);
      take(chunk.length).then(() => cb(null, chunk), cb);
    }
  });
}

// Lee un Response de fetch respetando el límite (para los que necesitan el buffer entero).
async function readBody(res) {
  const { Readable } = require('stream');
  const chunks = [];
  const stream = Readable.fromWeb(res.body);
  for await (const chunk of stream) {
    await take(chunk.length);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

module.exports = { setLimitMbps, createThrottle, readBody, take, getLimitBytesPerSec: () => bytesPerSec };
