'use strict';
const invoke = window.__TAURI__.core.invoke;
function bind(id, command, format) {
  const button = document.getElementById(id), output = document.getElementById(id+'-result');
  button.addEventListener('click', async () => {
    button.disabled=true;output.textContent='Comprobando…';
    try { output.textContent=format(await invoke(command)); }
    catch { output.textContent='No se pudo completar la comprobación.'; }
    finally { button.disabled=false; }
  });
}
bind('health','api_health',r=>r.detail+' · '+(r.status?'HTTP '+r.status+' · ':'')+r.ms+' ms');
bind('legacy','legacy_status',r=>r.found?'Datos encontrados · '+r.instances+' carpetas de instancias · Ajustes: '+(r.settingsPresent?'sí':'no')+' · Sesiones: '+(r.accountsPresent?'sí':'no')+' · Ubicación personalizada: '+(r.customLocation?'sí':'no'):'No se encontró la carpeta anterior.');
