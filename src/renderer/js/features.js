// Funciones nuevas de SG-Client en el renderer: estado del server, "en vivo",
// actualización pendiente, aviso de drivers, capturas + galería, reportar un
// problema, Modrinth, ajustes nuevos (idioma, descargas, red local, reportes,
// almacenamiento, mover carpeta) y analíticas.
//
// app.js / mods.js llaman a window.SGF.* en puntos concretos (abrir Play,
// cambiar de vista, guardar ajustes...). Todo el texto va en inglés y lo
// traduce i18n.js.

(function () {
  const t = (key, vars) => (window.i18n ? window.i18n.t(key, vars) : key);
  const q = (sel) => document.querySelector(sel);
  const fmtBytes = (b) => (typeof formatBytes === 'function' ? formatBytes(b) : `${Math.round(b / 1048576)} MB`);
  const fmtNum = (n) => new Intl.NumberFormat(window.i18n ? window.i18n.locale() : undefined, { notation: n >= 10000 ? 'compact' : 'standard' }).format(n || 0);
  const isAdmin = () => state.permissions.includes('Admin');
  const apiUrl = (p) => `${window.sg.config.apiBaseUrl}${p}`;

  const S = {
    current: null,
    pingTimer: null,
    liveTimer: null,
    live: null,
    gpu: null,
    shots: { instanceId: null, tab: 'mine', items: [], galleryItems: [], galleryBefore: null, viewing: null },
    modrinth: { offset: 0, total: 0, category: 'mod', mcVersion: null, busy: false },
    analyticsDays: 30,
    appliedLanguage: null
  };

  function openModal(id) { q(id).classList.add('active'); }
  function closeModal(id) { q(id).classList.remove('active'); }

  /* ------------------------------------------------------------------ live */

  async function refreshLive() {
    const res = await window.sg.live.status().catch(() => null);
    S.live = res && res.ok ? res.live : null;
    renderLive();
  }

  function livePlatform() {
    if (!S.live || !S.live.live) return null;
    return S.live.platforms.find((p) => p.live) || null;
  }

  function renderLive() {
    const p = livePlatform();
    const platformName = p ? (p.platform === 'kick' ? 'Kick' : 'Twitch') : '';
    q('#live-banner').classList.toggle('hidden', !p);
    q('#live-pill').classList.toggle('hidden', !p);
    if (!p) return;
    q('#live-title').textContent = t('{name} is live on {platform}', { name: p.channel, platform: platformName });
    q('#live-sub').textContent = [p.title, p.game, p.viewers ? t('{n} watching', { n: fmtNum(p.viewers) }) : ''].filter(Boolean).join(' · ');
    q('#live-cta').textContent = t('Watch on {platform}', { platform: platformName });
    q('#live-pill-text').textContent = t('{name} is live', { name: p.channel });
    q('#live-banner').classList.toggle('kick', p.platform === 'kick');
  }

  function openLive(event) {
    event.preventDefault();
    const p = livePlatform();
    if (p) window.sg.shell.openExternal(p.url);
  }

  function startLivePolling() {
    if (S.liveTimer) return;
    refreshLive();
    S.liveTimer = setInterval(refreshLive, 2 * 60 * 1000);
  }

  /* ------------------------------------------------------------ server ping */

  async function pingInto(address, render) {
    const res = await window.sg.server.ping(address).catch(() => null);
    render(res && res.ok ? res.status : { online: false });
  }

  function renderPlayServer(status) {
    if (!S.current || !S.current.serverAddress) return;
    const dot = q('#play-server-dot');
    dot.className = `server-dot ${status.online ? 'online' : 'offline'}`;
    if (status.online) {
      q('#play-server-state').textContent = t('{online} / {max} players online', { online: status.players.online, max: status.players.max });
      q('#play-server-ping').textContent = `${status.ping} ms`;
      q('#play-server-motd').textContent = status.motd || S.current.serverAddress;
      q('#play-server-motd').title = status.players.sample.length ? status.players.sample.join(', ') : '';
    } else {
      q('#play-server-state').textContent = t('Server offline');
      q('#play-server-ping').textContent = '';
      q('#play-server-motd').textContent = S.current.serverAddress;
    }
    const fav = q('#play-server-favicon');
    fav.classList.toggle('hidden', !status.favicon);
    if (status.favicon) fav.src = status.favicon;
  }

  function joinKey(instance) { return `sg.join.${instance.id}`; }

  function joinServerFor(instance) {
    if (!instance || !instance.serverAddress) return true;
    try {
      const saved = localStorage.getItem(joinKey(instance));
      if (saved !== null) return saved === '1';
    } catch (err) { /* sin storage */ }
    return instance.autoJoin !== false;
  }

  function decorateCards() {
    document.querySelectorAll('.instance-card[data-id]').forEach((card) => {
      const instance = state.instances.find((i) => i.id === card.dataset.id);
      if (!instance || !instance.serverAddress || !instance.canPlay) return;
      pingInto(instance.serverAddress, (status) => {
        const meta = card.querySelector('.instance-card-meta');
        if (!meta) return;
        let badge = meta.querySelector('.card-server');
        if (!badge) {
          badge = document.createElement('span');
          badge.className = 'card-server';
          meta.appendChild(badge);
        }
        badge.classList.toggle('online', status.online);
        badge.innerHTML = `<span class="server-dot ${status.online ? 'online' : 'offline'}"></span>`;
        badge.append(status.online ? `${status.players.online}/${status.players.max}` : t('offline'));
        badge.title = status.online ? t('{online} / {max} players online', { online: status.players.online, max: status.players.max }) : t('Server offline');
      });
    });
  }

  /* ------------------------------------------------------- delta + GPU */

  async function refreshPendingUpdate(instance) {
    const el = q('#play-update');
    el.classList.add('hidden');
    if (!instance.canPlay) return;
    const res = await window.sg.instances.pendingUpdate(instance.id).catch(() => null);
    if (!res || !res.ok || !S.current || S.current.id !== instance.id) return;
    if (res.count > 0) {
      el.textContent = res.count === res.total
        ? t('First download: {size}', { size: fmtBytes(res.bytes) })
        : t('Update ready: {n} new files ({size})', { n: res.count, size: fmtBytes(res.bytes) });
      el.classList.remove('hidden');
    }
  }

  async function loadGpu() {
    if (S.gpu) return S.gpu;
    const res = await window.sg.system.gpu().catch(() => null);
    S.gpu = res && res.ok ? res.report : null;
    return S.gpu;
  }

  async function refreshGpuWarning() {
    const box = q('#gpu-warning');
    box.classList.add('hidden');
    const report = await loadGpu();
    if (!report || report.worst === 'ok') return;
    const bad = report.gpus.find((g) => ['missing', 'very-old', 'old'].includes(g.status));
    if (!bad) return;
    const settings = await window.sg.settings.get();
    if (settings.ok && settings.settings.dismissedGpuWarning === `${bad.name}|${bad.driverVersion}`) return;
    q('#gpu-warning-text').textContent = bad.status === 'missing'
      ? t('Your graphics driver is not installed. Minecraft will run very badly or not at all.')
      : t('Your {gpu} driver is {months} months old. Updating it usually fixes crashes and black screens.', { gpu: bad.name, months: bad.driverAgeMonths });
    q('#btn-gpu-update').classList.toggle('hidden', !bad.updateUrl);
    q('#btn-gpu-update').onclick = () => bad.updateUrl && window.sg.shell.openExternal(bad.updateUrl);
    q('#btn-gpu-dismiss').onclick = async () => {
      box.classList.add('hidden');
      await window.sg.settings.save({ dismissedGpuWarning: `${bad.name}|${bad.driverVersion}` });
    };
    box.classList.remove('hidden');
  }

  /* --------------------------------------------------------- play view */

  function onPlayView(instance) {
    S.current = instance;
    clearInterval(S.pingTimer);

    const hasServer = !!instance.serverAddress;
    q('#play-server').classList.toggle('hidden', !hasServer);
    if (hasServer) {
      q('#play-server-state').textContent = t('Checking server…');
      q('#play-server-ping').textContent = '';
      q('#play-server-motd').textContent = instance.serverAddress;
      q('#play-server-dot').className = 'server-dot';
      q('#play-join-server').checked = joinServerFor(instance);
      const tick = () => pingInto(instance.serverAddress, renderPlayServer);
      tick();
      S.pingTimer = setInterval(tick, 30000);
    }

    refreshPendingUpdate(instance);
    refreshGpuWarning();
    renderLive();
  }

  function onView(name) {
    if (name !== 'instance-play') {
      clearInterval(S.pingTimer);
      S.pingTimer = null;
    }
  }

  function onHome() {
    startLivePolling();
    applyAnalyticsVisibility();
  }

  function applyAnalyticsVisibility() {
    q('#btn-home-analytics').classList.toggle('hidden', !isAdmin());
  }

  /* ------------------------------------------------------ bug report */

  function openBugModal(instanceId) {
    const select = q('#bug-instance');
    select.innerHTML = '';
    const general = document.createElement('option');
    general.value = '';
    general.textContent = t('General / launcher');
    select.appendChild(general);
    state.instances.filter((i) => i.canPlay).forEach((i) => {
      const o = document.createElement('option');
      o.value = i.id;
      o.textContent = i.displayName;
      select.appendChild(o);
    });
    select.value = instanceId || '';
    q('#bug-description').value = '';
    q('#bug-error').textContent = '';
    q('#bug-include-logs').checked = true;
    openModal('#bug-modal');
    setTimeout(() => q('#bug-description').focus(), 50);
  }

  async function sendBug() {
    const description = q('#bug-description').value.trim();
    if (!description) {
      q('#bug-error').textContent = t('Describe what happened.');
      return;
    }
    q('#btn-bug-send').disabled = true;
    const res = await window.sg.reports.sendBug({ instanceId: q('#bug-instance').value || null, description, includeLogs: q('#bug-include-logs').checked });
    q('#btn-bug-send').disabled = false;
    if (!res.ok) {
      q('#bug-error').textContent = res.error || t('Could not send the report.');
      return;
    }
    closeModal('#bug-modal');
    showToast(t('Report sent. Thanks!'), 'success');
  }

  /* ------------------------------------------------------- screenshots */

  function playableInstances() {
    return state.instances.filter((i) => i.canPlay && !i.archived);
  }

  async function openScreenshots(instanceId) {
    const select = q('#shots-instance');
    select.innerHTML = '';
    playableInstances().forEach((i) => {
      const o = document.createElement('option');
      o.value = i.id;
      o.textContent = i.displayName;
      select.appendChild(o);
    });
    S.shots.instanceId = instanceId || (S.current && S.current.id) || (playableInstances()[0] || {}).id || null;
    if (S.shots.instanceId) select.value = S.shots.instanceId;
    showView('screenshots');
    await renderShotsTab(S.shots.tab);
  }

  function setShotsTab(tab) {
    S.shots.tab = tab;
    document.querySelectorAll('[data-shots-tab]').forEach((b) => b.classList.toggle('active', b.dataset.shotsTab === tab));
    q('#shots-instance').classList.toggle('hidden', tab !== 'mine');
    q('#btn-shots-folder').classList.toggle('hidden', tab !== 'mine');
    q('#shots-subtitle').textContent = tab === 'mine' ? t('Press F2 in game to take one') : t('Shared by the community');
  }

  async function renderShotsTab(tab) {
    setShotsTab(tab);
    q('#shots-error').textContent = '';
    q('#btn-shots-more').classList.add('hidden');
    const grid = q('#shots-grid');
    grid.innerHTML = '<div class="shots-loading muted small">…</div>';

    if (tab === 'mine') {
      if (!S.shots.instanceId) {
        grid.innerHTML = `<div class="mod-empty"><p>${escapeHtml(t('No instances yet.'))}</p></div>`;
        return;
      }
      const res = await window.sg.screenshots.list(S.shots.instanceId);
      if (!res.ok) {
        q('#shots-error').textContent = res.error;
        grid.innerHTML = '';
        return;
      }
      S.shots.items = res.items;
      if (!res.items.length) {
        grid.innerHTML = `<div class="mod-empty"><p>${escapeHtml(t('No screenshots in this instance yet.'))}</p><p class="muted small">${escapeHtml(t('Press F2 in game to take one'))}</p></div>`;
        return;
      }
      grid.innerHTML = res.items.map((it, idx) => `
        <button class="shot-tile" type="button" data-idx="${idx}">
          ${it.thumb ? `<img src="${it.thumb}" alt="" loading="lazy" />` : '<span class="muted small">?</span>'}
          <span class="shot-tile-meta">${escapeHtml(new Date(it.takenAt).toLocaleString())}</span>
        </button>`).join('');
      return;
    }

    S.shots.galleryItems = [];
    S.shots.galleryBefore = null;
    await loadMoreGallery(true);
  }

  async function loadMoreGallery(reset) {
    const grid = q('#shots-grid');
    const res = await window.sg.gallery.list({ before: S.shots.galleryBefore || undefined });
    if (!res.ok) {
      q('#shots-error').textContent = res.error;
      if (reset) grid.innerHTML = '';
      return;
    }
    const items = res.items || [];
    S.shots.galleryItems.push(...items);
    if (items.length) S.shots.galleryBefore = items[items.length - 1].createdAt;
    q('#btn-shots-more').classList.toggle('hidden', items.length < 60);
    if (reset && !items.length) {
      grid.innerHTML = `<div class="mod-empty"><p>${escapeHtml(t('Nobody has shared a screenshot yet.'))}</p><p class="muted small">${escapeHtml(t('Open one of yours and press "Share with the community".'))}</p></div>`;
      return;
    }
    const me = state.profile ? state.profile.name.toLowerCase() : '';
    const html = items.map((g) => `
      <div class="shot-tile shot-tile-community" data-gid="${escapeHtml(g.id)}">
        <img src="${escapeHtml(apiUrl(g.url))}" alt="" loading="lazy" />
        <span class="shot-tile-meta"><strong>${escapeHtml(g.username)}</strong>${g.instanceName ? ` · ${escapeHtml(g.instanceName)}` : ''}${g.caption ? `<br>${escapeHtml(g.caption)}` : ''}</span>
        ${g.username.toLowerCase() === me || isAdmin() ? `<button class="icon-btn icon-btn-danger shot-del" type="button" data-del="${escapeHtml(g.id)}" title="${escapeHtml(t('Delete'))}">&times;</button>` : ''}
      </div>`).join('');
    if (reset) grid.innerHTML = html;
    else grid.insertAdjacentHTML('beforeend', html);
  }

  async function openShot(idx) {
    const item = S.shots.items[idx];
    if (!item) return;
    S.shots.viewing = item;
    q('#shot-modal-img').src = item.thumb || '';
    q('#shot-modal-meta').textContent = `${new Date(item.takenAt).toLocaleString()} · ${fmtBytes(item.size)}`;
    q('#shot-caption').value = '';
    q('#btn-shot-share').disabled = false;
    openModal('#shot-modal');
    const res = await window.sg.screenshots.view(S.shots.instanceId, item.name);
    if (res.ok && res.image && S.shots.viewing === item) q('#shot-modal-img').src = res.image;
  }

  async function shareShot() {
    const item = S.shots.viewing;
    if (!item) return;
    const instance = state.instances.find((i) => i.id === S.shots.instanceId);
    q('#btn-shot-share').disabled = true;
    const res = await window.sg.screenshots.share(S.shots.instanceId, item.name, {
      caption: q('#shot-caption').value.trim(),
      discord: q('#shot-discord').checked,
      instanceName: instance ? instance.displayName : ''
    });
    if (!res.ok) {
      q('#btn-shot-share').disabled = false;
      showToast(res.error || t('Could not share the screenshot.'), 'error');
      return;
    }
    showToast(t('Shared with the community!'), 'success');
  }

  /* --------------------------------------------------------- Modrinth */

  function libScopeVersion() {
    if (!state.librariesScope) return null;
    const inst = state.instances.find((i) => i.id === state.librariesScope);
    return inst ? inst.mcVersion : null;
  }

  function onLibrariesOpened() {
    state.modrinthUpdates = new Map();
    const canManage = typeof libCanManage === 'function' && libCanManage();
    q('#btn-lib-modrinth').classList.toggle('hidden', !canManage);
    q('#btn-lib-updates').classList.toggle('hidden', !canManage);
    q('#libraries-updates-bar').classList.add('hidden');
  }

  function modrinthCategory() {
    return ['mod', 'resourcepack', 'shaderpack'].includes(state.librariesCategory) ? state.librariesCategory : 'mod';
  }

  function openModrinth() {
    S.modrinth.category = modrinthCategory();
    S.modrinth.offset = 0;
    const scopeVersion = libScopeVersion();
    const versionSelect = q('#modrinth-mcversion');
    versionSelect.classList.toggle('hidden', !!scopeVersion);
    if (!scopeVersion) {
      const versions = [...new Set(state.instances.map((i) => i.mcVersion).filter(Boolean))];
      if (!versions.length) versions.push('1.21.1');
      versionSelect.innerHTML = versions.map((v) => `<option value="${escapeHtml(v)}">${escapeHtml(v)}</option>`).join('');
    }
    S.modrinth.mcVersion = scopeVersion || versionSelect.value;
    const label = { mod: t('mods'), resourcepack: t('resource packs'), shaderpack: t('shaders') }[S.modrinth.category];
    q('#modrinth-title').textContent = t('Browse Modrinth: {what}', { what: label });
    q('#modrinth-version').textContent = `${S.modrinth.category === 'mod' ? ((state.instances.find(i=>i.id===state.librariesScope)?.loader || (state.instances.find(i=>i.id===state.librariesScope)?.fabricVersion ? 'fabric' : state.librariesScope ? 'vanilla' : 'fabric')) + ' · ') : ''}${S.modrinth.mcVersion}`;
    q('#modrinth-query').value = '';
    q('#modrinth-error').textContent = '';
    openModal('#modrinth-modal');
    searchModrinth(true);
    setTimeout(() => q('#modrinth-query').focus(), 50);
  }

  let searchTimer = null;
  async function searchModrinth(reset) {
    if (reset) S.modrinth.offset = 0;
    const results = q('#modrinth-results');
    if (reset) results.innerHTML = '<div class="shots-loading muted small">…</div>';
    const res = await window.sg.modrinth.search({
      query: q('#modrinth-query').value.trim(),
      category: S.modrinth.category,
      scope: state.librariesScope,
      mcVersion: S.modrinth.mcVersion,
      offset: S.modrinth.offset,
      sort: q('#modrinth-sort').value
    });
    if (!res.ok) {
      q('#modrinth-error').textContent = res.error;
      if (reset) results.innerHTML = '';
      return;
    }
    q('#modrinth-error').textContent = '';
    S.modrinth.total = res.total;
    S.modrinth.offset += res.hits.length;
    const html = res.hits.map((h) => `
      <div class="mr-row" data-pid="${escapeHtml(h.projectId)}">
        ${h.icon ? `<img class="mr-icon" src="${escapeHtml(h.icon)}" alt="" loading="lazy" />` : '<div class="mr-icon mr-icon-empty"></div>'}
        <div class="mr-main">
          <div class="mr-title"><strong>${escapeHtml(h.title)}</strong> <span class="muted small">${escapeHtml(t('by {author}', { author: h.author }))}</span></div>
          <div class="mr-desc muted small">${escapeHtml(h.description || '')}</div>
          <div class="mr-meta muted small">${escapeHtml(t('{n} downloads', { n: fmtNum(h.downloads) }))}${h.categories.length ? ` · ${escapeHtml(h.categories.slice(0, 4).join(', '))}` : ''}</div>
        </div>
        <button class="btn btn-primary btn-small mr-install" type="button" data-install="${escapeHtml(h.projectId)}">${escapeHtml(t('Install'))}</button>
      </div>`).join('');
    if (reset) results.innerHTML = html || `<div class="mod-empty"><p>${escapeHtml(t('Nothing found for this version.'))}</p></div>`;
    else results.insertAdjacentHTML('beforeend', html);
    q('#btn-modrinth-more').classList.toggle('hidden', S.modrinth.offset >= S.modrinth.total);
  }

  async function installFromModrinth(projectId, btn) {
    btn.disabled = true;
    btn.textContent = t('Installing…');
    const res = await window.sg.modrinth.install({ scope: state.librariesScope, projectId, category: S.modrinth.category, mcVersion: S.modrinth.mcVersion });
    if (!res.ok) {
      btn.disabled = false;
      btn.textContent = t('Install');
      showToast(res.error || t('Could not install it.'), 'error');
      return;
    }
    btn.textContent = t('Installed');
    btn.classList.remove('btn-primary');
    btn.classList.add('btn-ghost');
    const main = res.installed.find((i) => !i.dependency);
    const deps = res.installed.filter((i) => i.dependency).map((i) => i.name);
    showToast(deps.length
      ? t('Installed {name} {version} (+ {deps})', { name: main ? main.name : '', version: main ? main.version : '', deps: deps.join(', ') })
      : t('Installed {name} {version}', { name: main ? main.name : '', version: main ? main.version : '' }), 'success');
    if (typeof loadLibraries === 'function') loadLibraries();
  }

  async function checkModrinthUpdates() {
    const btn = q('#btn-lib-updates');
    btn.disabled = true;
    btn.textContent = t('Checking…');
    const res = await window.sg.modrinth.checkUpdates({ scope: state.librariesScope, mcVersion: libScopeVersion() || undefined });
    btn.disabled = false;
    btn.textContent = t('Check for updates');
    if (!res.ok) {
      showToast(res.error || t('Could not check for updates.'), 'error');
      return;
    }
    state.modrinthUpdates = new Map(res.updates.map((u) => [u.libraryId, u]));
    renderUpdatesBar();
    if (typeof renderLibrariesTable === 'function') renderLibrariesTable();
    if (!res.updates.length) showToast(t('Everything is up to date.'), 'success');
  }

  function renderUpdatesBar() {
    const n = state.modrinthUpdates ? state.modrinthUpdates.size : 0;
    q('#libraries-updates-bar').classList.toggle('hidden', n === 0);
    q('#libraries-updates-text').textContent = n === 1 ? t('1 update available on Modrinth') : t('{n} updates available on Modrinth', { n });
  }

  async function applyModrinthUpdate(libraryId, row) {
    const upd = state.modrinthUpdates && state.modrinthUpdates.get(libraryId);
    if (!upd) return false;
    if (row) row.classList.add('busy');
    const res = await window.sg.modrinth.applyUpdate({ scope: state.librariesScope, libraryId, versionId: upd.versionId });
    if (row) row.classList.remove('busy');
    if (!res.ok) {
      showToast(`${upd.name}: ${res.error}`, 'error');
      return false;
    }
    state.modrinthUpdates.delete(libraryId);
    renderUpdatesBar();
    return true;
  }

  async function updateAll() {
    const ids = [...state.modrinthUpdates.keys()];
    const btn = q('#btn-lib-update-all');
    btn.disabled = true;
    let ok = 0;
    for (let i = 0; i < ids.length; i += 1) {
      q('#libraries-updates-text').textContent = t('Updating {i} of {n}…', { i: i + 1, n: ids.length });
      if (await applyModrinthUpdate(ids[i], null)) ok += 1;
    }
    btn.disabled = false;
    renderUpdatesBar();
    if (typeof loadLibraries === 'function') await loadLibraries();
    showToast(t('{n} file(s) updated', { n: ok }), 'success');
  }

  /* ------------------------------------------------------------ settings */

  function downloadLabel(v) {
    return Number(v) > 0 ? `${v} Mbps` : t('No limit');
  }

  async function loadSettings(settings) {
    S.appliedLanguage = S.appliedLanguage || settings.language;
    q('#settings-language').value = settings.language || 'auto';
    q('#settings-download-limit').value = settings.downloadLimitMbps || 0;
    q('#settings-download-label').textContent = downloadLabel(settings.downloadLimitMbps || 0);
    updateRangeFill(q('#settings-download-limit'));
    q('#settings-lan-sharing').checked = !!settings.lanSharing;
    q('#settings-auto-report').checked = settings.autoReportCrashes !== false;
    q('#settings-light-mode').value = settings.lightMode || 'auto';
    q('#settings-force-gpu').checked = settings.forceDedicatedGpu !== false;
    q('#settings-faster-startup').checked = settings.fasterStartup !== false;
    renderLanStatus();
    renderGpu();
    renderStorage();
    applyLightMode(settings.lightMode || 'auto');
  }

  // Modo PC liviana: apaga animaciones y fondos pesados. En 'auto' se enciende
  // solo si la PC tiene poca RAM o una GPU vieja/sin driver.
  async function applyLightMode(mode) {
    let active = mode === 'on';
    if (mode === 'auto') {
      let lowRam = false;
      try {
        const info = await window.sg.system.info();
        lowRam = info && info.ok && info.totalMemoryMb && info.totalMemoryMb < 8192;
      } catch (err) { /* nada */ }
      const gpu = await loadGpu().catch(() => null);
      const weakGpu = gpu && ['old', 'very-old', 'missing'].includes(gpu.worst);
      active = !!(lowRam || weakGpu);
    }
    document.body.classList.toggle('sg-light', active);
  }

  function updateRangeFill(range) {
    const pct = ((range.value - range.min) / (range.max - range.min)) * 100;
    range.style.setProperty('--fill', `${pct}%`);
  }

  function collectSettings() {
    return {
      language: q('#settings-language').value,
      downloadLimitMbps: parseInt(q('#settings-download-limit').value, 10) || 0,
      lanSharing: q('#settings-lan-sharing').checked,
      autoReportCrashes: q('#settings-auto-report').checked,
      lightMode: q('#settings-light-mode').value,
      forceDedicatedGpu: q('#settings-force-gpu').checked,
      fasterStartup: q('#settings-faster-startup').checked
    };
  }

  function afterSettingsSaved(saved) {
    setTimeout(renderLanStatus, 1500);
    if (saved.language !== S.appliedLanguage) {
      if (window.i18n) window.i18n.setLanguage(saved.language);
      location.reload();
      return true;
    }
    return false;
  }

  async function renderLanStatus() {
    const res = await window.sg.lan.status().catch(() => null);
    const el = q('#settings-lan-status');
    if (!res || !res.ok || !res.status.enabled) {
      el.textContent = t('Off. When on, Windows may ask to allow SG-Client on private networks.');
      return;
    }
    const st = res.status;
    el.textContent = t('{n} PC(s) found · received {received} · shared {shared}', { n: st.peers.length, received: fmtBytes(st.receivedBytes), shared: fmtBytes(st.servedBytes) });
  }

  async function renderGpu() {
    const el = q('#settings-gpu');
    const report = await loadGpu();
    if (!report || !report.gpus.length) {
      el.textContent = t('Could not detect your graphics card.');
      return;
    }
    el.innerHTML = report.gpus.map((g) => {
      const status = { ok: t('Driver up to date'), old: t('Driver is old'), 'very-old': t('Driver is very old'), missing: t('Driver not installed'), unknown: '' }[g.status] || '';
      return `<div class="gpu-row gpu-${escapeHtml(g.status)}">
        <div><strong>${escapeHtml(g.name)}</strong>${g.vramMb ? ` <span class="muted">· ${Math.round(g.vramMb / 1024 * 10) / 10} GB</span>` : ''}</div>
        <div class="muted">${g.driverVersion ? `${escapeHtml(t('Driver'))} ${escapeHtml(g.driverVersion)}` : ''}${g.driverDate ? ` · ${escapeHtml(g.driverDate)}` : ''}${status ? ` · <span class="gpu-status">${escapeHtml(status)}</span>` : ''}</div>
        ${g.updateUrl && g.status !== 'ok' ? `<button class="btn btn-ghost btn-small" type="button" data-gpu-url="${escapeHtml(g.updateUrl)}">${escapeHtml(t('Update driver'))}</button>` : ''}
      </div>`;
    }).join('') + (report.hybrid ? `<p class="muted small gpu-tip">${escapeHtml(t('This PC has two graphics cards. If Minecraft runs slowly, set Java to "High performance" in Windows Settings > System > Display > Graphics.'))}</p>` : '');
  }

  async function renderStorage() {
    const el = q('#settings-storage');
    const res = await window.sg.storage.usage().catch(() => null);
    if (!res || !res.ok) {
      el.textContent = res ? res.error : '';
      return;
    }
    const u = res.usage;
    q('#settings-storage-total').textContent = fmtBytes(u.total);
    q('#settings-storage-location').textContent = u.dataRoot;
    q('#btn-storage-reset').classList.toggle('hidden', res.isDefaultLocation);
    const sharedRows = [
      [t('Minecraft assets'), u.shared.assets],
      [t('Libraries'), u.shared.libraries],
      [t('Minecraft versions'), u.shared.versions],
      [t('Java'), u.shared.java],
      [t('Download cache'), u.shared.cache]
    ];
    const instRows = u.instances.map((i) => `
      <div class="storage-row">
        <span>${escapeHtml(i.name || t('Removed instance'))}${i.orphan ? ` <span class="pill pill-warn">${escapeHtml(t('removed'))}</span>` : ''}</span>
        <span class="muted">${escapeHtml(t('worlds {size}', { size: fmtBytes(i.saves) }))}</span>
        <span class="storage-size">${fmtBytes(i.total)}</span>
        <span class="storage-actions">
          <button class="btn btn-ghost btn-small" type="button" data-clean="instance-cache" data-id="${escapeHtml(i.id)}" title="${escapeHtml(t('Mods are downloaded again next time'))}">${escapeHtml(t('Free cache'))}</button>
          <button class="btn btn-ghost btn-small btn-danger-text" type="button" data-clean="instance-all" data-id="${escapeHtml(i.id)}">${escapeHtml(t('Delete everything'))}</button>
        </span>
      </div>`).join('');
    el.innerHTML = `
      <div class="storage-group">${sharedRows.map(([n, b]) => `<div class="storage-row storage-row-shared"><span>${escapeHtml(n)}</span><span></span><span class="storage-size">${fmtBytes(b)}</span><span></span></div>`).join('')}</div>
      <div class="storage-group">${instRows || `<p>${escapeHtml(t('No instances downloaded yet.'))}</p>`}</div>`;
    q('#btn-storage-orphans').disabled = !u.reclaimable.orphans;
    q('#btn-storage-orphans').textContent = u.reclaimable.orphans ? t('Delete removed instances ({size})', { size: fmtBytes(u.reclaimable.orphans) }) : t('Delete removed instances');
    q('#btn-storage-logs').textContent = u.reclaimable.logs ? t('Delete old logs ({size})', { size: fmtBytes(u.reclaimable.logs) }) : t('Delete old logs');
  }

  async function storageAction(action, instanceId) {
    const inst = instanceId ? state.instances.find((i) => i.id === instanceId) : null;
    const name = inst ? inst.displayName : t('this instance');
    const confirmText = {
      orphans: [t('Delete the files of instances that no longer exist? Their worlds will be deleted too.'), t('Delete')],
      logs: [t('Delete old game logs and crash reports?'), t('Delete')],
      java: [t('Delete the Java downloaded by SG-Client? It is downloaded again when you press Play.'), t('Delete')],
      'instance-cache': [t('Free the cache of {name}? Its mods are downloaded again next time you play.', { name }), t('Free cache')],
      'instance-all': [t('Delete EVERYTHING from {name} on this PC, including your single-player worlds, screenshots and settings?', { name }), t('Delete everything')]
    }[action];
    if (confirmText && !(await showConfirm(confirmText[0], { title: t('Are you sure?'), confirmText: confirmText[1] }))) return;
    const res = await window.sg.storage.clean(action, instanceId);
    if (!res.ok) showToast(res.error, 'error');
    else showToast(t('Done'), 'success');
    renderStorage();
  }

  async function moveData(reset) {
    if (!reset && !(await showConfirm(t('Choose a folder on another drive. SG-Client copies everything there, checks it, and then deletes the old copy. This can take a while.'), { title: t('Move game folder'), confirmText: t('Choose folder') }))) return;
    q('#storage-move-progress').classList.remove('hidden');
    q('#storage-move-fill').style.width = '0%';
    q('#storage-move-text').textContent = t('Moving files…');
    const res = await window.sg.storage.move({ reset });
    q('#storage-move-progress').classList.add('hidden');
    if (res.canceled) return;
    if (!res.ok) {
      showToast(res.error, 'error');
      return;
    }
    showToast(t('Game folder moved to {path}', { path: res.to }), 'success');
    renderStorage();
  }

  /* ------------------------------------------------------------ analytics */

  async function openAnalytics() {
    showView('analytics');
    await loadAnalytics();
  }

  async function loadAnalytics() {
    document.querySelectorAll('#analytics-range button').forEach((b) => b.classList.toggle('active', Number(b.dataset.days) === S.analyticsDays));
    q('#analytics-error').textContent = '';
    const res = await window.sg.analytics.get({ days: S.analyticsDays });
    if (!res.ok) {
      q('#analytics-error').textContent = res.error;
      return;
    }
    const a = res.analytics;
    const kpis = [
      [fmtNum(a.totals.players), t('players')],
      [fmtNum(a.totals.sessions), t('sessions')],
      [fmtNum(a.totals.hours), t('hours played')],
      [`${a.totals.avgSessionMin} min`, t('average session')],
      [fmtNum(a.totals.playingNow), t('playing now')]
    ];
    q('#analytics-kpis').innerHTML = kpis.map(([v, l]) => `<div class="kpi"><span class="kpi-value">${escapeHtml(String(v))}</span><span class="kpi-label">${escapeHtml(l)}</span></div>`).join('');

    // Jugadores por día (barras SVG).
    const max = Math.max(1, ...a.daily.map((d) => d.players));
    const w = 100 / a.daily.length;
    q('#analytics-daily').innerHTML = `<svg viewBox="0 0 100 40" preserveAspectRatio="none" class="daily-svg" role="img" aria-label="${escapeHtml(t('Players per day'))}">
      ${a.daily.map((d, i) => {
        const h = (d.players / max) * 36;
        return `<rect x="${(i * w + w * 0.15).toFixed(3)}" y="${(38 - h).toFixed(3)}" width="${(w * 0.7).toFixed(3)}" height="${Math.max(h, d.players ? 0.6 : 0.15).toFixed(3)}" rx="0.3"><title>${escapeHtml(d.day)}: ${d.players}</title></rect>`;
      }).join('')}
    </svg>
    <div class="daily-axis muted small"><span>${escapeHtml(a.daily[0].day)}</span><span>${escapeHtml(t('max {n}/day', { n: max }))}</span><span>${escapeHtml(a.daily[a.daily.length - 1].day)}</span></div>`;

    // Mapa de calor día x hora.
    const days = [t('Sun'), t('Mon'), t('Tue'), t('Wed'), t('Thu'), t('Fri'), t('Sat')];
    const order = [1, 2, 3, 4, 5, 6, 0];
    const heatMax = Math.max(1, ...a.heatmap.flat());
    q('#analytics-heatmap').innerHTML = `
      <div class="heat-row heat-head"><span></span>${Array.from({ length: 24 }, (_, h) => `<span>${h % 3 === 0 ? h : ''}</span>`).join('')}</div>
      ${order.map((d) => `<div class="heat-row"><span class="heat-day">${escapeHtml(days[d])}</span>${a.heatmap[d].map((m, h) => `<span class="heat-cell" style="--v:${(m / heatMax).toFixed(3)}" title="${escapeHtml(days[d])} ${h}:00 · ${m} min"></span>`).join('')}</div>`).join('')}`;

    q('#analytics-instances').innerHTML = a.instances.length
      ? a.instances.map((i) => `<tr><td>${escapeHtml(i.name)}</td><td>${fmtNum(i.players)}</td><td>${fmtNum(i.sessions)}</td><td>${fmtNum(i.hours)}</td><td>${i.avgSessionMin} min</td></tr>`).join('')
      : `<tr><td colspan="5" class="muted">${escapeHtml(t('No sessions yet in this range.'))}</td></tr>`;
  }

  /* ---------------------------------------------------------------- init */

  async function importModpack() {
    const btn = q('#btn-home-import');
    btn.disabled = true;
    const toast = document.createElement('div');
    toast.className = 'toast toast-progress toast-visible';
    toast.innerHTML = '<span class="toast-progress-bar"></span><span class="toast-progress-text"></span>';
    toast.querySelector('.toast-progress-text').textContent = t('Reading modpack…');
    q('#toast-container').appendChild(toast);
    S.importing = { toast, bar: toast.querySelector('.toast-progress-bar'), text: toast.querySelector('.toast-progress-text') };
    try {
      const res = await window.sg.mrpack.import();
      if (res && res.canceled) return;
      if (!res || !res.ok) { showToast((res && res.error) || t('Could not import the modpack.'), 'error'); return; }
      showToast(t('Imported "{name}" · {files} mods', { name: res.name, files: res.files }), 'success');
      if (typeof refreshInstances === 'function') await refreshInstances();
    } finally {
      // Al terminar, el mensaje desaparece solo.
      S.importing = null;
      toast.classList.remove('toast-visible');
      setTimeout(() => toast.remove(), 250);
      btn.disabled = false;
    }
  }

  // Exportar una instancia como .mrpack (lo llama el menú de la tarjeta).
  async function exportModpack(instanceId) {
    showToast(t('Preparing the modpack…'), 'info');
    const res = await window.sg.mrpack.export(instanceId);
    if (res && res.canceled) return;
    if (!res || !res.ok) { showToast((res && res.error) || t('Could not export the modpack.'), 'error'); return; }
    showToast(t('Modpack saved · {files} files', { files: res.files }), 'success');
  }

  function init() {
    // Aplica el modo PC liviana apenas arranca, sin esperar a abrir Ajustes.
    window.sg.settings.get().then((r) => { if (r && r.ok) applyLightMode(r.settings.lightMode || 'auto'); }).catch(() => {});

    q('#live-banner').addEventListener('click', openLive);
    q('#live-pill').addEventListener('click', openLive);

    q('#play-join-server').addEventListener('change', () => {
      if (!S.current) return;
      try { localStorage.setItem(joinKey(S.current), q('#play-join-server').checked ? '1' : '0'); } catch (err) { /* nada */ }
    });

    // Reportar un problema
    ['#btn-play-report', '#btn-report-bug-home', '#btn-report-bug-settings'].forEach((id) => {
      q(id).addEventListener('click', () => openBugModal(id === '#btn-play-report' && S.current ? S.current.id : null));
    });
    q('#btn-bug-cancel').addEventListener('click', () => closeModal('#bug-modal'));
    q('#btn-bug-send').addEventListener('click', sendBug);

    // Importar modpack (.mrpack)
    q('#btn-home-import').addEventListener('click', importModpack);
    window.sg.mrpack.onProgress((p) => {
      if (!S.importing || !p.total) return;
      S.importing.text.textContent = t('Importing modpack… {done}/{total}', { done: p.done, total: p.total });
      S.importing.bar.style.height = `${Math.min(100, Math.round((p.done / p.total) * 100))}%`;
    });

    // Capturas
    q('#btn-home-screenshots').addEventListener('click', () => openScreenshots(null));
    q('#btn-play-screenshots').addEventListener('click', () => openScreenshots(S.current ? S.current.id : null));
    q('#shots-instance').addEventListener('change', () => {
      S.shots.instanceId = q('#shots-instance').value;
      renderShotsTab('mine');
    });
    document.querySelectorAll('[data-shots-tab]').forEach((b) => b.addEventListener('click', () => renderShotsTab(b.dataset.shotsTab)));
    q('#btn-shots-folder').addEventListener('click', () => S.shots.instanceId && window.sg.screenshots.openFolder(S.shots.instanceId));
    q('#btn-shots-more').addEventListener('click', () => loadMoreGallery(false));
    q('#shots-grid').addEventListener('click', async (event) => {
      const del = event.target.closest('[data-del]');
      if (del) {
        if (!(await showConfirm(t('Delete this screenshot from the community gallery?'), { title: t('Delete screenshot'), confirmText: t('Delete') }))) return;
        const res = await window.sg.gallery.remove(del.dataset.del);
        if (!res.ok) showToast(res.error, 'error');
        else del.closest('.shot-tile').remove();
        return;
      }
      const tile = event.target.closest('[data-idx]');
      if (tile) openShot(Number(tile.dataset.idx));
      const community = event.target.closest('[data-gid] img');
      if (community) window.sg.shell.openExternal(community.src);
    });
    q('#btn-shot-close').addEventListener('click', () => closeModal('#shot-modal'));
    q('#btn-shot-open').addEventListener('click', () => S.shots.viewing && window.sg.screenshots.open(S.shots.instanceId, S.shots.viewing.name));
    q('#btn-shot-copy').addEventListener('click', async () => {
      const res = S.shots.viewing && (await window.sg.screenshots.copy(S.shots.instanceId, S.shots.viewing.name));
      if (res && res.ok) showToast(t('Copied to the clipboard'), 'success');
    });
    q('#btn-shot-delete').addEventListener('click', async () => {
      if (!S.shots.viewing) return;
      if (!(await showConfirm(t('Move this screenshot to the recycle bin?'), { title: t('Delete screenshot'), confirmText: t('Delete') }))) return;
      const res = await window.sg.screenshots.remove(S.shots.instanceId, S.shots.viewing.name);
      if (!res.ok) return showToast(res.error, 'error');
      closeModal('#shot-modal');
      renderShotsTab('mine');
    });
    q('#btn-shot-share').addEventListener('click', shareShot);

    // Modrinth
    q('#btn-lib-modrinth').addEventListener('click', openModrinth);
    q('#btn-lib-updates').addEventListener('click', checkModrinthUpdates);
    q('#btn-lib-update-all').addEventListener('click', updateAll);
    q('#btn-modrinth-close').addEventListener('click', () => closeModal('#modrinth-modal'));
    q('#modrinth-query').addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => searchModrinth(true), 350);
    });
    q('#modrinth-sort').addEventListener('change', () => searchModrinth(true));
    q('#modrinth-mcversion').addEventListener('change', () => {
      S.modrinth.mcVersion = q('#modrinth-mcversion').value;
      q('#modrinth-version').textContent = `${S.modrinth.category === 'mod' ? ((state.instances.find(i=>i.id===state.librariesScope)?.loader || (state.instances.find(i=>i.id===state.librariesScope)?.fabricVersion ? 'fabric' : state.librariesScope ? 'vanilla' : 'fabric')) + ' · ') : ''}${S.modrinth.mcVersion}`;
      searchModrinth(true);
    });
    q('#btn-modrinth-more').addEventListener('click', () => searchModrinth(false));
    q('#modrinth-results').addEventListener('click', (event) => {
      const btn = event.target.closest('[data-install]');
      if (btn && !btn.disabled) installFromModrinth(btn.dataset.install, btn);
    });

    // Ajustes
    q('#settings-download-limit').addEventListener('input', (e) => {
      q('#settings-download-label').textContent = downloadLabel(e.target.value);
      updateRangeFill(e.target);
    });
    q('#settings-gpu').addEventListener('click', (event) => {
      const b = event.target.closest('[data-gpu-url]');
      if (b) window.sg.shell.openExternal(b.dataset.gpuUrl);
    });
    q('#settings-storage').addEventListener('click', (event) => {
      const b = event.target.closest('[data-clean]');
      if (b) storageAction(b.dataset.clean, b.dataset.id);
    });
    q('#btn-storage-orphans').addEventListener('click', () => storageAction('orphans'));
    q('#btn-storage-logs').addEventListener('click', () => storageAction('logs'));
    q('#btn-storage-java').addEventListener('click', () => storageAction('java'));
    q('#btn-storage-move').addEventListener('click', () => moveData(false));
    q('#btn-storage-reset').addEventListener('click', () => moveData(true));
    window.sg.storage.onMoveProgress(({ copied, totalBytes }) => {
      const pct = totalBytes ? Math.round((copied / totalBytes) * 100) : 0;
      q('#storage-move-fill').style.width = `${pct}%`;
      q('#storage-move-text').textContent = `${fmtBytes(copied)} / ${fmtBytes(totalBytes)}`;
    });

    // Analíticas
    q('#btn-home-analytics').addEventListener('click', openAnalytics);
    document.querySelectorAll('#analytics-range button').forEach((b) => b.addEventListener('click', () => {
      S.analyticsDays = Number(b.dataset.days);
      loadAnalytics();
    }));
  }

  window.SGF = {
    exportModpack,
    onView,
    onHome,
    onPlayView,
    joinServerFor,
    decorateCards,
    onLibrariesOpened,
    applyModrinthUpdate: async (id, row) => {
      if (await applyModrinthUpdate(id, row)) {
        showToast(t('Updated'), 'success');
        if (typeof loadLibraries === 'function') loadLibraries();
      }
    },
    loadSettings,
    collectSettings,
    afterSettingsSaved,
    openBugModal,
    openScreenshots
  };

  init();
})();
