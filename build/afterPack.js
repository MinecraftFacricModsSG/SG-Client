// Corre después de empaquetar y ANTES de firmar. Hace dos cosas:
//
// 1) Fuses de Electron (todas las plataformas). Son "interruptores" grabados en
//    el propio .exe/.app que apagan funciones de Electron que un launcher no
//    necesita y que se pueden usar para abusar de la app instalada:
//      - RunAsNode off: nadie puede correr SG-Client.exe como un Node.js
//        cualquiera (ELECTRON_RUN_AS_NODE=1) y leer la sesión guardada.
//      - NODE_OPTIONS / --inspect off: no se puede inyectar código ni abrir un
//        debugger en el proceso principal.
//      - OnlyLoadAppFromAsar: solo carga el código empaquetado (app.asar).
//      - Cookies cifradas en disco.
//
// 2) macOS sin certificado de Apple: firma "ad-hoc" la .app. En Macs Apple
//    Silicon una app sin firma válida sale como "está dañada"; con ad-hoc pasa
//    a ser el aviso normal de "desarrollador no identificado". Va DESPUÉS de los
//    fuses porque cambiar el binario invalida la firma.
//    Si hay CSC_LINK / CSC_NAME, electron-builder firma + notariza solo.

const path = require('path');
const { execFileSync } = require('child_process');
const { flipFuses, FuseVersion, FuseV1Options } = require('@electron/fuses');

function binaryPath(context) {
  const { appOutDir, electronPlatformName, packager } = context;
  if (electronPlatformName === 'darwin' || electronPlatformName === 'mas') {
    return path.join(appOutDir, `${packager.appInfo.productFilename}.app`);
  }
  if (electronPlatformName === 'win32') {
    return path.join(appOutDir, `${packager.appInfo.productFilename}.exe`);
  }
  return path.join(appOutDir, packager.executableName);
}

exports.default = async function afterPack(context) {
  const target = binaryPath(context);

  console.log(`  • flipping Electron fuses on ${target}`);
  await flipFuses(target, {
    version: FuseVersion.V1,
    // Se re-firma ad-hoc abajo, a mano (con --deep), así que no hace falta acá.
    resetAdHocDarwinSignature: false,
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    [FuseV1Options.EnableCookieEncryption]: true,
    [FuseV1Options.OnlyLoadAppFromAsar]: true
  });

  if (context.electronPlatformName !== 'darwin') return;
  if (process.env.CSC_LINK || process.env.CSC_NAME) return;

  console.log(`  • ad-hoc signing ${target}`);
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', '--timestamp=none', target], { stdio: 'inherit' });
  execFileSync('codesign', ['--verify', '--deep', '--strict', target], { stdio: 'inherit' });
};
