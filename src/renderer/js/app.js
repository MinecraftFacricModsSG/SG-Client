const state = {
  profile: null,
  permissions: [],
  instances: [],
  playingInstance: null,
  instanceProgress: new Map(), // instanceId -> last known progress event (survives leaving the view)
  formMode: 'create', // 'create' | 'edit'
  editingId: null,
  formIcon: null, // dataUrl
  formThumb: null, // dataUrl
  contextInstanceId: null,
  librariesScope: null, // null = global, or an instanceId
  librariesCategory: 'mod',
  librariesCache: new Map(),
  libEditingId: null,
  libEditingLib: null,
  libEditReplacementFile: null,
  whitelistInstanceId: null,
  instancePermScopeId: null,
  configFilesList: [],
  configFilesSelectedId: null,
  configFilesPickedFiles: [],
  configFilesExpandedFolders: new Set(),
  playDiscordUrl: '',
  crashToastInstanceId: null,
  runningIds: new Set(),
  crashToastTimer: null
};

function $(selector) {
  return document.querySelector(selector);
}

function showConfirm(message, { title = 'Are you sure?', confirmText = 'Confirm' } = {}) {
  return new Promise((resolve) => {
    $('#confirm-modal-title').textContent = title;
    $('#confirm-modal-message').textContent = message;
    $('#confirm-modal-ok').textContent = confirmText;
    $('#confirm-modal').classList.add('active');

    const okBtn = $('#confirm-modal-ok');
    const cancelBtn = $('#confirm-modal-cancel');

    function cleanup(result) {
      $('#confirm-modal').classList.remove('active');
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      resolve(result);
    }

    function onOk() { cleanup(true); }
    function onCancel() { cleanup(false); }

    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
  });
}

const launcherNotices=[];
function showToast(message, type = 'success') {
  if(window.sg?.nativePreview){
    launcherNotices.unshift({type:['error','success','info','warning'].includes(type)?type:'info',text:String(message).slice(0,500),at:Date.now()});
    if(launcherNotices.length>30)launcherNotices.length=30;
  }
  const container = $('#toast-container');
  if (!container) return;

  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.textContent = message;
  container.appendChild(toast);

  requestAnimationFrame(() => toast.classList.add('toast-visible'));

  setTimeout(() => {
    toast.classList.remove('toast-visible');
    setTimeout(() => toast.remove(), 300);
  }, 3200);
}

const SIDEBAR_VIEWS = new Set(['home', 'instance-play', 'instance-form', 'permissions', 'libraries', 'whitelist', 'instance-permissions', 'settings', 'skins']);

function showView(name) {
  hideInstanceTooltip();
  document.querySelectorAll('.view').forEach((el) => el.classList.remove('active'));
  const target = $(`#view-${name}`);
  if(name!=='loading'){const el=$('#startup-catalog');el?.replaceChildren();el?.classList.add('hidden');}
  if (target) target.classList.add('active');

  const sidebar = $('#app-sidebar');
  if (sidebar) sidebar.classList.toggle('hidden', !SIDEBAR_VIEWS.has(name));

  // El sidebar ahora solo tiene Inicio, instancias, "+" y Ajustes. El resto
  // (permisos, analíticas, capturas) son accesos del Inicio, y Skins vive en
  // Ajustes, así que la barra no se llena ni se desborda en pantallas chicas.
  const navFor = { home: '#nav-home', settings: '#nav-settings', skins: '#nav-settings' };
  document.querySelectorAll('.sidebar-icon').forEach((el) => el.classList.remove('sidebar-icon-active'));
  if (navFor[name] && $(navFor[name])) $(navFor[name]).classList.add('sidebar-icon-active');
  if (name !== 'instance-play') {
    document.querySelectorAll('.sidebar-instance-icon.active').forEach((el) => el.classList.remove('active'));
  }
  if (window.SGF) window.SGF.onView(name);
  document.dispatchEvent(new CustomEvent('sg:view-change',{detail:name}));

  // The download/launch card only makes sense inside the Play screen of the
  // instance that triggered it.
  if (name !== 'instance-play') {
    $('#progress-card').classList.add('hidden');
  }
}

/* ---------------- Titlebar ---------------- */

function initTitlebar() {
  // En mac los botones nativos (semáforo) ya los pone el sistema operativo
  // -- los cuadrados custom son solo para Windows/Linux.
  if (window.sg.platform === 'darwin') {
    document.body.classList.add('platform-mac');
  } else {
    $('#btn-minimize').addEventListener('click', () => window.sg.window.minimize());
    $('#btn-maximize').addEventListener('click', () => window.sg.window.maximize());
    $('#btn-close').addEventListener('click', () => window.sg.window.close());
  }
  $('#titlebar-version').textContent = `v${window.sg.config.appVersion}`;
}

/* ---------------- Login ---------------- */

function renderUserChrome(profile) {
  $('#user-name').textContent = profile.name;
  $('#sidebar-avatar').src = `https://mc-heads.net/avatar/${encodeURIComponent(profile.name)}/64`;
  $('#sidebar-avatar').style.visibility = 'visible';
  $('#sidebar-avatar').dataset.faceFb = '';
  $('#ws-profile-name').textContent = profile.name;

}

function showBannedView(result) {
  const reasonEl = $('#banned-reason');
  if (result.reason) {
    reasonEl.textContent = `Reason: ${result.reason}`;
    reasonEl.classList.remove('hidden');
  } else {
    reasonEl.classList.add('hidden');
  }
  showView('banned');
}

let loginFlowBusy=false;
function initLogin() {
  $('#btn-login-cancel').addEventListener('click', () => window.sg.auth.cancelLogin());
  $('#btn-login-retry').addEventListener('click', () => checkSession());

  $('#btn-login').addEventListener('click', async () => {
    if(loginFlowBusy)return;
    loginFlowBusy=true;
    try {
    $('#btn-login').disabled = true;
    $('#btn-login-label').textContent = 'Finish signing in in your browser…';
    $('#btn-login-cancel').classList.remove('hidden');
    $('#btn-login-retry').classList.add('hidden');
    $('#login-error').textContent = '';

    const result = await window.sg.auth.startLogin();
    $('#btn-login').disabled = false;
    $('#btn-login-label').textContent = 'Sign in with Microsoft';
    $('#btn-login-cancel').classList.add('hidden');

    if (result.ok) {
      state.profile = result.profile;
      state.permissions = result.permissions || [];
      renderUserChrome(result.profile);
      await enterHome();
      showToast(`Welcome back, ${result.profile.name}`, 'success');
    } else if (result.banned) {
      showBannedView(result);
    } else if (result.error !== 'Login cancelled.') {
      $('#login-error').textContent = result.error || 'Could not sign in.';
    }
    } catch(e){$('#login-error').textContent=String(e?.message||e);} finally {loginFlowBusy=false;$('#btn-login').disabled=false;$('#btn-login-label').textContent='Sign in with Microsoft';$('#btn-login-cancel').classList.add('hidden');}
  });
}

async function performLogout() {
  const result=await window.sg.auth.logout();
  if(!result.ok){showToast(result.error||'Could not sign out.','error');return;}
  state.permissions=[];state.instances=[];state.librariesCache.clear();
  state.profile = null;
  state.playingInstance = null;
  showView('login');
  showToast('Signed out', 'info');
}

function initLogout() {
  $('#btn-logout').addEventListener('click', performLogout);
  $('#btn-unauthorized-logout').addEventListener('click', performLogout);
  $('#btn-banned-logout').addEventListener('click', performLogout);
}

// Escucha el aviso "te banearon" que puede llegar en cualquier momento
// (main process pinguea el backend en background) -- corta lo que sea que
// esté pasando y manda directo a la pantalla de baneado, sin esperar a que
// cierren y reabran el launcher.
function initBannedWatcher() {
  window.sg.auth.onBanned((data) => {
    state.profile = null;
    state.playingInstance = null;
    showBannedView({ reason: data && data.reason });
    showToast('Your session was ended: this account was banned.', 'error');
  });
}

/* ---------------- Crash notification (global, any view) ---------------- */

function hideCrashToast() {
  const toast = $('#crash-toast');
  toast.classList.remove('crash-toast-visible');
  setTimeout(() => toast.classList.add('hidden'), 250);
}

function showCrashToast(instanceId, reason) {
  const instance = state.instances.find((i) => i.id === instanceId);
  state.crashToastInstanceId = instanceId;

  $('#crash-toast-title').textContent = instance ? `"${instance.displayName}" crashed` : 'Minecraft crashed';
  $('#crash-toast-reason').textContent = reason;

  const toast = $('#crash-toast');
  toast.classList.remove('hidden');
  requestAnimationFrame(() => toast.classList.add('crash-toast-visible'));

  clearTimeout(state.crashToastTimer);
  state.crashToastTimer = setTimeout(hideCrashToast, 14000);
}

function initCrashToast() {
  $('#btn-crash-toast-log').addEventListener('click', async () => {
    if (!state.crashToastInstanceId) return;
    const result = await (window.sg.nativePreview?window.sg.instances.openLog(state.crashToastInstanceId):window.sg.instances.openCrashLog(state.crashToastInstanceId));
    if (!result.ok) alert(result.error);
  });

  $('#btn-crash-toast-close').addEventListener('click', () => {
    clearTimeout(state.crashToastTimer);
    hideCrashToast();
  });
}

async function checkSession() {
  if(loginFlowBusy)return;
  loginFlowBusy=true;
  try {
  showView('loading');
  const result = await window.sg.auth.silentLogin();

  if (result.ok) {
    state.profile = result.profile;
    state.permissions = result.permissions || [];
    renderUserChrome(result.profile);
    await enterHome();
  } else if (result.banned) {
    showBannedView(result);
  } else {
    // Sin internet: la sesión guardada sigue ahí, se ofrece reintentar.
    $('#login-error').textContent = result.offline ? result.error : (result.error || '');
    $('#btn-login-retry').classList.toggle('hidden', !result.offline);
    showView('login');
    if(window.sg.nativePreview) window.sg.completeStartup().catch(()=>{});
  }
  } catch(e){$('#login-error').textContent=String(e?.message||e);$('#btn-login-retry').classList.remove('hidden');showView('login');} finally {loginFlowBusy=false;}
}

/* ---------------- View: play / launch ---------------- */

function showIdlePlayState() {
  $('#btn-play').classList.remove('hidden');
  $('#btn-play').disabled = false;
  $('#btn-play').classList.remove('is-preparing');
  $('#btn-play').removeAttribute('aria-busy');
  $('#btn-play').textContent = 'Play';
  $('#playing-indicator').classList.add('hidden');
  $('#btn-stop').classList.add('hidden');
  stopElapsedTimer();
}

function showPlayingState(startedAt) {
  $('#btn-play').classList.remove('is-preparing');
  $('#btn-play').removeAttribute('aria-busy');
  $('#btn-play').classList.add('hidden');
  $('#playing-indicator').classList.remove('hidden');
  $('#btn-stop').classList.remove('hidden');
  startElapsedTimer(startedAt || Date.now());
}

function showPreparingState() {
  $('#btn-play').classList.remove('hidden');
  $('#btn-play').disabled = true;
  $('#btn-play').classList.add('is-preparing');
  $('#btn-play').setAttribute('aria-busy','true');
  $('#btn-play').textContent = 'Preparing…';
  $('#playing-indicator').classList.add('hidden');
  $('#btn-stop').classList.add('hidden');
}

function formatDuration(ms) {
  const totalMin = Math.floor(ms / 60000);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h > 0) return `${h} h ${m} min`;
  if (totalMin > 0) return `${totalMin} min`;
  return 'less than a minute';
}

let elapsedTimer = null;
function startElapsedTimer(startedAt) {
  stopElapsedTimer();
  const tick = () => {
    if(document.hidden)return;
    const s = Math.floor((Date.now() - startedAt) / 1000);
    const hh = Math.floor(s / 3600);
    const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
    const ss = String(s % 60).padStart(2, '0');
    $('#playing-elapsed').textContent = hh ? `${hh}:${mm}:${ss}` : `${mm}:${ss}`;
  };
  tick();
  elapsedTimer = setInterval(tick, 1000);
}
function stopElapsedTimer() {
  clearInterval(elapsedTimer);
  elapsedTimer = null;
  const el = $('#playing-elapsed');
  if (el) el.textContent = '';
}

async function refreshPlaytime(instanceId) {
  const result = await window.sg.instances.playtime(instanceId);
  const el = $('#play-playtime');
  if (!result || !result.ok || !state.playingInstance || state.playingInstance.id !== instanceId) return;
  if (result.totalMs > 0) {
    el.textContent = `${formatDuration(result.totalMs)} played on this PC`;
    el.classList.remove('hidden');
  } else {
    el.classList.add('hidden');
  }
  if (result.runningSince) showPlayingState(result.runningSince);
}

function updatePlayingNowCount(count) {
  const el = $('#play-now-count');
  if (count > 0) {
    el.textContent = count === 1 ? '1 player online' : `${count} players online`;
    el.classList.remove('hidden');
  } else {
    el.classList.add('hidden');
  }
}

