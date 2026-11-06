// Tests del servicio .mrpack (importar/exportar modpacks de Modrinth).
require('./helpers/electron-stub');

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const AdmZip = require('adm-zip');

const { readMrpack, buildMrpack, categoryForPath, safeRelPath } = require('../src/main/services/mrpack');

function sha1(b) { return crypto.createHash('sha1').update(b).digest('hex'); }
function sha512(b) { return crypto.createHash('sha512').update(b).digest('hex'); }

function writeMrpack(dir, index, overrides = {}) {
  const zip = new AdmZip();
  zip.addFile('modrinth.index.json', Buffer.from(JSON.stringify(index)));
  for (const [p, data] of Object.entries(overrides)) zip.addFile(p, Buffer.isBuffer(data) ? data : Buffer.from(data));
  const out = path.join(dir, 'pack.mrpack');
  zip.writeZip(out);
  return out;
}

test('path → category mapping', () => {
  assert.strictEqual(categoryForPath('mods/sodium.jar'), 'mod');
  assert.strictEqual(categoryForPath('resourcepacks/faithful.zip'), 'resourcepack');
  assert.strictEqual(categoryForPath('shaderpacks/complementary.zip'), 'shaderpack');
  assert.strictEqual(categoryForPath('config/sodium.json'), 'config');
  assert.strictEqual(categoryForPath('options.txt'), 'extra');
});

test('safeRelPath blocks path traversal', () => {
  assert.strictEqual(safeRelPath('mods/a.jar'), 'mods/a.jar');
  assert.strictEqual(safeRelPath('../../etc/passwd'), null);
  assert.strictEqual(safeRelPath('mods/../../x'), null);
  assert.strictEqual(safeRelPath('/abs/path'), null);
});

test('readMrpack parses deps, files, env and overrides', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mr-'));
  try {
    const modData = crypto.randomBytes(2048);
    const index = {
      formatVersion: 1, game: 'minecraft', versionId: '2.1', name: 'My Pack', summary: 'cool',
      dependencies: { minecraft: '1.21.1', 'fabric-loader': '0.16.9' },
      files: [
        { path: 'mods/sodium.jar', hashes: { sha1: sha1(modData), sha512: sha512(modData) }, downloads: ['https://cdn.modrinth.com/sodium.jar'], fileSize: modData.length },
        { path: 'mods/serverthing.jar', hashes: { sha1: sha1(Buffer.from('x')) }, downloads: ['https://cdn.modrinth.com/s.jar'], env: { client: 'unsupported', server: 'required' }, fileSize: 10 },
        { path: 'mods/nodownload.jar', hashes: {}, downloads: [] } // se ignora (sin URL)
      ]
    };
    const file = writeMrpack(dir, index, { 'overrides/config/sodium.json': '{"a":1}', 'server-overrides/server.properties': 'x=1' });
    const pack = readMrpack(file);

    assert.strictEqual(pack.name, 'My Pack');
    assert.strictEqual(pack.mcVersion, '1.21.1');
    assert.strictEqual(pack.loader, 'fabric');
    assert.strictEqual(pack.loaderVersion, '0.16.9');
    assert.strictEqual(pack.files.length, 2); // el sin-URL se descartó
    assert.strictEqual(pack.files[0].category, 'mod');
    assert.strictEqual(pack.files[0].clientSupported, true);
    assert.strictEqual(pack.files[1].clientSupported, false); // server-only
    // overrides del cliente sí, server-overrides no
    assert.strictEqual(pack.overrides.length, 1);
    assert.strictEqual(pack.overrides[0].path, 'config/sodium.json');
    assert.strictEqual(pack.overrides[0].category, 'config');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('readMrpack rejects a non-mrpack zip', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mr-'));
  try {
    const zip = new AdmZip();
    zip.addFile('hello.txt', Buffer.from('hi'));
    const p = path.join(dir, 'bad.mrpack');
    zip.writeZip(p);
    assert.throws(() => readMrpack(p), /not a valid \.mrpack/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('buildMrpack round-trips through readMrpack', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mr-'));
  try {
    const a = crypto.randomBytes(512);
    const b = Buffer.from('options stuff');
    const buf = buildMrpack(
      { name: 'Exported', summary: 's', versionId: '1.0.0', mcVersion: '1.21.1', loader: 'fabric', loaderVersion: '0.16.9' },
      [{ path: 'mods/cool.jar', data: a }, { path: 'options.txt', data: b }, { path: '../evil', data: Buffer.from('no') }]
    );
    const out = path.join(dir, 'exp.mrpack');
    fs.writeFileSync(out, buf);

    const pack = readMrpack(out);
    assert.strictEqual(pack.name, 'Exported');
    assert.strictEqual(pack.mcVersion, '1.21.1');
    assert.strictEqual(pack.loader, 'fabric');
    // todo salió como overrides; el path peligroso se descartó
    const paths = pack.overrides.map((o) => o.path).sort();
    assert.deepStrictEqual(paths, ['mods/cool.jar', 'options.txt']);
    assert.ok(pack.overrides.find((o) => o.path === 'mods/cool.jar').data.equals(a));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
