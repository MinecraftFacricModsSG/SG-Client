// Tests del proceso principal (Node puro, sin Electron): node --test test/
require('./helpers/electron-stub');

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const AdmZip = require('adm-zip');

const { safeJoin, assertId, isValidId, safeExtractZip } = require('../src/main/utils/safePath');
const { sanitizeJvmArgs, saveSettings, getSettings } = require('../src/main/store/settingsStore');
const { buildLaunchArgs } = require('../src/main/launcher/launch');
const downloader = require('../src/main/launcher/downloader');
const { redactArgs } = require('../src/main/utils/redact');

test('ids: rejects traversal, accepts uuids', () => {
  assert.ok(isValidId('2f1c8d1e-1b7a-4b55-9b8e-3d2c6f4a9e10'));
  for (const bad of ['../x', '..', 'a/b', 'a\\b', '', 'x'.repeat(200), null, 5]) {
    assert.strictEqual(isValidId(bad), false, String(bad));
  }
  assert.throws(() => assertId('../../etc'));
});

test('safeJoin keeps paths inside the base dir', () => {
  const base = path.join(os.tmpdir(), 'inst');
  assert.strictEqual(safeJoin(base, 'mods/a.jar'), path.join(base, 'mods', 'a.jar'));
  assert.strictEqual(safeJoin(base, 'config\\x.json'), path.join(base, 'config', 'x.json'));
  for (const bad of ['../evil', 'mods/../../evil', '/etc/passwd', 'C:/Windows/x', '', 'a\0b']) {
    assert.throws(() => safeJoin(base, bad), undefined, bad);
  }
});

test('safeExtractZip blocks zip-slip entries', () => {
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'zs-'));
  const good = new AdmZip();
  good.addFile('pack/a.txt', Buffer.from('hi'));
  assert.strictEqual(safeExtractZip(good, dest), 1);
  assert.strictEqual(fs.readFileSync(path.join(dest, 'pack', 'a.txt'), 'utf-8'), 'hi');

  const evil = new AdmZip();
  evil.addFile('ok.txt', Buffer.from('x'));
  // AdmZip normaliza al agregar; se fuerza el nombre crudo de la entrada.
  evil.getEntries()[0].entryName = '../escape.txt';
  assert.throws(() => safeExtractZip(evil, dest));
  assert.ok(!fs.existsSync(path.join(dest, '..', 'escape.txt')));
});

test('JVM args: dangerous flags are removed', () => {
  const { value, rejected } = sanitizeJvmArgs('-XX:+UseG1GC -javaagent:x.jar -XX:OnError=calc.exe -Xmx99G -Dfabric.addMods=evil -Dfoo=bar');
  assert.strictEqual(value, '-XX:+UseG1GC -Dfoo=bar');
  assert.strictEqual(rejected.length, 4);
});

test('settings are clamped and unknown keys dropped', async () => {
  const saved = await saveSettings({ maxMemoryMb: 999999999, minMemoryMb: -5, onLaunch: 'explode', evil: 1, gameWidth: '1280' });
  assert.ok(saved.maxMemoryMb <= Math.floor(os.totalmem() / 1048576));
  assert.ok(saved.minMemoryMb >= 256);
  assert.strictEqual(saved.onLaunch, 'minimize');
  assert.strictEqual(saved.gameWidth, 1280);
  assert.ok(!('evil' in saved));
  assert.deepStrictEqual(getSettings(), saved);
});

test('launch args: resolution feature and fullscreen', () => {
  const json = {
    id: '1.21.1',
    arguments: {
      jvm: ['-Djava.library.path=${natives_directory}', '-cp', '${classpath}'],
      game: ['--username', '${auth_player_name}', { rules: [{ action: 'allow', features: { has_custom_resolution: true } }], value: ['--width', '${resolution_width}', '--height', '${resolution_height}'] }]
    }
  };
  const base = { mergedVersionJson: json, classpath: 'a.jar', nativesDir: '/n', instanceDir: '/i', assetsDir: '/a', assetIndexId: '17', session: { username: 'Steve', uuid: 'u', accessToken: 't' } };
  const plain = buildLaunchArgs(base);
  assert.ok(!plain.gameArgs.includes('--width'));
  const custom = buildLaunchArgs({ ...base, resolution: { width: 1600, height: 900 }, fullscreen: true, modsFolder: '/m' });
  assert.deepStrictEqual(custom.gameArgs.slice(2), ['--width', '1600', '--height', '900', '--fullscreen']);
  assert.ok(custom.jvmArgs.includes('-Dfabric.modsFolder=/m'));
});

test('access token never appears in logged args', () => {
  const out = redactArgs(['--username', 'Steve', '--accessToken', 'secret123']);
  assert.ok(!out.includes('secret123'));
});

test('downloader: verifies hash, uses .part, reuses verified index', async () => {
  const body = crypto.randomBytes(50000);
  const sha1 = crypto.createHash('sha1').update(body).digest('hex');
  let hits = 0;
  const server = http.createServer((req, res) => {
    hits += 1;
    if (req.url === '/bad') return res.end(Buffer.from('tampered'));
    res.end(body);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-'));
  downloader.setVerifiedIndexPath(path.join(dir, 'verified.json'));

  try {
    const dest = path.join(dir, 'x', 'file.bin');
    const first = await downloader.downloadFile(`${base}/ok`, dest, sha1, { size: body.length });
    assert.strictEqual(first.skipped, false);
    assert.ok(fs.existsSync(dest) && !fs.existsSync(`${dest}.part`));

    const second = await downloader.downloadFile(`${base}/ok`, dest, sha1, { size: body.length });
    assert.strictEqual(second.skipped, true);
    assert.strictEqual(hits, 1);

    await downloader.saveVerifiedIndex();
    assert.ok(fs.existsSync(path.join(dir, 'verified.json')));

    await assert.rejects(downloader.downloadFile(`${base}/bad`, path.join(dir, 'bad.bin'), sha1, { retries: 1 }));
    assert.ok(!fs.existsSync(path.join(dir, 'bad.bin')));

    // Archivo tocado a mano (cambia el tamaño) => se vuelve a bajar.
    fs.writeFileSync(dest, 'hacked');
    const third = await downloader.downloadFile(`${base}/ok`, dest, sha1, { size: body.length });
    assert.strictEqual(third.skipped, false);
    assert.strictEqual(crypto.createHash('sha1').update(fs.readFileSync(dest)).digest('hex'), sha1);

    // downloadAll con duplicados
    const files = Array.from({ length: 5 }, (_, i) => ({ url: `${base}/ok`, destPath: path.join(dir, 'many', `${i % 3}.bin`), sha1, size: body.length }));
    let last = null;
    await downloader.downloadAll(files, { concurrency: 3, onProgress: (p) => { last = p; } });
    assert.strictEqual(last.done, 5);
  } finally {
    server.close();
  }
});

test('secure IPC rejects foreign senders', async () => {
  const handlers = {};
  const fakeIpc = { handle: (ch, fn) => { handlers[ch] = fn; } };
  const { createSecureIpc, RENDERER_DIR_URL } = require('../src/main/ipc/secureIpc');
  const ipc = createSecureIpc(fakeIpc);
  ipc.handle('x', () => 'ok');
  assert.strictEqual(await handlers.x({ senderFrame: { url: `${RENDERER_DIR_URL}index.html`, parent: null } }), 'ok');
  await assert.rejects(handlers.x({ senderFrame: { url: 'https://evil.example/', parent: null } }));
  await assert.rejects(handlers.x({ senderFrame: { url: `${RENDERER_DIR_URL}index.html`, parent: {} } }));
});
