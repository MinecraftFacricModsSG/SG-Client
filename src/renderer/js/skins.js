/* ---------------------------------------------------------------------------
   Vista de skins: visor 3D, guardarropa local, capas y copiar la skin de otro
   jugador. Depende de js/skinViewer.js (SkinKit) y de helpers de app.js.
--------------------------------------------------------------------------- */

/* ---------------- Prompt genérico (reemplaza window.prompt) ---------------- */

function showPrompt({ title, message = '', value = '', confirmText = 'OK', placeholder = '', validate = null } = {}) {
  return new Promise((resolve) => {
    const modal = $('#prompt-modal');
    const input = $('#prompt-modal-input');
    const okBtn = $('#prompt-modal-ok');
    const cancelBtn = $('#prompt-modal-cancel');

    $('#prompt-modal-title').textContent = title;
    $('#prompt-modal-message').textContent = message;
    $('#prompt-modal-message').classList.toggle('hidden', !message);
    $('#prompt-modal-error').textContent = '';
    okBtn.textContent = confirmText;
    input.value = value;
    input.placeholder = placeholder;
    modal.classList.add('active');
    setTimeout(() => { input.focus(); input.select(); }, 30);

    function cleanup(result) {
      modal.classList.remove('active');
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      input.removeEventListener('keydown', onKey);
      resolve(result);
    }

    function onOk() {
      const text = input.value.trim();
      const problem = validate ? validate(text) : (text ? null : 'This cannot be empty.');
      if (problem) {
        $('#prompt-modal-error').textContent = problem;
        return;
      }
      cleanup(text);
    }

    function onCancel() { cleanup(null); }

    function onKey(event) {
      if (event.key === 'Enter') onOk();
      else if (event.key === 'Escape') onCancel();
    }

    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
    input.addEventListener('keydown', onKey);
  });
}

/* ---------------- Estado ---------------- */

const skinState = {
  viewer: null,
  account: null, // { ok, name, skin, capes } o { ok:false, error }
  current: null, // lo que tiene la cuenta ahora: { dataUrl, variant, name }
  preview: null, // lo que se está probando: { dataUrl, variant, source, wardrobeId?, name }
  wardrobe: [],
  busy: false,
  imageCache: new Map(),
  thumbCache: new Map()
};

function skinImage(dataUrl) {
  if (!skinState.imageCache.has(dataUrl)) skinState.imageCache.set(dataUrl, SkinKit.loadImage(dataUrl));
  return skinState.imageCache.get(dataUrl);
}

async function skinThumb(dataUrl, variant) {
  const key = `${variant}:${dataUrl.length}:${dataUrl.slice(-40)}`;
  if (skinState.thumbCache.has(key)) return skinState.thumbCache.get(key);
  const img = await skinImage(dataUrl);
  const url = SkinKit.renderFrontThumb(img, variant === 'slim').toDataURL();
  skinState.thumbCache.set(key, url);
  return url;
}

function displayedSkin() {
  return skinState.preview || skinState.current;
}

function canApplySkin() {
  return !!(skinState.account && skinState.account.ok);
}

/* ---------------- Render ---------------- */

async function renderSkinStage() {
  const shown = displayedSkin();
  const empty = $('#skin-stage-empty');

  if (!shown) {
    empty.classList.remove('hidden');
    empty.innerHTML = skinState.account && !skinState.account.ok
      ? `<strong>Can't load your skin</strong><span>${escapeHtml(skinState.account.error || '')}</span><span>You can still add a PNG to preview it.</span>`
      : '<strong>No skin yet</strong><span>Add a PNG to preview it in 3D.</span>';
    $('#skin-stage').classList.add('hidden');
    return;
  }

  empty.classList.add('hidden');
  $('#skin-stage').classList.remove('hidden');

  try {
    const img = await skinImage(shown.dataUrl);
    skinState.viewer.setSkin(img, shown.variant === 'slim');
  } catch (err) {
    showToast('Could not draw that skin.', 'error');
  }
}

