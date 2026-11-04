// Todo lo relacionado con la cuenta de Minecraft del jugador: skin actual,
// cambiar skin, guardarropa local de skins, capas, y copiar la skin de otro
// jugador por su nombre.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { app } = require('electron');
const { getFreshSession } = require('../auth/freshSession');
const appLog = require('../appLogger');
const { assertId } = require('../utils/safePath');

const MC_API = 'https://api.minecraftservices.com';
const MAX_SKIN_BYTES = 256 * 1024;

// ---------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// Valida que el buffer sea un PNG y que tenga una de las dos medidas que
// Minecraft acepta para una skin (64x64 moderna, 64x32 antigua).
function readSkinPng(buffer) {
  if (!buffer || buffer.length < 33 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('That file is not a valid PNG image.');
  }
  if (buffer.length > MAX_SKIN_BYTES) {
    throw new Error('That image is too large to be a Minecraft skin.');
  }

  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  const valid = width === 64 && (height === 64 || height === 32);

  if (!valid) {
    throw new Error(`Skins must be 64×64 (or the old 64×32). This image is ${width}×${height}.`);
  }
  return { width, height };
}

// Lee un .png elegido/soltado por el usuario, sin cargar archivos enormes.
function readPngFile(filePath) {
  if (typeof filePath !== 'string' || !/\.png$/i.test(filePath)) throw new Error('Choose a PNG file.');
  const stat = fs.statSync(filePath);
  if (!stat.isFile() || stat.size > MAX_SKIN_BYTES) throw new Error('That image is too large to be a Minecraft skin.');
  return fs.readFileSync(filePath);
}

function toDataUrl(buffer) {
  return `data:image/png;base64,${buffer.toString('base64')}`;
}

function fromDataUrl(dataUrl) {
  const match = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl || '');
  if (!match) throw new Error('Invalid image data.');
  return Buffer.from(match[1], 'base64');
}

async function fetchBuffer(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  const res = await fetch(url, { signal: controller.signal }).finally(() => clearTimeout(timer));
  if (!res.ok) throw new Error(`Could not download the image (HTTP ${res.status}).`);
  return Buffer.from(await res.arrayBuffer());
}

// Traduce los errores típicos de la API de Minecraft a algo entendible.
async function mojangError(res, fallback) {
  if (res.status === 401) return 'Your session expired. Sign out and sign in again.';
  if (res.status === 429) return 'Mojang is limiting skin changes right now. Wait a minute and try again.';

  const data = await res.json().catch(() => null);
  const detail = data && (data.errorMessage || data.error);
  return detail || `${fallback} (HTTP ${res.status}).`;
}

async function requireAccountSession() {
  const session = await getFreshSession();
  if (!session || !session.mcAccessToken) {
    throw new Error('You need to be signed in with a real Microsoft account to do this.');
  }
  return session;
}

// ---------------------------------------------------------------------------
// Guardarropa (skins guardadas localmente)
// ---------------------------------------------------------------------------

function wardrobeDir() {
  const dir = path.join(app.getPath('userData'), 'skins');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function indexPath() {
  return path.join(wardrobeDir(), 'index.json');
}

function loadIndex() {
  try {
    const list = JSON.parse(fs.readFileSync(indexPath(), 'utf-8'));
    return Array.isArray(list) ? list : [];
  } catch (err) {
    return [];
  }
}

function saveIndex(list) {
  fs.writeFileSync(indexPath(), JSON.stringify(list, null, 2), 'utf-8');
}

function skinFile(id) {
  // El id llega del renderer: nunca puede armar una ruta fuera del guardarropa.
  assertId(id, 'skin id');
  return path.join(wardrobeDir(), `${id}.png`);
}

function cleanName(name, fallback) {
  const trimmed = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 32);
  return trimmed || fallback;
}

function addToWardrobe(buffer, { name, variant, source }) {
  readSkinPng(buffer);

  const id = crypto.randomUUID();
  fs.writeFileSync(skinFile(id), buffer);

  const entry = {
    id,
    name: cleanName(name, 'Untitled skin'),
    variant: variant === 'slim' ? 'slim' : 'classic',
    source: source || 'file',
    addedAt: Date.now()
  };

  const list = loadIndex();
  list.unshift(entry);
  saveIndex(list);
  return entry;
}

function withDataUrl(entry) {
  try {
    return { ...entry, dataUrl: toDataUrl(fs.readFileSync(skinFile(entry.id))) };
  } catch (err) {
    return null; // el archivo desapareció: se omite
  }
}

// ---------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------