async function openPlayView(id) {
  const instance = await window.sg.instances.get(id);
  if (!instance) return;

  if (progressInstanceId!==id) $('#progress-card').classList.add('hidden');
  state.playingInstance = instance;

  $('#play-name').textContent = instance.displayName;
  $('#play-description').textContent = instance.description && instance.description.trim()!==instance.displayName.trim() ? instance.description : '';
  $('#play-hero').style.backgroundImage = cssUrl(instanceThumbUrl(instance));
  $('#play-icon').style.backgroundImage = cssUrl(instanceIconUrl(instance));
  $('#play-version').textContent = [`Minecraft ${instance.mcVersion || '?'}`, instanceLoaderVersion(instance) ? `${instanceLoaderName(instance)} ${instanceLoaderVersion(instance)}` : null].filter(Boolean).join(' with ');
  refreshPlaytime(instance.id);
  renderSidebarInstances();

  // Changelog: only shown if there's actually something to show.
  const hasChangelog = !!(instance.changelog && instance.changelog.trim());
  $('#btn-play-changelog').classList.toggle('hidden', !hasChangelog);
  $('#changelog-content').textContent = instance.changelog || '';
  $('#changelog-panel').classList.add('hidden');

  // Discord: only shown if the instance has a link set.
  const hasDiscord = !!(instance.discordUrl && instance.discordUrl.trim());
  $('#btn-play-discord').classList.toggle('hidden', !hasDiscord);
  state.playDiscordUrl = instance.discordUrl || '';

  updatePlayingNowCount(instance.playingNow || 0);

  const lastProgress = state.instanceProgress.get(id);

  if (lastProgress && lastProgress.phase === 'playing') {
    showPlayingState(lastProgress.startedAt);
  } else if (lastProgress && ['checking', 'downloading', 'launching'].includes(lastProgress.phase)) {
    showPreparingState();
    showProgressCard(instance);
    updateProgressCard(lastProgress);
  } else {
    showIdlePlayState();
  }

  showView('instance-play');
  if (window.SGF) window.SGF.onPlayView(instance);
}

let progressTimer=null, progressInstanceId=null, progressError='';
const progressText=(es,en)=>window.i18n?.lang?.()==='es'?es:en;
function progressBytes(n){if(!Number.isFinite(n)||n<0)return '—';if(n>=1e9)return (n/1e9).toFixed(2)+' GB';if(n>=1e6)return (n/1e6).toFixed(1)+' MB';if(n>=1e3)return (n/1e3).toFixed(1)+' KB';return n+' B';}
function progressTime(n){const s=Math.ceil(n);return s>=60?Math.floor(s/60)+'m '+s%60+'s':s+'s';}
function stageLabel(stage){
 const map={'Java':['Preparando Java','Preparing Java'],'Minecraft':['Descargando Minecraft','Downloading Minecraft'],'Librerías y cliente':['Preparando librerías','Preparing libraries'],'Assets':['Descargando recursos','Downloading assets'],'Instalador de mods':['Descargando instalador','Downloading installer'],'Archivos cifrados':['Sincronizando archivos de instancia','Syncing instance files']};
 if(map[stage])return progressText(...map[stage]);
 if(/^Instalando /i.test(stage||'')){const loader=stage.slice(11).toLowerCase();return progressText('Instalando ','Installing ')+(loader==='neoforge'?'NeoForge':loader==='forge'?'Forge':loader);}
 return stage||progressText('Preparando archivos','Preparing files');
}
function showProgressCard(instance) {
  clearTimeout(progressTimer);
  progressInstanceId=instance.id;progressError='';
  const card=$('#progress-card');card.classList.remove('hidden','progress-card-error');
  $('#progress-card-name').textContent=instance.displayName;
  $('#progress-card-thumb').src=resolveInstanceImageUrl(instance.thumbnail||instance.icon,DEFAULT_ICON);
  updateProgressCard({phase:'checking'});
}
function updateProgressCard(data) {
  const card=$('#progress-card');
  const phase=data.phase, failed=phase==='error'||phase==='crashed';
  const labels={checking:progressText('Comprobando archivos','Checking files'),launching:progressText('Iniciando Minecraft','Launching Minecraft'),playing:progressText('Minecraft abierto','Minecraft running'),exited:progressText('Minecraft cerrado','Minecraft closed')};
  const installing=phase==='downloading'&&/^Instalando /i.test(data.stage||'');
  const known=phase==='downloading'&&!installing&&Number.isFinite(data.total)&&data.total>0;
  const percent=known?Math.max(0,Math.min(100,Math.floor(100*data.done/data.total))):phase==='playing'?100:null;
  $('#progress-card-status').textContent=failed?progressText('No se pudo iniciar Minecraft','Minecraft failed to start'):phase==='downloading'?stageLabel(data.stage||data.message):labels[phase]||data.message||'';
  $('#progress-card-pct').textContent=percent===null?'':percent+'%';
  $('#progress-bar-fill').style.width=failed?'100%':percent===null?'28%':percent+'%';
  card.classList.toggle('sg-progress-indeterminate',percent===null&&!failed&&phase!=='exited');
  card.classList.toggle('progress-card-error',failed);
  const detail=$('#progress-card-detail'),network=$('#progress-card-network'),eta=$('#progress-card-eta');
  detail.textContent=failed?data.message||progressText('Error desconocido','Unknown error'):known?progressText('Archivos: ','Files: ')+data.done+' / '+data.total+(data.reused?' · '+data.reused+progressText(' reutilizados',' reused'):''):installing?progressText('Ejecutando el instalador oficial…','Running the official installer…'):data.message&&data.message!==labels[phase]?data.message:'';
  network.textContent='';eta.textContent='';
  if(phase==='downloading'&&!installing&&Number.isFinite(data.receivedBytes)){
    network.textContent=progressText('Red: ','Network: ')+progressBytes(data.bytesPerSecond||0)+'/s · '+progressBytes(data.receivedBytes)+progressText(' recibidos',' received');
    if(Number.isFinite(data.totalBytes))eta.textContent=progressText('Verificado: ','Verified: ')+progressBytes(data.verifiedBytes||0)+' / '+progressBytes(data.totalBytes);
    if(Number.isFinite(data.etaSeconds)&&data.etaSeconds>0)eta.textContent+=(eta.textContent?' · ':'')+progressText('≈ ','≈ ')+progressTime(data.etaSeconds)+progressText(' restantes',' remaining');
  }
  if(installing)network.textContent=progressText('Velocidad no disponible en el instalador externo','External installer: speed unavailable');
  for(const id of ['btn-view-log','btn-progress-retry','btn-progress-copy','btn-progress-close'])$('#'+id).classList.toggle('hidden',!failed);
  if(failed){progressError=data.message||'';clearTimeout(progressTimer);card.classList.remove('hidden');}
  else if(phase==='playing'){clearTimeout(progressTimer);const id=progressInstanceId;progressTimer=setTimeout(()=>{if(progressInstanceId===id)card.classList.add('hidden');},3500);}
  else if(phase==='exited'){clearTimeout(progressTimer);card.classList.add('hidden');}
}

function initPlayView() {

  $('#btn-play-discord').addEventListener('click', () => {
    if (state.playDiscordUrl) window.sg.shell.openExternal(state.playDiscordUrl);
  });

  $('#btn-play-changelog').addEventListener('click', () => {
    $('#changelog-panel').classList.toggle('hidden');
  });

  $('#btn-changelog-close').addEventListener('click', () => {
    $('#changelog-panel').classList.add('hidden');
  });

  $('#btn-progress-close').addEventListener('click',()=>$('#progress-card').classList.add('hidden'));
  $('#btn-progress-retry').addEventListener('click',()=>{if(state.playingInstance?.id===progressInstanceId&&!$('#btn-play').disabled)$('#btn-play').click();});
  $('#btn-progress-copy').addEventListener('click',async()=>{try{await navigator.clipboard.writeText(progressError);showToast(progressText('Error copiado','Error copied'));}catch{showToast(progressText('No se pudo copiar','Could not copy'),'error');}});
  $('#btn-view-log').addEventListener('click', async () => {
    if (!progressInstanceId) return;
    const result = await window.sg.instances.openLog(progressInstanceId);
    if (!result.ok) alert(result.error);
  });

  $('#btn-stop').addEventListener('click', async () => {
    if (!state.playingInstance) return;
    const confirmed = await showConfirm('Minecraft will close right away. Anything not saved in your world may be lost.', { title: 'Stop Minecraft?', confirmText: 'Stop' });
    if (!confirmed) return;
    const result = await window.sg.instances.stop(state.playingInstance.id);
    if (!result.ok) showToast(result.error || 'Could not stop the game.', 'error');
  });

  $('#btn-play').addEventListener('click', async () => {
    if (!state.playingInstance) return;
    const instance = state.playingInstance;

    showPreparingState();
    showProgressCard(instance);

    const result = await window.sg.instances.play(instance.id, { join: window.SGF ? window.SGF.joinServerFor(instance) : true, accountId: state.profile?.id?.toLowerCase() });

    if (!result.ok) {
      if(state.playingInstance?.id===instance.id){updateProgressCard({ phase: 'error', message: result.error });showIdlePlayState();}
    }
  });

  // This listener is global (not tied to which view is showing) so progress
  // keeps being tracked correctly even if you navigate away and come back.
  window.sg.instances.onLaunchProgress((data) => {
    if(data.phase==='recovered'){showToast(data.preserved?progressText('Archivos recuperados. Los desconocidos están en .sg-recovery dentro de la instancia.','Recovered files. Unknown files are in .sg-recovery inside the instance.'):progressText('Archivos temporales recuperados y verificados.','Temporary files recovered and verified.'),'success');return;}
    if(data.phase==='diagnostic'){const warnings=Array.isArray(data.warnings)?data.warnings:[];if(warnings.length)showToast(warnings.slice(0,3).join(' · ')+(warnings.length>3?' (+'+(warnings.length-3)+')':''),'info');return;}
    if (data.phase === 'crash-reported') {
      showToast(data.message, 'info');
      return;
    }
    if (data.phase === 'exited' || data.phase === 'error' || data.phase === 'crashed') {
      state.instanceProgress.delete(data.instanceId);
      state.runningIds.delete(data.instanceId);
    } else {
      state.instanceProgress.set(data.instanceId, data.phase === 'playing' ? { ...data, startedAt: Date.now() } : data);
      if (data.phase === 'playing') state.runningIds.add(data.instanceId);
    }
    if (data.phase === 'playing' || data.phase === 'exited' || data.phase === 'crashed' || data.phase === 'error') {
      renderSidebarInstances();
      if ($('#view-home').classList.contains('active')) renderInstanceGrids();
    }

    // El toast de crash es global -- aparece sin importar qué vista tengas
    // abierta, a diferencia de la progress-card de abajo que solo vive
    // dentro de la pantalla de Play de esa instancia puntual.
    if (data.phase === 'crashed') {
      showCrashToast(data.instanceId, data.message);
    }

    if (!state.playingInstance || data.instanceId !== state.playingInstance.id) return;

    if (data.phase === 'crashed') {
      if(progressInstanceId!==data.instanceId)showProgressCard(state.playingInstance);
      updateProgressCard(data);
      showIdlePlayState();
      return;
    }

    updateProgressCard(data);

    if (data.phase === 'playing') {
      showPlayingState(Date.now());
    } else if (data.phase === 'exited' || data.phase === 'error') {
      showIdlePlayState();
      if (data.phase === 'exited') refreshPlaytime(data.instanceId);
    }
  });
}

/* ---------------- Instances: home ---------------- */

function hasPermission(...types) {
  if (state.permissions.includes('Admin')) return true;
  return types.some((t) => state.permissions.includes(t));
}

function applyPermissionVisibility() {
  $('#nav-create').classList.toggle('hidden', !hasPermission('Create Instance'));
  // Accesos del Inicio (ya no son íconos del sidebar).
  $('#btn-home-import').classList.toggle('hidden', !hasPermission('Create Instance'));
  $('#btn-home-permissions').classList.toggle('hidden', !hasPermission());

}

function initHomeSearch() {
  let searchTimer;$('#home-search').addEventListener('input',()=>{clearTimeout(searchTimer);searchTimer=setTimeout(renderInstanceGrids,100);});
}

async function enterHome() {
  try { await refreshInstances(); } catch (err) {
    if (!window.sg.nativePreview) throw err;
    $('#login-error').textContent = err.message || String(err);
    $('#btn-login-retry').classList.remove('hidden');
    showView('login'); return;
  }
  applyPermissionVisibility();

  const hasElevatedAccess = hasPermission('Create Instance');

  if (state.instances.length === 0 && !hasElevatedAccess) {
    $('#unauthorized-username').textContent = state.profile ? state.profile.name : '';
    showView('unauthorized');
    if(window.sg.nativePreview) window.sg.completeStartup().catch(()=>{});
    return;
  }

  showView('home');
  if(window.sg.nativePreview) window.sg.completeStartup().catch(()=>{});
  if (window.SGF) window.SGF.onHome();
}

let instanceListFlight=null;
async function refreshInstances() {
  const account=state.profile?.id||state.profile?.uuid||state.profile?.name;
  if(instanceListFlight?.account===account)return instanceListFlight.promise;
  const entry={account,promise:null};
  entry.promise=(async()=>{
    const rows=await window.sg.instances.list();
    if((state.profile?.id||state.profile?.uuid||state.profile?.name)!==account)return;
    state.instances=rows;
    renderSidebarInstances();renderInstanceGrids();
  })();
  instanceListFlight=entry;
  try{await entry.promise;}finally{if(instanceListFlight===entry)instanceListFlight=null;}
}

const DEFAULT_ICON = 'assets/icon-glass.svg';
const DEFAULT_BANNER = 'assets/thumb-default.png';

// Las imágenes de instancia ahora viven como archivos servidos por el
// backend (antes iban embebidas como base64 en el JSON, lo que hacía todo
// lentísimo). Esto arma la URL completa según de dónde venga el valor.
function resolveInstanceImageUrl(value, fallback) {
  if (!value) return fallback;
  if (value.startsWith('data:') || value.startsWith('http')) return value;
  return `${window.sg.config.apiBaseUrl}${value}`;
}

// Las URLs vienen del backend: se pasan por JSON.stringify (comillas
// escapadas) y se asignan por la API de estilos, nunca dentro de HTML.
function cssUrl(url) {
  return `url(${JSON.stringify(String(url))})`;
}

