// Development entry point. The production bridge calls the same migration inside Electron.
const {app}=require('electron');
const path=require('path');
app.setName('SG-Client');
app.setPath('userData',path.join(app.getPath('appData'),'SG-Client'));
const {exportVault}=require('../src/main/nativeMigration');
if(!app.requestSingleInstanceLock()){console.error('Close SG-Client completely before exporting.');app.exit(1);}
else app.whenReady().then(()=>exportVault({preview:true})).then(r=>{console.log(r.existing?'Native vault already exists; not overwriting.':'Native migration prepared: '+r.accounts+' account(s).');app.exit(0);}).catch(()=>{console.error('Migration failed. Original data unchanged.');app.exit(1);});
