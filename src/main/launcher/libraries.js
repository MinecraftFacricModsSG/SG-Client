const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');
const { rulesAllow, currentOsName } = require('./rules');
const { getLibrariesDir } = require('./paths');

// Fabric devuelve sus librerías como coordenadas Maven ("grupo:artefacto:version")
// + una URL de repositorio, no como el formato "downloads.artifact" de Mojang.
// Esto convierte esa coordenada en la ruta relativa estándar de un repo Maven.
function mavenNameToRelativePath(name) {
  const parts = name.split(':');
  const [group, artifact, version, classifier] = parts;
  const groupPath = group.replace(/\./g, '/');
  const fileName = classifier ? `${artifact}-${version}-${classifier}.jar` : `${artifact}-${version}.jar`;
  return `${groupPath}/${artifact}/${version}/${fileName}`;
}

// De la lista de "libraries" del JSON de versión (vanilla o fabric), separa:
// - las que van directo al classpath (artifact normal)
// - las que son nativos (LWJGL, etc) y hay que extraer a la carpeta de natives
function resolveLibraries(librariesJson) {
  const classpathEntries = [];
  const nativeEntries = [];

  for (const lib of librariesJson || []) {
    if (!rulesAllow(lib.rules)) continue;

    const downloads = lib.downloads || {};

    if (downloads.artifact) {
      // Formato Mojang (vanilla)
      classpathEntries.push({
        url: downloads.artifact.url,
        destPath: path.join(getLibrariesDir(), downloads.artifact.path),
        sha1: downloads.artifact.sha1,
        size: downloads.artifact.size
      });
    } else if (lib.name && lib.url) {
      // Formato Fabric (coordenada Maven + repo)
      const relativePath = mavenNameToRelativePath(lib.name);
      const repoUrl = lib.url.endsWith('/') ? lib.url : `${lib.url}/`;

      classpathEntries.push({
        url: `${repoUrl}${relativePath}`,
        destPath: path.join(getLibrariesDir(), relativePath),
        sha1: lib.sha1 || null,
        size: lib.size || null
      });
    }

    // Formato "clásico" de nativos (hasta ~1.18): natives.<os> + downloads.classifiers
    if (lib.natives && downloads.classifiers) {
      const classifierKey = lib.natives[currentOsName()];
      const classifier = classifierKey && downloads.classifiers[classifierKey];

      if (classifier) {
        nativeEntries.push({
          url: classifier.url,
          destPath: path.join(getLibrariesDir(), classifier.path),
          sha1: classifier.sha1,
          size: classifier.size
        });
      }
    }
  }

  return { classpathEntries, nativeEntries };
}

function extractNatives(nativeJarPaths, destDir) {
  if (!fs.existsSync(destDir)) fs.mkdirSync(destDir, { recursive: true });

  for (const jarPath of nativeJarPaths) {
    if (!fs.existsSync(jarPath)) continue;

    try {
      const zip = new AdmZip(jarPath);
      zip.getEntries().forEach((entry) => {
        // Salta metadata de firma/manifest, solo interesan los .dll/.so/.dylib
        if (entry.entryName.startsWith('META-INF/')) return;
        if (entry.isDirectory) return;

        zip.extractEntryTo(entry, destDir, false, true);
      });
    } catch (err) {
      console.error(`Could not extract natives from ${jarPath}:`, err.message);
    }
  }
}

module.exports = { resolveLibraries, extractNatives };
