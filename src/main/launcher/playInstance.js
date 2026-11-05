const fs = require('fs');
const path = require('path');
const os = require('os');

const paths = require('./paths');
const { getSettings, sanitizeJvmArgs } = require('../store/settingsStore');
const { getVanillaVersionJson, getFabricVersionJson } = require('./versionResolver');
const { resolveLibraries, extractNatives } = require('./libraries');
const { getAssetIndex, buildAssetDownloadList } = require('./assets');
const { downloadFile, downloadAll, saveVerifiedIndex } = require('./downloader');
const { resolveJava } = require('./javaRuntime');
const { getInstanceManifest } = require('./instanceManifest');
const { buildLaunchArgs, spawnGame, classpathSeparator } = require('./launch');
const { syncFileCache, placeFilesForLaunch, wipeCategoryFolders, getActiveModsDir, applyActivePacks, findMissingFiles } = require('./fileCache');
const backendApi = require('../services/backendApi');
const { API_BASE_URL } = require('../config');
const appLog = require('../appLogger');
const { version: APP_VERSION } = require('../../../package.json');

function pad2(n) {
  return String(n).padStart(2, '0');
}

// Guarda los últimos lanzamientos como sgclient-YYYYMMDD-HHMMSS.log en vez
// de pisarlos: cuando alguien dice "ayer crasheó" todavía hay log para mirar.
function archivePreviousLauncherLog(logFilePath) {
  const KEEP = 5;
  try {
    if (fs.existsSync(logFilePath) && fs.statSync(logFilePath).size > 0) {
      const d = new Date(fs.statSync(logFilePath).mtimeMs);
      const stamp = `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
      fs.renameSync(logFilePath, path.join(path.dirname(logFilePath), `sgclient-${stamp}.log`));
    }

    const dir = path.dirname(logFilePath);
    const archived = fs.readdirSync(dir).filter((n) => /^sgclient-\d{8}-\d{6}\.log$/.test(n)).sort();
    archived.slice(0, Math.max(0, archived.length - KEEP)).forEach((n) => fs.rmSync(path.join(dir, n), { force: true }));
  } catch (err) {
    // si no se puede archivar, simplemente se sobreescribe como antes
  }
}

// Node envuelve los errores de red (DNS, conexión rechazada, etc) dentro de
// "fetch failed" y esconde el motivo real en err.cause. Esto lo saca a la luz.
function describeError(err) {
  if (err && err.cause) {
    const causeMsg = err.cause.message || String(err.cause);
    return `${err.message}: ${causeMsg}`;
  }
  return err.message;
}

// Junta el JSON de vanilla con el de Fabric (si aplica): Fabric aporta sus
// propias librerías + mainClass, pero los argumentos de juego (usuario,
// assets, etc.) siguen siendo los de vanilla.
function mergeVersionJson(vanillaJson, fabricJson) {
  if (!fabricJson) return vanillaJson;

  return {
    ...vanillaJson,
    id: fabricJson.id || vanillaJson.id,
    mainClass: fabricJson.mainClass,
    libraries: [...(fabricJson.libraries || []), ...(vanillaJson.libraries || [])],
    arguments: {
      game: (vanillaJson.arguments && vanillaJson.arguments.game) || [],
      jvm: (vanillaJson.arguments && vanillaJson.arguments.jvm) || []
    }
  };
}

async function playInstance({ instance, session, backendToken, onProgress, joinServer = true }) {
  // El log se crea YA, antes de cualquier otra cosa, para que "Ver log"
  // siempre tenga algo que mostrar aunque falle en el primer paso.
  const logFilePath = paths.getInstanceLatestLogPath(instance.id);
  archivePreviousLauncherLog(logFilePath);
  fs.writeFileSync(logFilePath, `=== Launching "${instance.displayName}" — ${new Date().toISOString()} ===\n`);

  const appendLog = (line, level = 'info') => {
    try {
      fs.appendFileSync(logFilePath, `${line}\n`);
    } catch (err) {
      // Si ni esto funciona, no hay mucho más que hacer.
    }
  };

  const report = (phase, message, extra = {}) => {
    appendLog(`[${phase}] ${message}`);
    if (onProgress) onProgress({ phase, message, ...extra });
  };

  try {
    const settings = getSettings();
    appendLog(`System: ${os.type()} ${os.release()} (${os.arch()}) · ${Math.round(os.totalmem() / 1024 / 1024)} MiB RAM`);
    appendLog(`Minecraft ${instance.mcVersion}${instance.fabricVersion ? ` · Fabric ${instance.fabricVersion}` : ''} · SG-Client v${APP_VERSION}`);

    report('checking', 'Checking Minecraft client...');
    const vanillaJson = await getVanillaVersionJson(instance.mcVersion);

    let fabricJson = null;
    if (instance.fabricVersion) {
      fabricJson = await getFabricVersionJson(instance.mcVersion, instance.fabricVersion);
    }

    const mergedJson = mergeVersionJson(vanillaJson, fabricJson);

    // --- Java: el que pide esta versión (descargado y gestionado por SG-Client) ---
    report('checking', 'Preparing Java...');
    const java = await resolveJava({
      versionJson: vanillaJson,
      settings,
      log: (line) => appendLog(line, 'warn'),
      onProgress: ({ message, done, total }) => report('downloading', message, done !== undefined ? { done, total } : {})
    });
    appendLog(`Java (${java.source}): ${java.javaPath}${java.detail ? ` — ${java.detail}` : ''}`);

    // --- Cliente jar (vanilla, siempre; se verifica por hash real cada vez) ---
    const client = vanillaJson.downloads && vanillaJson.downloads.client;
    if (!client || !client.url) throw new Error('This Minecraft version has no client download.');
    const clientJarPath = path.join(paths.getVersionsDir(), instance.mcVersion, `${instance.mcVersion}.jar`);
    await downloadFile(client.url, clientJarPath, client.sha1, { size: client.size, trustIndex: false });

    // --- Librerías (vanilla + fabric) ---
    report('checking', 'Resolving libraries...');
    const { classpathEntries, nativeEntries } = resolveLibraries(mergedJson.libraries);
    appendLog(`Classpath libraries: ${classpathEntries.length} — natives: ${nativeEntries.length}`);

    const libraryDownloads = classpathEntries.map((e) => ({ url: e.url, destPath: e.destPath, sha1: e.sha1, size: e.size }));
    const nativeDownloads = nativeEntries.map((e) => ({ url: e.url, destPath: e.destPath, sha1: e.sha1, size: e.size }));

    // --- Assets ---
    report('checking', 'Resolving assets...');
    const { id: assetIndexId, index: assetIndexData } = await getAssetIndex(vanillaJson);
    const assetDownloads = buildAssetDownloadList(assetIndexData);

    // --- Instance files (mods/resourcepacks/shaders/config, from the backend) ---
    // These NEVER go through the generic downloader straight into their
    // real folders. They're cached hidden, named only by hash — see
    // fileCache.js for why.
    let manifestFiles = [];
    let encryptionKeyHex = null;

    if (backendToken) {
      report('checking', 'Checking instance files...');
      try {
        const manifest = await getInstanceManifest(backendToken, instance.id);
        manifestFiles = (manifest.files || []).map((f) => ({
          path: f.path,
          // downloadUrl = CDN (Cloudflare R2, link firmado); si no, el backend.
          url: typeof f.downloadUrl === 'string' && /^https:\/\//.test(f.downloadUrl) ? f.downloadUrl : `${API_BASE_URL}${f.downloadPath}`,
          sha1: f.sha1,
          size: f.size || 0,
          isFolder: !!f.isFolder,
          active: !!f.active,
          templateOnly: !!f.templateOnly,
          category: f.category
        }));

        // Todo se cifra siempre, sin depender de ningún checkbox — cada
        // instancia ya tiene su propia clave generada desde que se creó.
        const keyData = await backendApi.getEncryptionKey(backendToken, instance.id);
        encryptionKeyHex = keyData.key;

        appendLog(`Manifest: ${manifestFiles.length} file(s) specific to this instance.`);

        // Delta: solo se baja lo nuevo/cambiado. Se avisa cuánto es.
        const missing = await findMissingFiles(instance.id, manifestFiles);
        if (missing.count) {
          const mb = missing.bytes / 1048576;
          const sizeText = mb >= 1 ? `${mb.toFixed(mb >= 100 ? 0 : 1)} MB` : `${Math.max(1, Math.round(missing.bytes / 1024))} KB`;
          appendLog(`Update: ${missing.count} new/changed file(s), ${sizeText}.`);
          report('downloading', `Downloading ${missing.count} new file(s) (${sizeText})...`, { done: 0, total: missing.count });
        }
      } catch (err) {
        // Antes se seguía de largo y arrancaba Minecraft SIN los mods de la
        // instancia (vanilla), lo que confundía a todos. Ahora se corta acá.
        appendLog(`Could not fetch the instance manifest: ${describeError(err)}`, 'error');
        throw new Error(`Could not get this instance's files from the server: ${err.message}`);
      }
    }

    // --- Descarga todo (vanilla libs/natives/assets van directo; los
    // archivos propios de la instancia se sincronizan aparte, cacheados) ---
    const allDownloads = [...libraryDownloads, ...nativeDownloads, ...assetDownloads];
    const total = allDownloads.length + manifestFiles.length;
    let done = 0;

    report('downloading', `Downloading 0/${total} files...`, { done: 0, total });

    await downloadAll(allDownloads, {
      concurrency: 10,
      onProgress: ({ done: d }) => {
        done = d;
        report('downloading', `Downloading game files ${done}/${total}...`, { done, total });
      }
    });

    if (manifestFiles.length) {
      report('checking', 'Verifying instance files...');
      await syncFileCache(instance.id, manifestFiles, encryptionKeyHex, (file) => {
        appendLog(`INTEGRITY: "${file.path}" did not match its expected hash — re-downloading.`, 'warn');
      }, () => {
        done += 1;
        report('downloading', `Syncing instance files ${done}/${total}...`, { done, total });
      });
    }
    await saveVerifiedIndex();

    // --- Nativos: extraer a la carpeta de la instancia ---
    report('checking', 'Preparing native libraries...');
    const nativesDir = paths.getInstanceNativesDir(instance.id);
    fs.rmSync(nativesDir, { recursive: true, force: true });
    fs.mkdirSync(nativesDir, { recursive: true });
    extractNatives(nativeEntries.map((e) => e.destPath), nativesDir);

    // --- Archivos de la instancia: se colocan con su nombre real en
    // mods/resourcepacks/shaders/config recién ahora, justo antes de
    // lanzar. Se limpian de nuevo al cerrar el juego (más abajo) — la
    // caché oculta con nombres de hash es lo único que persiste.
    if (manifestFiles.length) {
      report('checking', 'Placing instance files...');
      await placeFilesForLaunch(instance.id, manifestFiles, encryptionKeyHex);
    }

    // Siempre corre, tenga o no la instancia archivos propios — así toda
    // instancia arranca con música en 0 la primera vez, no solo las que
    // tienen mods/resource packs.
    await applyActivePacks(instance.id, manifestFiles);

    // --- Classpath ---
    const classpathParts = [...classpathEntries.map((e) => e.destPath), clientJarPath];
    const classpath = classpathParts.join(classpathSeparator());

    // --- Argumentos y lanzamiento ---
    report('launching', 'Starting Minecraft...');
    const instanceDir = paths.getInstanceDir(instance.id);

    const { jvmArgs, gameArgs } = buildLaunchArgs({
      mergedVersionJson: mergedJson,
      classpath,
      nativesDir,
      instanceDir,
      assetsDir: paths.getAssetsDir(),
      assetIndexId,
      session,
      modsFolder: instance.fabricVersion ? await getActiveModsDir(instance.id) : null,
      librariesDir: paths.getLibrariesDir(),
      resolution: { width: settings.gameWidth, height: settings.gameHeight },
      fullscreen: settings.fullscreen,
      launcherVersion: APP_VERSION,
      // Quick join: entra directo al server de la instancia.
      quickPlayServer: joinServer && instance.serverAddress && instance.autoJoin !== false ? instance.serverAddress : null
    });
    if (joinServer && instance.serverAddress && instance.autoJoin !== false) appendLog(`Quick join: ${instance.serverAddress}`);

    // spawnGame espera unos segundos para confirmar que Java no crasheó al
    // toque; si crashea, esto lanza un error con el log real adjunto.
    const child = await spawnGame({
      javaPath: java.javaPath,
      jvmArgs,
      mainClass: mergedJson.mainClass,
      gameArgs,
      cwd: instanceDir,
      minMemoryMb: settings.minMemoryMb,
      maxMemoryMb: settings.maxMemoryMb,
      extraJvmArgs: sanitizeJvmArgs(settings.jvmArgs).value.split(/\s+/).filter(Boolean),
      logFilePath
    });

    // Siempre se limpia al cerrar — mods/, resourcepacks/, shaderpacks/ y
    // config/ deben quedar vacías otra vez.
    child.on('exit', async (code) => {
      appLog.info(`Minecraft exited (${instance.displayName}) with code ${code}.`);
      try {
        await wipeCategoryFolders(instance.id);
        appendLog('Instance files wiped after game exit (hidden cache kept for next launch).');
      } catch (err) {
        appendLog(`Could not wipe instance files: ${err.message}`, 'warn');
      }
    });

    report('playing', 'Playing');
    return child;
  } catch (err) {
    const detail = describeError(err);
    appendLog(`ERROR: ${detail}`, 'error');
    appLog.error(`Launch failed for "${instance.displayName}": ${detail}`);
    throw new Error(detail);
  }
}

module.exports = { playInstance };
