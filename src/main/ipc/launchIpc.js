const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const { playInstance } = require('../launcher/playInstance');
const { getInstanceLatestLogPath, getInstanceDir, getInstanceNativesDir } = require('../launcher/paths');
const appLog = require('../appLogger');
const { getSettings } = require('../store/settingsStore');
const { findLatestCrashReport, extractCrashReason } = require('../launcher/crashReports');
const { loadSession, currentBackendToken } = require('../auth/tokenStore');
const { ensureFreshSession } = require('../auth/freshSession');
const localStore = require('../store/instancesStore');
const playtime = require('../store/playtimeStore');
const backendApi = require('../services/backendApi');
const discordPresence = require('../discordPresence');
const { isValidId } = require('../utils/safePath');
const { clearVerifiedIndex } = require('../launcher/downloader');
const { buildReport } = require('../utils/reportBuilder');

const HEARTBEAT_MS = 5 * 60 * 1000;

const launchingInstances = new Set();
const launchAccounts = new Map();
let preparation = Promise.resolve();
const runningInstances = new Map(); // instanceId -> { child, startedAt }
const crashLogPaths = new Map(); // instanceId -> path to its last known crash report

function invalid() {
  return { ok: false, error: 'Invalid instance.' };
}

module.exports = function registerLaunchIpc(deps) {
  const { ipcMain, getWindow, shell } = deps;

  // Qué hacer con la ventana del launcher mientras se juega (Ajustes).
  let hiddenForGame = false;
  function applyOnLaunchBehavior() {
    const win = getWindow();
    if (!win || win.isDestroyed()) return;
    const mode = getSettings().onLaunch;
    if (mode === 'minimize') win.minimize();
    else if (mode === 'hide') {
      win.hide();
      hiddenForGame = true;
    }
  }
  function restoreAfterGame() {
    const win = getWindow();
    if (!win || win.isDestroyed()) return;
    if (hiddenForGame && runningInstances.size === 0) {
      hiddenForGame = false;
      win.show();
    }
  }

  ipcMain.handle('shell:open-external', (_event, url) => {
    if (typeof url !== 'string') return;
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') shell.openExternal(parsed.toString());
    } catch (err) {
      // URL inválida: se ignora
    }
  });

  ipcMain.handle('instances:estimate-size', async (_event, instanceId) => {
    if (!isValidId(instanceId)) return invalid();
    try {
      const token = currentBackendToken();
      if (!token) return { ok: false };
      const manifest = await backendApi.getInstanceManifest(token, instanceId);
      const totalBytes = (manifest.files || []).reduce((sum, f) => sum + (f.size || 0), 0);
      return { ok: true, totalBytes, fileCount: (manifest.files || []).length };
    } catch (err) {
      return { ok: false };
    }
  });

  ipcMain.handle('instances:stats', async (_event, instanceId) => {
    if (!isValidId(instanceId)) return invalid();
    try {
      const token = currentBackendToken();
      if (!token) throw new Error('You are not signed in.');
      return { ok: true, stats: await backendApi.getInstanceStats(token, instanceId) };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('instances:playtime', (_event, instanceId) => {
    if (!isValidId(instanceId)) return invalid();
    const entry = playtime.getPlaytime(instanceId);
    const running = runningInstances.get(instanceId);
    return { ok: true, ...entry, runningSince: running ? running.startedAt : null };
  });

  ipcMain.handle('instances:running', () => ({
    ok: true,
    running: [...runningInstances.entries()].map(([id, r]) => ({ id, startedAt: r.startedAt, name:r.name, username:r.username, accountId:r.accountId, icon:r.icon })),
    launching: [...launchingInstances]
  }));

  ipcMain.handle('instances:copy-libraries-from', async (_event, targetId, sourceId) => {
    if (!isValidId(targetId) || !isValidId(sourceId)) return invalid();
    try {
      const token = currentBackendToken();
      if (!token) throw new Error('You are not signed in.');
      return { ok: true, ...(await backendApi.copyLibrariesFrom(token, targetId, sourceId)) };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('instances:repair', async (_event, instanceId) => {
    if (!isValidId(instanceId)) return invalid();
    if (launchingInstances.has(instanceId) || runningInstances.has(instanceId)) {
      return { ok: false, error: 'Close the instance before repairing it.' };
    }

    try {
      const instanceDir = getInstanceDir(instanceId);
      // Borra la caché oculta, los mods activos y los nativos: todo se vuelve
      // a generar en el próximo lanzamiento. También se olvida el índice de
      // archivos verificados, así la próxima vez se re-hashea todo de verdad.
      ['.cache', '.active-mods'].forEach((folder) => {
        fs.rmSync(path.join(instanceDir, folder), { recursive: true, force: true });
      });
      fs.rmSync(getInstanceNativesDir(instanceId), { recursive: true, force: true });
      await clearVerifiedIndex();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('instances:open-log', (_event, instanceId) => {
    if (!isValidId(instanceId)) return invalid();
    const logPath = getInstanceLatestLogPath(instanceId);
    if (!fs.existsSync(logPath)) {
      return { ok: false, error: 'There is no log saved for this instance yet.' };
    }
    shell.openPath(logPath);
    return { ok: true };
  });

  ipcMain.handle('instances:open-crash-log', (_event, instanceId) => {
    if (!isValidId(instanceId)) return invalid();
    const crashLogPath = crashLogPaths.get(instanceId);
    if (!crashLogPath || !fs.existsSync(crashLogPath)) {
      return { ok: false, error: 'There is no crash report saved for this instance yet.' };
    }
    shell.openPath(crashLogPath);
    return { ok: true };
  });

  // Forzar cierre del juego (si se colgó).
  ipcMain.handle('instances:stop', (_event, instanceId) => {
    if (!isValidId(instanceId)) return invalid();
    const running = runningInstances.get(instanceId);
    if (!running) return { ok: false, error: 'This instance is not running.' };
    try {
      running.stoppedByUser = true;
      running.child.kill();
      // Si en 5 s no cerró, a la fuerza.
      setTimeout(() => {
        if (runningInstances.get(instanceId)===running) {
          try { running.child.kill('SIGKILL'); } catch (_) { /* ya cerró */ }
        }
      }, 5000).unref();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('instances:play', async (_event, instanceId, opts = {}) => {
    if (!isValidId(instanceId)) return invalid();
    const joinServer = !(opts && opts.join === false);
    if (launchingInstances.has(instanceId) || runningInstances.has(instanceId)) {
      return { ok: false, error: 'This instance is already running or starting.' };
    }

    launchingInstances.add(instanceId);
    const store=require('../auth/tokenStore');
    const selected=opts?.accountId ? store.loadSession(opts.accountId) : loadSession();
    if(opts?.accountId && (!selected || store.idOf(selected)!==opts.accountId)){launchingInstances.delete(instanceId);return {ok:false,error:'Account not found.'};}
    const accountId=store.idOf(selected);
    launchAccounts.set(instanceId,accountId);

    const sendProgress = (data) => {
      const win = getWindow();
      if (win && !win.isDestroyed()) win.webContents.send('launch:progress', { instanceId, ...data });
    };

    try {
      let session = selected;
      session = await ensureFreshSession(session);
      let token = session ? session.bvToken : null;

      // En la app instalada SIEMPRE hace falta una cuenta real de Microsoft
      // (antes había un "Test_Player" offline). Solo en desarrollo se permite.
      if ((!session || !session.mcAccessToken || !token) && app.isPackaged) {
        throw new Error('You need to sign in with your Microsoft account to play.');
      }

      const instance = token
        ? await backendApi.getInstance(token, instanceId)
        : localStore.getInstance(instanceId);

      if (!instance) throw new Error('Instance not found.');
      if (token && instance.canPlay === false) throw new Error('This account does not have permission to play this instance.');
      if (!instance.mcVersion) throw new Error('This instance does not have a Minecraft version configured.');

      let gameSession = session && session.mcAccessToken
        ? { username: session.profile.name, uuid: session.profile.id, accessToken: session.mcAccessToken }
        : { username: 'Dev_Player', uuid: '00000000-0000-0000-0000-000000000000', accessToken: '' };

      const launchedAt = Date.now();

      // Shared Java/libraries/assets are prepared one launch at a time; games run independently.
      sendProgress({phase:'checking',message:'Preparing shared game files…'});
      const work = preparation.then(async()=>{
        if(accountId){
          const own=store.loadSession(accountId);
          if(!own)throw new Error('Account session ended before launch.');
          const current=await ensureFreshSession(own);
          if(!current?.bvToken)throw new Error('Account session ended before launch.');
          token=current.bvToken;
          gameSession={username:current.profile.name,uuid:current.profile.id,accessToken:current.mcAccessToken};
          const permitted=await backendApi.getInstance(token,instanceId);
          if(!permitted||permitted.canPlay===false)throw new Error('This account does not have permission to play this instance.');
        }
        return playInstance({
        instance,
        session: gameSession,
        backendToken: token,
        onProgress: sendProgress,
        joinServer
      });});
      preparation=work.catch(()=>{});
      const child=await work;

      const running = { child, startedAt: Date.now(), stoppedByUser: false, heartbeat: null, accountId, username:gameSession.username, name:instance.displayName, icon:instance.icon||instance.thumbnail, token };
      runningInstances.set(instanceId, running);
      appLog.info(`Minecraft started: "${instance.displayName}" (${instance.mcVersion}${instance.loaderVersion || instance.fabricVersion ? ` + ${instance.loader || 'fabric'} ${instance.loaderVersion || instance.fabricVersion}` : ''}).`);
      applyOnLaunchBehavior();

      if (token) {
        backendApi.recordLaunch(token, instanceId).catch(() => {});
        backendApi.reportPresence(token, instanceId, 'start').catch(() => {});
        // Heartbeat: el backend sabe que seguimos jugando (analíticas y
        // "jugando ahora" correctos aunque el launcher se cierre de golpe).
        running.heartbeat = setInterval(() => {
          const own=accountId ? store.loadSession(accountId) : null;
          if(own?.bvToken) backendApi.reportPresence(own.bvToken, instanceId, 'heartbeat').catch(()=>{});
        }, HEARTBEAT_MS);
        running.heartbeat.unref();
      }

      running.discordEnabled=instance.discordEnabled!==false;
      if (running.discordEnabled) {
        const details = (instance.discordDetails || 'Playing {instance}').replace(/\{instance\}/g, instance.displayName);
        const state = (instance.discordState || '').replace(/\{instance\}/g, instance.displayName);
        running.activity={details,state:state||undefined,startedAt:running.startedAt};
        discordPresence.setActivity(running.activity);
      }

      child.once('exit', async (code) => {
        clearInterval(running.heartbeat);
        await child.sgCleanup?.catch(()=>{});
        runningInstances.delete(instanceId);
        playtime.recordSession(instanceId, running.startedAt);

        // Solo es "crash" si Minecraft dejó un crash report nuevo.
        const crashReportPath = code !== 0 && !running.stoppedByUser ? findLatestCrashReport(getInstanceDir(instanceId), launchedAt) : null;

        if (crashReportPath) {
          crashLogPaths.set(instanceId, crashReportPath);
          const reason = extractCrashReason(crashReportPath) || `Minecraft crashed (exit code ${code}).`;
          sendProgress({ phase: 'crashed', message: reason });

          // Reporte automático al staff (se puede apagar en Ajustes).
          const reportToken = (accountId ? store.loadSession(accountId)?.bvToken : null) || token;
          if (reportToken && getSettings().autoReportCrashes) {
            buildReport({ type: 'crash', instance, crashReportPath, reason })
              .then((report) => backendApi.sendReport(reportToken, report))
              .then(() => sendProgress({ phase: 'crash-reported', message: 'Crash report sent to the staff.' }))
              .catch((err) => appLog.warn(`No se pudo enviar el crash report: ${err.message}`));
          }
        } else {
          sendProgress({ phase: 'exited', message: running.stoppedByUser ? 'Minecraft was stopped.' : 'Minecraft closed.' });
        }

        if (token) backendApi.reportPresence((accountId ? store.loadSession(accountId)?.bvToken : null) || token, instanceId, 'stop').catch(() => {});
        if (runningInstances.size === 0) discordPresence.clearActivity();
        else {const last=[...runningInstances.values()].reverse().find(r=>r.discordEnabled);if(last)discordPresence.setActivity(last.activity);else discordPresence.clearActivity();}
        restoreAfterGame();
      });

      if(accountId&&!store.loadSession(accountId)){running.stoppedByUser=true;child.kill();}
      return { ok: true };
    } catch (err) {
      appLog.error(`Play failed for instance ${instanceId}: ${err.message}`);
      sendProgress({ phase: 'error', message: err.message });
      return { ok: false, error: err.message };
    } finally {
      launchingInstances.delete(instanceId);
      launchAccounts.delete(instanceId);
    }
  });

  // Si se cierra el launcher con el juego abierto, avisamos al backend.
  app.on('before-quit', () => {
    runningInstances.forEach((r,id)=>{const token=(r.accountId ? require('../auth/tokenStore').loadSession(r.accountId)?.bvToken : null)||r.token;if(token)backendApi.reportPresence(token,id,'stop').catch(()=>{});});
  });
};

// Para otras partes (almacenamiento, mover datos): qué instancias están abiertas.
module.exports.getRunningIds = () => [...runningInstances.keys(), ...launchingInstances];

module.exports.isAccountInUse=id=>[...launchAccounts.values()].includes(id)||[...runningInstances.values()].some(r=>r.accountId===id);
module.exports.stopAccount=id=>{for(const r of runningInstances.values())if(r.accountId===id){r.stoppedByUser=true;try{r.child.kill();}catch{}}};
