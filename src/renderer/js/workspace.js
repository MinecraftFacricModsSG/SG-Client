// Workspace UI: never receives account tokens; running processes remain in main.
(function(){
 const q=s=>document.querySelector(s),t=(s,v)=>window.i18n?.t?window.i18n.t(s,v):s;
 let running=[],launching=[],modal='',busy=false,lastFocus=null,seq=0,lastInstanceId=null;
 function node(tag,cls,text){const el=document.createElement(tag);if(cls)el.className=cls;if(text!=null)el.textContent=text;return el;}
 function btn(label,fn,cls='btn btn-ghost btn-small'){const b=node('button',cls,t(label));b.type='button';b.addEventListener('click',fn);return b;}
 function avatar(name){const im=node('img');im.alt='';im.src='https://mc-heads.net/avatar/'+encodeURIComponent(name||'Steve')+'/96';im.onerror=()=>{im.onerror=null;im.src='assets/icon-glass.svg';};return im;}
 function elapsed(ms){let n=Math.max(0,Math.floor((Date.now()-ms)/1000));return [Math.floor(n/3600),Math.floor(n/60)%60,n%60].map(x=>String(x).padStart(2,'0')).join(':');}
 function close(){if(busy)return;modal='';q('#ws-modal').classList.remove('active');lastFocus?.focus();}
 function startModal(name,title){if(busy)return false;if(!modal)lastFocus=document.activeElement;modal=name;q('#ws-modal-title').textContent=t(title);q('#ws-modal').dataset.panel=name;q('#ws-modal-body').replaceChildren();q('#ws-modal-error').textContent='';q('#ws-modal').classList.add('active');q('#ws-modal-close').focus({preventScroll:true});return true;}
 const body=()=>q('#ws-modal-body');
 function error(e){q('#ws-modal-error').textContent=t(e?.message||e?.error||String(e));}
 async function act(fn,{reload=false}={}){if(busy)return;busy=true;const buttons=[...body().querySelectorAll('button')];buttons.forEach(b=>b.disabled=true);const cancel=btn('Cancel sign-in',()=>window.sg.auth.cancelLogin());body().append(cancel);try{const r=await fn();if(!r?.ok)throw Error(r?.error||'Could not sign in.');if(reload){window.location.reload();return;}busy=false;await accounts();}catch(e){error(e);}finally{busy=false;cancel.remove();buttons.forEach(b=>b.disabled=false);}}
 async function accounts(){if(!startModal('accounts','Accounts'))return;try{const r=await window.sg.auth.listAccounts();if(modal!=='accounts')return;if(!r.ok)throw Error(r.error);
  body().append(node('p','ws-intro',t('Saved accounts')));
  if(!r.accounts.length)body().append(node('p','muted',t('No account saved')));
  for(const a of r.accounts){const active=a.id===r.activeId,row=node('div','ws-account-row'+(active?' active':'')),main=node('div','ws-row-main'),actions=node('div','ws-row-actions');row.append(avatar(a.name),main,actions);main.append(node('strong','',a.name),node('small','',t(active?'Active account':'Account ready')));
   const own=running.filter(g=>g.accountId===a.id);if(own.length)main.append(node('small','ws-good',own.map(g=>g.name).join(' · ')));
   if(!active)actions.append(btn('Use account',()=>act(()=>window.sg.auth.switchAccount(a.id),{reload:true}),'btn btn-primary btn-small'));
   actions.append(btn('Remove account',async()=>{if(await showConfirm(t('Remove account')+' '+a.name+'?'))act(()=>window.sg.auth.removeAccount(a.id),{reload:active});}));
   body().append(row);
  }
  body().append(btn('Add another account',()=>act(()=>window.sg.auth.addAccount(),{reload:true}),'btn btn-primary btn-block'));
 }catch(e){error(e);}}
 function currentInstanceId(){return q('#view-instance-play').classList.contains('active')?state.playingInstance?.id:null;}
 function runningLabel(es,en){return window.i18n?.lang?.()==='es'?es:en;}
 async function runningAction(action){try{const result=await action();if(result?.ok===false)throw Error(result.error);await refresh();}catch(e){showToast(e.message||String(e),'error');}}
 function renderRunning(){
  const pending=launching.filter(id=>!running.some(r=>r.id===id));
  const current=currentInstanceId();
  const allIds=[...running.map(r=>r.id),...pending];
  const count=allIds.length;
  const visible=!!state.profile&&allIds.some(id=>id!==current);
  q('#ws-running-count').textContent=String(count);
  q('#ws-running-toggle').classList.toggle('hidden',!visible);
  if(!visible)toggleRunning(false);
  q('#ws-running-summary').textContent=running.length+' '+runningLabel('en juego','playing')+(pending.length?' · '+pending.length+' '+runningLabel('iniciando','starting'):'');
  const list=q('#ws-running-list');
  const rows=[...running].sort((a,b)=>a.startedAt-b.startedAt||a.id.localeCompare(b.id));
  const signature=JSON.stringify([rows,pending,current]);
  if(list.dataset.signature!==signature){
   list.dataset.signature=signature;list.replaceChildren();
   const build=(id,r)=>{
    const instance=state.instances.find(i=>i.id===id);
    const row=node('article','ws-running-row'),im=node('img'),main=node('div','ws-row-main'),actions=node('div','ws-row-actions');
    im.src=instanceIconUrl({icon:r?.icon||instance?.icon});im.alt='';
    const title=node('button','ws-running-name',r?.name||instance?.displayName||id);
    title.type='button';title.addEventListener('click',()=>{toggleRunning(false);openPlayView(id).catch(e=>showToast(e.message||String(e),'error'));});
    const status=node('span',r?'ws-running-status ws-running-live':'ws-running-status ws-running-pending',r?runningLabel('En juego','Playing'):runningLabel('Preparando','Preparing'));
    main.append(title,status);
    const meta=node('small','ws-running-meta',[r?.username,instance?.mcVersion?'Minecraft '+instance.mcVersion:null,current===id?runningLabel('Vista actual','Current view'):null].filter(Boolean).join(' · '));
    if(meta.textContent)main.append(meta);
    if(r){const time=node('small','ws-elapsed');time.dataset.started=String(r.startedAt);main.append(time);}
    row.append(im,main,actions);
    actions.append(btn('Logs',()=>runningAction(()=>window.sg.instances.openLog(id))),btn('Open folder',()=>runningAction(()=>window.sg.instances.openFolder(id))),btn('Stop',async()=>{if(await showConfirm('Minecraft will close right away. Anything not saved in your world may be lost.',{title:'Stop Minecraft?',confirmText:'Stop'})){await runningAction(()=>window.sg.instances.stop(id));}},'btn btn-ghost btn-small ws-running-stop'));
    return row;
   };
   for(const r of rows)list.append(build(r.id,r));
   for(const id of pending)list.append(build(id,null));
   if(!count)list.append(node('p','ws-running-empty',t('No instances running')));
  }
  list.querySelectorAll('.ws-elapsed').forEach(el=>{const n=Number(el.dataset.started);el.textContent=Number.isFinite(n)&&n>0?elapsed(n):'—';});
  const home=q('#ws-home-status');const labels=running.map(r=>(r.name||r.id)+' · '+(r.username||'')).filter(Boolean);if(home.dataset.labels!==JSON.stringify(labels)){home.dataset.labels=JSON.stringify(labels);home.replaceChildren(...labels.map(v=>node('span','ws-chip',v)));}
 }
 let refreshInFlight=false;
 async function refresh(){
  if(window.sg.nativePreview&&!window.sg.startupReady)return;
  if(document.hidden||refreshInFlight)return;
  refreshInFlight=true;const n=++seq;
  try{const r=await window.sg.instances.running();if(n!==seq||!r.ok)return;running=r.running||[];launching=r.launching||[];if(running.length)lastInstanceId=running.at(-1).id;renderRunning();}catch{}finally{refreshInFlight=false;}
 }

 function toggleRunning(on){q('#ws-running').classList.toggle('hidden',!on);q('#ws-running-toggle').setAttribute('aria-expanded',String(on));}
 function supportRow(title,desc,label,fn){const r=node('div','ws-support-row'),left=node('div','ws-support-copy');left.append(node('strong','',t(title)),node('p','',t(desc)));r.append(left,btn(label,fn));body().append(r);}
 function support(){if(!startModal('support','Help & feedback'))return;body().append(node('p','ws-intro',t('Support diagnostics')));
  if(window.sg.nativePreview) supportRow('Hardware compatibility','Compares the original and native hardware identity without displaying it.','Check compatibility',async ev=>{const b=ev.currentTarget;b.disabled=true;try{const x=await window.sg.support.hardware();if(!x.ok)throw Error(x.error);showToast(t(x.matches?'Hardware identity matches.':'Hardware identity differs. Original identity is preserved.'),x.matches?'success':'error');}catch(e){showToast(e.message||String(e),'error');}finally{b.disabled=false;}});
  supportRow('Connection test',runningLabel('DNS y TCP directos; HTTP incluye TLS y respuesta. No son sumables.','Direct DNS and TCP; HTTP includes TLS and response. Times are independent.'),'Test connections',async ev=>{
   const b=ev.currentTarget;b.disabled=true;const results=q('#ws-diagnostics');results.textContent=t('Connecting…');
   try{const x=await window.sg.support.test();if(!x.ok)throw Error(x.error);if(modal!=='support')return;results.replaceChildren();
    for(const r of x.results){const row=node('div','ws-diagnostic'),metrics=node('span','ws-network-metrics');
     metrics.append(node('strong','',r.status?'HTTP '+r.status+' · '+r.ms+' ms':t('Connection failed')));
     if(window.sg.nativePreview){const ms=n=>Number.isFinite(n)?n+' ms':'—';metrics.append(node('small','muted','DNS '+ms(r.dnsMs)+' · TCP '+ms(r.tcpMs)+(r.protocol?' · '+r.protocol:'')));if(r.httpTiming==='validatedBody')metrics.append(node('small','muted',runningLabel('Respuesta API verificada','Validated API response')));}
     row.append(node('strong',r.ok?'ws-good':'ws-bad',r.ok?'●':'×'),node('span','',r.name),metrics);results.append(row);}
   }catch(e){error(e);}finally{b.disabled=false;}
  });
  const results=node('div','ws-diagnostics');results.id='ws-diagnostics';body().append(results);
  if(window.sg.nativePreview){
   supportRow(runningLabel('Notificaciones recientes','Recent notifications'),runningLabel('Historial de esta sesión; no se envía ni se guarda en disco.','Current-session history; not sent or saved to disk.'),runningLabel('Ver','View'),()=>{
    results.replaceChildren();if(!launcherNotices.length)results.append(node('p','muted',runningLabel('Sin notificaciones','No notifications')));
    for(const notice of launcherNotices){const row=node('div','ws-diagnostic');row.append(node('strong',notice.type==='error'?'ws-bad':'ws-good',notice.type==='error'?'!':'·'),node('span','',notice.text),node('small','muted',new Date(notice.at).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'})));results.append(row);}
    if(launcherNotices.length)results.append(btn(runningLabel('Limpiar historial','Clear history'),()=>{launcherNotices.length=0;results.replaceChildren();}));
   });
   supportRow(runningLabel('Rendimiento','Performance'),runningLabel('Mide el proceso nativo; excluye WebView y Minecraft.','Measures the native process; excludes WebView and Minecraft.'),runningLabel('Medir','Measure'),async ev=>{
    const b=ev.currentTarget;b.disabled=true;results.textContent=t('Connecting…');
    try{const x=await window.sg.maintenance.performance();if(!x.ok)throw Error(x.error);if(modal!=='support')return;results.replaceChildren();
     const data=[[runningLabel('RAM del proceso','Process RAM'),Number.isFinite(x.rssBytes)?(x.rssBytes/1048576).toFixed(1)+' MB':'—'],[runningLabel('CPU del proceso','Process CPU'),Number.isFinite(x.cpuPercent)?x.cpuPercent.toFixed(2)+'%':'—'],[runningLabel('Inicio hasta listo','Startup until ready'),Number.isFinite(x.startupReadyMs)?(x.startupReadyMs/1000).toFixed(2)+' s':'—']];
     for(const [name,value] of data){const row=node('div','ws-diagnostic');row.append(node('span','','·'),node('span','',name),node('strong','',value));results.append(row);}
    }catch(e){error(e);}finally{b.disabled=false;}
   });
   supportRow(runningLabel('Archivos locales sin conexión','Offline local files'),runningLabel('Consulta el espacio de instancias y caché sin autenticarte. Jugar requiere verificar permisos.','Check local instance and cache sizes without signing in. Playing requires permission verification.'),runningLabel('Consultar','Inspect'),async ev=>{
    const b=ev.currentTarget;b.disabled=true;results.textContent=t('Connecting…');try{const x=await window.sg.maintenance.localStorage();if(!x.ok)throw Error(x.error);if(modal!=='support')return;results.replaceChildren();const mb=n=>(n/1048576).toFixed(1)+' MB';
     for(const r of x.instances){const row=node('div','ws-diagnostic');row.append(node('span','','·'),node('span','',r.id),node('span','',mb(r.bytes)+' · '+runningLabel('caché','cache')+' '+mb(r.cacheBytes)));results.append(row);}
     const row=node('div','ws-diagnostic');row.append(node('span','','·'),node('span','',runningLabel('Recursos compartidos','Shared resources')),node('strong','',mb(x.sharedBytes)));results.append(row);
    }catch(e){error(e);}finally{b.disabled=false;}
   });
   supportRow(runningLabel('Diagnóstico del launcher','Launcher health'),runningLabel('Comprueba servicios, Java, almacenamiento y recuperación.','Check services, Java, storage and recovery.'),runningLabel('Comprobar','Check'),async ev=>{
    const b=ev.currentTarget;b.disabled=true;results.textContent=t('Connecting…');try{const x=await window.sg.maintenance.status();if(!x.ok)throw Error(x.error);if(modal!=='support')return;results.replaceChildren();for(const r of x.results){const row=node('div','ws-diagnostic');row.append(node('strong',r.state==='ok'?'ws-good':r.state==='warning'?'ws-bad':'',r.state==='ok'?'✓':r.state==='warning'?'!':'·'),node('span','',r.name),node('span','',r.detail));results.append(row);}}catch(e){error(e);}finally{b.disabled=false;}
   });
   supportRow(runningLabel('Limpieza segura','Safe cleanup'),runningLabel('Elimina descargas parciales obsoletas (más de 30 días).','Remove abandoned partial downloads older than 30 days.'),runningLabel('Limpiar','Clean'),async ev=>{
    const b=ev.currentTarget;b.disabled=true;try{const x=await window.sg.maintenance.cleanup();if(!x.ok)throw Error(x.error);showToast(runningLabel('Espacio liberado: ','Space recovered: ')+(x.freedBytes/1048576).toFixed(1)+' MB','success');}catch(e){error(e);}finally{b.disabled=false;}
   });
   supportRow(runningLabel('Copia de seguridad local','Local backup'),runningLabel('Copia los ajustes y los mundos de la instancia seleccionada si existe. No incluye credenciales del launcher.','Back up settings and worlds from the selected instance, if any. No launcher credentials.'),runningLabel('Crear copia','Back up'),async ev=>{
    const b=ev.currentTarget;b.disabled=true;try{const x=await window.sg.maintenance.backup(currentInstanceId()||lastInstanceId);if(!x.ok)throw Error(x.error);if(!x.canceled)showToast(runningLabel('Copia verificada correctamente','Backup verified'),'success');}catch(e){error(e);}finally{b.disabled=false;}
   });
   if(window.sg.storageChoice)supportRow(runningLabel('Revisar almacenamiento','Review storage recovery'),runningLabel('Vuelve a comprobar las copias existentes al reiniciar. No combina ni borra datos.','Recheck existing copies on restart without merging or deleting data.'),runningLabel('Reintentar','Retry'),async ev=>{
    if(!await showConfirm(runningLabel('¿Reiniciar y revisar las carpetas?','Restart and review storage?')))return;const b=ev.currentTarget;b.disabled=true;try{const x=await window.sg.recovery.retryStorage();if(!x.ok)throw Error(x.error);}catch(e){error(e);}finally{b.disabled=false;}
   });
   supportRow(runningLabel('Modo seguro','Safe mode'),runningLabel('Reinicia sin opciones Java personalizadas ni actualizaciones automáticas.','Restart without custom Java options or automatic updates.'),window.sg.safeMode?runningLabel('Modo normal','Normal mode'):runningLabel('Reiniciar en modo seguro','Restart in safe mode'),async ev=>{
    if(!await showConfirm(runningLabel('¿Reiniciar SG-Client?','Restart SG-Client?')))return;const b=ev.currentTarget;b.disabled=true;try{const x=await window.sg.recovery.restart(!window.sg.safeMode);if(!x.ok)throw Error(x.error);}catch(e){error(e);}finally{b.disabled=false;}
   });
   supportRow(runningLabel('Restaurar ajustes','Restore settings'),runningLabel('Recupera la última copia válida de los ajustes sin cambiar las cuentas.','Restore the latest valid settings backup without changing accounts.'),runningLabel('Restaurar','Restore'),async ev=>{
    if(!await showConfirm(runningLabel('¿Restaurar los ajustes anteriores?','Restore previous settings?')))return;const b=ev.currentTarget;b.disabled=true;try{const x=await window.sg.recovery.restoreSettings();if(!x.ok)throw Error(x.error);showToast(runningLabel('Ajustes restaurados','Settings restored'),'success');}catch(e){error(e);}finally{b.disabled=false;}
   });
   supportRow(runningLabel('Almacenamiento','Storage'),runningLabel('Abre la carpeta de datos del juego.','Open the game data folder.'),runningLabel('Abrir','Open'),()=>window.sg.app.openGameFolder());
   const id=currentInstanceId()||lastInstanceId;
   if(id&&state.profile)supportRow(runningLabel('Reparar instancia','Repair instance'),runningLabel('Verifica archivos oficiales y administrados sin borrar tus mundos.','Verify official and managed files without deleting worlds.'),runningLabel('Reparar','Repair'),async ev=>{
    const b=ev.currentTarget;b.disabled=true;try{const x=await window.sg.instances.repair(id);if(!x.ok)throw Error(x.error);showToast(runningLabel('Verificación finalizada','Verification complete'),'success');}catch(e){error(e);}finally{b.disabled=false;}
   });
  }
  supportRow('Save logs','Save a local ZIP of recent, redacted logs. Review it before sharing.','Save logs',async()=>{try{const x=await window.sg.support.saveLogs(state.playingInstance?.id||lastInstanceId);if(!x.ok)throw Error(x.error);if(!x.canceled)showToast(t('Save logs'));}catch(e){error(e);}});
  supportRow('Copy system information','Copies hardware, game settings and last instance as Markdown for Discord.','Copy',async ev=>{const b=ev.currentTarget;b.disabled=true;try{const x=await window.sg.support.system();if(!x.ok)throw Error(x.error);showToast(t('System information copied.'));}catch(e){error(e);}finally{b.disabled=false;}});
  supportRow('Open launcher logs','Local log folder.','Open',()=>window.sg.app.openLogs());
  if(state.playingInstance?.id||lastInstanceId)supportRow('Open instance folder','Local game files.','Open',()=>window.sg.instances.openFolder(state.playingInstance?.id||lastInstanceId));
  if(state.profile)body().append(btn('Report a problem',()=>{close();q('#btn-report-bug-home').click();},'btn btn-primary'));
 }
 function about(){if(!startModal('about','About'))return;const row=node('div','ws-about-brand'),im=node('img');im.src='assets/icon-glass.svg';im.alt='';const main=node('div','ws-row-main');main.append(node('strong','','SG-Client'),node('small','','v'+window.sg.config.appVersion+' · Carlitos_sg'));row.append(im,main);body().append(row,node('p','muted','Independent Minecraft launcher. Not an official Minecraft product or approved by Mojang or Microsoft.'));
  const links=node('div','ws-about-links');for(const [label,view] of [['Terms of service','terms'],['Privacy policy','privacy'],['Third-party licenses','licenses']])links.append(btn(label,()=>legal(view)));links.append(btn('Open website',()=>window.sg.shell.openExternal('https://carlitossg.com')));body().append(links);
 }
 const legalContent={
 terms:[['Terms of service','SG-Client is an independent launcher for Minecraft: Java Edition. You need a valid Microsoft account with the game entitlement. Access to private instances is controlled by their organizers.'],['Acceptable use','Do not interfere with other users, bypass permissions or bans, distribute malicious files, or violate Microsoft/Minecraft rules. Organizers may restrict access to their instances.'],['Third-party services','Minecraft, Microsoft, Xbox, Modrinth and other services have their own terms. SG-Client is not affiliated with Mojang or Microsoft.'],['Availability','The launcher and event instances may change or become unavailable. Back up your local worlds and settings before changes. Applicable consumer rights are not waived.'],['Contact','Contact the developer through carlitossg.com for questions or concerns.']],
 privacy:[['Privacy policy','SG-Client uses your Minecraft profile (name and ID), Microsoft/Minecraft tokens, a hashed hardware identifier, and server-side session data to authenticate and enforce access. Your password is entered in Microsoft’s browser flow, not in SG-Client.'],['Local storage','Account sessions are stored locally using operating-system protection where available. On systems without secure storage, the legacy single-account mode may use restricted local storage; additional accounts require secure storage. Removing an account removes its locally stored session.'],['Server and diagnostics','The backend processes IP addresses, access permissions, instance activity, downloads and security logs. Crash reporting can send system details and logs to the backend and staff Discord; disable automatic crash reports in Settings. Review manually exported logs before sharing.'],['External services','Microsoft/Xbox/Minecraft authenticate accounts; Cloudflare transports API traffic; GitHub distributes updates; avatar providers and mod services receive requests needed for their functions. Their own privacy terms apply.'],['Data requests','Contact the developer at carlitossg.com to request access, correction or deletion of server-side personal data. Retention and legal obligations depend on actual server operations and applicable law.']],
 licenses:[['Third-party licenses','SG-Client uses Tauri, Rust libraries, the system WebView and Onest and Jersey 10 fonts. The final distribution must include applicable third-party notices. Minecraft assets belong to their respective rights holders.']]
 };
 const esLegal={terms:[['Términos del servicio','SG-Client es un launcher independiente de Minecraft: Java Edition. Necesitas una cuenta de Microsoft con derecho de acceso al juego. Los organizadores controlan el acceso a instancias privadas.'],['Uso aceptable','No interfieras con otros usuarios, evadas permisos o baneos, distribuyas archivos maliciosos ni infrinjas las reglas de Microsoft o Minecraft. Los organizadores pueden restringir el acceso.'],['Servicios externos','Minecraft, Microsoft, Xbox, Modrinth y otros servicios tienen sus propios términos. SG-Client no está afiliado a Mojang ni Microsoft.'],['Disponibilidad','El launcher y las instancias pueden cambiar o dejar de estar disponibles. Haz copias de tus mundos y ajustes. No se renuncia a derechos legales del consumidor.'],['Contacto','Contacta al desarrollador mediante carlitossg.com.']],privacy:[['Política de privacidad','SG-Client utiliza tu perfil de Minecraft (nombre e ID), tokens de Microsoft/Minecraft, un identificador de hardware derivado mediante hash y datos de sesión para autenticarte y controlar accesos. Tu contraseña se introduce en Microsoft, no en SG-Client.'],['Almacenamiento local','Las sesiones se guardan con protección del sistema cuando está disponible. Sin almacenamiento seguro, el modo de una cuenta puede usar almacenamiento local restringido; las cuentas adicionales requieren protección. Eliminar una cuenta elimina su sesión local.'],['Servidor y diagnóstico','El backend procesa IP, permisos, actividad de instancias, descargas y registros de seguridad. Los reportes de fallos pueden enviar información del sistema y logs al backend y al Discord del equipo. Puedes desactivar los reportes automáticos en Ajustes. Revisa los logs exportados antes de compartirlos.'],['Servicios externos','Microsoft, Xbox y Minecraft autentican; Cloudflare transporta la API; GitHub distribuye actualizaciones; proveedores de avatares y mods reciben solicitudes necesarias. Aplican sus propias políticas.'],['Solicitudes de datos','Contacta al desarrollador mediante carlitossg.com para solicitar acceso, corrección o eliminación de datos del servidor. La retención depende de las operaciones reales y obligaciones legales.']],licenses:[['Licencias de terceros','SG-Client utiliza Tauri, bibliotecas Rust, WebView del sistema y las fuentes Onest y Jersey 10. La distribución final debe incluir los avisos de terceros aplicables. Los recursos de Minecraft pertenecen a sus titulares.']]};
 function legal(name){const title={terms:'Terms of service',privacy:'Privacy policy',licenses:'Third-party licenses'}[name];if(!startModal(name,title))return;const data=t('Accounts')==='Cuentas'?esLegal[name]:legalContent[name];const content=node('div','ws-legal');for(const [h,p] of data){content.append(node('h3','',h),node('p','',p));}body().append(content);}
 function profileMenu(on){const menu=q('#ws-profile-menu');menu.classList.toggle('hidden',!on);q('#ws-profile').setAttribute('aria-expanded',String(on));if(!on)return;menu.replaceChildren();const head=node('div','ws-menu-head');head.append(avatar(state.profile?.name),node('strong','',state.profile?.name||'SG-Client'));menu.append(head);for(const [label,action] of [['Accounts',()=>accounts()],['Settings',()=>q('#nav-settings').click()],['Help & feedback',()=>support()],['About',()=>about()],['Sign out',()=>q('#btn-logout').click()]]){menu.append(btn(label,()=>{profileMenu(false);action();},'ws-menu-item'));}}
 function open(name){if(name==='accounts')accounts();else if(name==='support')support();else if(name==='about')about();else legal(name);}
 document.addEventListener('DOMContentLoaded',()=>{q('#ws-profile').addEventListener('click',()=>profileMenu(q('#ws-profile-menu').classList.contains('hidden')));document.addEventListener('click',e=>{if(!e.target.closest('#ws-profile,#ws-profile-menu'))profileMenu(false);if(!e.target.closest('#ws-running,#ws-running-toggle,#confirm-modal'))toggleRunning(false);});document.addEventListener('sg:view-change',()=>{profileMenu(false);toggleRunning(false);renderRunning();});document.querySelectorAll('[data-ws-open]').forEach(b=>b.addEventListener('click',()=>open(b.dataset.wsOpen)));q('#ws-modal-close').addEventListener('click',close);q('#ws-modal').addEventListener('click',e=>{if(e.target===q('#ws-modal'))close();});document.addEventListener('keydown',e=>{if(e.key==='Escape'){if(q('#confirm-modal').classList.contains('active'))return;if(modal)close();else {toggleRunning(false);profileMenu(false);}}if(e.key==='Tab'&&modal&&!q('#confirm-modal').classList.contains('active')){const nodes=[...q('#ws-modal').querySelectorAll('button:not(:disabled),select:not(:disabled),a[href]')].filter(x=>x.offsetParent!==null);if(!nodes.length)return;const first=nodes[0],last=nodes.at(-1);if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus();}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus();}}});q('#ws-running-toggle').addEventListener('click',()=>toggleRunning(q('#ws-running').classList.contains('hidden')));q('#ws-running-close').addEventListener('click',()=>toggleRunning(false));let refreshTimer;window.sg.instances.onLaunchProgress(()=>{if(refreshTimer)return;refreshTimer=setTimeout(()=>{refreshTimer=null;refresh();},150);});refresh();let pollTimer;const schedule=()=>{clearTimeout(pollTimer);if(document.hidden)return;pollTimer=setTimeout(async()=>{await refresh();schedule();},window.sg.nativePreview?(running.length||launching.length?3000:30000):3000);};schedule();document.addEventListener('visibilitychange',()=>{schedule();if(!document.hidden)refresh();});});
})();
