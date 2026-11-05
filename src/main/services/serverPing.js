// Estado de un servidor de Minecraft (Java) con el protocolo "Server List Ping",
// igual que la lista de servidores del juego: online, jugadores, versión,
// MOTD y ping. Soporta registros SRV (_minecraft._tcp) como el juego.

const net = require('net');
const dns = require('dns').promises;

const CACHE_MS = 15000;
const cache = new Map(); // address -> { at, result }

function writeVarInt(value) {
  const bytes = [];
  let v = value >>> 0;
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v !== 0) b |= 0x80;
    bytes.push(b);
  } while (v !== 0);
  return Buffer.from(bytes);
}

// Devuelve { value, size } o null si faltan bytes.
function readVarInt(buf, offset = 0) {
  let result = 0;
  let shift = 0;
  let pos = offset;
  while (pos < buf.length) {
    const b = buf[pos++];
    result |= (b & 0x7f) << shift;
    if (!(b & 0x80)) return { value: result, size: pos - offset };
    shift += 7;
    if (shift > 35) throw new Error('VarInt too big');
  }
  return null;
}

function packet(id, payload) {
  const body = Buffer.concat([writeVarInt(id), payload]);
  return Buffer.concat([writeVarInt(body.length), body]);
}

function mcString(s) {
  const b = Buffer.from(s, 'utf-8');
  return Buffer.concat([writeVarInt(b.length), b]);
}

function parseAddress(address) {
  const raw = String(address || '').trim();
  const m = raw.match(/^\[?([^\]]+?)\]?(?::(\d{1,5}))?$/);
  if (!m) throw new Error('Invalid server address.');
  return { host: m[1], port: m[2] ? parseInt(m[2], 10) : null };
}

// Texto plano de un "chat component" (descripción/MOTD), sin códigos de color §.
function chatToText(node) {
  if (node == null) return '';
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(chatToText).join('');
  let out = typeof node.text === 'string' ? node.text : '';
  if (Array.isArray(node.extra)) out += node.extra.map(chatToText).join('');
  return out;
}

const stripCodes = (s) => String(s).replace(/§[0-9a-fk-or]/gi, '');

async function resolveTarget(host, port) {
  if (port) return { host, port };
  if (net.isIP(host)) return { host, port: 25565 };
  try {
    const records = await dns.resolveSrv(`_minecraft._tcp.${host}`);
    if (records.length) {
      records.sort((a, b) => a.priority - b.priority || b.weight - a.weight);
      return { host: records[0].name, port: records[0].port, srv: true };
    }
  } catch (err) {
    // sin SRV: puerto por defecto
  }
  return { host, port: 25565 };
}

function query(host, port, handshakeHost, handshakePort, timeoutMs) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    let buffer = Buffer.alloc(0);
    let status = null;
    let pingSentAt = 0;
    const startedAt = Date.now();
    let settled = false;

    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (err) reject(err);
      else resolve(value);
    };
    const timer = setTimeout(() => finish(new Error('Timed out')), timeoutMs);

    socket.on('connect', () => {
      const handshake = Buffer.concat([
        writeVarInt(767), // protocolo 1.21 (para el estado da igual)
        mcString(handshakeHost),
        Buffer.from([(handshakePort >> 8) & 0xff, handshakePort & 0xff]),
        writeVarInt(1) // estado: status
      ]);
      socket.write(Buffer.concat([packet(0x00, handshake), packet(0x00, Buffer.alloc(0))]));
    });

    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length > 4 * 1024 * 1024) return finish(new Error('Response too large'));
      for (;;) {
        const len = readVarInt(buffer, 0);
        if (!len || buffer.length < len.size + len.value) return;
        const frame = buffer.subarray(len.size, len.size + len.value);
        buffer = buffer.subarray(len.size + len.value);
        const id = readVarInt(frame, 0);
        if (!id) return finish(new Error('Bad packet'));
        const body = frame.subarray(id.size);

        if (id.value === 0x00 && !status) {
          const strLen = readVarInt(body, 0);
          const json = body.subarray(strLen.size, strLen.size + strLen.value).toString('utf-8');
          status = JSON.parse(json);
          const statusMs = Date.now() - startedAt;
          // Ping real (paquete 0x01); si el server no contesta, se usa el tiempo del status.
          pingSentAt = Date.now();
          const payload = Buffer.alloc(8);
          payload.writeBigInt64BE(BigInt(pingSentAt));
          socket.write(packet(0x01, payload));
          setTimeout(() => finish(null, { status, ping: statusMs }), 1500);
        } else if (id.value === 0x01 && status) {
          finish(null, { status, ping: Date.now() - pingSentAt });
        }
      }
    });

    socket.on('error', (err) => finish(err));
    socket.on('close', () => {
      if (status) finish(null, { status, ping: Date.now() - startedAt });
      else finish(new Error('Connection closed'));
    });
  });
}

async function pingServer(address, { timeoutMs = 5000, useCache = true } = {}) {
  const key = String(address || '').trim().toLowerCase();
  const hit = cache.get(key);
  if (useCache && hit && Date.now() - hit.at < CACHE_MS) return hit.result;

  let result;
  try {
    const { host, port } = parseAddress(address);
    const target = await resolveTarget(host, port);
    const { status, ping } = await query(target.host, target.port, host, target.port, timeoutMs);
    const players = status.players || {};
    result = {
      online: true,
      address,
      ping,
      version: status.version ? stripCodes(status.version.name || '') : '',
      protocol: status.version ? status.version.protocol : null,
      players: {
        online: Number(players.online) || 0,
        max: Number(players.max) || 0,
        sample: Array.isArray(players.sample) ? players.sample.slice(0, 12).map((p) => stripCodes(p.name || '')).filter(Boolean) : []
      },
      motd: stripCodes(chatToText(status.description)).trim(),
      favicon: typeof status.favicon === 'string' && status.favicon.startsWith('data:image/png;base64,') && status.favicon.length < 200000 ? status.favicon : null,
      checkedAt: Date.now()
    };
  } catch (err) {
    result = { online: false, address, error: err.message, checkedAt: Date.now() };
  }
  cache.set(key, { at: Date.now(), result });
  return result;
}

module.exports = { pingServer, parseAddress, writeVarInt, readVarInt, chatToText };
