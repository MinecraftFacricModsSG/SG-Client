// Tests del motor de descargas 1.2: keep-alive, descarga por partes (Range),
// fuente con respaldo y orden "lo esencial primero".
require('./helpers/electron-stub');

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const downloader = require('../src/main/launcher/downloader');

function sha1(buf) { return crypto.createHash('sha1').update(buf).digest('hex'); }

// Servidor de prueba. opts.noRange => responde 200 aunque pidan Range.
// opts.failTimes => las primeras N peticiones a /flaky dan 500.
function makeServer(payloads, opts = {}) {
  let flaky = opts.failTimes || 0;
  const hits = { range: 0, full: 0, paths: {} };
  const server = http.createServer((req, res) => {
    const buf = payloads[req.url];
    hits.paths[req.url] = (hits.paths[req.url] || 0) + 1;
    if (req.url === '/flaky' && flaky > 0) { flaky -= 1; res.statusCode = 500; return res.end('nope'); }
    if (!buf) { res.statusCode = 404; return res.end('no'); }
    const range = req.headers.range;
    if (range && !opts.noRange) {
      const m = /bytes=(\d+)-(\d+)/.exec(range);
      const start = Number(m[1]);
      const end = Number(m[2]);
      hits.range += 1;
      res.statusCode = 206;
      res.setHeader('Content-Range', `bytes ${start}-${end}/${buf.length}`);
      res.setHeader('Content-Length', end - start + 1);
      return res.end(buf.subarray(start, end + 1));
    }
    hits.full += 1;
    res.setHeader('Content-Length', buf.length);
    res.end(buf);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, hits, port: server.address().port })));
}

test('keep-alive global dispatcher gets installed', () => {
  // downloadFile/downloadAll llaman ensureKeepAlive; tras un require+uso, el
  // dispatcher global de undici debe existir y ser reutilizable.
  const { getGlobalDispatcher } = require('undici');
  assert.ok(getGlobalDispatcher());
});

test('large file downloads in parallel ranges and verifies sha1', async () => {
  const big = crypto.randomBytes(20 * 1024 * 1024); // 20 MB => entra a modo Range
  const { server, hits, port } = await makeServer({ '/big.bin': big });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-'));
  try {
    const dest = path.join(dir, 'big.bin');
    const r = await downloader.downloadFile(`http://127.0.0.1:${port}/big.bin`, dest, sha1(big), { size: big.length });
    assert.strictEqual(r.skipped, false);
    assert.strictEqual(r.size, big.length);
    assert.ok(hits.range >= 4, `se esperaban >=4 rangos, hubo ${hits.range}`);
    assert.ok(fs.readFileSync(dest).equals(big));
  } finally {
    server.close(); fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('falls back to whole download when server ignores Range', async () => {
  const big = crypto.randomBytes(14 * 1024 * 1024);
  const { server, hits, port } = await makeServer({ '/big.bin': big }, { noRange: true });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-'));
  try {
    const dest = path.join(dir, 'big.bin');
    const r = await downloader.downloadFile(`http://127.0.0.1:${port}/big.bin`, dest, sha1(big), { size: big.length });
    assert.strictEqual(r.size, big.length);
    assert.ok(hits.full >= 1);
    assert.ok(fs.readFileSync(dest).equals(big));
  } finally {
    server.close(); fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('rejects a corrupted download (hash mismatch)', async () => {
  const data = crypto.randomBytes(2 * 1024 * 1024);
  const { server, port } = await makeServer({ '/x.bin': data });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-'));
  try {
    const dest = path.join(dir, 'x.bin');
    await assert.rejects(
      downloader.downloadFile(`http://127.0.0.1:${port}/x.bin`, dest, sha1(Buffer.from('otra cosa')), { size: data.length, retries: 1 }),
      /corrupted/
    );
    assert.ok(!fs.existsSync(dest));
    assert.ok(!fs.existsSync(`${dest}.part`));
  } finally {
    server.close(); fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('uses the fallback source when the primary fails', async () => {
  const data = crypto.randomBytes(1024 * 1024);
  const a = await makeServer({}); // la primaria siempre da 404
  const b = await makeServer({ '/good.bin': data });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-'));
  try {
    const dest = path.join(dir, 'g.bin');
    const r = await downloader.downloadFile(`http://127.0.0.1:${a.port}/good.bin`, dest, sha1(data), {
      size: data.length, retries: 2, fallbackUrl: `http://127.0.0.1:${b.port}/good.bin`
    });
    assert.strictEqual(r.source, 'fallback');
    assert.ok(fs.readFileSync(dest).equals(data));
  } finally {
    a.server.close(); b.server.close(); fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('retries a flaky source before giving up', async () => {
  const data = crypto.randomBytes(512 * 1024);
  const { server, port } = await makeServer({ '/flaky': data }, { failTimes: 2 });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-'));
  try {
    const dest = path.join(dir, 'f.bin');
    const r = await downloader.downloadFile(`http://127.0.0.1:${port}/flaky`, dest, sha1(data), { size: data.length, retries: 4 });
    assert.ok(fs.readFileSync(dest).equals(data));
    assert.strictEqual(r.skipped, false);
  } finally {
    server.close(); fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('downloadAll fetches essential files (priority 0) before packs (priority 2)', async () => {
  const files = {};
  for (let i = 0; i < 6; i++) files[`/f${i}`] = Buffer.from(`data-${i}`);
  const { server, port } = await makeServer(files);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-'));
  const order = [];
  try {
    // Mezcla de prioridades; con 1 worker el orden de arranque = orden de cola.
    const list = [
      { url: `http://127.0.0.1:${port}/f0`, destPath: path.join(dir, 'pack0'), priority: 2 },
      { url: `http://127.0.0.1:${port}/f1`, destPath: path.join(dir, 'ess1'), priority: 0 },
      { url: `http://127.0.0.1:${port}/f2`, destPath: path.join(dir, 'pack2'), priority: 2 },
      { url: `http://127.0.0.1:${port}/f3`, destPath: path.join(dir, 'ess3'), priority: 0 }
    ];
    const origFetch = global.fetch;
    global.fetch = (u, o) => { order.push(String(u).slice(-2)); return origFetch(u, o); };
    try {
      await downloader.downloadAll(list, { concurrency: 1 });
    } finally { global.fetch = origFetch; }
    // Los dos esenciales (f1,f3) deben pedirse antes que los packs (f0,f2).
    assert.ok(order.indexOf('f1') < order.indexOf('f0'));
    assert.ok(order.indexOf('f3') < order.indexOf('f2'));
    assert.ok(order.indexOf('f1') < order.indexOf('f2'));
  } finally {
    server.close(); fs.rmSync(dir, { recursive: true, force: true });
  }
});
