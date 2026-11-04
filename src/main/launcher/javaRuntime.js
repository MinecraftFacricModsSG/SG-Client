// Java automático: SG-Client baja solo el Java que pide cada versión de
// Minecraft (el mismo runtime oficial que usa el launcher de Mojang), así el
// jugador no tiene que instalar nada ni pelearse con "Java 17 vs 21".
//
//  - El JSON de la versión dice qué componente necesita
//    (javaVersion.component: "java-runtime-delta" = Java 21 para 1.21, etc.).
//  - El índice oficial de runtimes de Mojang lista, por plataforma, la URL del
//    manifiesto de cada componente; ese manifiesto lista cada archivo con su
//    sha1. Todo se verifica por hash.
//  - Se instala en game/runtimes/<componente>/ y se reutiliza entre instancias.
//  - Si el jugador eligió "Java personalizado" en Ajustes, se usa ese.
//  - Si la descarga falla (sin internet), se cae al Java del sistema si hay.

const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const paths = require('./paths');
const { downloadAll, fetchWithTimeout } = require('./downloader');
const { safeJoin } = require('../utils/safePath');

const RUNTIME_INDEX_URL = 'https://launchermeta.mojang.com/v1/products/java-runtime/2ec0cc96c44e5a76b9c8b7c39df7210883d12871/all.json';
const MARKER = '.sg-runtime.json';
const COMPONENT_RE = /^[a-z0-9-]{1,40}$/;

const installing = new Map(); // component -> Promise<javaPath>
let indexMemo = null;

function platformKey() {
  const arch = os.arch();
  if (process.platform === 'win32') return arch === 'arm64' ? 'windows-arm64' : arch === 'ia32' ? 'windows-x86' : 'windows-x64';
  if (process.platform === 'darwin') return arch === 'arm64' ? 'mac-os-arm64' : 'mac-os';
  return arch === 'ia32' ? 'linux-i386' : 'linux';
}

function javaExecutableIn(runtimeDir) {
  if (process.platform === 'win32') return path.join(runtimeDir, 'bin', 'javaw.exe');
  if (process.platform === 'darwin') {
    const bundled = path.join(runtimeDir, 'jre.bundle', 'Contents', 'Home', 'bin', 'java');
    if (fs.existsSync(bundled)) return bundled;
  }
  return path.join(runtimeDir, 'bin', 'java');
}

// En Windows siempre javaw.exe (subsistema GUI: nunca abre consola).
function preferWindowless(javaPath) {
  if (process.platform !== 'win32' || !javaPath) return javaPath;
  if (/java\.exe$/i.test(javaPath)) {
    const javaw = javaPath.replace(/java\.exe$/i, 'javaw.exe');
    if (fs.existsSync(javaw)) return javaw;
  }
  return javaPath;
}