function renderSkinMeta() {
  const preview = skinState.preview;
  const shown = displayedSkin();

  $('#skin-stage-label').textContent = preview ? (preview.name || 'Preview') : 'Equipped skin';
  $('#skin-stage-sub').textContent = preview
    ? (preview.source === 'account' ? 'Model changed — not applied yet' : 'Preview — not applied to your account yet')
    : (skinState.account && skinState.account.ok ? `Your skin on ${skinState.account.name}` : '');

  document.querySelectorAll('#skin-variant button').forEach((b) => {
    b.classList.toggle('active', !!shown && b.dataset.variant === shown.variant);
    b.disabled = !shown;
  });

  const apply = $('#btn-skin-apply');
  apply.disabled = !preview || skinState.busy || !canApplySkin();
  apply.title = !canApplySkin() ? 'Sign in with a Microsoft account to change your skin' : '';

  // Guardar: skin nueva -> "Save to wardrobe"; skin del guardarropa -> solo si cambió el modelo.
  const save = $('#btn-skin-save');
  const fromWardrobe = preview && preview.source === 'wardrobe';
  const stored = fromWardrobe ? skinState.wardrobe.find((w) => w.id === preview.wardrobeId) : null;
  if (fromWardrobe) {
    save.textContent = 'Save model';
    save.disabled = !stored || stored.variant === preview.variant;
  } else {
    save.textContent = 'Save to wardrobe';
    save.disabled = !shown;
  }

  $('#btn-skin-download').disabled = !shown;
  $('#btn-skin-reset-account').disabled = !canApplySkin();
  $('#skin-account-name').textContent = skinState.account && skinState.account.ok ? skinState.account.name : '';
}

async function renderWardrobe() {
  const box = $('#skin-wardrobe');
  $('#skin-wardrobe-count').textContent = skinState.wardrobe.length ? `${skinState.wardrobe.length} saved` : '';

  if (!skinState.wardrobe.length) {
    box.innerHTML = `
      <div class="wardrobe-empty">
        <p>Your wardrobe is empty.</p>
        <p class="muted small">Add a PNG or copy a player's skin and save it here to switch in one click.</p>
      </div>`;
    return;
  }

  const thumbs = await Promise.all(skinState.wardrobe.map((w) => skinThumb(w.dataUrl, w.variant).catch(() => '')));
  const selectedId = skinState.preview && skinState.preview.source === 'wardrobe' ? skinState.preview.wardrobeId : null;

  box.innerHTML = skinState.wardrobe.map((w, i) => `
    <div class="skin-card ${w.id === selectedId ? 'selected' : ''}" data-id="${escapeHtml(w.id)}" title="Click to preview">
      <div class="skin-card-thumb">${thumbs[i] ? `<img src="${thumbs[i]}" alt="" />` : ''}</div>
      <div class="skin-card-name">${escapeHtml(w.name)}</div>
      <div class="skin-card-model">${w.variant === 'slim' ? 'Slim' : 'Classic'}</div>
      <div class="skin-card-actions">
        <button type="button" class="icon-btn" data-wact="rename" title="Rename">${ICON.edit}</button>
        <button type="button" class="icon-btn icon-btn-danger" data-wact="delete" title="Remove from wardrobe">${ICON.trash}</button>
      </div>
    </div>
  `).join('');
}

async function renderCapes() {
  const box = $('#skin-capes');
  const capes = skinState.account && skinState.account.ok ? skinState.account.capes : [];

  if (!canApplySkin()) {
    box.innerHTML = '<p class="muted small">Sign in with a Microsoft account to see your capes.</p>';
    return;
  }
  if (!capes.length) {
    box.innerHTML = '<p class="muted small">You do not own any capes.</p>';
    return;
  }

  const anyActive = capes.some((c) => c.active);
  const tiles = await Promise.all(capes.map(async (c) => {
    if (!c.dataUrl) return { c, url: '' };
    try {
      const img = await skinImage(c.dataUrl);
      return { c, url: SkinKit.renderCapeFront(img).toDataURL() };
    } catch (err) {
      return { c, url: '' };
    }
  }));

  box.innerHTML = `
    <div class="cape-tile ${anyActive ? '' : 'selected'}" data-cape="">
      <div class="cape-thumb cape-none">∅</div><span>None</span>
    </div>
    ${tiles.map(({ c, url }) => `
      <div class="cape-tile ${c.active ? 'selected' : ''}" data-cape="${escapeHtml(c.id)}" title="${escapeHtml(c.alias)}">
        <div class="cape-thumb">${url ? `<img src="${url}" alt="" />` : ''}</div><span>${escapeHtml(c.alias)}</span>
      </div>`).join('')}
  `;
}

