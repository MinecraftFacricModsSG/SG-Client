// Discord Rich Presence, implementado hablando directo el protocolo IPC de
// Discord (evita depender de paquetes como "discord-rpc" que llevan años sin
// mantenimiento). Si Discord no está corriendo, todo esto falla en silencio
// — nunca debe romper el launcher ni el lanzamiento del juego por esto.
//
// Protocolo: un socket local (named pipe en Windows, unix socket en
// mac/Linux) donde cada mensaje es [4 bytes opcode LE][4 bytes largo LE]
// [JSON en utf8]. Se hace un handshake con el client_id, Discord responde
// con un DISPATCH "READY" por el mismo socket, y recién ahí se le puede
// mandar SET_ACTIVITY con confianza de que va a hacer algo.
//
// BUG que tenía la versión anterior (además del de connect()/Promise que ya
// se había arreglado): nunca se leía nada del socket. Se mandaba el
// handshake y, sin esperar ninguna confirmación, se mandaba SET_ACTIVITY
// enseguida — si Discord tardaba lo más mínimo en procesar el handshake (o
// lo rechazaba, ej. client_id inválido), ese SET_ACTIVITY se perdía y no
// había ningún log de nada, así que parecía que "no hacía nada" sin forma
// de saber por qué. Ahora se espera el READY antes de mandar actividad, y
// TODO se loguea con appLogger — si vuelve a fallar, el motivo real va a
// estar en app.log.

const net = require('net');
const crypto = require('crypto');
const { DISCORD_CLIENT_ID } = require('./config');

let log = () => {};
try {
  // Import perezoso para evitar dependencia circular si algo cambia de
  // orden más adelante — appLogger no depende de esto, así que en la
  // práctica siempre está disponible, pero por las dudas.
  ({ log } = require('./appLogger'));
} catch (err) {
  // Si ni el logger está disponible, seguimos en silencio.
}

const OP_HANDSHAKE = 0;
const OP_FRAME = 1;
const CONNECT_TIMEOUT_MS = 2000;
const READY_TIMEOUT_MS = 3000;

let socket = null;
let connectPromise = null;
let recvBuffer = Buffer.alloc(0);
let pendingReady = null; // { resolve, reject } de la promesa que espera el READY

function isConfigured() {
  return !!DISCORD_CLIENT_ID && DISCORD_CLIENT_ID !== 'YOUR_DISCORD_CLIENT_ID';
}

function getPipePath(id) {
  if (process.platform === 'win32') {
    return `\\\\.\\pipe\\discord-ipc-${id}`;
  }
  const base = process.env.XDG_RUNTIME_DIR || process.env.TMPDIR || process.env.TMP || process.env.TEMP || '/tmp';
  return `${base.replace(/\/$/, '')}/discord-ipc-${id}`;
}

function encodeMessage(opcode, payload) {
  const json = Buffer.from(JSON.stringify(payload), 'utf8');
  const header = Buffer.alloc(8);
  header.writeInt32LE(opcode, 0);
  header.writeInt32LE(json.length, 4);
  return Buffer.concat([header, json]);
}

// El socket puede entregar los datos partidos en varios pedazos (o varios
// mensajes pegados en un mismo pedazo) — hay que acumular en un buffer y
// sacar mensajes completos de a uno, usando el largo que viene en el header.
function handleIncomingData(chunk) {
  recvBuffer = Buffer.concat([recvBuffer, chunk]);

  while (recvBuffer.length >= 8) {
    const opcode = recvBuffer.readInt32LE(0);
    const length = recvBuffer.readInt32LE(4);
    if (recvBuffer.length < 8 + length) break; // falta el resto del mensaje, esperamos más data

    const jsonSlice = recvBuffer.subarray(8, 8 + length);
    recvBuffer = recvBuffer.subarray(8 + length);

    let payload = null;
    try {
      payload = JSON.parse(jsonSlice.toString('utf8'));
    } catch (err) {
      log(`Discord RPC: mensaje no parseable (opcode ${opcode}).`);
      continue;
    }

    handleMessage(opcode, payload);
  }
}

