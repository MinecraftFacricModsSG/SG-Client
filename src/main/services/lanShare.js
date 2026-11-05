// Descargas compartidas en la red local (opcional, se activa en Ajustes).
//
// Si varios juegan en la misma casa / ciber, el primero que baja una instancia
// se la "presta" a los demás por la red local en vez de que todos la bajen del
// backend o de Mojang.
//
// Seguridad:
//  - Solo se habla con IPs PRIVADAS (192.168.x, 10.x, 172.16-31.x, link-local).
//  - Solo se sirven archivos pedidos por su HASH (sha1), nada de rutas.
//  - Los mods de una instancia se comparten CIFRADOS (el mismo blob de .cache):
//    sin la clave de la instancia, que solo da el backend a quien tiene acceso,
//    no sirven de nada. El que recibe siempre verifica el hash antes de usarlo.
//  - Los assets de Minecraft son públicos (los mismos de Mojang).

const http = require('http');
const dgram = require('dgram');
const os = require('os');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const paths = require('../launcher/paths');
const { isValidId } = require('../utils/safePath');
const appLog = require('../appLogger');

const HTTP_PORT = 47115;
const DISCOVERY_PORT = 47116;
const ANNOUNCE_EVERY_MS = 15000;
const PEER_TTL_MS = 60000;
const MAX_SERVING = 4;
const SHA1_RE = /^[a-f0-9]{40}$/;

const myId = crypto.randomBytes(8).toString('hex');
const peers = new Map(); // id -> { address, port, lastSeen }
const stats = { servedFiles: 0, servedBytes: 0, receivedFiles: 0, receivedBytes: 0 };
let server = null;
let udp = null;
let announceTimer = null;
let httpPort = HTTP_PORT;
let serving = 0;
let enabled = false;

function isPrivateAddress(address) {
  let a = String(address || '');
  if (a.startsWith('::ffff:')) a = a.slice(7);
  if (a === '::1' || a.startsWith('127.')) return true;
  if (/^fe8|^fe9|^fea|^feb/i.test(a) || /^f[cd]/i.test(a)) return true;
  const m = a.match(/^(\d+)\.(\d+)\.\d+\.\d+$/);
  if (!m) return false;
  const [x, y] = [parseInt(m[1], 10), parseInt(m[2], 10)];
  return x === 10 || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168) || (x === 169 && y === 254);
}

function broadcastAddresses() {
  const out = new Set(['255.255.255.255']);
  Object.values(os.networkInterfaces()).flat().forEach((iface) => {
    if (!iface || iface.family !== 'IPv4' || iface.internal || !iface.netmask) return;
    const ip = iface.address.split('.').map(Number);
    const mask = iface.netmask.split('.').map(Number);
    out.add(ip.map((n, i) => (n | (~mask[i] & 255))).join('.'));
  });
  return [...out];
}

function blobPath(kind, a, b) {
  if (kind === 'inst' && isValidId(a) && SHA1_RE.test(b)) {
    return path.join(paths.getInstanceDir(a), '.cache', b);
  }
  if (kind === 'asset' && SHA1_RE.test(a)) {
    return path.join(paths.getAssetsObjectsDir(), a.slice(0, 2), a);
  }
  return null;
}

function handleRequest(req, res) {
  if (!isPrivateAddress(req.socket.remoteAddress) || req.method !== 'GET') {
    res.writeHead(403).end();
    return;
  }
  const parts = (req.url || '').split('?')[0].split('/').filter(Boolean); // sg, v1, kind, a, [b]
  if (parts[0] !== 'sg' || parts[1] !== 'v1') {
    res.writeHead(404).end();
    return;
  }
  const file = blobPath(parts[2], parts[3], parts[4]);
  if (!file || !fs.existsSync(file)) {
    res.writeHead(404).end();
    return;
  }
  if (serving >= MAX_SERVING) {
    res.writeHead(503).end();
    return;
  }
  serving += 1;
  const size = fs.statSync(file).size;
  res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': size });
  const stream = fs.createReadStream(file);
  stream.pipe(res);
  const done = () => { serving = Math.max(0, serving - 1); };
  res.on('close', done);
  stream.on('end', () => {
    stats.servedFiles += 1;
    stats.servedBytes += size;
  });
}

