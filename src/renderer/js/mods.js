/* ---------------------------------------------------------------------------
   Archivos de una instancia (o globales): mods, resource packs y shaders.

   - Lista con íconos y metadata real del .jar (modId, versión, loader).
   - Al subir, se lee el .jar ANTES de enviarlo: si ya existe ese mod, se
     ofrece actualizarlo en vez de duplicarlo (y se avisa si es una versión
     más vieja o el mismo archivo exacto).
   - Selección múltiple + borrado en lote.
   - Actualizar un mod con un clic (elegís el .jar nuevo y listo).
   Depende de helpers globales de app.js ($, state, showToast, showConfirm,
   hasPermission, escapeHtml, formatBytes, makeDropZone, filesFromDropEvent,
   showView, loadConfigFiles).
--------------------------------------------------------------------------- */

const LIB_CATEGORY_LABELS = { mod: 'mods', resourcepack: 'resource packs', shaderpack: 'shaders' };
const LIB_CATEGORY_SINGULAR = { mod: 'mod', resourcepack: 'resource pack', shaderpack: 'shader pack' };
const LIB_ALLOWED_EXT = /\.(jar|zip|json|toml|cfg|properties|txt|png|jpg|jpeg)$/i;

const ICON = {
  upload: '<svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M5 20h14v-2H5v2zM12 2L6.5 7.5l1.42 1.42L11 5.83V16h2V5.83l3.08 3.09L17.5 7.5 12 2z"/></svg>',
  edit: '<svg viewBox="0 0 24 24" width="15" height="15"><path fill="currentColor" d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1 1 0 000-1.41l-2.34-2.34a1 1 0 00-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg>',
  trash: '<svg viewBox="0 0 24 24" width="15" height="15"><path fill="currentColor" d="M6 19a2 2 0 002 2h8a2 2 0 002-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/></svg>',
  update: '<svg viewBox="0 0 24 24" width="15" height="15"><path fill="currentColor" d="M12 4V1L8 5l4 4V6a6 6 0 11-6 6H4a8 8 0 108-8z"/></svg>',
  check: '<svg viewBox="0 0 24 24" width="14" height="14"><path fill="currentColor" d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg>',
  warn: '<svg viewBox="0 0 24 24" width="14" height="14"><path fill="currentColor" d="M12 2L1 21h22L12 2zm1 15h-2v-2h2v2zm0-4h-2V9h2v4z"/></svg>',
  file: '<svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M6 2h9l5 5v13a2 2 0 01-2 2H6a2 2 0 01-2-2V4a2 2 0 012-2zm8 1.5V8h4.5L14 3.5z"/></svg>',
  folder: '<svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M10 4l2 2h8a2 2 0 012 2v10a2 2 0 01-2 2H4a2 2 0 01-2-2V6a2 2 0 012-2h6z"/></svg>'
};

state.libSelected = new Set();
state.libSort = 'name';
state.libLastIndex = null;
state.libVisibleIds = [];
state.libLoaded = false;
state.libUploadItems = [];
state.libUploading = false;
state.libInspecting = false;
state.libCredits = new Map();
state.libCreditBusy = new Set();
state.libQueueFilter = 'all';
state.libEditNameTouched = false;
state.libEditVersionTouched = false;
state.libEditReplacementInfo = null;

/* ---------------- Helpers ---------------- */

function libSafeIcon(url){try{const u=new URL(url);return u.protocol==='https:'&&u.hostname==='cdn.modrinth.com'?u.href:null;}catch{return null;}}
function libCredit(lib){const local=lib.modrinth;return (local&&local.projectId?{...local,authors:local.owners||[]}:null)||state.libCredits.get(String(lib.sha1||'').toLowerCase());}
function libIconUrl(lib) {
  const remote=libSafeIcon(libCredit(lib)?.icon);if(remote)return remote;
  return lib.iconFile ? `${window.sg.config.apiBaseUrl}/uploads/libraries/${lib.iconFile}` : null;
}