async function syncVisualCape() {
  const capes = skinState.account && skinState.account.ok ? skinState.account.capes : [];
  const active = capes.find((c) => c.active && c.dataUrl);
  if (!skinState.viewer) return;
  if (!active) { skinState.viewer.setCape(null); return; }
  try {
    skinState.viewer.setCape(await skinImage(active.dataUrl));
  } catch (err) {
    skinState.viewer.setCape(null);
  }
}

async function renderAllSkins() {
  renderSkinMeta();
  await Promise.all([renderSkinStage(), renderWardrobe(), renderCapes()]);
  await syncVisualCape();
}

/* ---------------- Carga ---------------- */

async function loadSkinsData() {
  const [wardrobe, profile] = await Promise.all([window.sg.account.wardrobe.list(), window.sg.account.getProfile()]);

  skinState.wardrobe = wardrobe.ok ? wardrobe.skins : [];
  skinState.account = profile;

  if (profile.ok && profile.skin) {
    skinState.current = { dataUrl: profile.skin.dataUrl, variant: profile.skin.variant, name: profile.name };
    // Si no hay nada a medias, se muestra la skin equipada.
  } else if (!profile.ok) {
    skinState.current = skinState.current || null;
  }
}

async function openSkinsView() {
  showView('skins');
  $('#skin-error').textContent = '';

  if (!skinState.viewer) skinState.viewer = new SkinKit.SkinViewer($('#skin-stage'));

  renderSkinMeta();
  await loadSkinsData();
  await renderAllSkins();
}

/* ---------------- Acciones ---------------- */

async function previewSkinFile(filePath) {
  $('#skin-error').textContent = '';
  const result = await window.sg.account.readSkinFile(filePath);
  if (!result.ok) {
    $('#skin-error').textContent = result.error;
    return;
  }

  const img = await skinImage(result.dataUrl);
  skinState.preview = {
    dataUrl: result.dataUrl,
    variant: SkinKit.detectSlim(img) ? 'slim' : 'classic',
    source: 'file',
    name: result.fileName.replace(/\.png$/i, '')
  };
  await renderAllSkins();
}

async function pickAndPreviewSkin() {
  const picked = await window.sg.account.pickSkin();
  if (!picked) return;
  if (picked.ok===false) { showToast(picked.error,'error');return; }
  if (picked.dataUrl) { await previewNativeSkin(picked);return; }
  await previewSkinFile(picked.filePath);
}

async function previewNativeSkin(picked){
 const img=await skinImage(picked.dataUrl);
 if(img.width!==64||![32,64].includes(img.height))throw Error('Skin must be 64×64 or 64×32.');
 skinState.preview={dataUrl:picked.dataUrl,variant:SkinKit.detectSlim(img)?'slim':'classic',source:'file',name:(picked.fileName||'skin.png').replace(/\.png$/i,'')};
 await renderAllSkins();
}
function setSkinVariant(variant) {
  const shown = displayedSkin();
  if (!shown || shown.variant === variant) return;

  if (skinState.preview) {
    skinState.preview.variant = variant;
  } else {
    skinState.preview = { dataUrl: shown.dataUrl, variant, source: 'account', name: 'Equipped skin' };
  }
  renderAllSkins();
}

async function applyCurrentSkin() {
  const preview = skinState.preview;
  if (!preview || skinState.busy) return;

  skinState.busy = true;
  $('#skin-error').textContent = '';
  $('#btn-skin-apply').textContent = 'Applying…';
  renderSkinMeta();

  const result = await window.sg.account.changeSkin({ dataUrl: preview.dataUrl, variant: preview.variant });

  skinState.busy = false;
  $('#btn-skin-apply').textContent = 'Apply to my account';

  if (!result.ok) {
    $('#skin-error').textContent = result.error;
    renderSkinMeta();
    return;
  }

  skinState.current = { dataUrl: preview.dataUrl, variant: preview.variant, name: skinState.account.name };
  skinState.preview = null;
  showToast('Skin updated on your account', 'success');
  await renderAllSkins();

  // El CDN de Mojang tarda unos segundos en reflejar el cambio en el avatar.
  setTimeout(() => {
    if (state.profile) $('#sidebar-avatar').src = `https://minotar.net/bust/${encodeURIComponent(state.profile.name)}/64?t=${Date.now()}`;
  }, 4000);
}

