const fs=require('node:fs');
const rows={
 'mac-intel':{os:'macos-15-intel',rust:'x86_64-apple-darwin',bundles:'app,dmg',target:'darwin-x64',electron:'x64'},
 'mac-arm':{os:'macos-15',rust:'aarch64-apple-darwin',bundles:'app,dmg',target:'darwin-arm64',electron:'arm64'},
 linux:{os:'ubuntu-22.04',rust:'x86_64-unknown-linux-gnu',bundles:'appimage,deb',target:'linux-x64',electron:'x64'}
};
function targets(selected){if(!['all','windows',...Object.keys(rows)].includes(selected))throw Error('Invalid platform selection');const include=selected==='all'?Object.values(rows):rows[selected]?[rows[selected]]:[];return {windows:selected==='all'||selected==='windows',unix:include.length>0,matrix:{include},all:selected==='all'};}
if(require.main===module){const out=targets(process.env.SELECTED||'all');for(const [k,v] of Object.entries(out))fs.appendFileSync(process.env.GITHUB_OUTPUT,`${k}=${JSON.stringify(v)}\n`);}module.exports={targets};
