// Updater propio para macOS.
//
// POR QUÉ EXISTE: el updater nativo de electron-updater en Mac (Squirrel.Mac /
// ShipIt) se niega a instalar la actualización si la app NO está firmada con un
// certificado "Developer ID" de Apple -- falla con "Could not get code signature
// for running application" o "Code signature ... did not pass validation". Por
// eso en Mac "no funcionaba": el check anda, pero la instalación revienta.
//
// ESTE FLUJO NO DEPENDE DE LA FIRMA:
//   1. descarga el .zip del release (arm64 o x64 según la Mac) y verifica sha512
//   2. lo descomprime con `ditto` (conserva symlinks/permisos del bundle; un
//      unzip normal rompe los frameworks de Electron)
//   3. lanza un script bash separado que espera a que este proceso termine,
//      reemplaza SG-Client.app y la vuelve a abrir
//
// BONUS ANTI-GATEKEEPER: un archivo descargado por la propia app (no por el
// navegador) NO lleva el atributo de cuarentena `com.apple.quarantine`, así que
// macOS no muestra el aviso de "app descargada de internet" en las
// actualizaciones. El aviso solo puede salir en la PRIMERA instalación.

const { app } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');
const { spawn, execFile } = require('child_process');
const { UPDATE_REPO_OWNER, UPDATE_REPO_NAME } = require('./config');
const appLog = require('./appLogger');

const STALL_TIMEOUT_MS = 30000; // si no llega ni un byte en 30s, se aborta
const PROGRESS_EVERY_MS = 100;

function execFileP(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { maxBuffer: 10 * 1024 * 1024, ...opts }, (err, stdout, stderr) => {
      if (err) {
        err.message = `${cmd} ${args.join(' ')} -> ${err.message} ${stderr || ''}`.trim();
        reject(err);
      } else {
        resolve({ stdout: String(stdout), stderr: String(stderr) });
      }
    });
  });
}

// Una Mac Apple Silicon corriendo SG-Client x64 por Rosetta también debe recibir
// el build arm64 (igual que hace electron-updater).
async function isArm64Mac() {
  if (process.arch === 'arm64') return true;
  try {
    const { stdout } = await execFileP('sysctl', ['-n', 'sysctl.proc_translated']);
    return stdout.trim() === '1';
  } catch (err) {
    return false;
  }
}

// Elige el .zip correcto de latest-mac.yml (files: [{url, sha512, size}, ...]).
function pickMacZip(files, wantArm64) {
  const zips = (files || []).filter((f) => f && typeof f.url === 'string' && /\.zip$/i.test(f.url));
  if (!zips.length) return null;

  const isArm = (f) => /arm64/i.test(f.url);
  if (wantArm64) return zips.find(isArm) || zips.find((f) => !isArm(f)) || null;
  return zips.find((f) => !isArm(f)) || null;
}

// electron-builder publica con tag "v<version>" (vPrefixedTagName por defecto).
function releaseUrlCandidates(version, fileName) {
  const base = `https://github.com/${UPDATE_REPO_OWNER}/${UPDATE_REPO_NAME}/releases/download`;
  const name = encodeURIComponent(fileName);
  return [`${base}/v${version}/${name}`, `${base}/${version}/${name}`];
}

async function downloadFile(url, dest, { sha512, size, onProgress } = {}) {
  const controller = new AbortController();
  let stallTimer = null;
  const bump = () => {
    clearTimeout(stallTimer);
    stallTimer = setTimeout(() => controller.abort(), STALL_TIMEOUT_MS);
  };

  bump();
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'User-Agent': `SG-Client/${app.getVersion()}` }
    });
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status} al descargar ${url}`);

    const total = Number(res.headers.get('content-length')) || size || 0;
    const hash = crypto.createHash('sha512');
    let received = 0;
    let lastReport = 0;

    const tracker = new Transform({
      transform(chunk, _enc, cb) {
        bump();
        hash.update(chunk);
        received += chunk.length;
        const now = Date.now();
        if (onProgress && now - lastReport >= PROGRESS_EVERY_MS) {
          lastReport = now;
          onProgress({ received, total, percent: total ? Math.min(100, (received / total) * 100) : null });
        }
        cb(null, chunk);
      }
    });

    await pipeline(Readable.fromWeb(res.body), tracker, fs.createWriteStream(dest));
    if (onProgress) onProgress({ received, total, percent: 100 });

    if (size && received !== size) throw new Error(`Tamaño inesperado: ${received} bytes (esperaba ${size})`);
    if (sha512) {
      const got = hash.digest('base64');
      if (got !== sha512) throw new Error('sha512 del update no coincide: descarga corrupta o adulterada');
    }
  } finally {
    clearTimeout(stallTimer);
  }
}

// /X/SG-Client.app/Contents/MacOS/SG-Client -> /X/SG-Client.app
function getCurrentBundlePath() {
  const exe = app.getPath('exe');
  const marker = '.app/Contents/MacOS';
  const idx = exe.indexOf(marker);
  return idx === -1 ? null : exe.slice(0, idx + 4);
}

function canWrite(p) {
  try {
    fs.accessSync(p, fs.constants.W_OK);
    return true;
  } catch (err) {
    return false;
  }
}

// Dónde instalar la versión nueva. Lo normal es reemplazar la app donde está.
// Pero si está corriendo desde el .dmg montado (/Volumes, solo lectura), desde
// "App Translocation" (la copia temporal de solo lectura que macOS usa cuando
// abrís una app recién bajada sin moverla a Aplicaciones), o en una carpeta sin
// permiso de escritura, se instala en /Applications (o ~/Applications).
function resolveInstallTarget(newAppPath) {
  const current = getCurrentBundlePath();
  const appName = path.basename(newAppPath);

  const movable =
    current &&
    !current.includes('/AppTranslocation/') &&
    !current.startsWith('/Volumes/') &&
    canWrite(path.dirname(current));

  if (movable) return current;

  if (canWrite('/Applications')) return path.join('/Applications', appName);

  const userApps = path.join(os.homedir(), 'Applications');
  fs.mkdirSync(userApps, { recursive: true });
  return path.join(userApps, appName);
}

function findAppBundle(dir) {
  const entry = fs.readdirSync(dir).find((name) => name.endsWith('.app'));
  return entry ? path.join(dir, entry) : null;
}

// Script que corre FUERA de la app (la app tiene que cerrarse para poder
// reemplazarse). Si algo falla a mitad de camino, restaura la versión vieja y
// la vuelve a abrir, para no dejar al usuario sin launcher.
function buildSwapScript() {
  return `#!/bin/bash
