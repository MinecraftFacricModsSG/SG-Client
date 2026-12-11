// Configuración de electron-builder (es .js para poder decidir según si hay
// certificado de Apple o no).

const path = require('path');
const { UPDATE_REPO_OWNER, UPDATE_REPO_NAME } = require('./src/main/config');

// Con certificado Developer ID (CSC_LINK / CSC_NAME) se firma con Hardened
// Runtime y se notariza si además están las credenciales de Apple. Sin
// certificado se firma "ad-hoc" en build/afterPack.js -- ver README.
const hasDeveloperId = Boolean(process.env.CSC_LINK || process.env.CSC_NAME);
const canNotarize = hasDeveloperId && Boolean(process.env.APPLE_TEAM_ID);

module.exports = {
  appId: 'com.carlitossg.sgclient',
  productName: 'SG-Client',
  copyright: 'Copyright © Carlitos_sg',
  files: ['src/**/*', 'assets/**/*', 'package.json', '!**/*.map'],
  directories: { output: 'release' },
  asar: true,
  compression: 'maximum',
  // Los fuses de Electron (seguridad del binario) se aplican en afterPack, antes
  // de la firma ad-hoc de macOS -- ver build/afterPack.js.
  afterPack: path.join(__dirname, 'build', 'afterPack.js'),

  win: {
    target: 'nsis',
    icon: 'assets/icon.png'
  },
  nsis: {
    oneClick: true,
    perMachine: false,
    deleteAppDataOnUninstall: false,
    artifactName: 'SG-Client-Setup.exe',
    shortcutName: 'SG-Client',
    uninstallDisplayName: 'SG-Client'
  },

  mac: {
    target: [
      { target: 'dmg', arch: ['x64', 'arm64'] },
      { target: 'zip', arch: ['x64', 'arm64'] } // el zip es lo que descarga el updater
    ],
    icon: 'assets/icon.png',
    category: 'public.app-category.games',
    artifactName: 'SG-Client-${arch}.${ext}',
    // null = electron-builder NO firma (lo hace afterPack.js, ad-hoc).
    // undefined = busca el certificado "Developer ID Application" solo.
    identity: hasDeveloperId ? undefined : null,
    hardenedRuntime: hasDeveloperId,
    gatekeeperAssess: false,
    entitlements: 'build/entitlements.mac.plist',
    entitlementsInherit: 'build/entitlements.mac.plist',
    // notarytool lee APPLE_ID + APPLE_APP_SPECIFIC_PASSWORD + APPLE_TEAM_ID del entorno.
    notarize: canNotarize
  },
  dmg: {
    sign: false
  },

  linux: {
    target: [{ target: 'AppImage', arch: ['x64'] }],
    icon: 'assets/icon.png',
    category: 'Game',
    artifactName: 'SG-Client.${ext}'
  },

  publish: {
    provider: 'github',
    owner: UPDATE_REPO_OWNER,
    repo: UPDATE_REPO_NAME,
    releaseType: 'release'
  }
};
