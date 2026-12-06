const os = require('os');
const { rulesAllow } = require('./rules');

function classpathSeparator() {
  return os.platform() === 'win32' ? ';' : ':';
}

// Reemplaza los ${placeholder} de los argumentos de Mojang/Fabric con los
// valores reales de esta sesión/lanzamiento.
function substitute(str, vars) {
  return str.replace(/\$\{(.+?)\}/g, (match, key) => (key in vars ? vars[key] : match));
}

// Los "arguments.jvm" / "arguments.game" modernos son un array donde cada
// elemento puede ser un string simple, o un objeto { rules, value } donde
// value puede ser un string o un array de strings (aplica solo si la regla
// del sistema operativo lo permite).
function resolveArgumentList(rawArgs, vars, features = {}) {
  const result = [];

  for (const item of rawArgs || []) {
    if (typeof item === 'string') {
      result.push(substitute(item, vars));
      continue;
    }

    if (!rulesAllow(item.rules, features)) continue;

    const values = Array.isArray(item.value) ? item.value : [item.value];
    values.forEach((v) => result.push(substitute(v, vars)));
  }

  return result;
}

function buildLaunchArgs({ mergedVersionJson, classpath, nativesDir, instanceDir, assetsDir, assetIndexId, session, modsFolder, librariesDir, resolution, fullscreen, launcherVersion = '1.0.0', quickPlayServer = null }) {
  const hasResolution = !!(resolution && resolution.width > 0 && resolution.height > 0);
  // Quick Play (1.20+): el JSON de la versión trae la regla "is_quick_play_multiplayer".
  const features = { has_custom_resolution: hasResolution, is_quick_play_multiplayer: !!quickPlayServer };

  const vars = {
    natives_directory: nativesDir,
    launcher_name: 'SG-Client',
    launcher_version: launcherVersion,
    classpath,
    classpath_separator: classpathSeparator(),
    library_directory: librariesDir || nativesDir,
    auth_player_name: session.username,
    version_name: mergedVersionJson.id,
    game_directory: instanceDir,
    assets_root: assetsDir,
    assets_index_name: assetIndexId,
    auth_uuid: session.uuid,
    auth_access_token: session.accessToken,
    clientid: session.uuid,
    auth_xuid: session.uuid,
    user_type: 'msa',
    version_type: mergedVersionJson.type || 'release',
    quick_play_multiplayer: quickPlayServer || '',
    quickPlayPath: '',
    user_properties: '{}',
    auth_session: session.accessToken,
    resolution_width: String(hasResolution ? resolution.width : 925),
    resolution_height: String(hasResolution ? resolution.height : 530)
  };

  const jvmArgs = mergedVersionJson.arguments
    ? resolveArgumentList(mergedVersionJson.arguments.jvm, vars, features)
    : [`-Djava.library.path=${nativesDir}`, '-cp', classpath];

  // Le dice a Fabric Loader que busque los mods en nuestra carpeta oculta en
  // vez de en "mods/" — así "mods/" nunca se crea ni se toca para nada.
  if (modsFolder) {
    jvmArgs.push(`-Dfabric.modsFolder=${modsFolder}`);
  }

  const gameArgs = mergedVersionJson.arguments
    ? resolveArgumentList(mergedVersionJson.arguments.game, vars, features)
    : (mergedVersionJson.minecraftArguments || '').split(' ').map((arg) => substitute(arg, vars));

  // Versiones viejas (minecraftArguments) no traen las reglas de resolución.
  if (hasResolution && !mergedVersionJson.arguments) {
    gameArgs.push('--width', vars.resolution_width, '--height', vars.resolution_height);
  }
  if (fullscreen) gameArgs.push('--fullscreen');

  // Entrar directo al server. 1.20+ ya lo agregó por la regla de arriba; las
  // versiones viejas usan --server/--port.
  if (quickPlayServer && !gameArgs.includes('--quickPlayMultiplayer')) {
    const m = quickPlayServer.match(/^(.*?)(?::(\d+))?$/);
    gameArgs.push('--server', m[1], '--port', m[2] || '25565');
  }

  return { jvmArgs, gameArgs };
}

// Lanza Java, guarda TODO lo que imprime en un archivo de log, y espera un
// margen corto antes de dar por exitoso el lanzamiento. Si el proceso se
// cierra solo antes de ese margen, es casi seguro un crash al arrancar
// (classpath roto, falta una librería nativa, versión de Java incorrecta,
// etc.) y lo reportamos como error en vez de decir "Jugando" a lo tonto.
function spawnGame({ javaPath = null, jvmArgs, mainClass, gameArgs, cwd, minMemoryMb = 1024, maxMemoryMb = 3072, extraJvmArgs = [], logFilePath, graceMs = 5000, onOutput = null }) {
  const { spawn } = require('child_process');
  const fs = require('fs');
  const { redactArgs } = require('../utils/redact');

  const finalJvmArgs = [
    `-Xms${minMemoryMb}M`,
    `-Xmx${maxMemoryMb}M`,
    ...extraJvmArgs,
    ...jvmArgs,
    mainClass,
    ...gameArgs
  ];

  // El accessToken de Minecraft va en los argumentos: NUNCA se escribe tal
  // cual en el log (los logs se comparten cuando algo falla).
  fs.appendFileSync(logFilePath, `\njava ${redactArgs(finalJvmArgs).join(' ')}\n\n--- salida de Java ---\n`);
  const logStream = fs.createWriteStream(logFilePath, { flags: 'a' });

  // En Windows usamos javaw.exe (subsistema GUI): nunca crea consola. java.exe
  // es una app de consola y con detached:true Windows le abre una terminal
  // propia. Si javaw no existe caemos a java.exe con windowsHide.
  const isWin = process.platform === 'win32';

  function startJava(exe) {
    const child = spawn(exe, finalJvmArgs, {
      cwd,
      detached: true,
      // No se oculta con javaw para no esconder la ventana del juego.
      windowsHide: !/javaw(\.exe)?$/i.test(exe),
      stdio: ['ignore', 'pipe', 'pipe']
    });
    child.stdout.pipe(logStream, { end: false });
    child.stderr.pipe(logStream, { end: false });

    // Además del archivo, la salida va en vivo a la consola de la app.
    if (onOutput) {
      child.stdout.on('data', (chunk) => onOutput('stdout', chunk));
      child.stderr.on('data', (chunk) => onOutput('stderr', chunk));
    }
    return child;
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;

    function attach(child, exe) {
      timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        child.unref();
        resolve(child);
      }, graceMs);

      child.on('exit', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new Error(`Minecraft closed by itself (exit code ${code}). Click "View log" for details.`));
      });

      child.on('error', (err) => {
        if (settled) return;
        clearTimeout(timer);
        if (/javaw(\.exe)?$/i.test(exe) && err.code === 'ENOENT') {
          attach(startJava('java'), 'java');
          return;
        }
        settled = true;
        reject(new Error(`Could not start Java: ${err.message}`));
      });
    }

    // Java gestionado por SG-Client (ruta absoluta) o el del sistema.
    const exe = javaPath || (isWin ? 'javaw' : 'java');
    attach(startJava(exe), exe);
  });
}

module.exports = { buildLaunchArgs, spawnGame, classpathSeparator };
