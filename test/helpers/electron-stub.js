// Reemplaza require('electron') en los tests de Node puro.
const Module = require('module');
const os = require('os');
const fs = require('fs');
const path = require('path');

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'sgclient-test-'));

const stub = {
  app: {
    getPath: () => userData,
    getVersion: () => '0.0.0-test',
    isPackaged: false,
    on() {},
    setName() {}
  },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from(`enc:${s}`),
    decryptString: (b) => b.toString().replace(/^enc:/, '')
  },
  shell: { openExternal() {}, openPath() {} },
  BrowserWindow: class {},
  dialog: {}
};

const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return stub;
  return origLoad.call(this, request, parent, isMain);
};

module.exports = { userData, stub };