# Uso: swap.sh <pid de la app> <app nueva> <destino> <carpeta de trabajo> <log>
PID="$1"; NEW_APP="$2"; TARGET="$3"; WORKDIR="$4"; LOG="$5"
exec >>"$LOG" 2>&1
echo "[$(date '+%F %T')] swap: pid=$PID new=$NEW_APP target=$TARGET"

# 1) esperar (máx. ~30s) a que la app vieja termine de cerrarse
for _ in $(seq 1 300); do
  kill -0 "$PID" 2>/dev/null || break
  sleep 0.1
done

BACKUP="\${TARGET}.bvold"
rm -rf "$BACKUP"

# 2) apartar la versión vieja
if [ -e "$TARGET" ]; then
  if ! mv "$TARGET" "$BACKUP"; then
    echo "swap: no se pudo apartar la version vieja, se reabre sin actualizar"
    open "$TARGET"
    exit 1
  fi
fi

# 3) copiar la nueva (ditto conserva symlinks, permisos y firma del bundle)
if command -v ditto >/dev/null 2>&1; then
  ditto "$NEW_APP" "$TARGET"
else
  cp -R "$NEW_APP" "$TARGET"
fi

if [ $? -ne 0 ] || [ ! -d "$TARGET" ]; then
  echo "swap: fallo la copia, restaurando version vieja"
  rm -rf "$TARGET"
  [ -e "$BACKUP" ] && mv "$BACKUP" "$TARGET"
  open "$TARGET"
  exit 1
fi

# 4) sin cuarentena => macOS no vuelve a mostrar el aviso de Gatekeeper
xattr -cr "$TARGET" 2>/dev/null

rm -rf "$BACKUP" "$WORKDIR"
echo "swap: ok, abriendo $TARGET"
open "$TARGET"
`;
}

async function downloadWithRetry(info, dest, onProgress) {
  const urls = releaseUrlCandidates(info.version, info.zip.url);
  let lastErr = null;

  for (const url of urls) {
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        appLog.log(`[updater/mac] descargando ${url} (intento ${attempt})`);
        await downloadFile(url, dest, { sha512: info.zip.sha512, size: info.zip.size, onProgress });
        return;
      } catch (err) {
        lastErr = err;
        appLog.warn(`[updater/mac] descarga fallo: ${err.message}`);
        // 404 => probar el otro formato de tag, no reintentar la misma URL
        if (/HTTP 404/.test(err.message)) break;
      }
    }
  }
  throw lastErr || new Error('No se pudo descargar el update');
}

// updateInfo = result.updateInfo de electron-updater (version + files[]).
// Si todo sale bien, programa el reemplazo y cierra la app: la función
// resuelve justo antes de que el proceso termine.
async function downloadAndInstall(updateInfo, { onProgress, onStatus } = {}) {
  const wantArm64 = await isArm64Mac();
  const zip = pickMacZip(updateInfo.files, wantArm64);
  if (!zip) throw new Error(`latest-mac.yml no trae un .zip para ${wantArm64 ? 'arm64' : 'x64'}`);

  const workDir = path.join(app.getPath('userData'), 'pending-update');
  fs.rmSync(workDir, { recursive: true, force: true });
  fs.mkdirSync(workDir, { recursive: true });

  const zipPath = path.join(workDir, 'update.zip');
  const extractDir = path.join(workDir, 'extracted');
  fs.mkdirSync(extractDir);

  await downloadWithRetry({ version: updateInfo.version, zip }, zipPath, onProgress);

  if (onStatus) onStatus({ phase: 'installing', version: updateInfo.version });
  appLog.log('[updater/mac] descomprimiendo con ditto…');
  await execFileP('ditto', ['-x', '-k', zipPath, extractDir]);
  fs.rmSync(zipPath, { force: true });

  const newApp = findAppBundle(extractDir);
  if (!newApp) throw new Error('El zip del update no contiene ninguna .app');

  // Por si acaso: que nada de lo descargado lleve cuarentena.
  await execFileP('xattr', ['-cr', newApp]).catch(() => {});

  const target = resolveInstallTarget(newApp);
  appLog.log(`[updater/mac] instalando ${updateInfo.version} en ${target}`);

  const scriptPath = path.join(workDir, 'swap.sh');
  fs.writeFileSync(scriptPath, buildSwapScript(), { mode: 0o755 });
  const logPath = path.join(app.getPath('userData'), 'logs', 'update-swap.log');

  const child = spawn('/bin/bash', [scriptPath, String(process.pid), newApp, target, workDir, logPath], {
    detached: true,
    stdio: 'ignore'
  });
  child.unref();

  // Dejamos que el script tome el control: cerramos la app.
  setTimeout(() => app.quit(), 150);
}

module.exports = {
  downloadAndInstall,
  // exportados para tests
  pickMacZip,
  releaseUrlCandidates,
  downloadFile,
  buildSwapScript,
  resolveInstallTarget
};
