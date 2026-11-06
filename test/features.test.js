// Tests de las funciones nuevas de la 1.1 (Node puro, sin Electron).
require('./helpers/electron-stub');

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const vm = require('vm');
const { Readable, Writable } = require('stream');
const { pipeline } = require('stream/promises');

const { pingServer, parseAddress, writeVarInt, readVarInt, chatToText } = require('../src/main/services/serverPing');
const throttle = require('../src/main/launcher/throttle');
const { buildLaunchArgs } = require('../src/main/launcher/launch');
const { saveSettings, getSettings } = require('../src/main/store/settingsStore');
const { isPrivateAddress } = require('../src/main/services/lanShare');
const storage = require('../src/main/utils/storage');
const dataLocation = require('../src/main/utils/dataLocation');
const paths = require('../src/main/launcher/paths');

test('VarInt round-trips like the Minecraft protocol', () => {
  for (const n of [0, 1, 127, 128, 255, 25565, 2097151, 2147483647]) {
    const buf = writeVarInt(n);
    assert.deepStrictEqual(readVarInt(buf), { value: n, size: buf.length });
  }
  assert.deepStrictEqual([...writeVarInt(300)], [0xac, 0x02]);
  assert.strictEqual(readVarInt(Buffer.from([0x80])), null); // incompleto
});

test('server address parsing and MOTD text', () => {
  assert.deepStrictEqual(parseAddress('mc.carlitossg.com'), { host: 'mc.carlitossg.com', port: null });
  assert.deepStrictEqual(parseAddress(' play.x.net:25570 '), { host: 'play.x.net', port: 25570 });
  assert.deepStrictEqual(parseAddress('[::1]:25565'), { host: '::1', port: 25565 });
  assert.strictEqual(chatToText({ text: 'Hola ', extra: [{ text: 'mundo' }, '!'] }), 'Hola mundo!');
});