// Queue thumbnail fetching until the element is within a visible scroll area.
const lazyArtwork=typeof IntersectionObserver==='function'?new IntersectionObserver(entries=>{
  for(const entry of entries)if(entry.isIntersecting){
    const el=entry.target;lazyArtwork.unobserve(el);
    if(el.isConnected&&el.dataset.artwork){el.style.backgroundImage=cssUrl(el.dataset.artwork);delete el.dataset.artwork;}
  }
},{rootMargin:'100px'}):null;
function deferArtwork(el,url,fallback){
  el.style.backgroundImage=cssUrl(fallback);
  if(!lazyArtwork){el.style.backgroundImage=cssUrl(url);return;}
  el.dataset.artwork=url;lazyArtwork.observe(el);
}
function clearArtContainer(container){
  if(lazyArtwork)container.querySelectorAll('[data-artwork]').forEach(el=>lazyArtwork.unobserve(el));
  container.replaceChildren();
}
function instanceThumbUrl(instance) {
  return resolveInstanceImageUrl(instance.thumbnail, DEFAULT_BANNER);
}

function instanceIconUrl(instance) {
  return resolveInstanceImageUrl(instance.icon || instance.thumbnail, DEFAULT_ICON);
}

function hideInstanceTooltip(){document.getElementById('sg-instance-tooltip')?.remove();}
function showInstanceTooltip(el,name,meta){hideInstanceTooltip();const tip=document.createElement('div');tip.id='sg-instance-tooltip';tip.className='sg-instance-tooltip';tip.setAttribute('role','tooltip');const title=document.createElement('strong');title.textContent=name;const sub=document.createElement('small');sub.textContent=meta;tip.append(title,sub);document.body.append(tip);const r=el.getBoundingClientRect();tip.style.left=(r.right+10)+'px';tip.style.top=Math.max(8,Math.min(window.innerHeight-tip.offsetHeight-8,r.top+(r.height-tip.offsetHeight)/2))+'px';}
function renderSidebarInstances() {
  hideInstanceTooltip();
  const container = $('#sidebar-instances');
  clearArtContainer(container);

  state.instances
    .filter((i) => !i.archived)
    .forEach((instance) => {
      const el = document.createElement('div');
      el.className = 'sidebar-instance-icon';
      const tip=instance.canPlay?instance.displayName:instance.displayName+' · '+progressText('Solo administrar','Manage only');
      el.setAttribute('aria-label',tip);el.tabIndex=0;el.setAttribute('role','button');
      const showTip=()=>showInstanceTooltip(el,tip,[instance.mcVersion,instanceLoaderName(instance)].filter(Boolean).join(' · '));
      el.addEventListener('mouseenter',showTip);el.addEventListener('focus',showTip);el.addEventListener('mouseleave',hideInstanceTooltip);el.addEventListener('blur',hideInstanceTooltip);el.addEventListener('click',hideInstanceTooltip);el.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();el.click();}});
      deferArtwork(el,instanceIconUrl(instance),DEFAULT_ICON);
      if (state.playingInstance && state.playingInstance.id === instance.id) el.classList.add('active');
      if (state.runningIds && state.runningIds.has(instance.id)) el.classList.add('running');
      el.addEventListener('click', (event) => {
        if (instance.canPlay) {
          openPlayView(instance.id);
        } else {
          event.stopPropagation();
        const rect=event.currentTarget.getBoundingClientRect();
        openContextMenu(event.clientX||rect.left+12,event.clientY||rect.top+12,instance.id);
        }
      });
      el.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        event.stopPropagation();
        const rect=event.currentTarget.getBoundingClientRect();
        openContextMenu(event.clientX||rect.left+12,event.clientY||rect.top+12,instance.id);
      });
      container.appendChild(el);
    });
}

function buildInstanceCard(instance) {
  const card = document.createElement('div');
  card.className = 'instance-card';
  if (!instance.canPlay) card.classList.add('instance-card-manage-only');
  card.tabIndex = 0;
  card.dataset.id = instance.id;
  card.innerHTML = `
    <div class="instance-card-thumb"></div>
    <div class="instance-card-body">
      <div class="instance-card-name">${escapeHtml(instance.displayName)}</div>
      <div class="instance-card-meta">${escapeHtml([instance.mcVersion, instanceLoaderName(instance)].filter(Boolean).join(' / '))}</div>
      <span class="sg-card-arrow" aria-hidden="true">›</span>
    </div>
    ${instance.canPlay ? '' : '<span class="tag-pill instance-card-badge">Manage only</span>'}
  `;
  deferArtwork(card.querySelector('.instance-card-thumb'),instanceThumbUrl(instance),DEFAULT_BANNER);
  if (state.runningIds && state.runningIds.has(instance.id)) card.classList.add('running');
  card.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      card.click();
    }
  });

  card.addEventListener('click', (event) => {
    if (instance.canPlay) {
      openPlayView(instance.id);
    } else {
      // No está en whitelist — solo puede gestionar archivos/whitelist,
      // no jugarla. El clic abre directo el menú de opciones.
      event.stopPropagation();
        const rect=event.currentTarget.getBoundingClientRect();
        openContextMenu(event.clientX||rect.left+12,event.clientY||rect.top+12,instance.id);
    }
  });
  card.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    event.stopPropagation();
        const rect=event.currentTarget.getBoundingClientRect();
        openContextMenu(event.clientX||rect.left+12,event.clientY||rect.top+12,instance.id);
  });

  return card;
}

function renderInstanceGrids() {
  const query = ($('#home-search').value || '').trim().toLowerCase();
  const matches = (i) => !query || i.displayName.toLowerCase().includes(query);

  const available = state.instances.filter((i) => !i.archived && i.canPlay && matches(i));
  const manageOnly = state.instances.filter((i) => !i.archived && !i.canPlay && matches(i));
  const archived = state.instances.filter((i) => i.archived && matches(i));

  const gridAvailable = $('#grid-available');
  const gridManageOnly = $('#grid-manage-only');
  const gridArchived = $('#grid-archived');
  clearArtContainer(gridAvailable);clearArtContainer(gridManageOnly);clearArtContainer(gridArchived);

  available.forEach((instance) => gridAvailable.appendChild(buildInstanceCard(instance)));
  manageOnly.forEach((instance) => gridManageOnly.appendChild(buildInstanceCard(instance)));
  archived.forEach((instance) => gridArchived.appendChild(buildInstanceCard(instance)));

  $('#empty-available').classList.toggle('hidden', available.length > 0);
  $('#section-manage-only').classList.toggle('hidden', manageOnly.length === 0);
  $('#section-archived').classList.toggle('hidden', archived.length === 0);
  for (const [grid,rows] of [[gridAvailable,available],[gridManageOnly,manageOnly],[gridArchived,archived]]) { const heading=grid.closest('.instances-section')?.querySelector('.section-title'); if(heading){let count=heading.querySelector('.sg-section-count');if(!count){count=document.createElement('span');count.className='sg-section-count';heading.append(count);}count.textContent=String(rows.length);} }
  if (window.SGF) window.SGF.decorateCards();
}

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

/* ---------------- Context menu ---------------- */

// The menu lives in the viewport, not inside a scrolling instance card.
function contextMenuPosition(x,y,width,height,vw,vh,topInset=52){
  const margin=8, bottom=Math.max(0,vh-margin), top=Math.min(topInset,Math.max(margin,bottom-1));
  const room=Math.max(1,bottom-top);
  const maxHeight=Math.min(height,room);
  const left=Math.max(margin,Math.min(x,vw-margin-width));
  const below=bottom-y,above=y-top;
  const preferred=height<=below?y:height<=above?y-height:below>=above?y:y-maxHeight;
  return {left,top:Math.max(top,Math.min(preferred,bottom-maxHeight)),maxHeight};
}
function openContextMenu(x, y, instanceId) {
  state.contextInstanceId = instanceId;
  const menu = $('#instance-context-menu');

  menu.querySelector('[data-action="edit"]').classList.toggle('hidden', !hasPermission());
  menu.querySelector('[data-action="whitelist"]').classList.toggle('hidden', !hasPermission('Whitelist Management'));
  menu.querySelector('[data-action="libraries"]').classList.toggle('hidden', !hasPermission('Library Admin'));
  menu.querySelector('[data-action="export-mrpack"]').classList.toggle('hidden', !hasPermission('Library Admin'));
  menu.querySelector('[data-action="instance-permissions"]').classList.toggle('hidden', !hasPermission());

  const instance = state.instances.find((i) => i.id === instanceId);
  menu.querySelector('[data-action="repair"]').classList.toggle('hidden', !instance || !instance.canPlay);

  menu.querySelector('[data-action="clone"]').classList.toggle('hidden', !hasPermission('Create Instance'));
  menu.querySelector('[data-action="delete"]').classList.toggle('hidden', !hasPermission('Delete Instance'));

  menu.querySelector('.context-menu-divider').classList.toggle('hidden',menu.querySelector('[data-action="delete"]').classList.contains('hidden'));
  hideInstanceTooltip();
  menu.style.visibility='hidden';
  menu.style.maxHeight='none';
  menu.style.left='8px';
  menu.style.top='52px';
  menu.classList.add('active');
  const rect=menu.getBoundingClientRect();
  const titlebar=document.querySelector('.titlebar')?.getBoundingClientRect().bottom||0;
  const pos=contextMenuPosition(x,y,rect.width,rect.height,window.innerWidth,window.innerHeight,Math.max(8,titlebar+8));
  menu.style.maxHeight=pos.maxHeight+'px';
  menu.style.left=pos.left+'px';
  menu.style.top=pos.top+'px';
  menu.scrollTop=0;
  menu.style.visibility='';
  menu.querySelector('button:not(.hidden):not(:disabled)')?.focus({preventScroll:true});
}

function closeContextMenu() {
  $('#instance-context-menu').classList.remove('active');
  state.contextInstanceId = null;
}

function initContextMenu() {
  const menu=$('#instance-context-menu');
  document.body.appendChild(menu);
  window.addEventListener('resize',closeContextMenu);
  document.addEventListener('sg:view-change',closeContextMenu);
  window.addEventListener('scroll',event=>{if(!menu.contains(event.target))closeContextMenu();},true);
  document.addEventListener('keydown',event=>{
    if(!menu.classList.contains('active'))return;
    if(event.key==='Escape'){event.preventDefault();closeContextMenu();return;}
    if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;
    const items=[...menu.querySelectorAll('button:not(.hidden):not(:disabled)')];
    if(!items.length)return;
    event.preventDefault();
    const current=items.indexOf(document.activeElement);
    const next=event.key==='Home'?0:event.key==='End'?items.length-1:event.key==='ArrowDown'?(current+1)%items.length:(current<=0?items.length-1:current-1);
    items[next].focus();
  });
  document.addEventListener('click', (event) => {
    if (!event.target.closest('#instance-context-menu')) closeContextMenu();
  });

  $('#instance-context-menu').addEventListener('click', async (event) => {
    const button = event.target.closest('button[data-action]');
    if (!button || button.disabled) return;

    const action = button.dataset.action;
    const id = state.contextInstanceId;
    closeContextMenu();
    if (!id) return;

    if (action === 'open-folder') {
      window.sg.instances.openFolder(id);
    } else if (action === 'edit') {
      openEditForm(id);
    } else if (action === 'whitelist') {
      const instance = state.instances.find((i) => i.id === id);
      openWhitelistView(id, instance ? instance.displayName : '');
    } else if (action === 'libraries') {
      const instance = state.instances.find((i) => i.id === id);
      openLibrariesView(id, instance ? instance.displayName : '');
    } else if (action === 'export-mrpack') {
      if (window.SGF) window.SGF.exportModpack(id);
    } else if (action === 'instance-permissions') {
      const instance = state.instances.find((i) => i.id === id);
      openInstancePermissionsView(id, instance ? instance.displayName : '');
    } else if (action === 'repair') {
      const instance = state.instances.find((i) => i.id === id);
      const confirmed = await showConfirm(
        window.sg.nativePreview ? progressText('Se verificarán Java, Minecraft y los mods; solo se descargarán archivos faltantes o dañados. No se borrarán mundos.','Java, Minecraft and mods will be checked. Only missing or damaged files will be downloaded. Worlds are preserved.') : `This deletes the hidden cache for "${instance?.displayName}" and forces a full re-download next time it's launched. Use this if something seems broken.`,
        { title: 'Repair instance', confirmText: 'Repair' }
      );
      if (confirmed) {
        if(window.sg.nativePreview)showToast(progressText('Verificando y reparando archivos…','Checking and repairing files…'),'info');
        const result = await window.sg.instances.repair(id);
        if(result.ok&&window.sg.nativePreview){showToast(progressText('Archivos verificados.','Files verified.')+(result.warnings?.length?' '+result.warnings.slice(0,3).join(' · '):''),result.warnings?.length?'info':'success');}
        else if (result.ok) showToast('Instance repaired — next launch will re-download everything', 'success');
        else showToast(result.error || 'Could not repair the instance', 'error');
      }
    } else if (action === 'clone') {
      await window.sg.instances.clone(id);
      await refreshInstances();
      showToast('Instance cloned', 'success');
    } else if (action === 'delete') {
      const instance = state.instances.find((i) => i.id === id);
      const confirmed = await showConfirm(`Delete "${instance?.displayName}"? This cannot be undone.`, { title: 'Delete instance', confirmText: 'Delete' });
      if (confirmed) {
        await window.sg.instances.remove(id);
        await refreshInstances();
        showToast('Instance deleted', 'success');
      }
    }
  });
}

/* ---------------- Create/edit form ---------------- */