// Corre `java -version` y devuelve { ok, version, major, line }.
function probeJava(javaPath) {
  // Para el probe se usa java.exe (javaw no imprime nada en Windows).
  const probePath = process.platform === 'win32' ? String(javaPath).replace(/javaw\.exe$/i, 'java.exe') : javaPath;
  const result = spawnSync(probePath, ['-version'], { encoding: 'utf-8', windowsHide: true, timeout: 15000 });
  if (result.error || result.status !== 0) return { ok: false };
  const output = `${result.stderr || ''}${result.stdout || ''}`.trim();
  // La primera línea puede ser "Picked up JAVA_TOOL_OPTIONS..." u otro aviso.
  const lines = output.split(/\r?\n/);
  const line = lines.find((l) => /version "/.test(l)) || lines[0] || '';
  const m = line.match(/version "(\d+)(?:\.(\d+))?/);
  let major = m ? parseInt(m[1], 10) : null;
  if (major === 1 && m && m[2]) major = parseInt(m[2], 10); // "1.8.0_x" => 8
  return { ok: true, line, major };
}

async function readMarker(runtimeDir) {
  try {
    return JSON.parse(await fsp.readFile(path.join(runtimeDir, MARKER), 'utf-8'));
  } catch (err) {
    return null;
  }
}

async function getRuntimeIndex() {
  if (indexMemo && Date.now() - indexMemo.at < 30 * 60 * 1000) return indexMemo.data;
  const res = await fetchWithTimeout(RUNTIME_INDEX_URL, { timeoutMs: 10000 });
  if (!res.ok) throw new Error(`Java runtime index: HTTP ${res.status}`);
  const data = await res.json();
  indexMemo = { at: Date.now(), data };
  return data;
}

async function installComponent(component, onProgress) {
  const runtimeDir = path.join(paths.getRuntimesDir(), component);
  const index = await getRuntimeIndex();
  const list = (index[platformKey()] || {})[component];
  const target = Array.isArray(list) ? list[0] : null;
  if (!target || !target.manifest || !target.manifest.url) {
    throw new Error(`Mojang has no ${component} Java runtime for ${platformKey()}.`);
  }

  const marker = await readMarker(runtimeDir);
  const javaPath = javaExecutableIn(runtimeDir);
  if (marker && marker.manifestSha1 === target.manifest.sha1 && fs.existsSync(javaPath)) {
    return javaPath; // ya instalado y al día
  }

  if (onProgress) onProgress({ message: `Downloading Java (${target.version && target.version.name ? target.version.name : component})…` });

  const manifestRes = await fetchWithTimeout(target.manifest.url, { timeoutMs: 15000 });
  if (!manifestRes.ok) throw new Error(`Java runtime manifest: HTTP ${manifestRes.status}`);
  const manifestText = await manifestRes.text();
  if (target.manifest.sha1 && crypto.createHash('sha1').update(manifestText).digest('hex') !== target.manifest.sha1) {
    throw new Error('The Java runtime manifest arrived corrupted.');
  }
  const manifest = JSON.parse(manifestText);

  const downloads = [];
  const executables = [];
  const links = [];
  for (const [rel, entry] of Object.entries(manifest.files || {})) {
    const dest = safeJoin(runtimeDir, rel);
    if (entry.type === 'directory') {
      await fsp.mkdir(dest, { recursive: true });
    } else if (entry.type === 'file' && entry.downloads && entry.downloads.raw) {
      downloads.push({ url: entry.downloads.raw.url, destPath: dest, sha1: entry.downloads.raw.sha1, size: entry.downloads.raw.size });
      if (entry.executable) executables.push(dest);
    } else if (entry.type === 'link' && entry.target) {
      links.push({ dest, target: entry.target });
    }
  }

  await downloadAll(downloads, {
    concurrency: 12,
    onProgress: ({ done, total }) => onProgress && onProgress({ message: `Downloading Java ${done}/${total}…`, done, total })
  });

  if (process.platform !== 'win32') {
    await Promise.all(executables.map((f) => fsp.chmod(f, 0o755).catch(() => {})));
    for (const l of links) {
      // El destino del link también tiene que quedar adentro del runtime.
      const resolved = path.resolve(path.dirname(l.dest), l.target);
      if (!resolved.startsWith(path.resolve(runtimeDir) + path.sep)) continue;
      await fsp.rm(l.dest, { force: true }).catch(() => {});
      await fsp.symlink(l.target, l.dest).catch(() => {});
    }
  }

  await fsp.writeFile(path.join(runtimeDir, MARKER), JSON.stringify({
    component,
    version: target.version ? target.version.name : null,
    manifestSha1: target.manifest.sha1,
    installedAt: Date.now()
  }));

  const finalPath = javaExecutableIn(runtimeDir);
  if (!fs.existsSync(finalPath)) throw new Error('The Java runtime was downloaded but its executable is missing.');
  return finalPath;
}

async function ensureComponent(component, onProgress) {
  if (!installing.has(component)) {
    installing.set(component, installComponent(component, onProgress).finally(() => installing.delete(component)));
  }
  return installing.get(component);
}

// Devuelve { javaPath, source: 'custom'|'managed'|'system', detail }.
async function resolveJava({ versionJson, settings = {}, onProgress, log = () => {} }) {
  const required = versionJson && versionJson.javaVersion ? versionJson.javaVersion : null;
  const component = required && COMPONENT_RE.test(String(required.component)) ? required.component : 'jre-legacy';
  const requiredMajor = required ? required.majorVersion : null;

  if (settings.javaMode === 'custom' && settings.javaPath) {
    const custom = preferWindowless(settings.javaPath);
    const probe = probeJava(custom);
    if (!probe.ok) throw new Error(`The custom Java in Settings does not work: ${settings.javaPath}`);
    if (requiredMajor && probe.major && probe.major < requiredMajor) {
      throw new Error(`This Minecraft version needs Java ${requiredMajor}+, but your custom Java is ${probe.major}. Switch Java to "Automatic" in Settings.`);
    }
    return { javaPath: custom, source: 'custom', detail: probe.line };
  }

  try {
    const javaPath = await ensureComponent(component, onProgress);
    return { javaPath, source: 'managed', detail: `${component}` };
  } catch (err) {
    log(`Managed Java (${component}) unavailable: ${err.message}`);

    // Sin internet: si ya hay un runtime instalado (aunque no sepamos si es el
    // último), se usa igual.
    const installed = javaExecutableIn(path.join(paths.getRuntimesDir(), component));
    if (fs.existsSync(installed)) return { javaPath: installed, source: 'managed', detail: `${component} (offline)` };

    const systemJava = process.platform === 'win32' ? 'javaw' : 'java';
    const probe = probeJava('java');
    if (probe.ok && (!requiredMajor || !probe.major || probe.major >= requiredMajor)) {
      return { javaPath: systemJava, source: 'system', detail: probe.line };
    }
    const wanted = requiredMajor ? `Java ${requiredMajor}` : 'Java';
    throw new Error(`Could not get ${wanted} automatically (${err.message}). Check your internet connection.`);
  }
}

// Para la pantalla de Ajustes.
async function getJavaStatus() {
  const root = paths.getRuntimesDir();
  let entries = [];
  try {
    entries = await fsp.readdir(root);
  } catch (err) {
    entries = [];
  }
  const installed = [];
  for (const name of entries) {
    const marker = await readMarker(path.join(root, name));
    if (marker) installed.push({ component: name, version: marker.version });
  }
  const system = probeJava('java');
  return { platform: platformKey(), installed, system: system.ok ? system.line : null };
}

module.exports = { resolveJava, getJavaStatus, probeJava, preferWindowless };