// Servidor falso que habla Server List Ping.
function fakeServer(statusJson) {
  return new Promise((resolve) => {
    const server = net.createServer((sock) => {
      let buf = Buffer.alloc(0);
      let answered = false;
      sock.on('data', (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        for (;;) {
          const len = readVarInt(buf);
          if (!len || buf.length < len.size + len.value) return;
          const frame = buf.subarray(len.size, len.size + len.value);
          buf = buf.subarray(len.size + len.value);
          const id = readVarInt(frame);
          const body = frame.subarray(id.size);
          if (id.value === 0x00 && body.length === 0 && !answered) {
            answered = true;
            const json = Buffer.from(JSON.stringify(statusJson));
            const payload = Buffer.concat([writeVarInt(0), writeVarInt(json.length), json]);
            sock.write(Buffer.concat([writeVarInt(payload.length), payload]));
          } else if (id.value === 0x01) {
            const payload = Buffer.concat([writeVarInt(1), body]);
            sock.write(Buffer.concat([writeVarInt(payload.length), payload]));
          }
        }
      });
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

test('pingServer reads players, version and MOTD', async () => {
  const server = await fakeServer({
    version: { name: '1.21.1', protocol: 767 },
    players: { online: 12, max: 100, sample: [{ name: 'Carlitos_sg', id: 'x' }] },
    description: { text: '§aSG ', extra: [{ text: 'Network' }] }
  });
  try {
    const { port } = server.address();
    const res = await pingServer(`127.0.0.1:${port}`, { timeoutMs: 3000, useCache: false });
    assert.strictEqual(res.online, true);
    assert.strictEqual(res.players.online, 12);
    assert.strictEqual(res.players.max, 100);
    assert.strictEqual(res.version, '1.21.1');
    assert.strictEqual(res.motd, 'SG Network');
    assert.ok(res.ping >= 0);
  } finally {
    server.close();
  }
});

test('pingServer reports offline instead of throwing', async () => {
  const probe = net.createServer();
  await new Promise((r) => probe.listen(0, '127.0.0.1', r));
  const { port } = probe.address();
  probe.close();
  const res = await pingServer(`127.0.0.1:${port}`, { timeoutMs: 1500, useCache: false });
  assert.strictEqual(res.online, false);
});

test('throttle caps the download speed', async () => {
  throttle.setLimitMbps(4); // 500 000 B/s, arranca con 1 s de crédito
  const total = 1000 * 1000; // 1 MB => ~1 s de espera tras el crédito
  const started = Date.now();
  let got = 0;
  await pipeline(
    Readable.from((function* () { for (let i = 0; i < 100; i++) yield Buffer.alloc(total / 100); })()),
    throttle.createThrottle(),
    new Writable({ write(c, _e, cb) { got += c.length; cb(); } })
  );
  const elapsed = Date.now() - started;
  throttle.setLimitMbps(0);
  assert.strictEqual(got, total);
  assert.ok(elapsed >= 800, `took ${elapsed} ms`);
  assert.ok(elapsed < 3000, `took ${elapsed} ms`);
});

test('throttle off means no waiting', async () => {
  throttle.setLimitMbps(0);
  const started = Date.now();
  await throttle.take(50 * 1024 * 1024);
  assert.ok(Date.now() - started < 50);
});

const VERSION_JSON = {
  id: '1.21.1',
  arguments: {
    jvm: ['-cp', '${classpath}'],
    game: [
      '--username', '${auth_player_name}',
      { rules: [{ action: 'allow', features: { is_quick_play_multiplayer: true } }], value: ['--quickPlayMultiplayer', '${quick_play_multiplayer}'] }
    ]
  }
};
const LAUNCH_BASE = { classpath: 'a.jar', nativesDir: '/n', instanceDir: '/i', assetsDir: '/a', assetIndexId: '17', session: { username: 'Steve', uuid: 'u', accessToken: 't' } };

test('quick join uses --quickPlayMultiplayer on 1.20+', () => {
  const off = buildLaunchArgs({ ...LAUNCH_BASE, mergedVersionJson: VERSION_JSON });
  assert.ok(!off.gameArgs.includes('--quickPlayMultiplayer'));
  const on = buildLaunchArgs({ ...LAUNCH_BASE, mergedVersionJson: VERSION_JSON, quickPlayServer: 'mc.carlitossg.com:25565' });
  const i = on.gameArgs.indexOf('--quickPlayMultiplayer');
  assert.ok(i >= 0);
  assert.strictEqual(on.gameArgs[i + 1], 'mc.carlitossg.com:25565');
  assert.ok(!on.gameArgs.includes('--server'));
});

test('quick join falls back to --server/--port on old versions', () => {
  const old = { id: '1.16.5', minecraftArguments: '--username ${auth_player_name} --version ${version_name}' };
  const out = buildLaunchArgs({ ...LAUNCH_BASE, mergedVersionJson: old, quickPlayServer: 'play.x.net:25570' });
  const i = out.gameArgs.indexOf('--server');
  assert.ok(i >= 0, out.gameArgs.join(' '));
  assert.strictEqual(out.gameArgs[i + 1], 'play.x.net');
  assert.strictEqual(out.gameArgs[out.gameArgs.indexOf('--port') + 1], '25570');
});

test('settings: new 1.1 keys are sanitized', async () => {
  const saved = await saveSettings({ language: 'xx', downloadLimitMbps: 99999, lanSharing: 'yes', autoReportCrashes: 0 });
  assert.strictEqual(saved.language, 'auto');
  assert.ok(saved.downloadLimitMbps <= 1000 && saved.downloadLimitMbps >= 0);
  assert.strictEqual(typeof saved.lanSharing, 'boolean');
  assert.strictEqual(saved.autoReportCrashes, false);
  const es = await saveSettings({ language: 'es', downloadLimitMbps: 20 });
  assert.strictEqual(es.language, 'es');
  assert.strictEqual(es.downloadLimitMbps, 20);
  assert.deepStrictEqual(getSettings(), es);
});

test('LAN sharing only talks to private addresses', () => {
  for (const ok of ['192.168.1.20', '10.0.0.5', '172.16.4.1', '::ffff:192.168.0.3', 'fe80::1']) assert.ok(isPrivateAddress(ok), ok);
  for (const bad of ['8.8.8.8', '172.32.0.1', '1.1.1.1', '::ffff:8.8.8.8', '']) assert.ok(!isPrivateAddress(bad), bad);
});

test('storage: clean orphans keeps known and running instances', async () => {
  const root = paths.getInstancesRootDir();
  const ids = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333'];
  for (const id of ids) {
    fs.mkdirSync(path.join(root, id, 'saves', 'world'), { recursive: true });
    fs.writeFileSync(path.join(root, id, 'saves', 'world', 'level.dat'), Buffer.alloc(1000));
  }
  const usage = await storage.getUsage([{ id: ids[0], displayName: 'SG Survival' }]);
  const byId = Object.fromEntries(usage.instances.map((i) => [i.id, i]));
  assert.strictEqual(byId[ids[0]].orphan, false);
  assert.strictEqual(byId[ids[1]].orphan, true);
  assert.ok(byId[ids[0]].saves >= 1000);

  const res = await storage.clean('orphans', { knownIds: [ids[0]], runningIds: [ids[2]] });
  assert.strictEqual(res.removed, 1);
  assert.ok(fs.existsSync(path.join(root, ids[0])));
  assert.ok(!fs.existsSync(path.join(root, ids[1])));
  assert.ok(fs.existsSync(path.join(root, ids[2])));
  await assert.rejects(storage.clean('instance-all', { instanceId: '../evil' }));
  await assert.rejects(storage.clean('instance-all', { instanceId: ids[2], runningIds: [ids[2]] }));
});

test('storage: moving the game folder copies, verifies and switches', async () => {
  const from = dataLocation.getDataRoot();
  fs.mkdirSync(path.join(from, 'game', 'assets'), { recursive: true });
  fs.writeFileSync(path.join(from, 'game', 'assets', 'a.bin'), Buffer.alloc(4096, 7));
  const target = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-move-'));
  let lastProgress = null;
  const res = await storage.moveDataRoot(target, (p) => { lastProgress = p; });
  assert.strictEqual(res.to, path.resolve(target));
  assert.strictEqual(dataLocation.getDataRoot(), path.resolve(target));
  assert.ok(fs.existsSync(path.join(target, 'game', 'assets', 'a.bin')));
  assert.ok(!fs.existsSync(path.join(from, 'game')));
  assert.ok(lastProgress && lastProgress.copied === lastProgress.totalBytes);
  assert.strictEqual(paths.getGameRoot(), path.join(path.resolve(target), 'game'));
  await assert.rejects(storage.moveDataRoot(target), /already the current folder/);
  // volver a la ubicación por defecto
  await storage.moveDataRoot(from);
  assert.ok(dataLocation.isDefaultRoot());
});

// i18n del renderer: se evalúa en un "DOM" mínimo.
function loadI18n(language) {
  const src = fs.readFileSync(path.join(__dirname, '../src/renderer/js/i18n.js'), 'utf-8');
  const ctx = {
    window: {},
    document: { documentElement: {}, readyState: 'complete', body: null, createTreeWalker: () => ({ nextNode: () => null }) },
    navigator: { language },
    localStorage: { getItem: () => null, setItem() {} },
    Node: { TEXT_NODE: 3, ELEMENT_NODE: 1 },
    MutationObserver: class { observe() {} },
    location: {}
  };
  vm.runInNewContext(src, ctx);
  return ctx.window.i18n;
}

test('i18n: Spanish for es systems, English otherwise', () => {
  const es = loadI18n('es-MX');
  assert.strictEqual(es.lang(), 'es');
  assert.strictEqual(es.translate('Play'), 'Jugar');
  assert.strictEqual(es.translate('Downloading game files 3/10...'), 'Descargando archivos del juego 3/10...');
  assert.strictEqual(es.t('{name} is live on {platform}', { name: 'Carlitos_sg', platform: 'Kick' }), 'Carlitos_sg está en vivo en Kick');
  assert.strictEqual(es.translate('Some mod name nobody knows'), 'Some mod name nobody knows');
  const en = loadI18n('en-US');
  assert.strictEqual(en.lang(), 'en');
  assert.strictEqual(en.translate('Play'), 'Play');
  assert.strictEqual(en.t('{n} watching', { n: 5 }), '5 watching');
});

test('banned mods: detects cheats by filename and by internal mod id, skips legit', () => {
  const AdmZip = require('adm-zip');
  const { scanForBannedMods, inspectJar } = require('../src/main/launcher/bannedMods');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-'));
  const jar = (name, fmj) => {
    const z = new AdmZip();
    if (fmj) z.addFile('fabric.mod.json', Buffer.from(JSON.stringify(fmj)));
    const p = path.join(dir, name); z.writeZip(p); return p;
  };
  jar('freecam-1.2.jar', { id: 'x', name: 'X' });
  jar('cool-utils.jar', { id: 'wurst', name: 'Wurst Client' }); // oculto por nombre, cae por modId
  jar('sodium-0.6.jar', { id: 'sodium', name: 'Sodium' });
  jar('xaeros-minimap.jar', { id: 'xaerominimap', name: "Xaero's Minimap" });
  const found = scanForBannedMods([dir], new Set(['sodium-0.6.jar']));
  const files = found.map((f) => f.file).sort();
  assert.deepStrictEqual(files, ['cool-utils.jar', 'freecam-1.2.jar']);
  assert.strictEqual(inspectJar(path.join(dir, 'xaeros-minimap.jar')), null);
  assert.strictEqual(inspectJar(path.join(dir, 'sodium-0.6.jar')), null);
});

test('i18n: every t() key used by features.js has a Spanish entry', () => {
  const es = loadI18n('es');
  const src = fs.readFileSync(path.join(__dirname, '../src/renderer/js/features.js'), 'utf-8');
  const keys = [...src.matchAll(/\bt\('((?:[^'\\]|\\.)*)'/g)].map((m) => m[1].replace(/\\'/g, "'"));
  // Palabras que son iguales en los dos idiomas.
  const same = new Set(['mods', 'resource packs', 'shaders', 'Driver', 'Java', 'General / launcher']);
  const missing = [...new Set(keys)].filter((k) => !same.has(k) && es.t(k) === k);
  assert.deepStrictEqual(missing, []);
});

const winGpu = require('../src/main/utils/winGpu');

test('winGpu builds the right reg command and is safe off-Windows', async () => {
  const args = winGpu.gpuPrefArgs('C:\\SG\\javaw.exe');
  assert.strictEqual(args[0], 'add');
  assert.ok(args.includes('HKCU\\Software\\Microsoft\\DirectX\\UserGpuPreferences'));
  assert.strictEqual(args[args.indexOf('/v') + 1], 'C:\\SG\\javaw.exe');
  assert.strictEqual(args[args.indexOf('/d') + 1], 'GpuPreference=2;');
  assert.ok(args.includes('/f'));
  // En Linux/macOS no toca el registro: devuelve false sin lanzar.
  if (process.platform !== 'win32') assert.strictEqual(await winGpu.setHighPerformanceGpu('x'), false);
});

test('settings: GPU and startup toggles sanitize to booleans', async () => {
  const s = await saveSettings({ forceDedicatedGpu: 0, fasterStartup: 'yes' });
  assert.strictEqual(s.forceDedicatedGpu, false);
  assert.strictEqual(s.fasterStartup, true);
  const d = await saveSettings({ forceDedicatedGpu: true, fasterStartup: false });
  assert.strictEqual(d.forceDedicatedGpu, true);
  assert.strictEqual(d.fasterStartup, false);
});

const { buildAssetDownloadList } = require('../src/main/launcher/assets');

test('assets use the CDN with Mojang as fallback when a base is set', () => {
  const index = { objects: { 'minecraft/sounds/x.ogg': { hash: 'a'.repeat(40), size: 100 } } };
  const noCdn = buildAssetDownloadList(index);
  assert.ok(noCdn[0].url.startsWith('https://resources.download.minecraft.net/aa/'));
  assert.strictEqual(noCdn[0].fallbackUrl, null);

  const withCdn = buildAssetDownloadList(index, { assetsBase: 'https://cdn.carlitossg.com/mc-assets/' });
  assert.strictEqual(withCdn[0].url, `https://cdn.carlitossg.com/mc-assets/aa/${'a'.repeat(40)}`);
  assert.ok(withCdn[0].fallbackUrl.startsWith('https://resources.download.minecraft.net/aa/'));

  // Una base que no sea https se ignora (no se confía).
  const bad = buildAssetDownloadList(index, { assetsBase: 'http://insecure/' });
  assert.ok(bad[0].url.startsWith('https://resources.download.minecraft.net/'));
});