module.exports = function registerAccountIpc(deps) {
  const { ipcMain, dialog, getWindow } = deps;

  const wrap = (fn) => async (event, ...args) => {
    try {
      return await fn(event, ...args);
    } catch (err) {
      appLog.log(`account IPC error: ${err.message}`);
      return { ok: false, error: err.message };
    }
  };

  // --- Elegir / leer un PNG del disco ---

  ipcMain.handle('account:pick-skin', async () => {
    const result = await dialog.showOpenDialog(getWindow ? getWindow() : undefined, {
      properties: ['openFile'],
      filters: [{ name: 'Skin image', extensions: ['png'] }]
    });

    if (result.canceled || !result.filePaths.length) return null;
    return { filePath: result.filePaths[0] };
  });

  // Lee un PNG y lo devuelve como data URL para previsualizarlo en 3D ANTES
  // de aplicarlo a la cuenta.
  ipcMain.handle('account:read-skin-file', wrap(async (_event, filePath) => {
    if (typeof filePath !== 'string' || !/\.png$/i.test(filePath)) {
      return { ok: false, error: 'Choose a PNG file.' };
    }
    const buffer = readPngFile(filePath);
    const { width, height } = readSkinPng(buffer);
    return { ok: true, dataUrl: toDataUrl(buffer), width, height, fileName: path.basename(filePath) };
  }));

  // --- Perfil: skin actual + capas ---

  ipcMain.handle('account:get-profile', wrap(async () => {
    const session = await requireAccountSession();

    const res = await fetch(`${MC_API}/minecraft/profile`, {
      headers: { Authorization: `Bearer ${session.mcAccessToken}` }
    });
    if (!res.ok) throw new Error(await mojangError(res, 'Could not load your Minecraft profile'));

    const profile = await res.json();
    const activeSkin = (profile.skins || []).find((s) => s.state === 'ACTIVE') || (profile.skins || [])[0] || null;

    let skin = null;
    if (activeSkin && activeSkin.url) {
      try {
        const buffer = await fetchBuffer(activeSkin.url);
        skin = { dataUrl: toDataUrl(buffer), variant: String(activeSkin.variant).toLowerCase() === 'slim' ? 'slim' : 'classic' };
      } catch (err) {
        appLog.log(`Could not download the current skin texture: ${err.message}`);
      }
    }

    const capes = [];
    for (const cape of (profile.capes || []).slice(0, 16)) {
      let dataUrl = null;
      try {
        dataUrl = cape.url ? toDataUrl(await fetchBuffer(cape.url)) : null;
      } catch (err) {
        // si una capa no baja, igual se lista (sin preview)
      }
      capes.push({ id: cape.id, alias: cape.alias || 'Cape', active: cape.state === 'ACTIVE', dataUrl });
    }

    return { ok: true, name: profile.name, skin, capes };
  }));

  // --- Cambiar skin ---

  async function uploadSkinBuffer(buffer, variant) {
    const session = await requireAccountSession();
    readSkinPng(buffer);

    const form = new FormData();
    form.append('variant', variant === 'slim' ? 'slim' : 'classic');
    form.append('file', new Blob([buffer], { type: 'image/png' }), 'skin.png');

    const res = await fetch(`${MC_API}/minecraft/profile/skins`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${session.mcAccessToken}` },
      body: form
    });

    if (!res.ok) throw new Error(await mojangError(res, 'Could not update the skin'));
    appLog.log(`Skin updated (${variant === 'slim' ? 'slim' : 'classic'}).`);
  }

  // Acepta la skin como ruta de archivo O como data URL (la vista previa del
  // launcher ya la tiene en memoria, sea de un archivo, del guardarropa o de
  // la propia cuenta).
  ipcMain.handle('account:change-skin', wrap(async (_event, { filePath, dataUrl, variant }) => {
    const buffer = filePath ? readPngFile(filePath) : fromDataUrl(dataUrl);
    await uploadSkinBuffer(buffer, variant);
    return { ok: true };
  }));

  ipcMain.handle('account:apply-wardrobe-skin', wrap(async (_event, { id, variant }) => {
    const entry = loadIndex().find((e) => e.id === id);
    if (!entry) throw new Error('That skin is no longer in your wardrobe.');
    await uploadSkinBuffer(fs.readFileSync(skinFile(id)), variant || entry.variant);
    return { ok: true };
  }));

  // Vuelve a la skin por defecto (Steve/Alex) de la cuenta.
  ipcMain.handle('account:reset-skin', wrap(async () => {
    const session = await requireAccountSession();
    const res = await fetch(`${MC_API}/minecraft/profile/skins/active`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${session.mcAccessToken}` }
    });
    if (!res.ok) throw new Error(await mojangError(res, 'Could not reset the skin'));
    appLog.log('Skin reset to default.');
    return { ok: true };
  }));

  // --- Capas ---

  ipcMain.handle('account:set-cape', wrap(async (_event, capeId) => {
    const session = await requireAccountSession();
    const headers = { Authorization: `Bearer ${session.mcAccessToken}` };

    const res = capeId
      ? await fetch(`${MC_API}/minecraft/profile/capes/active`, {
          method: 'PUT',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ capeId })
        })
      : await fetch(`${MC_API}/minecraft/profile/capes/active`, { method: 'DELETE', headers });

    if (!res.ok) throw new Error(await mojangError(res, 'Could not change the cape'));
    return { ok: true };
  }));

  // --- Guardarropa ---

  ipcMain.handle('account:wardrobe-list', wrap(async () => {
    return { ok: true, skins: loadIndex().map(withDataUrl).filter(Boolean) };
  }));

  ipcMain.handle('account:wardrobe-save', wrap(async (_event, { filePath, dataUrl, name, variant, source }) => {
    const buffer = filePath ? readPngFile(filePath) : fromDataUrl(dataUrl);
    const fallbackName = filePath ? path.basename(filePath).replace(/\.png$/i, '') : 'Untitled skin';
    const entry = addToWardrobe(buffer, { name: name || fallbackName, variant, source });
    return { ok: true, skin: withDataUrl(entry) };
  }));

  ipcMain.handle('account:wardrobe-rename', wrap(async (_event, { id, name }) => {
    const list = loadIndex();
    const entry = list.find((e) => e.id === id);
    if (!entry) throw new Error('Skin not found.');
    entry.name = cleanName(name, entry.name);
    saveIndex(list);
    return { ok: true };
  }));

  ipcMain.handle('account:wardrobe-set-variant', wrap(async (_event, { id, variant }) => {
    const list = loadIndex();
    const entry = list.find((e) => e.id === id);
    if (!entry) throw new Error('Skin not found.');
    entry.variant = variant === 'slim' ? 'slim' : 'classic';
    saveIndex(list);
    return { ok: true };
  }));

  ipcMain.handle('account:wardrobe-delete', wrap(async (_event, id) => {
    saveIndex(loadIndex().filter((e) => e.id !== id));
    try {
      fs.unlinkSync(skinFile(id));
    } catch (err) {
      // ya no estaba
    }
    return { ok: true };
  }));

  // --- Copiar la skin de otro jugador (por nombre) a tu guardarropa ---

  ipcMain.handle('account:import-player', wrap(async (_event, username) => {
    const name = String(username || '').trim();
    if (!/^[A-Za-z0-9_]{1,16}$/.test(name)) {
      throw new Error('That is not a valid Minecraft username.');
    }

    const lookup = await fetch(`https://api.mojang.com/users/profiles/minecraft/${encodeURIComponent(name)}`);
    if (lookup.status === 404 || lookup.status === 204) throw new Error(`No player called "${name}" exists.`);
    if (!lookup.ok) throw new Error(`Could not look up that player (HTTP ${lookup.status}).`);
    const { id, name: realName } = await lookup.json();

    const profileRes = await fetch(`https://sessionserver.mojang.com/session/minecraft/profile/${id}`);
    if (!profileRes.ok) throw new Error('Could not load that player\'s profile. Try again in a minute.');
    const profile = await profileRes.json();

    const prop = (profile.properties || []).find((p) => p.name === 'textures');
    if (!prop) throw new Error('That player has no skin.');

    const textures = JSON.parse(Buffer.from(prop.value, 'base64').toString('utf-8')).textures || {};
    if (!textures.SKIN || !textures.SKIN.url) throw new Error('That player uses the default skin — nothing to copy.');

    // Solo se descargan texturas del CDN oficial de Mojang.
    const url = new URL(textures.SKIN.url);
    if (!/(^|\.)minecraft\.net$/.test(url.hostname)) throw new Error('Unexpected skin location.');

    const buffer = await fetchBuffer(textures.SKIN.url);
    const slim = textures.SKIN.metadata && textures.SKIN.metadata.model === 'slim';
    const entry = addToWardrobe(buffer, { name: realName || name, variant: slim ? 'slim' : 'classic', source: 'player' });

    return { ok: true, skin: withDataUrl(entry) };
  }));

  // --- Guardar una skin en un archivo .png ---

  ipcMain.handle('account:export-skin', wrap(async (_event, { dataUrl, suggestedName }) => {
    const buffer = fromDataUrl(dataUrl);
    const result = await dialog.showSaveDialog(getWindow ? getWindow() : undefined, {
      defaultPath: `${cleanName(suggestedName, 'skin').replace(/[\\/:*?"<>|]/g, '_')}.png`,
      filters: [{ name: 'PNG image', extensions: ['png'] }]
    });
    if (result.canceled || !result.filePath) return { ok: true, canceled: true };
    fs.writeFileSync(result.filePath, buffer);
    return { ok: true, canceled: false };
  }));
};
