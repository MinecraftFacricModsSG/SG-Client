// Java automático: se simula el índice de runtimes de Mojang con un fetch falso.
const { userData } = require('./helpers/electron-stub');

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');

const sha1 = (b) => crypto.createHash('sha1').update(b).digest('hex');

function platformKey() {
  const arch = os.arch();
  if (process.platform === 'win32') return arch === 'arm64' ? 'windows-arm64' : 'windows-x64';
  if (process.platform === 'darwin') return arch === 'arm64' ? 'mac-os-arm64' : 'mac-os';
  return 'linux';
}

test('managed Java: installs from manifest, verifies hashes, reuses install', async () => {
  const exeRel = process.platform === 'win32' ? 'bin/javaw.exe' : 'bin/java';
  const javaBody = Buffer.from('#!/bin/sh\necho fake java\n');
  const libBody = Buffer.from('lib-content');
  const manifest = JSON.stringify({
    files: {
      bin: { type: 'directory' },
      [exeRel]: { type: 'file', executable: true, downloads: { raw: { url: 'https://cdn.test/java', sha1: sha1(javaBody), size: javaBody.length } } },
      'lib/x.so': { type: 'file', downloads: { raw: { url: 'https://cdn.test/lib', sha1: sha1(libBody), size: libBody.length } } },
      'evil/../../../outside': { type: 'file', downloads: { raw: { url: 'https://cdn.test/lib', sha1: sha1(libBody), size: libBody.length } } }
    }
  });
  const index = {
    [platformKey()]: {
      'java-runtime-delta': [{ manifest: { url: 'https://cdn.test/manifest', sha1: sha1(manifest) }, version: { name: '21.0.7' } }]
    }
  };

  const calls = [];
  const realFetch = global.fetch;
  global.fetch = async (url) => {
    calls.push(String(url));
    const map = {
      'https://cdn.test/manifest': Buffer.from(manifest),
      'https://cdn.test/java': javaBody,
      'https://cdn.test/lib': libBody
    };
    if (String(url).includes('java-runtime') && String(url).endsWith('all.json')) return new Response(JSON.stringify(index));
    if (map[url]) return new Response(map[url]);
    return new Response('nope', { status: 404 });
  };

  try {
    const { resolveJava } = require('../src/main/launcher/javaRuntime');
    const versionJson = { javaVersion: { component: 'java-runtime-delta', majorVersion: 21 } };

    // El manifiesto trae una ruta maliciosa: toda la instalación se rechaza.
    await assert.rejects(resolveJava({ versionJson, settings: { javaMode: 'auto' } }).then((r) => {
      if (r.source !== 'managed') throw new Error(`fell back to ${r.source}`);
      return r;
    }));
    assert.ok(!fs.existsSync(path.join(userData, 'game', 'outside')));
  } finally {
    global.fetch = realFetch;
  }

  // Ahora sin la ruta maliciosa.
  const cleanManifest = JSON.stringify({ files: { ...JSON.parse(manifest).files, 'evil/../../../outside': undefined } });
  index[platformKey()]['java-runtime-delta'][0].manifest.sha1 = sha1(cleanManifest);
  global.fetch = async (url) => {
    calls.push(String(url));
    if (String(url).endsWith('all.json')) return new Response(JSON.stringify(index));
    if (url === 'https://cdn.test/manifest') return new Response(cleanManifest);
    if (url === 'https://cdn.test/java') return new Response(javaBody);
    if (url === 'https://cdn.test/lib') return new Response(libBody);
    return new Response('nope', { status: 404 });
  };

  try {
    // Módulo nuevo (sin memo del índice anterior).
    delete require.cache[require.resolve('../src/main/launcher/javaRuntime')];
    const { resolveJava } = require('../src/main/launcher/javaRuntime');
    const versionJson = { javaVersion: { component: 'java-runtime-delta', majorVersion: 21 } };
    const first = await resolveJava({ versionJson, settings: { javaMode: 'auto' } });
    assert.strictEqual(first.source, 'managed');
    assert.ok(fs.existsSync(first.javaPath));
    assert.ok(first.javaPath.startsWith(path.join(userData, 'game', 'runtimes', 'java-runtime-delta')));
    if (process.platform !== 'win32') assert.ok(fs.statSync(first.javaPath).mode & 0o100);

    const downloadsBefore = calls.filter((u) => u.startsWith('https://cdn.test/java')).length;
    const second = await resolveJava({ versionJson, settings: { javaMode: 'auto' } });
    assert.strictEqual(second.javaPath, first.javaPath);
    assert.strictEqual(calls.filter((u) => u.startsWith('https://cdn.test/java')).length, downloadsBefore, 'no re-download');
  } finally {
    global.fetch = realFetch;
  }
});