async function saveCurrentToWardrobe() {
  const preview = skinState.preview;
  const shown = displayedSkin();
  if (!shown) return;

  // Skin que ya está en el guardarropa: solo se guarda el cambio de modelo.
  if (preview && preview.source === 'wardrobe') {
    const result = await window.sg.account.wardrobe.setVariant(preview.wardrobeId, preview.variant);
    if (!result.ok) { $('#skin-error').textContent = result.error; return; }
    const stored = skinState.wardrobe.find((w) => w.id === preview.wardrobeId);
    if (stored) stored.variant = preview.variant;
    showToast('Model saved', 'success');
    await renderAllSkins();
    return;
  }

  const name = await showPrompt({
    title: 'Save to wardrobe',
    message: 'Give this skin a name so you can find it later.',
    value: (preview && preview.name) || 'My skin',
    confirmText: 'Save'
  });
  if (!name) return;

  const result = await window.sg.account.wardrobe.save({
    dataUrl: shown.dataUrl,
    name,
    variant: shown.variant,
    source: preview ? preview.source : 'account'
  });
  if (!result.ok) { $('#skin-error').textContent = result.error; return; }

  skinState.wardrobe.unshift(result.skin);
  skinState.preview = { dataUrl: result.skin.dataUrl, variant: result.skin.variant, source: 'wardrobe', wardrobeId: result.skin.id, name: result.skin.name };
  showToast('Saved to your wardrobe', 'success');
  await renderAllSkins();
}

async function importPlayerSkin() {
  const username = await showPrompt({
    title: "Copy a player's skin",
    message: 'Type a Minecraft username. Their skin is added to your wardrobe so you can preview it before applying.',
    placeholder: 'Username',
    confirmText: 'Copy skin',
    validate: (v) => (/^[A-Za-z0-9_]{1,16}$/.test(v) ? null : 'Usernames are 1–16 letters, numbers or underscores.')
  });
  if (!username) return;

  $('#btn-skin-import-player').disabled = true;
  const result = await window.sg.account.importPlayer(username);
  $('#btn-skin-import-player').disabled = false;

  if (!result.ok) {
    showToast(result.error, 'error');
    return;
  }

  skinState.wardrobe.unshift(result.skin);
  skinState.preview = { dataUrl: result.skin.dataUrl, variant: result.skin.variant, source: 'wardrobe', wardrobeId: result.skin.id, name: result.skin.name };
  showToast(`${result.skin.name}'s skin added to your wardrobe`, 'success');
  await renderAllSkins();
}

async function selectCape(capeId) {
  if (!canApplySkin()) return;
  const result = await window.sg.account.setCape(capeId || null);
  if (!result.ok) {
    showToast(result.error, 'error');
    return;
  }

  skinState.account.capes.forEach((c) => { c.active = c.id === capeId; });
  showToast(capeId ? 'Cape equipped' : 'Cape removed', 'success');
  await renderCapes();
  await syncVisualCape();
}

/* ---------------- Init ---------------- */

