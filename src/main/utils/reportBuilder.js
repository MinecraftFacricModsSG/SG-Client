// Arma los reportes (crash automático / "Reportar un problema") que van al
// backend y de ahí al Discord del staff. Todo pasa por redactText: ni el token
// de Minecraft ni el de la sesión salen nunca de la PC.

const fs = require('fs');
const os = require('os');
const { version: APP_VERSION } = require('../../../package.json');
const { redactText } = require('./redact');
const paths = require('../launcher/paths');
const { getAppLogPath } = require('../appLogger');
const { getSettings } = require('../store/settingsStore');
const { getGpuReport, summaryLine, osLine } = require('./systemInfo');
const { isValidId } = require('./safePath');

function readTail(filePath, maxBytes = 512 * 1024) {
  try {
    const stat = fs.statSync(filePath);
    const start = Math.max(0, stat.size - maxBytes);
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(stat.size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    fs.closeSync(fd);
    return redactText(buf.toString('utf-8'));
  } catch (err) {
    return '';
  }
}

function javaLineFromLauncherLog(text) {
  const m = text.match(/Java \((?:managed|custom|system)\): [^\n]+/);
  return m ? m[0] : '';
}

async function buildReport({ type, instance, crashReportPath = null, reason = '', description = '', includeLogs = true }) {
  const settings = getSettings();
  const gpu = await getGpuReport().catch(() => null);
  const id = instance && isValidId(instance.id) ? instance.id : null;
  const launcherLog = id ? readTail(paths.getInstanceLatestLogPath(id), 256 * 1024) : '';

  return {
    type,
    instanceId: id || '',
    instanceName: instance ? instance.displayName || '' : '',
    mcVersion: instance ? instance.mcVersion || '' : '',
    fabricVersion: instance ? instance.fabricVersion || '' : '',
    loader: instance ? instance.loader || (instance.fabricVersion ? 'fabric' : 'vanilla') : '',
    loaderVersion: instance ? instance.loaderVersion || instance.fabricVersion || '' : '',
    launcherVersion: APP_VERSION,
    os: osLine(),
    ramMb: Math.round(os.totalmem() / 1048576),
    allocatedMb: settings.maxMemoryMb,
    gpu: summaryLine(gpu),
    java: javaLineFromLauncherLog(launcherLog),
    reason: String(reason || '').slice(0, 1500),
    description: String(description || '').slice(0, 4000),
    crashReport: crashReportPath ? readTail(crashReportPath, 1024 * 1024) : '',
    gameLog: includeLogs && id ? readTail(paths.getInstanceGameLogPath(id), 768 * 1024) : '',
    launcherLog: includeLogs ? [launcherLog, readTail(getAppLogPath(), 128 * 1024)].filter(Boolean).join('\n\n===== app.log =====\n') : ''
  };
}

module.exports = { buildReport, readTail };
