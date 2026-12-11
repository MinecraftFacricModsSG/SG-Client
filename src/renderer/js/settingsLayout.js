(() => {
'use strict';
document.addEventListener('DOMContentLoaded',()=>{
 const page=document.querySelector('#view-settings .settings-page'),grid=page?.querySelector('.settings-grid');
 if(!grid)return;
 const tr=s=>window.i18n?.t?.(s)||s;
 const es=(window.i18n?.language||document.documentElement.lang||'').startsWith('es');
 const labels=es?['General','Minecraft','Rendimiento','Descargas','Almacenamiento','Soporte']:['General','Minecraft','Performance','Downloads','Storage','Support'];
 const categories=[0,1,1,0,2,0,3,5,2,4,5];
 const cards=[...grid.children].filter(e=>e.classList.contains('settings-card'));
 const tabs=document.createElement('div');tabs.className='sg-settings-tabs';tabs.setAttribute('role','tablist');grid.before(tabs);
 let selected=0;
 const select=i=>{selected=i;cards.forEach((c,j)=>{c.hidden=(categories[j]??5)!==i;});[...tabs.children].forEach((b,j)=>{b.setAttribute('aria-selected',String(i===j));b.tabIndex=i===j?0:-1;});};
 labels.forEach((label,i)=>{const b=document.createElement('button');b.type='button';b.className='sg-settings-tab';b.textContent=label;b.setAttribute('role','tab');b.onclick=()=>select(i);tabs.append(b);});
 tabs.addEventListener('keydown',e=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;e.preventDefault();select(e.key==='Home'?0:e.key==='End'?labels.length-1:(selected+(e.key==='ArrowRight'?1:-1)+labels.length)%labels.length);tabs.children[selected].focus();});
 select(0);
 const range=document.querySelector('#settings-max-memory-range');
 const presets=document.createElement('div');presets.className='sg-ram-presets';range.closest('.settings-card').append(presets);
 for(const gb of [2,4,6,8,12,16]){const b=document.createElement('button');b.type='button';b.textContent=gb+' GB';b.onclick=()=>{if(gb*1024>Number(range.max))return;range.value=gb*1024;range.dispatchEvent(new Event('input',{bubbles:true}));};presets.append(b);}
 const syncPresets=()=>[...presets.children].forEach((b,i)=>{b.hidden=[2,4,6,8,12,16][i]*1024>Number(range.max);});
 new MutationObserver(syncPresets).observe(range,{attributes:true,attributeFilter:['max']});syncPresets();
 if(window.sg?.nativePreview){
  for(const [id,msg] of [['settings-lan-sharing','LAN sharing is not available in this preview.'],['settings-auto-report','Automatic crash uploads are not available yet. Manual reports remain available.'],['settings-force-gpu','Use Windows graphics settings to select a dedicated GPU.'],['btn-storage-move','Moving the game directory is not yet supported.'],['btn-storage-reset','Moving the game directory is not yet supported.']]){
   const el=document.getElementById(id);if(!el)continue;el.disabled=true;if(el.type==='checkbox')el.checked=false;el.title=tr(msg);if(el.type==='checkbox'){const n=document.createElement('p');n.className='sg-native-note';n.textContent=tr(msg);el.closest('label').after(n);}
  }
  const orphan=document.getElementById('btn-storage-orphans');if(orphan)orphan.hidden=true;
 }
});
})();