function libInitials(name) {
  const words = String(name || '?').replace(/[^A-Za-z0-9 ]/g, ' ').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '?';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

function hueFromString(text) {
  let h = 0;
  for (let i = 0; i < text.length; i += 1) h = (h * 31 + text.charCodeAt(i)) % 360;
  return h;
}

// Ícono de la fila: el del propio mod si lo trae; si no, un cuadrado de color
// estable (siempre el mismo para el mismo nombre) con las iniciales.
function libIconHtml(lib, sizeClass = '') {
  const url = libIconUrl(lib);
  if (url) return `<img class="mod-icon ${sizeClass}" src="${escapeHtml(url)}" alt="" loading="lazy" />`;
  return libFallbackIconHtml(lib.name, sizeClass);
}

function libFallbackIconHtml(name, sizeClass = '') {
  return `<div class="mod-icon mod-icon-fallback ${sizeClass}" style="--h:${hueFromString(String(name))}">${escapeHtml(libInitials(name))}</div>`;
}

function timeAgo(ms) {
  if (!ms) return '';
  const diff = Date.now() - ms;
  const sec = Math.round(diff / 1000);
  if (sec < 45) return 'just now';
  const min = Math.round(sec / 60);
  if (min < 60) return `${min} min ago`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr} h ago`;
  const day = Math.round(hr / 24);
  if (day < 30) return `${day} d ago`;
  const mon = Math.round(day / 30);
  if (mon < 12) return `${mon} mo ago`;
  return `${Math.round(mon / 12)} y ago`;
}

// "sodium-fabric-0.5.8+mc1.21.jar" -> "sodium-fabric": sirve para reconocer
// el MISMO mod entre versiones cuando el jar no trae metadata.
function normalizeJarBase(fileName) {
  let base = String(fileName || '').toLowerCase().replace(/\.(jar|zip)$/i, '');
  base = base.replace(/^\d{10,}-/, ''); // prefijo de timestamp que agrega el servidor
  const cut = base.search(/[-_+\s]v?\d/);
  if (cut > 0) base = base.slice(0, cut);
  return base.replace(/[^a-z0-9]/g, '');
}

// Compara versiones de forma "suficientemente buena" (1.10.0 > 1.9.2).
// Devuelve 1 si a > b, -1 si a < b, 0 si iguales o no comparables.
function compareVersions(a, b) {
  const nums = (v) => (String(v || '').match(/\d+/g) || []).map(Number);
  const x = nums(a);
  const y = nums(b);
  if (!x.length || !y.length) return 0;
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d !== 0) return d > 0 ? 1 : -1;
  }
  return 0;
}

function libDisplayVersion(lib) {
  return lib.version || lib.modVersion || '';
}

function deriveLibraryNameFromFileName(fileName) {
  return String(fileName || '').replace(/\.(jar|zip)$/i, '');
}

function libCanManage() {
  return hasPermission('Library Admin');
}

/* ---------------- Vista principal ---------------- */

async function openLibrariesView(instanceId, instanceName) {
  state.librariesScope = instanceId || null;
  state.librariesCategory = 'mod';
  state.libSelected = new Set();
  state.libLastIndex = null;
  state.libLoaded = false;
  state.librariesCache = new Map();
  document.querySelectorAll('.category-tab').forEach((tab) => tab.classList.toggle('active', tab.dataset.category === 'mod'));

  $('#libraries-title').textContent = instanceId ? `Files for "${instanceName}"` : 'Global Files';
  $('#libraries-subtitle').textContent = instanceId
    ? 'Mods, resource packs, shaders and config specific to this instance'
    : 'Available to every instance';
  $('#btn-lib-add').classList.toggle('hidden', !libCanManage());
  $('#btn-lib-copy-from').classList.toggle('hidden', !instanceId || !libCanManage());
  $('#libraries-search').value = '';

  showView('libraries');
  if (window.SGF) window.SGF.onLibrariesOpened();
  await loadLibraries();
}

async function loadLibraries() {
  const isFileBrowser = ['config', 'extra'].includes(state.librariesCategory);

  $('#libraries-table-view').classList.toggle('hidden', isFileBrowser);
  $('.libraries-toolbar').classList.toggle('hidden', isFileBrowser);
  $('#config-files-view').classList.toggle('hidden', !isFileBrowser);
  $('#config-files-extra-hint').classList.toggle('hidden', state.librariesCategory !== 'extra');
  $('#btn-lib-add').classList.toggle('hidden', isFileBrowser || !libCanManage());
  $('#btn-config-file-upload').classList.toggle('hidden', !isFileBrowser || !libCanManage());

  if (isFileBrowser) {
    renderLibraryBulkBar();
    await loadConfigFiles();
    return;
  }

  $('#libraries-search').placeholder = `Search ${LIB_CATEGORY_LABELS[state.librariesCategory] || 'files'}…`;

  if (!state.libLoaded) renderLibrariesSkeleton();

  const result = await window.sg.libraries.list(state.librariesScope);
  if (!result.ok) {
    $('#libraries-error').textContent = result.error || 'Could not load libraries.';
    $('#libraries-list').innerHTML = '';
    return;
  }
  $('#libraries-error').textContent = '';

  state.librariesCache = new Map(result.libraries.map((lib) => [lib.id, lib]));
  state.libLoaded = true;

  // Lo seleccionado que ya no existe (borrado desde otro lado) se descarta.
  state.libSelected = new Set([...state.libSelected].filter((id) => state.librariesCache.has(id)));

  updateCategoryCounts();
  renderLibrariesTable();
  refreshLibraryCredits([...state.librariesCache.values()]).then(()=>renderLibrariesTable()).catch(()=>{});
}

async function refreshLibraryCredits(rows){
 if(!window.sg.modrinth.credits)return;
 const hashes=[...new Set(rows.map(r=>String(r.sha1||'').toLowerCase()).filter(h=>/^[a-f0-9]{40}$/.test(h)&&!state.libCredits.has(h)&&!state.libCreditBusy.has(h)))];
 for(const h of hashes)state.libCreditBusy.add(h);
 try{for(let i=0;i<hashes.length;i+=25){const batch=hashes.slice(i,i+25);const res=await window.sg.modrinth.credits(batch);if(res.ok)for(const h of batch)state.libCredits.set(h,res.credits?.[h]||null);}}
 finally{for(const h of hashes)state.libCreditBusy.delete(h);}
}

function updateCategoryCounts() {
  const counts = {};
  state.librariesCache.forEach((lib) => {
    const c = lib.category || 'mod';
    counts[c] = (counts[c] || 0) + 1;
  });

  document.querySelectorAll('.category-tab').forEach((tab) => {
    const cat = tab.dataset.category;
    let badge = tab.querySelector('.tab-count');
    if (!['mod', 'resourcepack', 'shaderpack'].includes(cat)) return;
    if (!badge) {
      badge = document.createElement('span');
      badge.className = 'tab-count';
      tab.appendChild(badge);
    }
    badge.textContent = counts[cat] || 0;
  });
}

function renderLibrariesSkeleton() {
  $('#libraries-list').innerHTML = Array.from({ length: 4 }, () => `
    <div class="mod-row mod-row-skeleton"><div class="mod-icon skeleton"></div><div class="mod-main"><div class="skeleton skeleton-line" style="width:38%"></div><div class="skeleton skeleton-line" style="width:62%"></div></div></div>
  `).join('');
  $('#libraries-summary').textContent = '';
}

function sortLibraries(list) {
  const sorted = [...list];
  if (state.libSort === 'updated') sorted.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  else if (state.libSort === 'size') sorted.sort((a, b) => (b.size || 0) - (a.size || 0));
  else sorted.sort((a, b) => String(a.name).localeCompare(String(b.name), undefined, { sensitivity: 'base' }));
  return sorted;
}

// Ids de mods repetidos en el mismo scope (dos versiones del mismo mod suelen
// romper el juego): se marcan en la lista.
function findDuplicateModIds() {
  const seen = new Map();
  state.librariesCache.forEach((lib) => {
    if ((lib.category || 'mod') !== 'mod' || !lib.modId) return;
    seen.set(lib.modId, (seen.get(lib.modId) || 0) + 1);
  });
  return new Set([...seen.entries()].filter(([, n]) => n > 1).map(([id]) => id));
}

function libRowHtml(lib, { selected, duplicate, canManage }) {
  const version = libDisplayVersion(lib);
  const pills = [];
  if (version) pills.push(`<span class="pill pill-version">${escapeHtml(version)}</span>`);
  if (lib.loader) pills.push(`<span class="pill pill-loader">${escapeHtml(lib.loader)}</span>`);
  if (duplicate) pills.push('<span class="pill pill-warn" title="Another file in this list is the same mod. Two versions of one mod usually crash the game.">Duplicate</span>');
  if (lib.isFolder) pills.push('<span class="pill">Folder</span>');
  const mrUpdate = state.modrinthUpdates && state.modrinthUpdates.get(lib.id);
  if (mrUpdate) pills.push(`<span class="pill pill-update" title="${escapeHtml(mrUpdate.from)} → ${escapeHtml(mrUpdate.to)}">Update: ${escapeHtml(mrUpdate.to)}</span>`);
  if (lib.active && lib.category !== 'mod') pills.push('<span class="pill pill-ok">Auto-enabled</span>');
  (lib.tags || []).forEach((t) => pills.push(`<span class="pill">${escapeHtml(t)}</span>`));

  const sub = [
    lib.modId ? `<code>${escapeHtml(lib.modId)}</code>` : null,
    escapeHtml(lib.originalName || ''),
    formatBytes(lib.size)
  ].filter(Boolean).join('<span class="dot">·</span>');

  const upgraded = lib.previousVersion && lib.previousVersion !== libDisplayVersion(lib)
    ? `<span class="mod-upgraded" title="Previous version">${escapeHtml(lib.previousVersion)} → ${escapeHtml(version || '?')}</span>`
    : '';

  const when = lib.updatedAt
    ? `<span title="${escapeHtml(new Date(lib.updatedAt).toLocaleString())}">${escapeHtml(timeAgo(lib.updatedAt))}</span>`
    : '';
  const who = lib.updatedBy || lib.uploadedBy;

  const actions = canManage ? `
    ${mrUpdate ? `<button class="icon-btn icon-btn-accent" data-act="modrinth-update" title="Update from Modrinth">${ICON.update}</button>` : ''}
    <button class="icon-btn" data-act="update" title="Update with a new file">${ICON.update}</button>
    <button class="icon-btn" data-act="edit" title="Edit">${ICON.edit}</button>
    <button class="icon-btn icon-btn-danger" data-act="delete" title="Delete">${ICON.trash}</button>
  ` : '';

  return `
    <div class="mod-row ${selected ? 'selected' : ''}" data-id="${escapeHtml(lib.id)}">
      ${canManage ? `<label class="mod-check"><input type="checkbox" data-select="${escapeHtml(lib.id)}" ${selected ? 'checked' : ''} /><span></span></label>` : ''}
      ${libIconHtml(lib)}
      <div class="mod-main">
        <div class="mod-title"><span class="mod-name">${escapeHtml(lib.name)}</span>${pills.join('')}</div>
        <div class="mod-sub">${sub}</div>
        ${libCredit(lib)?.authors?.length ? `<div class="mod-credit">Modrinth owner: ${escapeHtml(libCredit(lib).authors.join(", "))}</div>` : Array.isArray(lib.authors) && lib.authors.length ? `<div class="mod-credit">By ${escapeHtml(lib.authors.filter(a=>typeof a==="string").join(", "))}</div>` : ""}
        ${libCredit(lib) ? `<button type="button" class="mod-source-link" data-project="${escapeHtml(libCredit(lib).projectId)}">Modrinth ↗</button>` : ""}
        ${lib.description ? `<div class="mod-desc">${escapeHtml(lib.description)}</div>` : ''}
      </div>
      <div class="mod-meta">
        ${upgraded}
        <span class="mod-when">${when}${who ? ` <span class="muted small">· ${escapeHtml(who)}</span>` : ''}</span>
      </div>
      <div class="mod-actions">${actions}</div>
    </div>
  `;
}

// Separado de loadLibraries() para que el buscador pueda re-renderizar al
// instante (a cada letra) filtrando lo que ya está en caché, sin pegarle
// al backend de nuevo por cada tecla.
function renderLibrariesTable() {
  const container = $('#libraries-list');
  const query = ($('#libraries-search').value || '').trim().toLowerCase();
  const canManage = libCanManage();
  const duplicates = findDuplicateModIds();

  const inCategory = [...state.librariesCache.values()].filter((lib) => (lib.category || 'mod') === state.librariesCategory);
  const filtered = sortLibraries(inCategory.filter((lib) => {
    if (!query) return true;
    const haystack = `${lib.name} ${libDisplayVersion(lib)} ${lib.modId || ''} ${lib.originalName || ''} ${(lib.tags || []).join(' ')} ${libCredit(lib)?.authors?.join(' ')||''} ${libCredit(lib)?.title||''}`.toLowerCase();
    return haystack.includes(query);
  }));

  state.libVisibleIds = filtered.map((l) => l.id);

  if (!filtered.length) {
    const label = LIB_CATEGORY_LABELS[state.librariesCategory] || 'files';
    container.innerHTML = query
      ? `<div class="mod-empty"><p>No ${label} match “${escapeHtml(query)}”.</p></div>`
      : `<div class="mod-empty">${ICON.upload.replace('width="16" height="16"', 'width="34" height="34"')}<p>No ${label} here yet.</p>${canManage ? `<p class="muted small">Drop files anywhere on this page, or use “Upload file(s)”.</p>` : ''}</div>`;
  } else {
    container.innerHTML = filtered.map((lib) => libRowHtml(lib, {
      selected: state.libSelected.has(lib.id),
      duplicate: !!(lib.modId && duplicates.has(lib.modId) && state.librariesCategory === 'mod'),
      canManage
    })).join('');
  }

  const totalSize = inCategory.reduce((sum, l) => sum + (l.size || 0), 0);
  const dupCount = state.librariesCategory === 'mod' ? inCategory.filter((l) => l.modId && duplicates.has(l.modId)).length : 0;
  $('#libraries-summary').textContent = inCategory.length
    ? `${inCategory.length} ${LIB_CATEGORY_LABELS[state.librariesCategory] || 'files'} · ${formatBytes(totalSize)}${dupCount ? ` · ${dupCount} duplicated` : ''}`
    : '';

  renderLibraryBulkBar();
}

function renderLibraryBulkBar() {
  const bar = $('#libraries-bulk-bar');
  const count = state.libSelected.size;
  bar.classList.toggle('active', count > 0 && !['config', 'extra'].includes(state.librariesCategory));
  $('#libraries-bulk-count').textContent = `${count} selected`;

  const visible = state.libVisibleIds;
  const allSelected = visible.length > 0 && visible.every((id) => state.libSelected.has(id));
  $('#btn-lib-select-all').textContent = allSelected ? 'Deselect all' : `Select all (${visible.length})`;
}

function toggleLibrarySelection(id, checked, shiftKey) {
  const visible = state.libVisibleIds;
  const index = visible.indexOf(id);

  if (shiftKey && state.libLastIndex !== null && index !== -1) {
    const [from, to] = [Math.min(state.libLastIndex, index), Math.max(state.libLastIndex, index)];
    for (let i = from; i <= to; i += 1) {
      if (checked) state.libSelected.add(visible[i]);
      else state.libSelected.delete(visible[i]);
    }
  } else if (checked) {
    state.libSelected.add(id);
  } else {
    state.libSelected.delete(id);
  }

  if (index !== -1) state.libLastIndex = index;
  renderLibrariesTable();
}

async function deleteLibraries(ids) {
  const libs = ids.map((id) => state.librariesCache.get(id)).filter(Boolean);
  if (!libs.length) return;

  const names = libs.slice(0, 6).map((l) => `• ${l.name}`).join('\n');
  const more = libs.length > 6 ? `\n…and ${libs.length - 6} more` : '';
  const message = libs.length === 1
    ? `Delete “${libs[0].name}”? Players will stop receiving it on their next launch.`
    : `Delete these ${libs.length} files? Players will stop receiving them on their next launch.\n\n${names}${more}`;

  const confirmed = await showConfirm(message, {
    title: libs.length === 1 ? 'Delete file' : `Delete ${libs.length} files`,
    confirmText: 'Delete'
  });
  if (!confirmed) return;

  const result = libs.length === 1
    ? await window.sg.libraries.remove(state.librariesScope, libs[0].id)
    : await window.sg.libraries.bulkRemove(state.librariesScope, libs.map((l) => l.id));

  if (!result.ok) {
    showToast(result.error || 'Could not delete the files', 'error');
    return;
  }

  libs.forEach((l) => state.libSelected.delete(l.id));
  await loadLibraries();

  const deleted = result.deleted !== undefined ? result.deleted : 1;
  showToast(deleted === 1 ? 'File deleted' : `${deleted} files deleted`, 'success');
}

// Actualiza un archivo con uno nuevo en un solo paso (botón ⟳ de la fila).
async function quickUpdateLibrary(libraryId, row) {
  const lib = state.librariesCache.get(libraryId);
  if (!lib) return;

  const picked = await window.sg.libraries.pickReplacementFile();
  if (!picked) return;

  const inspected = await window.sg.libraries.inspectFiles([picked.filePath]);
  const file = inspected.ok ? inspected.files[0] : null;
  const info = file && file.info;

  if (file && file.sha1 && file.sha1 === lib.sha1) {
    showToast('That is exactly the same file that is already uploaded.', 'info');
    return;
  }

  // Si ambos traen modId y NO coincide, probablemente eligió el archivo equivocado.
  if (info && info.modId && lib.modId && info.modId !== lib.modId) {
    const ok = await showConfirm(
      `This file is “${info.name}” (${info.modId}), but you are updating “${lib.name}” (${lib.modId}). Replace anyway?`,
      { title: 'Different mod', confirmText: 'Replace anyway' }
    );
    if (!ok) return;
  }

  const fromVersion = libDisplayVersion(lib);
  const toVersion = info && info.version ? info.version : '';

  if (fromVersion && toVersion && compareVersions(toVersion, fromVersion) < 0) {
    const ok = await showConfirm(
      `The new file (${toVersion}) is OLDER than the current one (${fromVersion}). Replace anyway?`,
      { title: 'Older version', confirmText: 'Replace anyway' }
    );
    if (!ok) return;
  }

  if (row) row.classList.add('busy');
  const result = await window.sg.libraries.update(state.librariesScope, libraryId, {
    filePath: picked.filePath,
    fileName: picked.fileName,
    version: toVersion || undefined
  });
  if (row) row.classList.remove('busy');

  if (!result.ok) {
    showToast(result.error || 'Could not update the file', 'error');
    return;
  }

  await loadLibraries();
  showToast(
    fromVersion && toVersion && fromVersion !== toVersion
      ? `${lib.name} updated: ${fromVersion} → ${toVersion}`
      : `${lib.name} updated`,
    'success'
  );
}

/* ---------------- Modal de subida ---------------- */

function findLibraryMatch(item) {
  const pool = [...state.librariesCache.values()].filter((l) => (l.category || 'mod') === state.librariesCategory);
  if (!pool.length || item.isFolder) return null;

  if (item.sha1) {
    const same = pool.find((l) => l.sha1 === item.sha1);
    if (same) return { lib: same, type: 'identical' };
  }

  if (item.info && item.info.modId) {
    const byId = pool.find((l) => l.modId && l.modId === item.info.modId);
    if (byId) return { lib: byId, type: 'id' };
  }

  const base = normalizeJarBase(item.fileName);
  if (base.length >= 3) {
    const byName = pool.find((l) => {
      if (normalizeJarBase(l.originalName) !== base) return false;
      // Si los dos tienen modId y son distintos, NO es el mismo mod.
      return !(l.modId && item.info && item.info.modId && l.modId !== item.info.modId);
    });
    if (byName) return { lib: byName, type: 'name' };
  }
  return null;
}

async function addLibraryUploadFiles(files) {
  if(state.libUploading||state.libInspecting||!libCanManage())return;
  const allowed=state.librariesCategory==='mod'?/\.jar$/i:/\.zip$/i;
  const fresh=files.filter(f=>allowed.test(f.fileName)&&(!f.isFolder||state.librariesCategory!=='mod')&&!state.libUploadItems.some(i=>i.filePath===f.filePath));
  if(fresh.length!==files.length)showToast(`${files.length-fresh.length} duplicate or unsupported files skipped`,'info');
  if (!fresh.length) return;

  state.libInspecting=true;
  $('#lib-upload-progress').classList.add('active','is-inspecting');$('#lib-upload-progress-label').textContent='Reading file metadata…';$('#lib-upload-file').textContent='Checking hashes and mod information';$('#lib-upload-percent').textContent='';$('#lib-upload-stop').classList.add('hidden');
  updateLibraryUploadSummary();
  try {
  const nonFolders = fresh.filter((f) => !f.isFolder);
  const scope=state.librariesScope,category=state.librariesCategory;
  const inspected = nonFolders.length ? await window.sg.libraries.inspectFiles(nonFolders.map((f) => f.filePath)) : { ok: true, files: [] };
  if(!inspected.ok){$('#lib-modal-error').textContent=inspected.error||'Could not inspect files';return;}
  const byPath = new Map((inspected.ok ? inspected.files : []).map((f) => [f.filePath, f]));

  if(scope!==state.librariesScope||category!==state.librariesCategory||!$('#library-modal').classList.contains('active'))return;
  fresh.forEach((f) => {
    const meta = byPath.get(f.filePath) || {};
    const info = meta.info || null;
    const baseName = f.isFolder ? f.folderName : f.fileName;

    const item = {
      key: `${f.filePath}-${Math.random().toString(36).slice(2, 7)}`,
      filePath: f.filePath,
      fileName: f.fileName,
      isFolder: !!f.isFolder,
      folderName: f.folderName,
      size: meta.size || f.size || 0,
      sha1: meta.sha1 || f.sha1 || null,
      info,
      name: (typeof info?.name==='string' && info.name) || deriveLibraryNameFromFileName(baseName),
      version: typeof info?.version==='string' ? info.version : '',
      active: state.librariesCategory !== 'mod',
      match: null,
      mode: 'new',
      status: 'pending',
      error: ''
    };

    if(item.sha1 && state.libUploadItems.some(i=>i.sha1===item.sha1))return;
    const match = findLibraryMatch(item);
    if (match) {
      item.match = match;
      item.mode = match.type === 'identical' || match.type === 'name' || compareVersions(item.version,libDisplayVersion(match.lib))<0 ? 'skip' : 'update';
    }
    if(item.info?.modId&&state.libUploadItems.some(i=>i.info?.modId===item.info.modId)){item.mode='skip';item.queueConflict=true;}
    state.libUploadItems.push(item);
  });

  } finally {state.libInspecting=false;$('#lib-upload-progress').classList.remove('active','is-inspecting');renderLibraryUploadList();}
  refreshLibraryCredits(state.libUploadItems).then(()=>{if(!state.libUploading&&$('#library-modal').classList.contains('active'))renderLibraryUploadList();}).catch(()=>{});
}

function libItemBanner(item) {
  if (item.status === 'done') return `<div class="up-banner up-ok">${ICON.check}<span>${item.mode === 'update' ? 'Updated' : 'Uploaded'}</span></div>`;
  if (item.status === 'skipped') return `<div class="up-banner up-muted"><span>Skipped</span></div>`;
  if (item.status === 'failed') return `<div class="up-banner up-bad">${ICON.warn}<span>${escapeHtml(item.error || 'Failed')}</span></div>`;
  if (item.status === 'uploading') return `<div class="up-banner up-info"><span class="lib-upload-spinner" aria-hidden="true"></span><span>Uploading…</span></div>`;

  if(item.queueConflict)return `<div class="up-banner up-warn">${ICON.warn}<span>Another version of this mod is in the queue. Remove it before adding this version.</span></div>`;
  if (!item.match) {
    return `<div class="up-banner up-new"><span>New ${LIB_CATEGORY_SINGULAR[state.librariesCategory] || 'file'}</span></div>`;
  }

  const lib = item.match.lib;
  const current = libDisplayVersion(lib);

  if (item.match.type === 'identical') {
    return `
      <div class="up-banner up-muted">${ICON.check}<span>Identical to “${escapeHtml(lib.name)}”, already uploaded.</span>
        <select data-up-mode="${item.key}">
          <option value="skip" ${item.mode === 'skip' ? 'selected' : ''}>Skip it</option>
          <option value="new" ${item.mode === 'new' ? 'selected' : ''}>Upload anyway</option>
        </select>
      </div>`;
  }

  const older = current && item.version && compareVersions(item.version, current) < 0;
  const arrow = current || item.version ? `<b>${escapeHtml(current || '?')} → ${escapeHtml(item.version || '?')}</b>` : '';
  const hint = item.match.type === 'name' ? 'Looks like an update of' : 'Update for';

  return `
    <div class="up-banner ${older ? 'up-warn' : 'up-update'}">${older ? ICON.warn : ICON.update}
      <span>${hint} “${escapeHtml(lib.name)}” ${arrow}${older ? ' · <em>older than current</em>' : ''}</span>
      <select data-up-mode="${item.key}">
        <option value="skip" ${item.mode === "skip" ? "selected" : ""}>Skip for now</option>
        <option value="update" ${item.mode === 'update' ? 'selected' : ''}>Update existing</option>
        <option value="new" ${item.mode === 'new' ? 'selected' : ''}>Upload as new</option>
      </select>
    </div>`;
}

function renderLibraryUploadList() {
  const container = $('#lib-picked-list');
  container.innerHTML = '';

  if (!state.libUploadItems.length) {
    container.innerHTML = '<p class="muted small lib-picked-empty">No files chosen yet.</p>';
    updateLibraryUploadSummary();
    return;
  }

  state.libUploadItems.filter(item=>state.libQueueFilter==='all'||(state.libQueueFilter==='review'&&(item.mode==='skip'||item.match))||(state.libQueueFilter==='failed'&&item.status==='failed')).forEach((item) => {
    const row = document.createElement('div');
    row.className = `up-card up-${item.status}`;
    row.dataset.key = item.key;

    const credit=libCredit(item);
    const remoteIcon=libSafeIcon(credit?.icon);
    const localIcon=/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(item.info?.iconDataUrl||'')?item.info.iconDataUrl:null;
    const icon = remoteIcon||localIcon
      ? `<img class="mod-icon" src="${escapeHtml(remoteIcon||localIcon)}" alt="" />`
      : libFallbackIconHtml(item.name);

    const nameDisabled = item.mode === 'update' ? 'disabled title="The existing name is kept when updating"' : '';
    const showName = item.mode === 'update' && item.match ? item.match.lib.name : item.name;
    const metaBits = [
      item.info && item.info.loader ? `<span class="pill pill-loader">${escapeHtml(item.info.loader)}</span>` : '',
      item.info && item.info.modId ? `<code>${escapeHtml(item.info.modId)}</code>` : '',
      `<span>${formatBytes(item.size)}</span>`
    ].filter(Boolean).join('<span class="dot">·</span>');

    row.innerHTML = `
      <div class="up-head">
        ${icon}
        <div class="up-title">
          <div class="up-file"><span>${escapeHtml(credit?.title||item.name)}</span>${credit?'<span class="pill">Modrinth</span>':""}</div>
          <div class="up-filename">${escapeHtml(item.fileName)}</div>
          <div class="mod-sub">${metaBits}</div>
          ${item.info?.authors?.length ? `<div class="mod-credit">By ${escapeHtml(item.info.authors.join(", "))}</div>` : credit?.authors?.length ? `<div class="mod-credit">Modrinth owner: ${escapeHtml(credit.authors.join(", "))}</div>` : `<div class="mod-credit muted">Author not declared</div>`}
          ${credit?.description ? `<div class="up-description">${escapeHtml(String(credit.description).slice(0,240))}</div>` : ""}
        </div>
        <button type="button" class="lib-picked-remove" data-up-remove="${item.key}" title="Remove" ${state.libUploading ? 'disabled' : ''}>&times;</button>
      </div>
      ${libItemBanner(item)}
      <div class="up-fields">
        <input type="text" data-up-name="${item.key}" value="${escapeHtml(showName)}" placeholder="Name" ${nameDisabled} />
        <input type="text" data-up-version="${item.key}" value="${escapeHtml(item.version)}" placeholder="Version (optional)" />
      </div>
      ${state.librariesCategory !== 'mod' && item.mode !== 'skip' ? `
        <label class="lib-picked-active-toggle">
          <input type="checkbox" data-up-active="${item.key}" ${item.active ? 'checked' : ''} />
          Enable automatically when the instance launches
        </label>` : ''}
    `;
    if(state.libUploading||item.status==='done'||item.queueConflict)row.querySelectorAll('input,select').forEach(el=>el.disabled=true);
    container.appendChild(row);
  });

  updateLibraryUploadSummary();
}

function updateLibraryUploadSummary() {
  const items = state.libUploadItems;
  const active = items.filter((i) => i.status === 'pending' || i.status === 'failed');
  const updates = active.filter((i) => i.mode === 'update').length;
  const skips = active.filter((i) => i.mode === 'skip').length;
  const news = active.length - updates - skips;

  const parts = [];
  if (news) parts.push(`${news} new`);
  if (updates) parts.push(`${updates} update${updates === 1 ? '' : 's'}`);
  if (skips) parts.push(`${skips} skipped`);
  const bytes=active.filter(i=>i.mode!=='skip').reduce((n,i)=>n+i.size,0);
  if(bytes)parts.push(formatBytes(bytes));
  $('#lib-upload-summary').textContent = state.libInspecting?'Reading metadata…':parts.join(' · ');
  for(const id of ['btn-lib-pick','btn-lib-pick-folder','btn-lib-cancel'])$('#'+id).disabled=state.libUploading||state.libInspecting;

  const doable = active.filter((i) => i.mode !== 'skip'&&!i.queueConflict).length;
  $('#lib-queue-count').textContent=`${items.length} files · ${formatBytes(items.reduce((n,i)=>n+i.size,0))}`;
  $('#lib-queue-review').textContent=`${skips} skipped · ${updates} replacements`;
  $('#lib-queue-clear').disabled=state.libUploading||state.libInspecting||!items.length;
  const btn = $('#btn-lib-submit');
  btn.disabled = state.libUploading || state.libInspecting || doable === 0;
  btn.textContent = doable ? `Upload ${doable} file${doable === 1 ? '' : 's'}` : 'Upload';
}

function openLibraryUploadModal(files = []) {
  if(state.libUploading||state.libInspecting||!libCanManage())return;
  state.libQueueFilter='all';$('#lib-queue-filter').value='all';
  state.libUploadItems = [];
  state.libUploading = false;
  $('#lib-modal-error').textContent = '';
  $('#lib-upload-progress').classList.remove('active','is-transferring','is-inspecting');updateLibUploadRing(0,0);
  renderLibraryUploadList();
  $('#library-modal').classList.add('active');
  if (files.length) addLibraryUploadFiles(files);
}

function updateLibUploadRing(done,total){const percent=total?Math.round(done/total*100):0;$('#lib-upload-ring').style.setProperty('--upload-pct',`${percent}%`);$('#lib-upload-percent').textContent=`${percent}%`;}

async function submitLibraryUploads() {
  if (state.libUploading || state.libInspecting || !libCanManage()) return;

  const queue = state.libUploadItems.filter((i) => i.status === 'pending' || i.status === 'failed');
  queue.forEach((i) => { if (i.mode === 'skip') i.status = 'skipped'; });

  const work = queue.filter((i) => i.mode !== 'skip'&&!i.queueConflict);
  const scope=state.librariesScope,category=state.librariesCategory;
  if (!work.length) return;

  state.libUploading = true;state.libStopRequested=false;
  $('#lib-upload-stop').classList.remove('hidden');$('#lib-upload-stop').disabled=false;
  $('#lib-modal-error').textContent = '';
  const progress = $('#lib-upload-progress');
  progress.classList.add('active','is-transferring');

  let uploaded = 0;
  let updated = 0;
  let failed = 0;let duplicate=0,confirmedBytes=0,processed=0;const totalBytes=work.reduce((n,i)=>n+i.size,0);
  const modWarnings = [];

  for (let i = 0; i < work.length; i += 1) {
    if(state.libStopRequested)break;
    const item = work[i];
    item.status = 'uploading';
    item.error = '';
    updateLibUploadRing(i,work.length);
    $('#lib-upload-progress-label').textContent = `Processed ${i} of ${work.length} · ${formatBytes(confirmedBytes)} confirmed of ${formatBytes(totalBytes)}`;
    $('#lib-upload-percent').textContent=`${Math.round(i/work.length*100)}%`;
    $('#lib-upload-file').textContent=`Uploading ${item.fileName}…`;
    renderLibraryUploadList();

    const base = {
      filePath: item.filePath,
      fileName: item.fileName,
      version: item.version.trim(),
      active: state.librariesCategory !== 'mod' ? item.active : undefined
    };
    const result = await (async()=>{try{return await (item.mode === 'update' && item.match
      ? window.sg.libraries.update(scope, item.match.lib.id, base)
      : window.sg.libraries.upload(scope, {
          ...base,
          name: item.name.trim() || deriveLibraryNameFromFileName(item.isFolder ? item.folderName : item.fileName),
          tags: [],
          category,
          isFolder: item.isFolder,
          active: item.active
        }));}catch(e){return {ok:false,error:String(e)};}})();

    if (result.ok) {
      item.status = 'done';
      if(!result.warnings&&result.library?.warnings)result.warnings=result.library.warnings;
      if (Array.isArray(result.warnings) && result.warnings.length) {
        modWarnings.push({ name: item.name.trim() || item.fileName, warnings: result.warnings });
      }
      confirmedBytes+=item.size;
      if(result.library?.duplicate)duplicate++;
      else if (item.mode === 'update') updated += 1;
      else uploaded += 1;
    } else {
      item.status = 'failed';
      item.error = result.error || 'Upload failed';
      failed += 1;
    }
    processed++;updateLibUploadRing(processed,work.length);
  }

  state.libUploading = false;
  progress.classList.remove('is-transferring');
  $('#lib-upload-progress-label').textContent=`${processed} / ${work.length} processed · ${formatBytes(confirmedBytes)} confirmed`;
  $('#lib-upload-file').textContent=state.libStopRequested?'Queue paused':failed?'Some files need review':'Completed';$('#lib-upload-stop').classList.add('hidden');
  await loadLibraries();

  const summary = [
    uploaded ? `${uploaded} uploaded` : null,
    updated ? `${updated} updated` : null,
    duplicate ? `${duplicate} already present` : null,
    failed ? `${failed} failed` : null
  ].filter(Boolean).join(', ');

  if (failed || state.libStopRequested) {
    // Se quedan solo los que fallaron, para reintentar sin volver a elegirlos.
    state.libUploadItems = state.libUploadItems.filter((i) => i.status === 'failed'||i.status==='pending');
    state.libQueueFilter='all';$('#lib-queue-filter').value='all';
    renderLibraryUploadList();
    $('#lib-modal-error').textContent = state.libStopRequested?`${summary}. Queue paused; resume when ready.`:`${summary}. Fix the files below and try again.`;
    if(modWarnings.length)showModWarnings(modWarnings);
    return;
  }

  $('#library-modal').classList.remove('active');
  showToast(summary || 'Done', 'success');
  if (modWarnings.length) showModWarnings(modWarnings);
}

// Avisos del backend al subir un mod (dependencia faltante, versión de MC que
// no cuadra, mod solo de servidor, loader equivocado). No bloquean nada.
function modWarningText(w) {
  const tt = (window.i18n && window.i18n.t) ? window.i18n.t : (s) => s;
  switch (w.code) {
    case 'server-only': return tt('This mod is server-side only — it won\'t do anything on the client.');
    case 'wrong-loader': return tt('This looks like a {loader} mod, but the instance is {expected}.', { loader: w.loader, expected: w.expected });
    case 'mc-mismatch': return tt('This mod targets Minecraft {need}, but the instance is {have}.', { need: w.need, have: w.have });
    case 'missing-fabric-api': return tt('Needs Fabric API, which isn\'t in this instance.');
    case 'missing-dep': return tt('Needs "{dep}", which isn\'t in this instance.', { dep: w.dep });
    default: return '';
  }
}

function showModWarnings(groups) {
  const tt = (window.i18n && window.i18n.t) ? window.i18n.t : (s) => s;
  const lines = [];
  groups.forEach((g) => {
    g.warnings.forEach((w) => {
      const text = modWarningText(w);
      if (text) lines.push(`• ${g.name}: ${text}`);
    });
  });
  if (!lines.length) return;
  const msg = `${tt('They were uploaded anyway — this is just a warning.')}\n\n${lines.join('\n')}`;
  showConfirm(msg, { title: tt('Heads up about the mods you just uploaded'), confirmText: tt('Got it') });
}

/* ---------------- Modal de edición ---------------- */

function openLibraryEditModal(libraryId) {
  const lib = state.librariesCache.get(libraryId);
  if (!lib) return;

  state.libEditingId = libraryId;
  state.libEditingLib = lib;
  state.libEditReplacementFile = null;
  state.libEditReplacementInfo = null;
  state.libEditNameTouched = false;
  state.libEditVersionTouched = false;

  $('#lib-edit-name').value = lib.name || '';
  $('#lib-edit-version').value = lib.version || '';
  $('#lib-edit-pick-label').textContent = 'Click or drop a file here to replace it';
  $('#lib-edit-error').textContent = '';
  $('#lib-edit-change').classList.add('hidden');

  $('#lib-edit-header').innerHTML = `
    ${libIconHtml(lib, 'mod-icon-lg')}
    <div class="mod-main">
      <div class="mod-name">${escapeHtml(lib.name)}</div>
      <div class="mod-sub">${[
        lib.modId ? `<code>${escapeHtml(lib.modId)}</code>` : null,
        lib.loader ? escapeHtml(lib.loader) : null,
        escapeHtml(lib.originalName || ''),
        formatBytes(lib.size)
      ].filter(Boolean).join('<span class="dot">·</span>')}</div>
      <div class="mod-sub muted">Uploaded by ${escapeHtml(lib.uploadedBy || '—')}${lib.updatedBy ? ` · last updated by ${escapeHtml(lib.updatedBy)}` : ''} ${lib.updatedAt ? `· ${escapeHtml(timeAgo(lib.updatedAt))}` : ''}${lib.sha1 ? ` · sha1 <code>${escapeHtml(lib.sha1.slice(0, 8))}</code>` : ''}</div>
    </div>`;

  const showActive = ['resourcepack', 'shaderpack'].includes(lib.category);
  $('#lib-edit-active-row').classList.toggle('hidden', !showActive);
  $('#lib-edit-active').checked = !!lib.active;

  $('#library-edit-modal').classList.add('active');
}

async function setLibraryEditReplacementFile(file) {
  state.libEditReplacementFile = file;
  $('#lib-edit-pick-label').textContent = file ? `Replacing with: ${file.fileName}` : 'Click or drop a file here to replace it';
  $('#lib-edit-change').classList.add('hidden');
  state.libEditReplacementInfo = null;
  if (!file) return;

  const inspected = await window.sg.libraries.inspectFiles([file.filePath]);
  const meta = inspected.ok ? inspected.files[0] : null;
  const info = meta && meta.info;
  state.libEditReplacementInfo = info || null;

  const lib = state.libEditingLib;
  const from = libDisplayVersion(lib);
  const to = info && info.version ? info.version : '';

  // Autocompleta la versión con la del jar nuevo, salvo que ya la haya tocado a mano.
  if (to && !state.libEditVersionTouched) $('#lib-edit-version').value = to;

  const lines = [];
  if (meta && meta.sha1 && meta.sha1 === lib.sha1) lines.push('This is the same file that is already uploaded.');
  else if (from || to) lines.push(`Version: <b>${escapeHtml(from || '?')} → ${escapeHtml(to || '?')}</b>`);
  if (info && lib.modId && info.modId !== lib.modId) lines.push(`⚠ Different mod id (${escapeHtml(info.modId)} instead of ${escapeHtml(lib.modId)}).`);
  if (from && to && compareVersions(to, from) < 0) lines.push('⚠ The new file is older than the current one.');

  if (lines.length) {
    $('#lib-edit-change').innerHTML = lines.join('<br>');
    $('#lib-edit-change').classList.remove('hidden');
  }
}

function initLibraryEditModal() {
  $('#btn-lib-edit-cancel').addEventListener('click', () => {
    $('#library-edit-modal').classList.remove('active');
  });

  $('#lib-edit-version').addEventListener('input', () => { state.libEditVersionTouched = true; });
  $('#lib-edit-name').addEventListener('input', () => { state.libEditNameTouched = true; });

  $('#btn-lib-edit-pick').addEventListener('click', async () => {
    const picked = await window.sg.libraries.pickReplacementFile();
    if (!picked) return;
    setLibraryEditReplacementFile(picked);
  });

  makeDropZone($('#btn-lib-edit-pick'), (files) => {
    if (files.length) setLibraryEditReplacementFile(files[0]);
  }, { multiple: false });

  $('#btn-lib-edit-submit').addEventListener('click', async () => {
    if (!state.libEditingId) return;

    const name = $('#lib-edit-name').value.trim();
    if (!name) {
      $('#lib-edit-error').textContent = 'Name cannot be empty.';
      return;
    }

    const showActive = !$('#lib-edit-active-row').classList.contains('hidden');

    $('#btn-lib-edit-submit').disabled = true;
    $('#lib-edit-error').textContent = '';

    const result = await window.sg.libraries.update(state.librariesScope, state.libEditingId, {
      name,
      version: $('#lib-edit-version').value.trim(),
      active: showActive ? $('#lib-edit-active').checked : undefined,
      filePath: state.libEditReplacementFile ? state.libEditReplacementFile.filePath : undefined,
      fileName: state.libEditReplacementFile ? state.libEditReplacementFile.fileName : undefined
    });

    $('#btn-lib-edit-submit').disabled = false;

    if (!result.ok) {
      $('#lib-edit-error').textContent = result.error || 'Could not update the file.';
      return;
    }

    $('#library-edit-modal').classList.remove('active');
    await loadLibraries();
    showToast('File updated', 'success');
  });
}

/* ---------------- Init ---------------- */

function initLibrariesView() {
  // "Global Files" se quitó del sidebar (no se usaba). La vista de librerías
  // sigue existiendo, pero solo se abre con alcance de instancia (Editar archivos).
  $('#libraries-search').addEventListener('input', () => renderLibrariesTable());
  $('#libraries-sort').addEventListener('change', (event) => {
    state.libSort = event.target.value;
    renderLibrariesTable();
  });

  // ---- Copiar desde otra instancia (igual que antes) ----
  $('#btn-lib-copy-from').addEventListener('click', () => {
    const otherInstances = state.instances.filter((i) => i.id !== state.librariesScope && i.canPlay !== undefined);
    const select = $('#copy-libraries-source');
    select.innerHTML = otherInstances.map((i) => `<option value="${i.id}">${escapeHtml(i.displayName)}</option>`).join('');
    $('#copy-libraries-error').textContent = otherInstances.length ? '' : 'There are no other instances to copy from.';
    $('#copy-libraries-modal').classList.add('active');
  });

  $('#btn-copy-libraries-cancel').addEventListener('click', () => {
    $('#copy-libraries-modal').classList.remove('active');
  });

  $('#btn-copy-libraries-confirm').addEventListener('click', async () => {
    const sourceId = $('#copy-libraries-source').value;
    if (!sourceId) return;

    $('#btn-copy-libraries-confirm').disabled = true;
    const result = await window.sg.instances.copyLibrariesFrom(state.librariesScope, sourceId);
    $('#btn-copy-libraries-confirm').disabled = false;

    if (!result.ok) {
      $('#copy-libraries-error').textContent = result.error;
      return;
    }

    $('#copy-libraries-modal').classList.remove('active');
    await loadLibraries();
    showToast(`${result.copied} file(s) copied`, 'success');
  });

  // ---- Pestañas de categoría ----
  document.querySelectorAll('.category-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.category-tab').forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      state.librariesCategory = tab.dataset.category;
      state.libSelected = new Set();
      state.libLastIndex = null;
      loadLibraries();
    });
  });

  // ---- Lista: selección, actualizar, editar, borrar ----
  const list = $('#libraries-list');

  list.addEventListener('click', async (event) => {
    const project=event.target.closest('[data-project]');
    if(project&&/^[A-Za-z0-9]+$/.test(project.dataset.project)){window.sg.shell.openExternal('https://modrinth.com/project/'+project.dataset.project);return;}
    const checkbox = event.target.closest('input[data-select]');
    if (checkbox) {
      toggleLibrarySelection(checkbox.dataset.select, checkbox.checked, event.shiftKey);
      return;
    }

    const btn = event.target.closest('button[data-act]');
    if (!btn) return;
    const row = btn.closest('.mod-row');
    const id = row ? row.dataset.id : null;
    if (!id) return;

    if (btn.dataset.act === 'modrinth-update' && window.SGF) await window.SGF.applyModrinthUpdate(id, row);
    else if (btn.dataset.act === 'edit') openLibraryEditModal(id);
    else if (btn.dataset.act === 'update') await quickUpdateLibrary(id, row);
    else if (btn.dataset.act === 'delete') await deleteLibraries([id]);
  });

  // Si el ícono de un mod no carga, se reemplaza por el cuadrado con iniciales.
  list.addEventListener('error', (event) => {
    const img = event.target;
    if (!img || img.tagName !== 'IMG' || !img.classList.contains('mod-icon')) return;
    const row = img.closest('.mod-row');
    const lib = row ? state.librariesCache.get(row.dataset.id) : null;
    const holder = document.createElement('div');
    holder.innerHTML = libFallbackIconHtml(lib ? lib.name : '?');
    img.replaceWith(holder.firstElementChild);
  }, true);

  // ---- Barra de selección múltiple ----
  $('#btn-lib-select-all').addEventListener('click', () => {
    const visible = state.libVisibleIds;
    const allSelected = visible.length > 0 && visible.every((id) => state.libSelected.has(id));
    visible.forEach((id) => (allSelected ? state.libSelected.delete(id) : state.libSelected.add(id)));
    renderLibrariesTable();
  });

  $('#btn-lib-clear-selection').addEventListener('click', () => {
    state.libSelected = new Set();
    renderLibrariesTable();
  });

  $('#btn-lib-delete-selected').addEventListener('click', () => deleteLibraries([...state.libSelected]));

  // ---- Modal de subida ----
  $('#btn-lib-add').addEventListener('click', () => openLibraryUploadModal());

  $('#btn-lib-cancel').addEventListener('click', () => {
    if (state.libUploading) return;
    $('#library-modal').classList.remove('active');
  });

  $('#btn-lib-pick').addEventListener('click', async () => {
    const picked = await window.sg.libraries.pickFile();
    if (picked) addLibraryUploadFiles(picked);
  });

  $('#btn-lib-pick-folder').addEventListener('click', async () => {
    if(state.librariesCategory==='mod'&&window.sg.libraries.pickModFolder){const res=await window.sg.libraries.pickModFolder();if(res.ok){if(res.ignored)showToast(`${res.ignored} unsupported files skipped`,'info');addLibraryUploadFiles(res.files);}else showToast(res.error,'error');return;}
    const picked = await window.sg.libraries.pickFolder();
    if (picked) addLibraryUploadFiles([picked]);
  });

  makeDropZone($('#lib-drop'), (files) => addLibraryUploadFiles(files));

  $('#lib-upload-stop').addEventListener('click',e=>{state.libStopRequested=true;e.currentTarget.disabled=true;$('#lib-upload-file').textContent='Stopping after the current file…';});
  $('#lib-queue-filter').addEventListener('change',e=>{state.libQueueFilter=e.target.value;renderLibraryUploadList();});
  $('#lib-queue-clear').addEventListener('click',()=>{if(!state.libUploading&&!state.libInspecting){state.libUploadItems=[];renderLibraryUploadList();}});
  const pickedList = $('#lib-picked-list');

  pickedList.addEventListener('click', (event) => {
    const btn = event.target.closest('button[data-up-remove]');
    if (!btn || state.libUploading || state.libInspecting) return;
    state.libUploadItems = state.libUploadItems.filter((i) => i.key !== btn.dataset.upRemove);
    const ids=new Set();for(const i of state.libUploadItems){const id=i.info?.modId;if(id){i.queueConflict=ids.has(id);ids.add(id);}}
    renderLibraryUploadList();
  });

  pickedList.addEventListener('change', (event) => {
    const t = event.target;
    if (t.dataset.upMode) {
      const item = state.libUploadItems.find((i) => i.key === t.dataset.upMode);
      if (item) {
        item.mode = t.value;
        renderLibraryUploadList();
      }
    } else if (t.dataset.upActive) {
      const item = state.libUploadItems.find((i) => i.key === t.dataset.upActive);
      if (item) item.active = t.checked;
    }
  });

  pickedList.addEventListener('input', (event) => {
    const t = event.target;
    if (t.dataset.upName) {
      const item = state.libUploadItems.find((i) => i.key === t.dataset.upName);
      if (item) item.name = t.value;
    } else if (t.dataset.upVersion) {
      const item = state.libUploadItems.find((i) => i.key === t.dataset.upVersion);
      if (item) item.version = t.value;
    }
  });

  // Al cambiar la versión se actualiza el banner (flecha de versión / aviso "más vieja")
  pickedList.addEventListener('change', (event) => {
    if (event.target.dataset && event.target.dataset.upVersion) renderLibraryUploadList();
  });

  $('#btn-lib-submit').addEventListener('click', submitLibraryUploads);

  // ---- Soltar archivos en cualquier parte de la lista abre la subida ----
  makeDropZone($('#libraries-dropzone'), (files) => {
    if (!libCanManage() || ['config', 'extra'].includes(state.librariesCategory)) return;
    const valid = files.filter((f) => LIB_ALLOWED_EXT.test(f.fileName));
    if (!valid.length) {
      showToast('Those files are not supported here (use .jar, .zip, .json, .toml...).', 'error');
      return;
    }
    if ($('#library-modal').classList.contains('active')) addLibraryUploadFiles(valid);
    else openLibraryUploadModal(valid);
  });

  initLibraryEditModal();
  if(window.sg.files.onNativeDrop)window.sg.files.onNativeDrop(async phase=>{
    const upload=$('#library-modal'),edit=$('#library-edit-modal'),config=$('#config-file-upload-modal'),zone=$('#libraries-dropzone');
    const target=config.classList.contains('active')?config:edit.classList.contains('active')?$('#btn-lib-edit-pick'):upload.classList.contains('active')?$('#lib-drop'):zone.getClientRects().length&&!document.querySelector('.modal-overlay.active')?zone:null;
    for(const el of [zone,$('#lib-drop'),$('#btn-lib-edit-pick'),config])el.classList.remove('drag-over');
    if(!target||!libCanManage()||state.libUploading||state.libInspecting)return;
    if(phase==='enter'){target.classList.add('drag-over');return;}
    if(phase!=='drop')return;
    const scope=state.librariesScope,category=state.librariesCategory;
    const res=await window.sg.files.takeDrop(target===config?'config':category);
    if(scope!==state.librariesScope||category!==state.librariesCategory)return;
    if(!res.ok){showToast(res.error,'error');return;}
    if(res.ignored)showToast(`${res.ignored} unsupported files skipped`,'info');
    if(!res.files.length){showToast('No supported files found','info');return;}
    if(target===config){if(!config.classList.contains('active'))return;state.configFilesPickedFiles.push(...res.files);renderConfigPickedFilesList();}
    else if(target===$('#btn-lib-edit-pick')){if(edit.classList.contains('active')&&res.files.length===1&&!res.files[0].isFolder)setLibraryEditReplacementFile(res.files[0]);else showToast('Choose one replacement file','info');}
    else if(upload.classList.contains('active'))await addLibraryUploadFiles(res.files);
    else if(zone.getClientRects().length&&!document.querySelector('.modal-overlay.active'))openLibraryUploadModal(res.files);
  }).catch(e=>console.warn('Native drop listener unavailable',e));
}