function instanceLoaderName(instance) {
  return ({vanilla:'Vanilla',fabric:'Fabric',forge:'Forge',neoforge:'NeoForge'})[instance.loader || (instance.fabricVersion ? 'fabric' : 'vanilla')] || 'Unknown';
}
function instanceLoaderVersion(instance) { return instance.loaderVersion || instance.fabricVersion || ''; }
let loaderListRequest = 0;
async function loadLoaderVersions() {
  const request = ++loaderListRequest;
  const loader = $('#form-loader').value;
  const mc = $('#form-mc-version').value.trim();
  $('#form-loader-version-field').classList.toggle('hidden', loader === 'vanilla');
  const list = $('#fabric-version-list');
  list.innerHTML = '';
  if (loader === 'vanilla' || !mc) return;
  const result = await window.sg.meta.loaderVersions(loader, mc);
  if (request !== loaderListRequest) return;
  if (result.ok) {result.versions.forEach(v=>{const opt=document.createElement('option');opt.value=v;list.appendChild(opt);});if(!result.versions.length)$('#form-error').textContent='No compatible loader versions found.';}
  else $('#form-error').textContent = result.error;
}
function resetForm() {
  $('#form-name').value = '';
  $('#form-description').value = '';
  $('#form-mc-version').value = '';
  $('#form-loader').value = 'vanilla';
  $('#form-fabric-version').value = '';
  $('#form-loader-version-field').classList.add('hidden');
  $('#form-changelog').value = '';
  $('#form-discord-url').value = '';
  $('#form-server-address').value = '';
  $('#form-auto-join').checked = true;
  $('#form-discord-enabled').checked = true;
  $('#form-discord-details').value = '';
  $('#form-discord-state').value = '';
  updateDiscordFieldsState();
  $('#form-public').checked = false;
  $('#form-archived').checked = false;
  $('#form-error').textContent = '';
  state.formIcon = null;
  state.formThumb = null;
  setPreview('#form-icon-preview', null, 'Icon');
  setPreview('#form-thumb-preview', null, 'Thumbnail (16:9)');
}

function setPreview(selector, dataUrl, placeholder) {
  const el = $(selector);
  if (dataUrl) {
    el.style.backgroundImage = cssUrl(dataUrl);
    el.innerHTML = '';
  } else {
    el.style.backgroundImage = '';
    el.innerHTML = `<span>${placeholder}</span>`;
  }
}

// Reduce una imagen (data URL) y la pasa a WebP usando el canvas de Chromium.
// Sin dependencias: así los íconos/banners pesan una fracción y la interfaz
// carga mucho más rápido. Si el navegador no soportara WebP, cae a PNG.
function toWebp(dataUrl, { maxW, maxH, quality = 0.85 } = {}) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      let { width, height } = img;
      const scale = Math.min(1, maxW / width, maxH / height);
      width = Math.max(1, Math.round(width * scale));
      height = Math.max(1, Math.round(height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, width, height);
      let out = '';
      try { out = canvas.toDataURL('image/webp', quality); } catch (err) { out = ''; }
      if (!out || out.indexOf('data:image/webp') !== 0) out = canvas.toDataURL('image/png');
      resolve(out);
    };
    img.onerror = () => reject(new Error('Could not load the image.'));
    img.src = dataUrl;
  });
}

async function pickAndUploadImage({ maxW, maxH, previewSel, previewLabel, assign }) {
  const picked = await window.sg.instances.pickImage();
  if (!picked) return;
  if (picked.error) { $('#form-error').textContent = picked.error; return; }
  try {
    const webp = await toWebp(picked.dataUrl, { maxW, maxH });
    setPreview(previewSel, webp, previewLabel); // vista previa inmediata
    const result = await window.sg.instances.uploadImage(webp);
    if (result.error) { $('#form-error').textContent = result.error; return; }
    assign(result.url);
  } catch (err) {
    $('#form-error').textContent = err.message;
  }
}

async function openCreateForm() {
  state.formMode = 'create';
  $('#btn-home-import').classList.toggle('hidden', !hasPermission('Create Instance'));
  state.editingId = null;
  resetForm();

  $('#form-title').textContent = 'Create instance';
  $('#btn-form-submit').textContent = 'Create instance';
  $('#btn-form-delete').classList.add('hidden');

  showView('instance-form');
  await loadVersionLists();
}

async function openEditForm(id) {
  const instance = await window.sg.instances.get(id);
  if (!instance) return;

  state.formMode = 'edit';
  $('#btn-home-import').classList.add('hidden');
  state.editingId = id;

  $('#form-title').textContent = 'Edit instance';
  $('#btn-form-submit').textContent = 'Save changes';
  $('#btn-form-delete').classList.remove('hidden');
  $('#form-error').textContent = '';

  $('#form-name').value = instance.displayName || '';
  $('#form-description').value = instance.description || '';
  $('#form-mc-version').value = instance.mcVersion || '';
  $('#form-loader').value = instance.loader || (instance.fabricVersion ? 'fabric' : 'vanilla');
  $('#form-fabric-version').value = instanceLoaderVersion(instance);
  $('#form-changelog').value = instance.changelog || '';
  $('#form-discord-url').value = instance.discordUrl || '';
  $('#form-server-address').value = instance.serverAddress || '';
  $('#form-auto-join').checked = instance.autoJoin !== false;
  $('#form-discord-enabled').checked = instance.discordEnabled !== false;
  $('#form-discord-details').value = instance.discordDetails || '';
  $('#form-discord-state').value = instance.discordState || '';
  updateDiscordFieldsState();
  $('#form-public').checked = !!instance.isPublic;
  $('#form-archived').checked = !!instance.archived;

  state.formIcon = instance.icon || null;
  state.formThumb = instance.thumbnail || null;
  setPreview('#form-icon-preview', resolveInstanceImageUrl(state.formIcon, null), 'Icon');
  setPreview('#form-thumb-preview', resolveInstanceImageUrl(state.formThumb, null), 'Thumbnail (16:9)');

  showView('instance-form');
  await loadVersionLists();
}

async function loadVersionLists() {
  const mcResult = await window.sg.meta.mcVersions();
  const mcList = $('#mc-version-list');
  mcList.innerHTML = '';
  if (mcResult.ok) {
    mcResult.versions.forEach((v) => {
      const opt = document.createElement('option');
      opt.value = v;
      mcList.appendChild(opt);
    });
  }

  await loadLoaderVersions();
}

function updateDiscordFieldsState() {
  $('#form-discord-presence-fields').classList.toggle('disabled', !$('#form-discord-enabled').checked);
}

function initInstanceForm() {
  $('#nav-create').addEventListener('click', openCreateForm);
  $('#nav-home').addEventListener('click', () => showView('home'));

  $('#form-discord-enabled').addEventListener('change', updateDiscordFieldsState);
  const loaderChanged = () => { $('#form-fabric-version').value=''; $('#form-error').textContent=''; loadLoaderVersions().catch(err=>{$('#form-error').textContent=err.message;}); };
  $('#form-loader').addEventListener('change', loaderChanged);
  $('#form-mc-version').addEventListener('change', loaderChanged);

  $('#btn-pick-icon').addEventListener('click', () => pickAndUploadImage({
    maxW: 256, maxH: 256, previewSel: '#form-icon-preview', previewLabel: 'Icon', assign: (url) => { state.formIcon = url; }
  }));

  $('#btn-pick-thumb').addEventListener('click', () => pickAndUploadImage({
    maxW: 960, maxH: 540, previewSel: '#form-thumb-preview', previewLabel: 'Thumbnail (16:9)', assign: (url) => { state.formThumb = url; }
  }));

  $('#btn-form-submit').addEventListener('click', async () => {
    const displayName = $('#form-name').value.trim();
    const description = $('#form-description').value.trim();
    const mcVersion = $('#form-mc-version').value.trim();
    const loader = $('#form-loader').value;
    const loaderVersion = loader === 'vanilla' ? '' : $('#form-fabric-version').value.trim();
    if (loader !== 'vanilla' && !loaderVersion) { $('#form-error').textContent='Choose a loader version.'; return; }
    const fabricVersion = loader === 'fabric' ? loaderVersion : '';

    if (!displayName || !description || !mcVersion) {
      $('#form-error').textContent = 'Name, description and Minecraft version are required.';
      return;
    }

    const payload = {
      displayName,
      description,
      mcVersion,
      loader,
      loaderVersion,
      fabricVersion,
      icon: state.formIcon,
      thumbnail: state.formThumb,
      changelog: $('#form-changelog').value.trim(),
      discordUrl: $('#form-discord-url').value.trim(),
      serverAddress: $('#form-server-address').value.trim(),
      autoJoin: $('#form-auto-join').checked,
      discordEnabled: $('#form-discord-enabled').checked,
      discordDetails: $('#form-discord-details').value.trim(),
      discordState: $('#form-discord-state').value.trim(),
      isPublic: $('#form-public').checked,
      archived: $('#form-archived').checked
    };

    $('#btn-form-submit').disabled = true;

    let result;
    try {
      if(window.sg.nativePreview&&loader!=='vanilla'){
        const versions=await window.sg.meta.loaderVersions(loader,mcVersion);
        if(!versions.ok||!versions.versions.includes(loaderVersion)){
          $('#form-error').textContent=versions.error||'Choose a compatible loader version from the list.';
          return;
        }
      }
      result = state.formMode === 'create'
        ? await window.sg.instances.create(payload)
        : await window.sg.instances.update(state.editingId, payload);
    }catch(e){result={ok:false,error:String(e?.message||e)};}
    finally{$('#btn-form-submit').disabled = false;}

    if (!result.ok) {
      $('#form-error').textContent = result.error || 'Could not save the instance.';
      return;
    }

    await refreshInstances();
    showView('home');
    showToast(state.formMode === 'create' ? 'Instance created' : 'Instance updated', 'success');
  });

  $('#btn-form-delete').addEventListener('click', async () => {
    if (!state.editingId) return;
    const confirmed = await showConfirm('Delete this instance? This cannot be undone.', { title: 'Delete instance', confirmText: 'Delete' });
    if (!confirmed) return;

    await window.sg.instances.remove(state.editingId);
    await refreshInstances();
    showView('home');
    showToast('Instance deleted', 'success');
  });
}

/* ---------------- Shared utilities ---------------- */

function formatBytes(bytes) {
  if (!bytes) return '0 B';
  const units = ['B', 'KiB', 'MiB', 'GiB'];
  let value = bytes;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i += 1;
  }
  return `${value.toFixed(1)} ${units[i]}`;
}

/* ---------------- Drag & drop uploads ---------------- */

// Convierte los archivos soltados desde el explorador de archivos del SO al
// mismo shape que usa el resto del flujo de subida ({filePath, fileName}).
// Electron 32+ ya no expone File.path: la ruta real la da el preload
// (webUtils.getPathForFile).
function droppedPath(file) {
  return window.sg.files && window.sg.files.pathFor ? window.sg.files.pathFor(file) : '';
}

function filesFromDropEvent(event) {
  const dropped = event.dataTransfer && event.dataTransfer.files ? Array.from(event.dataTransfer.files) : [];
  return dropped
    .map((f) => ({ filePath: droppedPath(f), fileName: f.name, isFolder: false }))
    .filter((f) => f.filePath);
}

// Convierte cualquier elemento en una zona donde soltar archivos: resalta
// mientras arrastrás por encima, y llama a onFiles([...]) al soltar. Solo
// archivos sueltos (no carpetas — para eso sigue estando el botón dedicado
// "Click to choose a folder", que sí comprime la carpeta entera bien).
function makeDropZone(el, onFiles, { multiple = true } = {}) {
  if (!el) return;

  // Contador de "entradas": dragenter/dragleave se disparan también al pasar
  // por encima de los hijos del elemento, y sin contar eso el resaltado
  // parpadea o se apaga solo mientras seguís arrastrando adentro.
  let depth = 0;

  el.addEventListener('dragenter', (event) => {
    event.preventDefault();
    event.stopPropagation();
    depth += 1;
    el.classList.add('drag-over');
  });

  el.addEventListener('dragover', (event) => {
    event.preventDefault();
    event.stopPropagation();
  });

  ['dragleave', 'dragend'].forEach((evt) => {
    el.addEventListener(evt, (event) => {
      event.preventDefault();
      event.stopPropagation();
      depth = Math.max(0, depth - 1);
      if (depth === 0) el.classList.remove('drag-over');
    });
  });

  el.addEventListener('drop', (event) => {
    event.preventDefault();
    event.stopPropagation();
    depth = 0;
    el.classList.remove('drag-over');

    const files = filesFromDropEvent(event);
    if (!files.length) return;
    onFiles(multiple ? files : [files[0]]);
  });
}