function announce() {
  if (!udp) return;
  const msg = Buffer.from(JSON.stringify({ app: 'sg-client', v: 1, id: myId, port: httpPort }));
  broadcastAddresses().forEach((addr) => udp.send(msg, DISCOVERY_PORT, addr, () => {}));
}

function onDiscovery(buf, rinfo) {
  if (!isPrivateAddress(rinfo.address)) return;
  try {
    const msg = JSON.parse(buf.toString('utf-8'));
    if (msg.app !== 'sg-client' || msg.id === myId || !Number.isInteger(msg.port)) return;
    const isNew = !peers.has(msg.id);
    peers.set(msg.id, { address: rinfo.address, port: msg.port, lastSeen: Date.now() });
    if (isNew) {
      appLog.info(`[lan] Equipo encontrado en la red local: ${rinfo.address}`);
      announce(); // que el otro también nos vea al toque
    }
  } catch (err) {
    // paquete ajeno
  }
}

function start() {
  if (enabled) return;
  enabled = true;

  server = http.createServer(handleRequest);
  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE' && httpPort === HTTP_PORT) {
      httpPort = 0;
      server.listen(0, '0.0.0.0');
    } else {
      appLog.warn(`[lan] servidor: ${err.message}`);
    }
  });
  server.on('listening', () => {
    httpPort = server.address().port;
    announce();
  });
  server.listen(HTTP_PORT, '0.0.0.0');

  udp = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  udp.on('message', onDiscovery);
  udp.on('error', (err) => appLog.warn(`[lan] descubrimiento: ${err.message}`));
  udp.bind(DISCOVERY_PORT, () => {
    try { udp.setBroadcast(true); } catch (err) { /* nada */ }
  });

  announceTimer = setInterval(announce, ANNOUNCE_EVERY_MS);
  announceTimer.unref();
  appLog.info('[lan] Compartir descargas en red local: activado.');
}

function stop() {
  if (!enabled) return;
  enabled = false;
  clearInterval(announceTimer);
  try { server.close(); } catch (err) { /* nada */ }
  try { udp.close(); } catch (err) { /* nada */ }
  server = null;
  udp = null;
  peers.clear();
}

function setEnabled(on) {
  if (on) start();
  else stop();
}

function activePeers() {
  const now = Date.now();
  return [...peers.entries()].filter(([, p]) => now - p.lastSeen < PEER_TTL_MS).map(([id, p]) => ({ id, ...p }));
}

function getBlob(peer, urlPath, timeoutMs) {
  return new Promise((resolve) => {
    const req = http.get({ host: peer.address, port: peer.port, path: urlPath, timeout: timeoutMs }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        resolve(null);
        return;
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', () => resolve(null));
    });
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
  });
}

// Pide un archivo a los equipos de la red. Devuelve el Buffer tal cual (el que
// llama SIEMPRE verifica el hash) o null si nadie lo tiene.
async function fetchBlob(kind, a, b) {
  if (!enabled) return null;
  const list = activePeers().slice(0, 4);
  if (!list.length) return null;
  const urlPath = kind === 'inst' ? `/sg/v1/inst/${a}/${b}` : `/sg/v1/asset/${a}`;
  for (const peer of list) {
    const buf = await getBlob(peer, urlPath, 4000);
    if (buf && buf.length) return buf;
  }
  return null;
}

function noteReceived(bytes) {
  stats.receivedFiles += 1;
  stats.receivedBytes += bytes;
}

function status() {
  return { enabled, port: enabled ? httpPort : null, peers: activePeers().map((p) => p.address), ...stats };
}

module.exports = { setEnabled, fetchBlob, noteReceived, status, isPrivateAddress, isEnabled: () => enabled };
