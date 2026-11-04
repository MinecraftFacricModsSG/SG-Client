const backendApi = require('../services/backendApi');
const { loadSession } = require('../auth/tokenStore');

function currentToken() {
  const session = loadSession();
  return session ? session.bvToken : null;
}

// Parseo de CSV bien simple a propósito: separa por coma O por salto de
// línea (para aceptar tanto "nick1,nick2,nick3" como una columna, una fila
// por nick), ignora una eventual fila de encabezado ("username"/"nick"/
// "player") y descarta vacíos. No hace falta nada más elaborado -- esto es
// una lista de nicks, no una hoja de cálculo con columnas múltiples.
const HEADER_WORDS = new Set(['username', 'usuario', 'nick', 'nickname', 'player', 'jugador']);

function parseUsernamesCsv(rawText) {
  const tokens = (rawText || '')
    .split(/[\r\n,;]+/)
    .map((t) => t.trim())
    .filter(Boolean)
    .filter((t) => !HEADER_WORDS.has(t.toLowerCase()));

  // Dedup preservando el primer casing con el que aparece cada nick.
  const seen = new Set();
  const result = [];
  tokens.forEach((t) => {
    const lower = t.toLowerCase();
    if (seen.has(lower)) return;
    seen.add(lower);
    result.push(t);
  });
  return result;
}

module.exports = function registerWhitelistIpc(deps) {
  const { ipcMain, dialog } = deps;

  ipcMain.handle('whitelist:list', async (_event, instanceId) => {
    try {
      const token = currentToken();
      if (!token) throw new Error('You are not signed in.');
      return { ok: true, entries: await backendApi.listWhitelist(token, instanceId) };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('whitelist:add', async (_event, instanceId, username) => {
    try {
      const token = currentToken();
      if (!token) throw new Error('You are not signed in.');
      return { ok: true, entry: await backendApi.addWhitelist(token, instanceId, username) };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('whitelist:bulk-add', async (_event, instanceId, usernames) => {
    try {
      const token = currentToken();
      if (!token) throw new Error('You are not signed in.');
      const result = await backendApi.bulkAddWhitelist(token, instanceId, usernames);
      return { ok: true, added: result.added, skipped: result.skipped };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  // Abre el explorador de archivos, lee el .csv elegido y devuelve la lista
  // de nicks ya parseada -- el renderer no tiene fs, así que todo esto pasa
  // acá en el proceso principal.
  ipcMain.handle('whitelist:pick-csv', async () => {
    const result = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: [{ name: 'CSV', extensions: ['csv', 'txt'] }]
    });
    if (result.canceled || !result.filePaths.length) return null;

    try {
      const fs = require('fs');
      const rawText = fs.readFileSync(result.filePaths[0], 'utf-8');
      return { usernames: parseUsernamesCsv(rawText) };
    } catch (err) {
      return { error: `Could not read that file: ${err.message}` };
    }
  });

  ipcMain.handle('whitelist:remove', async (_event, instanceId, entryId) => {
    try {
      const token = currentToken();
      if (!token) throw new Error('You are not signed in.');
      await backendApi.removeWhitelist(token, instanceId, entryId);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });
};
