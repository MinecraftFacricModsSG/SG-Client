// Chequeo rápido antes de publicar: sintaxis de todos los .js y que no quede
// ninguna referencia vieja a BVClient en el código.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..');
const files = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full);
    else if (e.name.endsWith('.js')) files.push(full);
  }
})(path.join(root, 'src'));

let failed = 0;
for (const f of files) {
  try {
    execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' });
  } catch (err) {
    failed += 1;
    console.error(`Syntax error: ${path.relative(root, f)}\n${err.stderr}`);
  }
  const text = fs.readFileSync(f, 'utf-8');
  if (/window\.bv\b|['"`]BVClient/.test(text)) {
    failed += 1;
    console.error(`Old BVClient reference in ${path.relative(root, f)}`);
  }
}

console.log(`${files.length} files checked, ${failed} problem(s).`);
process.exit(failed ? 1 : 0);