/* ---------------- Global permissions ---------------- */
const adminRows={permissions:[],bans:[],audit:[]};
let auditPage=0;
const auditHiddenCols=new Set();
function applyAuditColumns(){document.querySelectorAll('#audit-admin-table [data-audit-col]').forEach(el=>{el.hidden=auditHiddenCols.has(Number(el.dataset.auditCol));});const empty=$('#audit-table-body td[colspan]');if(empty)empty.colSpan=5-auditHiddenCols.size;}
function auditDate(value){const d=new Date(value);if(!Number.isFinite(d.getTime()))return {label:'—',full:''};const sec=(Date.now()-d.getTime())/1000;const full=d.toLocaleString();if(sec<0||sec>=604800)return {label:d.toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric'}),full};const units=sec>=86400?[86400,'day']:sec>=3600?[3600,'hour']:sec>=60?[60,'minute']:[1,'second'];return {label:new Intl.RelativeTimeFormat(undefined,{numeric:'auto'}).format(-Math.floor(sec/units[0]),units[1]),full};}
function adminMatches(row,query){return Object.values(row).filter(v=>typeof v==='string').join(' ').toLowerCase().includes(query.toLowerCase());}
function adminEmpty(body,n,label){body.innerHTML=`<tr><td colspan="${n}" class="admin-empty">${escapeHtml(label)}</td></tr>`;}
function adminFilter(kind){const q=$('#'+kind+'-search').value.trim();return adminRows[kind].filter(r=>adminMatches(r,q));}
function adminCount(kind,n){$('#'+kind+'-count').textContent=`${n} / ${adminRows[kind].length}`;}

async function loadPermissions() {
  window.sg.launcherStats().then((result) => {
    if (!result.ok) return;
    const s = result.stats;
    $('#lstats-users').textContent = s.users.knownTotal;
    $('#lstats-admins').textContent = s.users.admins;
    $('#lstats-playing-now').textContent = s.activity.playingRightNow;
  });

  const tbody = $('#permissions-table-body');
  adminEmpty(tbody,4,'Loading permissions…');
  const result = await window.sg.permissions.list();
  tbody.innerHTML = '';

  if (!result.ok) {
    $('#permissions-error').textContent = result.error || 'Could not load permissions.';
    return;
  }
  $('#permissions-error').textContent = '';

  adminRows.permissions=result.permissions;
  const filter=$('#permissions-filter'),old=filter.value;filter.replaceChildren(new Option('All permissions',''),...[...new Set(result.permissions.map(r=>r.type))].sort().map(t=>new Option(t,t)));filter.value=[...filter.options].some(o=>o.value===old)?old:'';
  renderPermissionsAdmin();
}
function renderPermissionsAdmin(){
  const tbody=$('#permissions-table-body');tbody.innerHTML='';
  const type=$('#permissions-filter').value;
  const rows=adminFilter('permissions').filter(r=>!type||r.type===type).sort((a,b)=>a.username.localeCompare(b.username));adminCount('permissions',rows.length);
  if(!rows.length)adminEmpty(tbody,4,'No matching permissions.');
  rows.forEach((perm) => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><img class="table-avatar" loading="lazy" decoding="async" src="https://mc-heads.net/avatar/${encodeURIComponent(perm.username)}/24" alt="" /></td>
      <td>${escapeHtml(perm.username)}</td>
      <td><span class="admin-chip ${perm.type==='Admin'?'admin-chip-warn':''}">${escapeHtml(perm.type)}</span></td>
      <td><button class="btn-icon-danger" data-id="${perm.id}">Remove</button></td>
    `;
    tbody.appendChild(tr);
  });
}

function initPermissionsView() {
  $('#permissions-search').addEventListener('input',renderPermissionsAdmin);
  $('#permissions-filter').addEventListener('change',renderPermissionsAdmin);
  $('#bans-search').addEventListener('input',renderBansAdmin);
  $('#audit-search').addEventListener('input',()=>{auditPage=0;renderAuditAdmin();});
  $('#audit-filter').addEventListener('change',()=>{auditPage=0;renderAuditAdmin();});
  $('#audit-columns-menu').addEventListener('change',e=>{const el=e.target;if(!el.matches('input[data-audit-col]'))return;const col=Number(el.dataset.auditCol);if(!el.checked&&auditHiddenCols.size===4){el.checked=true;return;}if(el.checked)auditHiddenCols.delete(col);else auditHiddenCols.add(col);applyAuditColumns();});
  $('#audit-refresh').addEventListener('click',async e=>{const b=e.currentTarget;b.disabled=true;try{await loadAuditLog();}finally{b.disabled=false;}});
  document.addEventListener('click',e=>{const menu=$('.admin-columns');if(menu?.open&&!menu.contains(e.target))menu.open=false;});
  $('#audit-prev').addEventListener('click',()=>{auditPage=Math.max(0,auditPage-1);renderAuditAdmin();});
  $('#audit-next').addEventListener('click',()=>{auditPage++;renderAuditAdmin();});
  $('#admin-refresh').addEventListener('click',async e=>{const b=e.currentTarget;b.disabled=true;try{await Promise.all([loadPermissions(),loadBans(),loadAuditLog()]);}finally{b.disabled=false;}});
  $('#btn-home-permissions').addEventListener('click', async () => {
    showView('permissions');
    await Promise.all([loadPermissions(),loadBans(),loadAuditLog()]);
  });

  $('#btn-perm-add').addEventListener('click', () => {
    $('#perm-username').value = '';
    $('#perm-type').value = 'Admin';
    $('#perm-modal-error').textContent = '';
    $('#permission-modal').classList.add('active');
  });

  $('#btn-perm-cancel').addEventListener('click', () => {
    $('#permission-modal').classList.remove('active');
  });

  $('#btn-perm-submit').addEventListener('click', async () => {
    const username = $('#perm-username').value.trim();
    const type = $('#perm-type').value;

    if (!username) {
      $('#perm-modal-error').textContent = 'Enter a Minecraft username.';
      return;
    }

    $('#btn-perm-submit').disabled = true;
    const result = await window.sg.permissions.create({ username, type });
    $('#btn-perm-submit').disabled = false;

    if (!result.ok) {
      $('#perm-modal-error').textContent = result.error;
      return;
    }

    $('#permission-modal').classList.remove('active');
    await Promise.all([loadPermissions(),loadAuditLog()]);
    showToast(`${type} granted to ${username}`, 'success');
  });

  $('#permissions-table-body').addEventListener('click', async (event) => {
    const btn = event.target.closest('button[data-id]');
    if (!btn) return;
    if (!(await showConfirm('Remove this permission?', { title: 'Remove permission', confirmText: 'Remove' }))) return;

    btn.disabled=true;try{const r=await window.sg.permissions.remove(btn.dataset.id);if(!r.ok){showToast(r.error||'Permission not removed','error');return;}await Promise.all([loadPermissions(),loadAuditLog()]);showToast('Permission removed','success');}finally{btn.disabled=false;}
  });
}

/* ---------------- Blacklist (banned users) ---------------- */

async function loadBans() {
  const tbody = $('#bans-table-body');adminEmpty(tbody,5,'Loading blacklist…');
  const result = await window.sg.bans.list();
  tbody.innerHTML = '';

  if (!result.ok) {
    $('#bans-error').textContent = result.error || 'Could not load the blacklist.';
    return;
  }
  $('#bans-error').textContent = '';

  adminRows.bans=result.bans;renderBansAdmin();
}
function renderBansAdmin(){const tbody=$('#bans-table-body');tbody.innerHTML='';const rows=adminFilter('bans').sort((a,b)=>(b.bannedAt||0)-(a.bannedAt||0));adminCount('bans',rows.length);
  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="5" class="muted small" style="text-align:center; padding:24px 0;">No banned users.</td></tr>';
    return;
  }

  rows.forEach((ban) => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><img class="table-avatar" loading="lazy" decoding="async" src="https://mc-heads.net/avatar/${encodeURIComponent(ban.username)}/24" alt="" /></td>
      <td><strong>${escapeHtml(ban.username)}</strong><div class="muted small">${ban.bannedAt?new Date(ban.bannedAt).toLocaleDateString():''}</div><span class="admin-chip admin-chip-warn">${ban.hwid?'Account + device':'Account'}</span></td>
      <td>${escapeHtml(ban.reason || '—')}</td>
      <td>${escapeHtml(ban.bannedBy || '—')}</td>
      <td><button class="btn-icon-danger" data-id="${ban.id}">Unban</button></td>
    `;
    tbody.appendChild(tr);
  });
}

function initBansView() {
  $('#btn-ban-add').addEventListener('click', () => {
    $('#ban-username').value = '';
    $('#ban-reason').value = '';
    $('#ban-modal-error').textContent = '';
    $('#ban-modal').classList.add('active');
  });

  $('#btn-ban-cancel').addEventListener('click', () => {
    $('#ban-modal').classList.remove('active');
  });

  $('#btn-ban-submit').addEventListener('click', async () => {
    const username = $('#ban-username').value.trim();
    const reason = $('#ban-reason').value.trim();

    if (!username) {
      $('#ban-modal-error').textContent = 'Enter a Minecraft username.';
      return;
    }

    $('#btn-ban-submit').disabled = true;
    const result = await window.sg.bans.create({ username, reason });
    $('#btn-ban-submit').disabled = false;

    if (!result.ok) {
      $('#ban-modal-error').textContent = result.error;
      return;
    }

    $('#ban-modal').classList.remove('active');
    await Promise.all([loadBans(),loadAuditLog()]);
    showToast(`${username} banned`, 'success');
  });

  $('#bans-table-body').addEventListener('click', async (event) => {
    const btn = event.target.closest('button[data-id]');
    if (!btn) return;
    if (!(await showConfirm('Unban this user?', { title: 'Remove ban', confirmText: 'Unban' }))) return;

    btn.disabled=true;try{const r=await window.sg.bans.remove(btn.dataset.id);if(!r.ok){showToast(r.error||'User not unbanned','error');return;}await Promise.all([loadBans(),loadAuditLog()]);showToast('User unbanned','success');}finally{btn.disabled=false;}
  });
}

/* ---------------- Audit log ---------------- */

const AUDIT_ACTION_LABELS = {
  'ban.create': 'Banned user',
  'ban.remove': 'Unbanned user',
  'permission.create': 'Granted permission',
  'permission.remove': 'Removed permission',
  'instancePermission.create': 'Granted instance permission',
  'instancePermission.remove': 'Removed instance permission',
  'instance.create': 'Created instance',
  'instance.update': 'Updated instance',
  'instance.delete': 'Deleted instance',
  'instance.clone': 'Cloned instance',
  'instance.copyFiles': 'Copied files between instances',
  'instanceImage.upload': 'Uploaded instance image',
  'library.upload': 'Uploaded file',
  'library.update': 'Updated file',
  'library.delete': 'Deleted file',
  'configFile.upload': 'Uploaded config file',
  'configFile.update': 'Edited config file',
  'configFile.delete': 'Deleted config file',
  'configFile.deleteFolder': 'Deleted config folder',
  'whitelist.add': 'Added to whitelist',
  'whitelist.bulkAdd': 'Bulk-added to whitelist',
  'whitelist.remove': 'Removed from whitelist'
};

async function loadAuditLog() {
  const tbody = $('#audit-table-body');adminEmpty(tbody,5,'Loading activity…');
  const result = await window.sg.auditLog.list();
  tbody.innerHTML = '';

  if (!result.ok) {
    $('#audit-error').textContent = result.error || 'Could not load the audit log.';
    return;
  }
  $('#audit-error').textContent = '';

  adminRows.audit=result.entries;auditPage=0;renderAuditAdmin();
}
function renderAuditAdmin(){const tbody=$('#audit-table-body');tbody.innerHTML='';const kind=$('#audit-filter').value;const rows=adminFilter('audit').filter(r=>!kind||r.action.startsWith(kind)).sort((a,b)=>new Date(b.at)-new Date(a.at));adminCount('audit',rows.length);const pages=Math.max(1,Math.ceil(rows.length/30));auditPage=Math.min(auditPage,pages-1);$('#audit-page').textContent=`${auditPage+1} / ${pages}`;$('#audit-prev').disabled=auditPage===0;$('#audit-next').disabled=auditPage>=pages-1;
  if (!rows.length) {
    adminEmpty(tbody,5,'No matching activity.');applyAuditColumns();
    return;
  }

  rows.slice(auditPage*30,auditPage*30+30).forEach((entry) => {
    const tr = document.createElement('tr');const date=auditDate(entry.at);const detail=String(entry.details||'—');
    tr.innerHTML = `
      <td data-audit-col="0" class="audit-date" title="${escapeHtml(date.full)}">${escapeHtml(date.label)}</td>
      <td data-audit-col="1" class="admin-username">${escapeHtml(entry.actor||'—')}</td>
      <td data-audit-col="2"><span class="audit-action" title="${escapeHtml(entry.action)}">${escapeHtml(AUDIT_ACTION_LABELS[entry.action] || entry.action)}</span></td>
      <td data-audit-col="3" class="audit-target">${escapeHtml(entry.target || '—')}</td>
      <td data-audit-col="4" class="audit-details">${detail.length>65?`<details class="audit-detail"><summary>${escapeHtml(detail.slice(0,65))}…</summary><div>${escapeHtml(detail)}</div></details>`:escapeHtml(detail)}</td>
    `;
    tbody.appendChild(tr);
  });applyAuditColumns();
}

/* ---------------- Libraries / mods ---------------- */
// Vive en js/mods.js (vista de archivos con detección de actualizaciones,
// selección múltiple, etc.).

/* ---------------- Whitelist per instance ---------------- */

async function openWhitelistView(instanceId, instanceName) {
  state.whitelistInstanceId = instanceId;
  $('#whitelist-subtitle').textContent = `Instance: ${instanceName}`;
  $('#whitelist-username').value = '';
  $('#whitelist-error').textContent = '';
  $('#whitelist-add-avatar').src = 'https://mc-heads.net/avatar/MHF_Question/48';
  $('.whitelist-add-card').classList.toggle('hidden', !hasPermission('Whitelist Management'));
  $('#whitelist-bulk-textarea').value = '';
  $('#whitelist-bulk-result').classList.add('hidden');
  $('.whitelist-bulk-card').classList.toggle('hidden', !hasPermission('Whitelist Management'));

  showView('whitelist');
  await loadWhitelist();
}

async function loadWhitelist() {
  const result = await window.sg.whitelist.list(state.whitelistInstanceId);
  const tbody = $('#whitelist-table-body');
  tbody.innerHTML = '';

  if (!result.ok) {
    $('#whitelist-error').textContent = result.error || 'Could not load the whitelist.';
    return;
  }
  $('#whitelist-error').textContent = '';

  const canRemove = hasPermission('Whitelist Management');

  result.entries.forEach((entry) => {
    const tr = document.createElement('tr');
    const removeBtn = canRemove ? `<button class="btn-icon-danger" data-id="${entry.id}">Remove</button>` : '';
    tr.innerHTML = `
      <td><img class="table-avatar" loading="lazy" decoding="async" src="https://mc-heads.net/avatar/${encodeURIComponent(entry.username)}/24" alt="" /></td>
      <td>${escapeHtml(entry.username)}</td>
      <td>${removeBtn}</td>
    `;
    tbody.appendChild(tr);
  });
}

// Mismo criterio que el parseo del lado main (whitelistIpc.js): separa por
// coma, punto y coma o salto de línea, ignora vacíos y una eventual fila de
// encabezado, y deduplica preservando el primer casing.
const WHITELIST_HEADER_WORDS = new Set(['username', 'usuario', 'nick', 'nickname', 'player', 'jugador']);

function parseUsernamesInput(rawText) {
  const tokens = (rawText || '')
    .split(/[\r\n,;]+/)
    .map((t) => t.trim())
    .filter(Boolean)
    .filter((t) => !WHITELIST_HEADER_WORDS.has(t.toLowerCase()));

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

function initWhitelistView() {
  $('#whitelist-username').addEventListener('input', () => {
    const val = $('#whitelist-username').value.trim();
    $('#whitelist-add-avatar').src = `https://mc-heads.net/avatar/${encodeURIComponent(val || 'MHF_Question')}/48`;
  });

  $('#btn-whitelist-add').addEventListener('click', async () => {
    const username = $('#whitelist-username').value.trim();
    if (!username) return;

    const result = await window.sg.whitelist.add(state.whitelistInstanceId, username);
    if (!result.ok) {
      $('#whitelist-error').textContent = result.error;
      return;
    }

    $('#whitelist-username').value = '';
    $('#whitelist-error').textContent = '';
    $('#whitelist-add-avatar').src = 'https://mc-heads.net/avatar/MHF_Question/48';
    await loadWhitelist();
    showToast(`${username} added to the whitelist`, 'success');
  });

  $('#whitelist-table-body').addEventListener('click', async (event) => {
    const btn = event.target.closest('button[data-id]');
    if (!btn) return;
    if (!(await showConfirm('Remove this player from the whitelist?', { title: 'Remove from whitelist', confirmText: 'Remove' }))) return;

    await window.sg.whitelist.remove(state.whitelistInstanceId, btn.dataset.id);
    await loadWhitelist();
    showToast('Removed from the whitelist', 'success');
  });

  $('#btn-whitelist-import-csv').addEventListener('click', async () => {
    const result = await window.sg.whitelist.pickCsv();
    if (!result) return;

    if (result.error) {
      $('#whitelist-error').textContent = result.error;
      return;
    }

    const textarea = $('#whitelist-bulk-textarea');
    const existing = parseUsernamesInput(textarea.value);
    const merged = parseUsernamesInput([...existing, ...result.usernames].join('\n'));
    textarea.value = merged.join('\n');
    $('#whitelist-error').textContent = '';
    showToast(`${result.usernames.length} nick(s) loaded from the CSV`, 'success');
  });

  $('#btn-whitelist-bulk-add').addEventListener('click', async () => {
    const usernames = parseUsernamesInput($('#whitelist-bulk-textarea').value);
    const resultEl = $('#whitelist-bulk-result');

    if (!usernames.length) {
      $('#whitelist-error').textContent = 'Add at least one nick first.';
      return;
    }

    $('#btn-whitelist-bulk-add').disabled = true;
    const result = await window.sg.whitelist.bulkAdd(state.whitelistInstanceId, usernames);
    $('#btn-whitelist-bulk-add').disabled = false;

    if (!result.ok) {
      $('#whitelist-error').textContent = result.error;
      return;
    }

    $('#whitelist-error').textContent = '';
    $('#whitelist-bulk-textarea').value = '';
    resultEl.textContent = result.skipped.length
      ? `${result.added.length} added, ${result.skipped.length} already on the list.`
      : `${result.added.length} added.`;
    resultEl.classList.remove('hidden');

    await loadWhitelist();
    showToast(`${result.added.length} player(s) added to the whitelist`, 'success');
  });
}

/* ---------------- Instance-scoped permissions ---------------- */

async function openInstancePermissionsView(instanceId, instanceName) {
  state.instancePermScopeId = instanceId;
  $('#instance-permissions-subtitle').textContent = `Instance: ${instanceName}`;
  $('#instance-perm-username').value = '';
  $('#instance-permissions-error').textContent = '';
  $('#instance-perm-add-avatar').src = 'https://mc-heads.net/avatar/MHF_Question/48';

  showView('instance-permissions');
  await loadInstancePermissions();
}

async function loadInstancePermissions() {
  const result = await window.sg.instancePermissions.list(state.instancePermScopeId);
  const tbody = $('#instance-permissions-table-body');
  tbody.innerHTML = '';

  if (!result.ok) {
    $('#instance-permissions-error').textContent = result.error || 'Could not load permissions.';
    return;
  }
  $('#instance-permissions-error').textContent = '';

  result.permissions.forEach((perm) => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><img class="table-avatar" loading="lazy" decoding="async" src="https://mc-heads.net/avatar/${encodeURIComponent(perm.username)}/24" alt="" /></td>
      <td>${escapeHtml(perm.username)}</td>
      <td>${escapeHtml(perm.type)}</td>
      <td><button class="btn-icon-danger" data-id="${perm.id}">Remove</button></td>
    `;
    tbody.appendChild(tr);
  });

  if (!result.permissions.length) {
    tbody.innerHTML = '<tr><td colspan="4" class="muted small" style="text-align:center; padding:24px 0;">No instance-specific permissions yet.</td></tr>';
  }
}

function initInstancePermissionsView() {
  $('#instance-perm-username').addEventListener('input', () => {
    const val = $('#instance-perm-username').value.trim();
    $('#instance-perm-add-avatar').src = `https://mc-heads.net/avatar/${encodeURIComponent(val || 'MHF_Question')}/48`;
  });

  $('#btn-instance-perm-add').addEventListener('click', async () => {
    const username = $('#instance-perm-username').value.trim();
    const type = $('#instance-perm-type').value;
    if (!username) return;

    const result = await window.sg.instancePermissions.create(state.instancePermScopeId, { username, type });
    if (!result.ok) {
      $('#instance-permissions-error').textContent = result.error;
      return;
    }

    $('#instance-perm-username').value = '';
    $('#instance-permissions-error').textContent = '';
    $('#instance-perm-add-avatar').src = 'https://mc-heads.net/avatar/MHF_Question/48';
    await loadInstancePermissions();
    showToast(`${type} granted to ${username} for this instance`, 'success');
  });

  $('#instance-permissions-table-body').addEventListener('click', async (event) => {
    const btn = event.target.closest('button[data-id]');
    if (!btn) return;
    if (!(await showConfirm('Remove this instance permission?', { title: 'Remove permission', confirmText: 'Remove' }))) return;

    await window.sg.instancePermissions.remove(state.instancePermScopeId, btn.dataset.id);
    await loadInstancePermissions();
    showToast('Permission removed', 'success');
  });
}

/* ---------------- Config file browser/editor (lives inside Edit files) ---------------- */

async function loadConfigFiles() {
  const result = await window.sg.configFiles.list(state.librariesScope);
  if (!result.ok) {
    $('#config-files-error').textContent = result.error || 'Could not load config files.';
    return;
  }
  $('#config-files-error').textContent = '';
  state.configFilesList = result.files.filter((f) => (f.category || 'config') === state.librariesCategory);
  state.configFilesSelectedId = null;
  $('#config-files-editor').classList.add('hidden');
  $('#config-files-empty-hint').classList.remove('hidden');
  renderConfigFilesList();
}

function fileKindIcon(kind) {
  if (kind === 'image') {
    return '<svg viewBox="0 0 24 24" width="14" height="14"><path fill="currentColor" d="M21 19V5a2 2 0 00-2-2H5a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2zM8.5 13.5l2.5 3.01L14.5 12l4.5 6H5l3.5-4.5z"/></svg>';
  }
  return '<svg viewBox="0 0 24 24" width="14" height="14"><path fill="currentColor" d="M6 2h9l5 5v13a2 2 0 01-2 2H6a2 2 0 01-2-2V4a2 2 0 012-2zm8 1.5V8h4.5L14 3.5z"/></svg>';
}

function buildConfigFileTree(files) {
  const root = { type: 'folder', name: '', path: '', children: new Map() };

  files.forEach((file) => {
    const parts = file.relativePath.split('/');
    let current = root;

    parts.forEach((part, index) => {
      const isLast = index === parts.length - 1;

      if (isLast) {
        current.children.set(`file:${part}`, { type: 'file', name: part, file });
        return;
      }

      const key = `folder:${part}`;
      if (!current.children.has(key)) {
        const folderPath = current.path ? `${current.path}/${part}` : part;
        current.children.set(key, { type: 'folder', name: part, path: folderPath, children: new Map() });
      }
      current = current.children.get(key);
    });
  });

  return root;
}

function expandAncestorFolders(relativePath) {
  const parts = relativePath.split('/');
  parts.pop(); // el archivo en sí no es carpeta
  let acc = '';
  parts.forEach((part) => {
    acc = acc ? `${acc}/${part}` : part;
    state.configFilesExpandedFolders.add(acc);
  });
}

function renderConfigFileTreeNode(node, depth, container) {
  const entries = [...node.children.values()].sort((a, b) => {
    if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  entries.forEach((entry) => {
    if (entry.type === 'folder') {
      const isExpanded = state.configFilesExpandedFolders.has(entry.path);

      const row = document.createElement('div');
      row.className = 'config-files-list-item config-files-tree-folder';
      row.style.paddingLeft = `${12 + depth * 16}px`;
      row.innerHTML = `
        <svg viewBox="0 0 24 24" width="12" height="12" class="config-files-tree-chevron ${isExpanded ? 'expanded' : ''}"><path fill="currentColor" d="M8 5v14l11-7z"/></svg>
        <svg viewBox="0 0 24 24" width="14" height="14"><path fill="currentColor" d="M10 4l2 2h8a2 2 0 012 2v10a2 2 0 01-2 2H4a2 2 0 01-2-2V6a2 2 0 012-2h6z"/></svg>
        <span class="config-files-tree-folder-name">${escapeHtml(entry.name)}</span>
        <button type="button" class="config-files-tree-folder-delete" data-folder-path="${escapeHtml(entry.path)}" title="Delete this folder">
          <svg viewBox="0 0 24 24" width="13" height="13"><path fill="currentColor" d="M6 7h12l-1 13a2 2 0 01-2 2H9a2 2 0 01-2-2L6 7zm3-3h6l1 2H8l1-2zM4 7h16" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linecap="round"/></svg>
        </button>
      `;
      row.addEventListener('click', (event) => {
        if (event.target.closest('.config-files-tree-folder-delete')) return;
        if (state.configFilesExpandedFolders.has(entry.path)) {
          state.configFilesExpandedFolders.delete(entry.path);
        } else {
          state.configFilesExpandedFolders.add(entry.path);
        }
        renderConfigFilesList();
      });
      row.querySelector('.config-files-tree-folder-delete').addEventListener('click', (event) => {
        event.stopPropagation();
        deleteConfigFilesFolder(entry.path);
      });
      container.appendChild(row);

      if (isExpanded) {
        renderConfigFileTreeNode(entry, depth + 1, container);
      }
    } else {
      const row = document.createElement('div');
      row.className = 'config-files-list-item' + (entry.file.id === state.configFilesSelectedId ? ' active' : '');
      row.style.paddingLeft = `${12 + depth * 16 + 16}px`;
      row.innerHTML = `${fileKindIcon(entry.file.kind)}<span>${escapeHtml(entry.name)}</span>`;
      row.addEventListener('click', () => selectConfigFile(entry.file.id));
      container.appendChild(row);
    }
  });
}

function renderConfigFilesList() {
  const query = ($('#config-files-search').value || '').trim().toLowerCase();
  const container = $('#config-files-list');
  container.innerHTML = '';

  if (!state.configFilesList.length) {
    container.innerHTML = '<p class="muted small" style="padding:14px;">No files yet.</p>';
    return;
  }

  // Buscando: mostramos plano con la ruta completa (más fácil de escanear).
  // Sin buscar: árbol de carpetas, colapsable.
  if (query) {
    const filtered = state.configFilesList.filter((f) => f.relativePath.toLowerCase().includes(query));
    if (!filtered.length) {
      container.innerHTML = '<p class="muted small" style="padding:14px;">No matches.</p>';
      return;
    }
    filtered.forEach((file) => {
      const row = document.createElement('div');
      row.className = 'config-files-list-item' + (file.id === state.configFilesSelectedId ? ' active' : '');
      row.innerHTML = `${fileKindIcon(file.kind)}<span>${escapeHtml(file.relativePath)}</span>`;
      row.addEventListener('click', () => selectConfigFile(file.id));
      container.appendChild(row);
    });
    return;
  }

  const tree = buildConfigFileTree(state.configFilesList);
  renderConfigFileTreeNode(tree, 0, container);
}

async function selectConfigFile(fileId) {
  const file = state.configFilesList.find((f) => f.id === fileId);
  if (!file) return;

  state.configFilesSelectedId = fileId;
  expandAncestorFolders(file.relativePath);
  renderConfigFilesList();

  $('#config-files-empty-hint').classList.add('hidden');
  $('#config-files-editor').classList.remove('hidden');
  $('#config-files-editor-path').textContent = file.relativePath;

  const textArea = $('#config-files-editor-content');
  const image = $('#config-files-editor-image');
  const binaryHint = $('#config-files-editor-binary-hint');
  const saveBtn = $('#btn-config-file-save');

  textArea.classList.add('hidden');
  image.classList.add('hidden');
  binaryHint.classList.add('hidden');
  saveBtn.classList.add('hidden');

  if (file.kind === 'text') {
    const result = await window.sg.configFiles.getContent(state.librariesScope, fileId);
    if (!result.ok) {
      $('#config-files-error').textContent = result.error;
      return;
    }
    textArea.value = result.content;
    textArea.classList.remove('hidden');
    saveBtn.classList.remove('hidden');
  } else if (file.kind === 'image') {
    image.src = `${window.sg.config.apiBaseUrl}/api/instances/${state.librariesScope}/config-files/${fileId}/download`;
    image.classList.remove('hidden');
  } else {
    binaryHint.classList.remove('hidden');
  }
}

async function deleteConfigFilesFolder(folderPath) {
  const prefix = `${folderPath}/`;
  const affectedCount = state.configFilesList.filter((f) => f.relativePath.startsWith(prefix)).length;

  const confirmed = await showConfirm(
    `Delete "${folderPath}" and everything inside it (${affectedCount} file${affectedCount === 1 ? '' : 's'})? This can't be undone.`,
    { title: 'Delete folder', confirmText: 'Delete folder' }
  );
  if (!confirmed) return;

  const result = await window.sg.configFiles.removeFolder(state.librariesScope, folderPath, state.librariesCategory);
  if (!result.ok) {
    $('#config-files-error').textContent = result.error;
    return;
  }

  // Si el archivo que estaba abierto en el editor vivía dentro de la carpeta
  // borrada, hay que cerrar el editor -- ya no existe.
  const selected = state.configFilesList.find((f) => f.id === state.configFilesSelectedId);
  if (selected && selected.relativePath.startsWith(prefix)) {
    state.configFilesSelectedId = null;
    $('#config-files-editor').classList.add('hidden');
    $('#config-files-empty-hint').classList.remove('hidden');
  }

  state.configFilesExpandedFolders.delete(folderPath);
  $('#config-files-error').textContent = '';
  await loadConfigFiles();
  showToast(`Folder deleted (${result.deleted} file(s))`, 'success');
}

function initConfigFilesView() {
  $('#config-files-search').addEventListener('input', () => renderConfigFilesList());

  $('#btn-config-file-save').addEventListener('click', async () => {
    if (!state.configFilesSelectedId) return;
    const content = $('#config-files-editor-content').value;

    $('#btn-config-file-save').disabled = true;
    const result = await window.sg.configFiles.updateContent(state.librariesScope, state.configFilesSelectedId, content);
    $('#btn-config-file-save').disabled = false;

    if (!result.ok) {
      $('#config-files-error').textContent = result.error;
      return;
    }
    $('#config-files-error').textContent = '';
    showToast('File saved', 'success');
    await loadConfigFiles();
  });

  $('#btn-config-file-delete').addEventListener('click', async () => {
    if (!state.configFilesSelectedId) return;
    if (!(await showConfirm('Delete this file?', { title: 'Delete file', confirmText: 'Delete' }))) return;

    const result = await window.sg.configFiles.remove(state.librariesScope, state.configFilesSelectedId);
    if (!result.ok) {
      $('#config-files-error').textContent = result.error;
      return;
    }

    state.configFilesSelectedId = null;
    $('#config-files-editor').classList.add('hidden');
    $('#config-files-empty-hint').classList.remove('hidden');
    await loadConfigFiles();
    showToast('File deleted', 'success');
  });

  // --- Upload modal ---
  $('#btn-config-file-upload').addEventListener('click', () => {
    state.configFilesPickedFiles = [];
    renderConfigPickedFilesList();
    $('#config-upload-template-only').checked = false;
    $('#config-upload-error').textContent = '';
    $('#config-file-upload-modal').classList.add('active');
  });

  $('#btn-config-upload-cancel').addEventListener('click', () => {
    $('#config-file-upload-modal').classList.remove('active');
  });

  $('#btn-config-upload-pick').addEventListener('click', async () => {
    const picked = await window.sg.configFiles.pickFile();
    if (!picked) return;
    state.configFilesPickedFiles = [...state.configFilesPickedFiles, ...picked];
    renderConfigPickedFilesList();
  });

  $('#btn-config-upload-pick-folder').addEventListener('click', async () => {
    const picked = await window.sg.configFiles.pickFolder();
    if (!picked) return;
    state.configFilesPickedFiles = [...state.configFilesPickedFiles, ...picked];
    renderConfigPickedFilesList();
  });

  const addDroppedPaths = async (rawPaths) => {
    if (!rawPaths.length) return;
    const expanded = await window.sg.configFiles.expandDroppedPaths(rawPaths);
    if (!expanded || !expanded.length) return;
    state.configFilesPickedFiles = [...state.configFilesPickedFiles, ...expanded];
    renderConfigPickedFilesList();
  };

  // Zonas de drop propias (no makeDropZone) porque acá hace falta un viaje
  // a IPC para expandir carpetas sueltas — el renderer no tiene fs.
  [$('#btn-config-upload-pick'), $('#btn-config-upload-pick-folder')].forEach((zone) => {
    ['dragenter', 'dragover'].forEach((evt) => {
      zone.addEventListener(evt, (event) => {
        event.preventDefault();
        event.stopPropagation();
        zone.classList.add('drag-over');
      });
    });
    ['dragleave', 'dragend'].forEach((evt) => {
      zone.addEventListener(evt, (event) => {
        event.preventDefault();
        event.stopPropagation();
        zone.classList.remove('drag-over');
      });
    });
    zone.addEventListener('drop', (event) => {
      event.preventDefault();
      event.stopPropagation();
      zone.classList.remove('drag-over');
      const dropped = event.dataTransfer && event.dataTransfer.files ? Array.from(event.dataTransfer.files) : [];
      const rawPaths = dropped.map((f) => droppedPath(f)).filter(Boolean);
      addDroppedPaths(rawPaths);
    });
  });

  $('#config-picked-list').addEventListener('click', (event) => {
    const btn = event.target.closest('button[data-remove-index]');
    if (!btn) return;
    const idx = parseInt(btn.dataset.removeIndex, 10);
    state.configFilesPickedFiles.splice(idx, 1);
    renderConfigPickedFilesList();
  });

  $('#btn-config-upload-confirm').addEventListener('click', async () => {
    if (!state.configFilesPickedFiles.length) {
      $('#config-upload-error').textContent = 'Choose at least one file or folder first.';
      return;
    }

    $('#btn-config-upload-confirm').disabled = true;
    $('#config-upload-error').textContent = '';

    const templateOnly = $('#config-upload-template-only').checked;
    let failedFile = null;
    let lastRelativePath = null;

    for (let i = 0; i < state.configFilesPickedFiles.length; i += 1) {
      const file = state.configFilesPickedFiles[i];
      const folderInput = $(`.config-picked-folder[data-index="${i}"]`);
      const folder = folderInput ? folderInput.value.trim() : (file.relativeFolder || '');

      const result = await window.sg.configFiles.upload(state.librariesScope, {
        filePath: file.filePath,
        fileName: file.fileName,
        folder,
        templateOnly,
        category: state.librariesCategory
      });

      if (!result.ok) {
        failedFile = { fileName: file.fileName, error: result.error };
        break;
      }
      lastRelativePath = result.relativePath;
    }

    $('#btn-config-upload-confirm').disabled = false;

    if (failedFile) {
      $('#config-upload-error').textContent = `Failed on "${failedFile.fileName}": ${failedFile.error}`;
      return;
    }

    $('#config-file-upload-modal').classList.remove('active');
    if (lastRelativePath) expandAncestorFolders(lastRelativePath);
    await loadConfigFiles();
    showToast(`${state.configFilesPickedFiles.length} file(s) uploaded`, 'success');
  });
}

function renderConfigPickedFilesList() {
  const container = $('#config-picked-list');
  container.innerHTML = '';

  if (!state.configFilesPickedFiles.length) {
    container.innerHTML = '<p class="muted small lib-picked-empty">No files chosen yet.</p>';
    return;
  }

  state.configFilesPickedFiles.forEach((file, index) => {
    const row = document.createElement('div');
    row.className = 'lib-picked-row';
    row.innerHTML = `
      <div class="lib-picked-row-header">
        <div class="lib-picked-row-title">
          <svg viewBox="0 0 24 24" width="15" height="15"><path fill="currentColor" d="M6 2h9l5 5v13a2 2 0 01-2 2H6a2 2 0 01-2-2V4a2 2 0 012-2zm8 1.5V8h4.5L14 3.5z"/></svg>
          <span class="lib-picked-filename">${escapeHtml(file.relativeFolder ? `${file.relativeFolder}/${file.fileName}` : file.fileName)}</span>
        </div>
        <button type="button" class="lib-picked-remove" data-remove-index="${index}" title="Remove">&times;</button>
      </div>
      <div class="lib-picked-row-fields single-field">
        <input type="text" class="config-picked-folder" data-index="${index}" value="${escapeHtml(file.relativeFolder || '')}" placeholder="Folder path (leave empty for the config/ root)" />
      </div>
    `;
    container.appendChild(row);
  });
}

/* ---------------- Settings ---------------- */

const settingsState = { javaMode: 'auto', totalMemoryMb: 8192, recommendedMemoryMb: null };

function mbLabel(mb) {
  const gb = mb / 1024;
  return Number.isInteger(gb) ? `${gb} GB` : `${gb.toFixed(1)} GB`;
}

function syncMemoryUi(fromRange) {
  const range = $('#settings-max-memory-range');
  const maxInput = $('#settings-max-memory');
  if (fromRange) maxInput.value = range.value;
  else range.value = maxInput.value;
  const value = parseInt(maxInput.value, 10) || 0;
  $('#settings-max-memory-label').textContent = mbLabel(value);
  const share = value / settingsState.totalMemoryMb;
  $('#settings-max-memory-label').classList.toggle('warn', share > 0.75);
  $('#settings-ram-hint').textContent = share > 0.75
    ? `That leaves little RAM for Windows and Discord (this PC has ${mbLabel(settingsState.totalMemoryMb)})`
    : `How much RAM Minecraft can use (this PC has ${mbLabel(settingsState.totalMemoryMb)})` + (settingsState.recommendedMemoryMb ? ` · Recommended baseline: ${mbLabel(settingsState.recommendedMemoryMb)}` : '');
  const pct = ((value - range.min) / (range.max - range.min)) * 100;
  range.style.setProperty('--fill', `${Math.max(0, Math.min(100, pct))}%`);
}

function setJavaMode(mode) {
  settingsState.javaMode = mode === 'custom' ? 'custom' : 'auto';
  document.querySelectorAll('#settings-java-mode button').forEach((b) => {
    const active = b.dataset.mode === settingsState.javaMode;
    b.classList.toggle('active', active);
    b.setAttribute('aria-checked', active ? 'true' : 'false');
  });
  $('#settings-java-custom').classList.toggle('hidden', settingsState.javaMode !== 'custom');
}

async function loadJavaStatus() {
  const status = await window.sg.java.status();
  const el = $('#settings-java-status');
  if (!status || !status.ok) {
    el.textContent = '';
    return;
  }
  const installed = status.installed.map((r) => r.version || r.component).join(', ');
  el.textContent = installed
    ? `Downloaded by SG-Client: Java ${installed}`
    : 'Nothing downloaded yet. The right Java is fetched the first time you press Play.';
}

function applyReduceMotion(on) {
  document.body.classList.toggle('reduce-motion', !!on || window.sg.safeMode===true);
}

async function loadSettingsView() {
  const [result, sys] = await Promise.all([window.sg.settings.get(), window.sg.system.info()]);
  if (!result.ok) {
    $('#settings-error').textContent = result.error || 'Could not load settings.';
    return;
  }

  if (sys && sys.ok && Number.isFinite(sys.totalMemoryMb)) settingsState.totalMemoryMb = sys.totalMemoryMb;
  settingsState.recommendedMemoryMb = sys?.recommendedMemoryMb || null;
  const total = settingsState.totalMemoryMb;
  const maxSlider = Math.max(2048, Math.floor((total - 512) / 512) * 512);
  const range = $('#settings-max-memory-range');
  range.min = 1024;
  range.max = maxSlider;
  $('#range-max-label').textContent = mbLabel(maxSlider);

  const settings = result.settings;
  $('#settings-min-memory').value = settings.minMemoryMb;
  $('#settings-max-memory').value = settings.maxMemoryMb;
  syncMemoryUi(false);
  $('#settings-jvm-args').value = settings.jvmArgs || '';
  setJavaMode(settings.javaMode);
  $('#settings-java-path').value = settings.javaPath || '';
  $('#settings-java-test').textContent = '';
  $('#settings-game-width').value = settings.gameWidth || 0;
  $('#settings-game-height').value = settings.gameHeight || 0;
  $('#settings-fullscreen').checked = !!settings.fullscreen;
  $('#settings-on-launch').value = settings.onLaunch || 'minimize';
  $('#settings-reduce-motion').checked = !!settings.reduceMotion;
  $('#settings-version').textContent = `SG-Client v${window.sg.config.appVersion}`;
  $('#settings-error').textContent = '';
  loadJavaStatus();
  if (window.SGF) window.SGF.loadSettings(settings);
}

async function openSettings() {
  showView('settings');
  await loadSettingsView();
}

function initSettingsView() {
  if(window.sg.nativePreview){
    $('#settings-native-performance').classList.remove('hidden');
    const labels={'native-performance-title':['Rendimiento del launcher','Launcher performance'],'native-performance-scope':['Solo el proceso nativo; excluye Minecraft y WebView.','Native process only; excludes Minecraft and WebView.'],'btn-native-performance':['Medir','Measure'],'native-perf-ram-label':['RAM del proceso','Process RAM'],'native-perf-cpu-label':['CPU del proceso','Process CPU'],'native-perf-start-label':['Inicio hasta listo','Startup until ready']};
    for(const [id,[es,en]] of Object.entries(labels))document.getElementById(id).textContent=progressText(es,en);
    $('#btn-native-performance').addEventListener('click',async()=>{
      const b=$('#btn-native-performance');if(b.disabled)return;b.disabled=true;$('#native-performance-error').textContent='';
      try{const r=await window.sg.maintenance.performance();if(!r.ok)throw Error(r.error);
        $('#native-perf-ram').textContent=Number.isFinite(r.rssBytes)?(r.rssBytes/1048576).toFixed(1)+' MB':'—';
        $('#native-perf-cpu').textContent=Number.isFinite(r.cpuPercent)?r.cpuPercent.toFixed(2)+'%':'—';
        $('#native-perf-start').textContent=Number.isFinite(r.startupReadyMs)?(r.startupReadyMs/1000).toFixed(2)+' s':'—';
      }catch(e){$('#native-performance-error').textContent=e.message||String(e);}finally{b.disabled=false;}
    });
  }
  $('#btn-open-logs').addEventListener('click', () => window.sg.app.openLogs());
  $('#btn-open-game-folder').addEventListener('click', () => window.sg.app.openGameFolder());
  $('#btn-clear-cache').addEventListener('click', async () => {
    const result = await window.sg.app.clearCache();
    showToast(result.ok ? 'Download cache cleared' : (result.error || 'Could not clear the cache'), result.ok ? 'success' : 'error');
  });

  // Profile now opens the account manager; settings keeps its own button.
  if ($('#nav-settings')) $('#nav-settings').addEventListener('click', openSettings);

  $('#settings-max-memory-range').addEventListener('input', () => syncMemoryUi(true));
  $('#settings-max-memory').addEventListener('input', () => syncMemoryUi(false));

  document.querySelectorAll('#settings-java-mode button').forEach((b) => {
    b.addEventListener('click', () => setJavaMode(b.dataset.mode));
  });

  $('#btn-java-pick').addEventListener('click', async () => {
    const result = await window.sg.java.pickExecutable();
    if (!result || result.canceled) return;
    if (!result.ok) {
      $('#settings-java-test').textContent = result.error;
      return;
    }
    $('#settings-java-path').value = result.path;
    $('#settings-java-test').textContent = `Works: ${result.version}`;
  });

  $('#btn-settings-save').addEventListener('click', async () => {
    const minMemoryMb = parseInt($('#settings-min-memory').value, 10) || 1024;
    const maxMemoryMb = parseInt($('#settings-max-memory').value, 10) || 4096;
    const jvmArgs = $('#settings-jvm-args').value.trim();

    if (minMemoryMb > maxMemoryMb) {
      $('#settings-error').textContent = 'Minimum memory cannot be higher than maximum.';
      return;
    }
    if (settingsState.javaMode === 'custom' && !$('#settings-java-path').value.trim()) {
      $('#settings-error').textContent = 'Choose a Java executable, or switch Java back to Automatic.';
      return;
    }

    if (settingsState.javaMode === 'custom') {
      const test=await window.sg.java.test($('#settings-java-path').value.trim());
      if(!test.ok){$('#settings-error').textContent=test.error||'Invalid Java executable.';return;}
    }
    $('#btn-settings-save').disabled = true;
    const result = await window.sg.settings.save({
      minMemoryMb,
      maxMemoryMb,
      jvmArgs,
      javaMode: settingsState.javaMode,
      javaPath: $('#settings-java-path').value.trim(),
      gameWidth: parseInt($('#settings-game-width').value, 10) || 0,
      gameHeight: parseInt($('#settings-game-height').value, 10) || 0,
      fullscreen: $('#settings-fullscreen').checked,
      onLaunch: $('#settings-on-launch').value,
      reduceMotion: $('#settings-reduce-motion').checked,
      ...(window.SGF ? window.SGF.collectSettings() : {})
    });
    $('#btn-settings-save').disabled = false;

    if (!result.ok) {
      $('#settings-error').textContent = result.error || 'Could not save settings.';
      return;
    }

    $('#settings-error').textContent = '';
    applyReduceMotion(result.settings.reduceMotion);
    loadJavaStatus();
    if (window.SGF && window.SGF.afterSettingsSaved(result.settings)) return;
    // El backend del launcher puede ajustar valores (rango de RAM, flags).
    $('#settings-min-memory').value = result.settings.minMemoryMb;
    $('#settings-max-memory').value = result.settings.maxMemoryMb;
    $('#settings-jvm-args').value = result.settings.jvmArgs;
    syncMemoryUi(false);

    if (result.rejectedJvmArgs && result.rejectedJvmArgs.length) {
      showToast(`Saved. Removed unsafe JVM flags: ${result.rejectedJvmArgs.join(' ')}`, 'info');
    } else {
      showToast('Settings saved', 'success');
    }
  });
}

/* ---------------- Auto-updates ---------------- */

function initUpdater() {
  // El update ahora se instala al abrir (ventana de progreso aparte, antes de
  // que exista esta ventana). Esto queda solo por si el main process vuelve a
  // avisar un update en curso.
  window.sg.updater.onInstalling((data) => {
    if(!window.sg.nativePreview){showToast(`Installing update v${data.version}…`, 'info');return;}
    let panel=document.getElementById('native-update-banner');
    if(!panel){
      panel=document.createElement('div'); panel.id='native-update-banner'; panel.setAttribute('role','status');
      panel.style.cssText='position:fixed;bottom:20px;right:20px;z-index:10000;padding:16px;background:#211a32;color:#fff;border:1px solid #8b5cf6;border-radius:12px;max-width:340px;box-shadow:0 6px 24px #0008';
      document.body.appendChild(panel);
    }
    const percent=data.total>0?Math.min(100,Math.round(data.downloaded/data.total*100)):null;
    panel.textContent=data.stage==='retry'?`Retrying download (${data.attempt}/3)…`:data.stage==='install'?`Installing SG-Client ${data.version}. The launcher will reopen after installation.`:`Downloading SG-Client ${data.version}${percent===null?'':` · ${percent}%`}`;
  });
}

// No login, data writes, cleanup or game preparation while recovery is blocked.
function showStorageRecovery(recovery) {
  window.sg.storageBlocked=true;
  showView('storage-recovery');
  const tr=progressText;
  $('#storage-recovery-heading').textContent=tr('Recuperación de almacenamiento','Storage recovery');
  $('#storage-recovery-intro').textContent=tr('Tus archivos se han conservado. Puedes volver a intentar la migración o abrir una instalación existente sin mover sus carpetas.','Your files have been preserved. Retry migration or open an existing installation without moving its folders.');
  $('#storage-recovery-reason').textContent=recovery.storageReason||recovery.error||'';
  $('#storage-recovery-help').textContent=tr('Cierra Minecraft y otros launchers antes de reintentar. Si hay varias copias, elige la que usabas; sus archivos no se combinarán. Si ninguna está disponible, solicita ayuda sin borrar las carpetas.','Close Minecraft and other launchers before retrying. If multiple copies exist, choose the one you used; files will not be merged. If none are available, contact support without deleting folders.');
  const list=$('#storage-recovery-choices');list.replaceChildren();
  const buttons=[];
  const action=async(fn)=>{
    buttons.forEach(b=>b.disabled=true);$('#storage-recovery-error').textContent='';
    try{const r=await fn();if(!r?.ok)throw Error(r?.error||tr('No se pudo continuar.','Could not continue.'));return r;}
    catch(e){$('#storage-recovery-error').textContent=String(e.message||e);}
    finally{buttons.forEach(b=>b.disabled=b.dataset.unavailable==='1');}
  };
  for(const copy of recovery.storageChoices||[]){
    const row=document.createElement('div');row.className='storage-recovery-copy';
    const details=document.createElement('div');
    const label=document.createElement('strong');label.textContent=copy.id==='direct'?tr('Carpeta actual','Current folder'):copy.id==='nested'?tr('Carpeta anterior (CarlitosSG)','Previous folder (CarlitosSG)'):tr('Carpeta nativa antigua','Legacy native folder');
    const path=document.createElement('small');path.textContent=copy.path;
    details.append(label,path);
    if(copy.modified){const date=document.createElement('small');date.textContent=tr('Último cambio del almacén de cuentas: ','Account store last modified: ')+new Date(copy.modified*1000).toLocaleString();details.append(date);}
    const b=document.createElement('button');b.className='btn btn-ghost';b.type='button';b.textContent=copy.available?tr('Usar esta copia','Use this copy'):tr('No disponible','Unavailable');b.disabled=!copy.available;b.dataset.unavailable=copy.available?'0':'1';
    b.onclick=()=>action(()=>window.sg.recovery.selectStorage(copy.id));buttons.push(b);row.append(details,b);list.append(row);
  }
  const retry=$('#storage-recovery-retry');retry.textContent=tr('Reintentar','Retry');retry.onclick=()=>action(()=>window.sg.recovery.retryStorage());buttons.push(retry);
  const update=$('#storage-recovery-update');update.textContent=tr('Buscar actualización','Check for update');buttons.push(update);
  update.onclick=async()=>{try{const r=await action(()=>window.sg.updater.install());if(r?.ok&&!r.updated)$('#storage-recovery-error').textContent=tr('No hay una actualización disponible.','No update available.');}finally{document.getElementById('native-update-banner')?.remove();}};
}

/* ---------------- Bootstrap ---------------- */

document.addEventListener('DOMContentLoaded', async () => {
  if(window.sg.nativePreview){
    try { window.sg.config.appVersion=await window.sg.nativeVersion(); }
    catch(e) { window.sg.config.appVersion='unknown'; console.warn('Version unavailable',e); }
  }
  // Sin esto, soltar un archivo en cualquier parte de la ventana que no sea
  // una zona de drop específica hace que Electron intente "navegar" a ese
  // archivo (lo abre como si fuera una URL) y rompe la app entera.
  window.addEventListener('dragover', (event) => event.preventDefault());
  window.addEventListener('drop', (event) => event.preventDefault());

  // Si una cara de jugador (mc-heads) no carga, se reintenta con minotar. El
  // evento 'error' no burbujea, por eso se escucha en fase de captura.
  document.addEventListener('error', (event) => {
    const img = event.target;
    if (!img || img.tagName !== 'IMG' || img.dataset.faceFb) return;
    const m = /mc-heads\.net\/(?:avatar|body)\/([^/]+)\/(\d+)/.exec(img.src || '');
    if (m) { img.dataset.faceFb = '1'; img.src = `https://minotar.net/helm/${m[1]}/${m[2]}`; }
  }, true);

  initTitlebar();
  initUpdater();
  let recovery=null;
  if(window.sg.nativePreview){
    recovery=await window.sg.recovery.status().catch(e=>({ok:false,error:String(e)}));
    if(!recovery?.ok||recovery.storageBlocked){showStorageRecovery(recovery||{});return;}
    window.sg.storageChoice=recovery.storageChoice===true;
  }
  initLogin();
  initLogout();
  initBannedWatcher();
  initCrashToast();
  initInstanceForm();
  initContextMenu();
  initPlayView();
  initPermissionsView();
  initBansView();
  initLibrariesView();
  initWhitelistView();
  initInstancePermissionsView();
  initConfigFilesView();
  initHomeSearch();
  initSettingsView();
  initSkinsView();
  window.sg.settings.get().then((r) => r && r.ok && applyReduceMotion(r.settings.reduceMotion)).catch(() => {});
  window.sg.instances.running().then((r) => {
    if (r && r.ok) r.running.forEach((x) => {state.runningIds.add(x.id);state.instanceProgress.set(x.id,{phase:'playing',startedAt:x.startedAt});});
  }).catch(() => {});
  (async()=>{
    if(!window.sg.nativePreview){await checkSession();return;}
    // Signed updater needs no Microsoft or Keychain credentials. Check first.
    window.sg.safeMode=recovery?.safeMode===true;
    if(recovery?.migrationDeferred)showToast(recovery.storageChoice?progressText("Usando la copia seleccionada. Las demás se conservan; puedes revisar la recuperación desde Ayuda.","Using your selected copy. Other copies are preserved; review recovery from Help."):progressText("Migración de carpetas aplazada. Tus datos anteriores están protegidos; se reintentará al reiniciar.","Storage migration deferred. Previous data is protected; it will retry on restart."),"info");
    if(window.sg.safeMode){applyReduceMotion(true);showToast(progressText('Modo seguro activo. Abre Ayuda y comentarios para volver al modo normal.','Safe mode active. Open Help & feedback to return to normal mode.'),'info');}
    try {
      const r=await window.sg.updater.install();
      if(r?.ok===false){console.warn('Update check unavailable');showToast('Update unavailable. You can continue using the launcher.','info');}
      if(r?.updated===true)return;
    } catch(e) {console.warn('Update check failed',e);}
    finally {document.getElementById('native-update-banner')?.remove();}
    // Render only read-only saved names while the account
    // checks run. No cached permissions or launch controls.
    window.sg.startupCatalog().then(names=>{
      const el=$('#startup-catalog');
      if(!el||!$('#view-loading').classList.contains('active')||!names.length)return;
      el.replaceChildren();
      const label=document.createElement('p');label.className='muted';label.textContent=progressText('Instancias recientes · verificando…','Saved instances · verifying…');el.append(label);
      for(const name of names){const row=document.createElement('div');row.textContent=name;el.append(row);}
      el.classList.remove('hidden');
    }).catch(()=>{});
    await checkSession();
    window.sg.startupReady=true;
    await window.sg.recovery.ready().catch(()=>{});
    if(!window.sg.safeMode&&!recovery?.migrationDeferred){
      await window.sg.cleanupElectron().catch(e=>console.warn('Electron cleanup deferred',e));
      setTimeout(()=>{if(!document.hidden)window.sg.maintenance.cleanup().catch(()=>{});},20000);
      setTimeout(()=>{if(!document.hidden&&$('#view-home').classList.contains('active')&&state.profile&&!state.runningIds?.size&&!loginFlowBusy)window.sg.warmLastInstance().catch(()=>{});},30000);
    }
  })().catch(e=>showToast(e.message||String(e),'error'));
});