function handleMessage(opcode, payload) {
  if (opcode !== OP_FRAME) return;

  if (payload.evt === 'ERROR') {
    log(`Discord RPC: Discord devolvió un error — ${payload.data && payload.data.message}`);
    if (pendingReady) {
      pendingReady.reject(new Error(payload.data && payload.data.message || 'Discord RPC error.'));
      pendingReady = null;
    }
    return;
  }

  if (payload.evt === 'READY') {
    log('Discord RPC: READY recibido, la conexión ya está lista para mandar actividad.');
    if (pendingReady) {
      pendingReady.resolve();
      pendingReady = null;
    }
  }
}

// Prueba discord-ipc-0 a discord-ipc-9 en orden hasta que uno conecte (así
// es como Discord expone el socket — el número exacto varía según cuántas
// otras apps ya estén habladas con Discord al mismo tiempo).
function tryOnePipe(pipeIndex) {
  return new Promise((resolve, reject) => {
    if (pipeIndex > 9) {
      reject(new Error('No se encontró el socket de Discord (¿no está corriendo?).'));
      return;
    }

    const s = net.createConnection(getPipePath(pipeIndex));
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      s.destroy();
      tryOnePipe(pipeIndex + 1).then(resolve, reject);
    }, CONNECT_TIMEOUT_MS);

    s.once('connect', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(s);
    });

    s.once('error', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      s.destroy();
      tryOnePipe(pipeIndex + 1).then(resolve, reject);
    });
  });
}

// Devuelve una Promise que resuelve solo cuando el socket está conectado, el
// handshake fue mandado, Y Discord ya contestó READY (o pasaron
// READY_TIMEOUT_MS sin respuesta, en cuyo caso se manda igual "a ciegas" en
// vez de bloquear para siempre — mejor que nunca funcione a que se cuelgue
// silenciosamente cada partida). Si ya hay una conexión en curso o
// establecida, todos comparten la misma promesa/socket en vez de abrir
// varias conexiones a la vez.
function connect() {
  if (!isConfigured()) return Promise.reject(new Error('DISCORD_CLIENT_ID no configurado.'));
  if (socket && !socket.destroyed) return Promise.resolve(socket);

  if (!connectPromise) {
    connectPromise = tryOnePipe(0)
      .then((s) => {
        socket = s;
        recvBuffer = Buffer.alloc(0);

        socket.on('data', handleIncomingData);
        socket.on('close', () => {
          log('Discord RPC: socket cerrado.');
          socket = null;
        });
        socket.on('error', (err) => {
          log(`Discord RPC: error de socket — ${err.message}`);
        });

        log('Discord RPC: conectado, mandando handshake...');
        socket.write(encodeMessage(OP_HANDSHAKE, { v: 1, client_id: DISCORD_CLIENT_ID }));

        return new Promise((resolve) => {
          pendingReady = { resolve: () => resolve(socket), reject: () => resolve(socket) };

          setTimeout(() => {
            if (!pendingReady) return;
            log('Discord RPC: no llegó READY a tiempo, mandando actividad igual.');
            pendingReady.resolve();
            pendingReady = null;
          }, READY_TIMEOUT_MS);
        });
      })
      .catch((err) => {
        log(`Discord RPC: no se pudo conectar — ${err.message}`);
        throw err;
      })
      .finally(() => {
        connectPromise = null;
      });
  }

  return connectPromise;
}

async function setActivity({ details, state, startedAt }) {
  try {
    const s = await connect();

    const payload = {
      cmd: 'SET_ACTIVITY',
      args: {
        pid: process.pid,
        activity: {
          details,
          state,
          timestamps: startedAt ? { start: Math.floor(startedAt / 1000) } : undefined,
          assets: { large_image: 'logo', large_text: 'SG-Client' }
        }
      },
      nonce: crypto.randomUUID()
    };

    s.write(encodeMessage(OP_FRAME, payload));
    log(`Discord RPC: actividad mandada — details="${details}" state="${state}"`);
  } catch (err) {
    // Silencioso a propósito para quien juega (nunca debe tumbar nada más),
    // pero SÍ queda en app.log para poder diagnosticarlo.
    log(`Discord RPC: setActivity falló — ${err.message}`);
  }
}

async function clearActivity() {
  if (!socket || socket.destroyed) return;

  try {
    socket.write(encodeMessage(OP_FRAME, {
      cmd: 'SET_ACTIVITY',
      args: { pid: process.pid, activity: null },
      nonce: crypto.randomUUID()
    }));
  } catch (err) {
    log(`Discord RPC: clearActivity falló — ${err.message}`);
  }
}

module.exports = { setActivity, clearActivity };
