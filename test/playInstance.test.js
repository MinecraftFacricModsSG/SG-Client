// Lanzamiento completo con todo simulado: Mojang, Fabric, backend y un "java"
// falso que anota sus argumentos. Verifica descarga, verificación por hash,
// cifrado/colocación de mods, argumentos y limpieza al cerrar.
const { userData } = require('./helpers/electron-stub');

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const sha1 = (b) => crypto.createHash('sha1').update(b).digest('hex');

test('playInstance end-to-end (mocked network, fake java)', { skip: process.platform === 'win32' }, async () => {
  const { API_BASE_URL } = require('../src/main/config');
  const instanceId = '11111111-2222-3333-4444-555555555555';

  const clientJar = Buffer.from('client-jar');
  const lib = Buffer.from('lwjgl-lib');
  const fabricLib = Buffer.from('fabric-loader');
  const asset = Buffer.from('sound.ogg');
  const mod = Buffer.from('my-mod-jar');
  const cfg = Buffer.from('key=value\n');
  const assetIndex = JSON.stringify({ objects: { 'minecraft/sounds/a.ogg': { hash: sha1(asset), size: asset.length } } });
  const versionJson = JSON.stringify({
    id: '1.21.1',
    type: 'release',
    mainClass: 'net.minecraft.client.main.Main',
    javaVersion: { component: 'java-runtime-delta', majorVersion: 21 },
    assetIndex: { id: '17', url: 'https://mojang.test/assets/17.json', sha1: sha1(assetIndex) },
    downloads: { client: { url: 'https://mojang.test/client.jar', sha1: sha1(clientJar), size: clientJar.length } },
    libraries: [{ name: 'org.lwjgl:lwjgl:3', downloads: { artifact: { path: 'org/lwjgl/lwjgl/3/lwjgl-3.jar', url: 'https://mojang.test/lwjgl.jar', sha1: sha1(lib), size: lib.length } } }],
    arguments: {
      jvm: ['-Djava.library.path=${natives_directory}', '-cp', '${classpath}'],
      game: ['--username', '${auth_player_name}', '--accessToken', '${auth_access_token}', '--gameDir', '${game_directory}']
    }
  });
  const manifestJson = JSON.stringify({ versions: [{ id: '1.21.1', type: 'release', url: 'https://mojang.test/1.21.1.json', sha1: sha1(versionJson) }] });
  const fabricProfile = JSON.stringify({ id: 'fabric-loader-0.17.3-1.21.1', mainClass: 'net.fabricmc.loader.impl.launch.knot.KnotClient', libraries: [{ name: 'net.fabricmc:fabric-loader:0.17.3', url: 'https://maven.test/' }] });
  const key = crypto.randomBytes(32).toString('hex');

  const routes = {
    'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json': manifestJson,
    'https://mojang.test/1.21.1.json': versionJson,
    'https://mojang.test/assets/17.json': assetIndex,
    'https://mojang.test/client.jar': clientJar,
    'https://mojang.test/lwjgl.jar': lib,
    [`https://resources.download.minecraft.net/${sha1(asset).slice(0, 2)}/${sha1(asset)}`]: asset,
    'https://meta.fabricmc.net/v2/versions/loader/1.21.1/0.17.3/profile/json': fabricProfile,
    'https://maven.test/net/fabricmc/fabric-loader/0.17.3/fabric-loader-0.17.3.jar': fabricLib,
    [`${API_BASE_URL}/api/instances/${instanceId}/manifest`]: JSON.stringify({
      files: [
        { path: 'mods/cool-mod.jar', downloadPath: '/uploads/libraries/a.jar?s=1', sha1: sha1(mod), category: 'mod' },
        { path: 'config/cool.properties', downloadPath: '/cfg/1', sha1: sha1(cfg), category: 'config' },
        { path: '../../escape.txt', downloadPath: '/cfg/1', sha1: sha1(cfg), category: 'config' }
      ]
    }),
    [`${API_BASE_URL}/api/instances/${instanceId}/encryption-key`]: JSON.stringify({ key }),
    [`${API_BASE_URL}/uploads/libraries/a.jar?s=1`]: mod,
    [`${API_BASE_URL}/cfg/1`]: cfg
  };

  // spawnGame hace child.unref() (el juego sobrevive al launcher): en el test
  // hay que mantener vivo el event loop mientras se espera que cierre.
  const keepAlive = setInterval(() => {}, 1000);
  const hits = {};
  const realFetch = global.fetch;
  global.fetch = async (url) => {
    const u = String(url);
    hits[u] = (hits[u] || 0) + 1;
    return u in routes ? new Response(routes[u]) : new Response('missing', { status: 404 });
  };

  // "java" falso: responde a -version y, si no, anota argumentos y espera.
  const fakeJava = path.join(userData, 'fake-java.sh');
  const argsOut = path.join(userData, 'java-args.txt');
  fs.writeFileSync(fakeJava, `#!/bin/sh\nif [ "$1" = "-version" ]; then echo 'openjdk version "21.0.4" 2024-07-16' >&2; exit 0; fi\nprintf '%s\\n' "$@" > "${argsOut}"\nsleep 7\n`, { mode: 0o755 });

  const { saveSettings } = require('../src/main/store/settingsStore');
  await saveSettings({ javaMode: 'custom', javaPath: fakeJava, maxMemoryMb: 2048, minMemoryMb: 1024, jvmArgs: '-XX:+UseG1GC -javaagent:hack.jar' });
  require('../src/main/launcher/downloader').setVerifiedIndexPath(path.join(userData, 'game', 'meta', 'verified.json'));

  const { playInstance } = require('../src/main/launcher/playInstance');
  const phases = [];
  const instance = { id: instanceId, displayName: 'Test', mcVersion: '1.21.1', fabricVersion: '0.17.3' };

  // El manifiesto trae una ruta "../../": el lanzamiento debe fallar sin escribir afuera.
  await assert.rejects(playInstance({ instance, session: { username: 'Steve', uuid: 'u', accessToken: 'SECRET-TOKEN' }, backendToken: 'tok', onProgress: (p) => phases.push(p.phase) }), /outside|unsafe/i);
  assert.ok(!fs.existsSync(path.join(userData, 'escape.txt')));

  // Sin la ruta maliciosa, lanza.
  const m = JSON.parse(routes[`${API_BASE_URL}/api/instances/${instanceId}/manifest`]);
  m.files = m.files.slice(0, 2);
  routes[`${API_BASE_URL}/api/instances/${instanceId}/manifest`] = JSON.stringify(m);

  try {
    const child = await playInstance({ instance, session: { username: 'Steve', uuid: 'u', accessToken: 'SECRET-TOKEN' }, backendToken: 'tok', onProgress: (p) => phases.push(p.phase) });
    assert.ok(phases.includes('playing'));

    const instDir = path.join(userData, 'instances', instanceId);
    const args = fs.readFileSync(argsOut, 'utf-8').split('\n');
    assert.ok(args.includes('-Xmx2048M'));
    assert.ok(args.includes('-XX:+UseG1GC'));
    assert.ok(!args.some((a) => a.startsWith('-javaagent')), 'javaagent stripped');
    assert.ok(args.includes('net.fabricmc.loader.impl.launch.knot.KnotClient'));
    assert.ok(args.some((a) => a.startsWith('-Dfabric.modsFolder=')));

    // Mod colocado en .active-mods con nombre hash; config con nombre real.
    const active = fs.readdirSync(path.join(instDir, '.active-mods'));
    assert.deepStrictEqual(active, [`${sha1(mod)}.jar`]);
    assert.strictEqual(fs.readFileSync(path.join(instDir, 'config', 'cool.properties'), 'utf-8'), cfg.toString());
    // Caché cifrada (no es el contenido en claro).
    const cached = fs.readFileSync(path.join(instDir, '.cache', sha1(mod)));
    assert.notDeepStrictEqual(cached, mod);

    // El token nunca queda en el log del launcher.
    const log = fs.readFileSync(path.join(instDir, 'logs', 'sgclient-latest.log'), 'utf-8');
    assert.ok(!log.includes('SECRET-TOKEN'));

    await new Promise((resolve) => child.on('exit', resolve));
    await new Promise((r) => setTimeout(r, 300));
    assert.deepStrictEqual(fs.readdirSync(path.join(instDir, '.active-mods')), [], 'wiped after exit');

    // Segundo lanzamiento: nada de Mojang se vuelve a bajar (todo cacheado/verificado).
    const before = { ...hits };
    const child2 = await playInstance({ instance, session: { username: 'Steve', uuid: 'u', accessToken: 'x' }, backendToken: 'tok' });
    child2.kill();
    for (const u of ['https://mojang.test/lwjgl.jar', 'https://mojang.test/assets/17.json', 'https://mojang.test/1.21.1.json', 'https://meta.fabricmc.net/v2/versions/loader/1.21.1/0.17.3/profile/json']) {
      assert.strictEqual(hits[u], before[u], `${u} should be cached`);
    }
    assert.strictEqual(hits[`${API_BASE_URL}/uploads/libraries/a.jar?s=1`], before[`${API_BASE_URL}/uploads/libraries/a.jar?s=1`], 'mod not re-downloaded');
  } finally {
    global.fetch = realFetch;
    clearInterval(keepAlive);
  }
});
