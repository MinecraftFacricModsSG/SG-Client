#!/usr/bin/env node
/*
 * Blindaje del launcher con bytenode (EXPERIMENTAL, apagado por defecto).
 * ---------------------------------------------------------------------------
 * Compila el PROCESO PRINCIPAL (src/main + src/preload) a bytecode V8 (.jsc).
 * El código deja de ser JavaScript legible, así que nadie puede leer cómo el
 * launcher descifra los archivos de las instancias ni copiar su lógica.
 *
 * IMPORTANTE:
 *  - El renderer (src/renderer) NO se toca: corre en Chromium, no en Node.
 *  - El bytecode depende de la versión EXACTA de V8/Electron. Hay que compilar
 *    con el mismo Electron con el que se empaqueta, o el launcher no arranca.
 *    Por eso se corre con `electron`, no con `node`.
 *  - Trabaja sobre una COPIA (carpeta destino), nunca sobre src/ original.
 *
 * Uso (opt-in):
 *   npm i -D bytenode
 *   # 1) copia el proyecto a una carpeta de build
 *   # 2) corre esto con electron sobre esa copia:
 *   npx electron scripts/protect-launcher.js <carpeta-copia>
 *   # 3) empaqueta esa copia con electron-builder
 *
 * O deja que el flag lo haga en el build (ver package.json → "dist:protected").
 */

const fs = require('fs');
const path = require('path');

const root = process.argv[2];
if (!root) {
  console.error('Uso: electron scripts/protect-launcher.js <carpeta-del-proyecto-copiado>');
  process.exit(1);
}

let bytenode;
try {
  bytenode = require('bytenode');
} catch (err) {
  console.error('Falta bytenode. Instálalo con: npm i -D bytenode');
  process.exit(1);
}

// Solo el proceso principal. El preload también es Node (sandbox), así que
// también se puede proteger; si diera problemas, sácalo de la lista.
const TARGET_DIRS = ['src/main', 'src/preload'];
// Estos archivos NO se compilan: son los puntos de entrada que cargan al resto.
const ENTRY_FILES = new Set([path.join('src', 'main', 'index.js')]);

function walk(dir, out = []) {
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    const stat = fs.statSync(full);
    if (stat.isDirectory()) walk(full, out);
    else if (name.endsWith('.js')) out.push(full);
  }
  return out;
}

async function main() {
  let count = 0;
  for (const rel of TARGET_DIRS) {
    const abs = path.join(root, rel);
    if (!fs.existsSync(abs)) continue;
    for (const file of walk(abs)) {
      const relFromRoot = path.relative(root, file);
      if (ENTRY_FILES.has(relFromRoot)) continue;

      const jsc = file.replace(/\.js$/, '.jsc');
      await bytenode.compileFile({ filename: file, output: jsc });

      // El .js original se reemplaza por un cargador mínimo que carga el .jsc.
      const stub = `require('bytenode');\nmodule.exports = require('./${path.basename(jsc)}');\n`;
      fs.writeFileSync(file, stub);
      count += 1;
    }
  }

  // El entry (index.js) tiene que registrar bytenode ANTES de requerir nada.
  for (const entryRel of ENTRY_FILES) {
    const entry = path.join(root, entryRel);
    if (!fs.existsSync(entry)) continue;
    const src = fs.readFileSync(entry, 'utf-8');
    if (!src.includes("require('bytenode')")) {
      fs.writeFileSync(entry, `require('bytenode');\n${src}`);
    }
  }

  console.log(`bytenode: ${count} archivo(s) del proceso principal compilados a .jsc`);
}

main().catch((err) => { console.error(err); process.exit(1); });