function initSkinsView() {
  $('#btn-open-skins').addEventListener('click', () => openSkinsView());
  $('#btn-skins-back').addEventListener('click', () => showView('settings'));
  $('#btn-skin-add').addEventListener('click', pickAndPreviewSkin);
  $('#btn-skin-apply').addEventListener('click', applyCurrentSkin);
  $('#btn-skin-save').addEventListener('click', saveCurrentToWardrobe);
  $('#btn-skin-import-player').addEventListener('click', importPlayerSkin);

  $('#skin-variant').addEventListener('click', (event) => {
    const btn = event.target.closest('button[data-variant]');
    if (btn && !btn.disabled) setSkinVariant(btn.dataset.variant);
  });

  $('#skin-pose').addEventListener('click', (event) => {
    const btn = event.target.closest('button[data-pose]');
    if (!btn || !skinState.viewer) return;
    document.querySelectorAll('#skin-pose button').forEach((b) => b.classList.toggle('active', b === btn));
    skinState.viewer.setPose(btn.dataset.pose);
  });

  $('#btn-skin-autorotate').addEventListener('click', (event) => {
    if (!skinState.viewer) return;
    const on = !skinState.viewer.autoRotate;
    skinState.viewer.setAutoRotate(on);
    event.currentTarget.classList.toggle('active', on);
  });

  $('#btn-skin-reset-view').addEventListener('click', () => skinState.viewer && skinState.viewer.resetView());

  $('#btn-skin-download').addEventListener('click', async () => {
    const shown = displayedSkin();
    if (!shown) return;
    const result = await window.sg.account.exportSkin(shown.dataUrl, (skinState.preview && skinState.preview.name) || (skinState.account && skinState.account.name) || 'skin');
    if (!result.ok) showToast(result.error, 'error');
    else if (!result.canceled) showToast('Skin saved', 'success');
  });

  $('#btn-skin-reset-account').addEventListener('click', async () => {
    const ok = await showConfirm('Your Minecraft account will go back to the default Steve/Alex skin. Your wardrobe is not affected.', {
      title: 'Reset skin',
      confirmText: 'Reset'
    });
    if (!ok) return;

    const result = await window.sg.account.resetSkin();
    if (!result.ok) { showToast(result.error, 'error'); return; }

    showToast('Skin reset to default', 'success');
    skinState.preview = null;
    // El CDN tarda un poco: se recarga el perfil unos segundos después.
    setTimeout(async () => {
      await loadSkinsData();
      if ($('#view-skins').classList.contains('active')) await renderAllSkins();
    }, 3500);
  });

  // Guardarropa: clic = previsualizar, lápiz = renombrar, papelera = borrar
  $('#skin-wardrobe').addEventListener('click', async (event) => {
    const card = event.target.closest('.skin-card');
    if (!card) return;
    const entry = skinState.wardrobe.find((w) => w.id === card.dataset.id);
    if (!entry) return;

    const action = event.target.closest('button[data-wact]');
    if (action && action.dataset.wact === 'rename') {
      const name = await showPrompt({ title: 'Rename skin', value: entry.name, confirmText: 'Rename' });
      if (!name) return;
      const result = await window.sg.account.wardrobe.rename(entry.id, name);
      if (!result.ok) { showToast(result.error, 'error'); return; }
      entry.name = name;
      if (skinState.preview && skinState.preview.wardrobeId === entry.id) skinState.preview.name = name;
      await renderAllSkins();
      return;
    }

    if (action && action.dataset.wact === 'delete') {
      const ok = await showConfirm(`Remove “${entry.name}” from your wardrobe?`, { title: 'Remove skin', confirmText: 'Remove' });
      if (!ok) return;
      await window.sg.account.wardrobe.remove(entry.id);
      skinState.wardrobe = skinState.wardrobe.filter((w) => w.id !== entry.id);
      if (skinState.preview && skinState.preview.wardrobeId === entry.id) skinState.preview = null;
      await renderAllSkins();
      return;
    }

    skinState.preview = { dataUrl: entry.dataUrl, variant: entry.variant, source: 'wardrobe', wardrobeId: entry.id, name: entry.name };
    await renderAllSkins();
  });

  $('#skin-capes').addEventListener('click', (event) => {
    const tile = event.target.closest('.cape-tile');
    if (tile) selectCape(tile.dataset.cape);
  });

  // Soltar un PNG sobre el visor lo previsualiza
  if(window.sg.nativePreview){
    const zone=$('#skin-stage-card-drop')||document.querySelector('.skin-stage-card');
    zone.addEventListener('dragover',e=>e.preventDefault());
    zone.addEventListener('drop',e=>{e.preventDefault();const file=e.dataTransfer.files[0];if(!file||!(/\.png$/i.test(file.name))||file.size>262144){showToast('Choose a PNG skin.','error');return;}const reader=new FileReader();reader.onload=()=>previewNativeSkin({dataUrl:reader.result,fileName:file.name}).catch(err=>showToast(err.message,'error'));reader.readAsDataURL(file);});
    return;
  }
  makeDropZone($('#skin-stage-card-drop') || document.querySelector('.skin-stage-card'), (files) => {
    const png = files.find((f) => /\.png$/i.test(f.fileName));
    if (png) previewSkinFile(png.filePath);
    else showToast('Drop a PNG skin file.', 'error');
  }, { multiple: false });
}
