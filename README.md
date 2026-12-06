# SG-Client

Launcher de Minecraft de Carlitos_sg (Electron). Basado en BVClient, con
identidad propia, Java automático y bastante más blindado.

- Código fuente: `MinecraftFacricModsSG/SG-Client` (privado)
- Instaladores + auto-update: `MinecraftFacricModsSG/SG-Client-Releases` (público)
- Backend: el mismo de BVClient (`API_BASE_URL` en `src/main/config.js`)

## Desarrollo

```powershell
npm install
npm start          # abre el launcher en modo dev (DevTools con F12)
npm run check      # sintaxis + referencias viejas
npm test           # tests del proceso principal (incluye un lanzamiento simulado)
```

Datos del launcher: `%APPDATA%\SG-Client` (separado de BVClient, pueden convivir).

## Configurar Git (una sola vez)

### 1. Identidad (si nunca lo hiciste en esta PC)

```powershell
git config --global user.name "Carlitos_sg"
git config --global user.email "tu-correo@ejemplo.com"
```

### 2. Repo público de releases (`SG-Client-Releases`)

GitHub no deja crear releases en un repo **totalmente vacío**, así que tiene que
tener al menos un commit. Aprovechá para subir el instalador de Mac:

```powershell
cd $HOME\Desktop
git clone https://github.com/MinecraftFacricModsSG/SG-Client-Releases.git
cd SG-Client-Releases
copy ..\SG-Client\scripts\install-mac.sh .
"# SG-Client`nDescargá el instalador desde Releases." | Out-File README.md -Encoding utf8
git add .
git commit -m "Repo de releases"
git push
```

### 3. Token para que GitHub Actions publique

GitHub → foto de perfil → **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**

- Resource owner: `MinecraftFacricModsSG`
- Repository access: **Only select repositories** → `SG-Client-Releases`
- Permissions → Repository → **Contents: Read and write**
- Copiá el token

(Si la organización no permite fine-grained tokens, usá **Tokens (classic)** con el scope `repo`.)

Después: repo **SG-Client** → **Settings → Secrets and variables → Actions → New repository secret**
- Name: `RELEASES_REPO_TOKEN`
- Secret: el token

### 4. Subir el código (`SG-Client`)

```powershell
cd C:\ruta\a\SG-Client
git init -b main
git add .
git commit -m "v1.0.0: SG-Client inicial"
git remote add origin https://github.com/MinecraftFacricModsSG/SG-Client.git
git push -u origin main
```

Si `git push` dice *rejected* porque el repo ya tenía un README creado en la web:

```powershell
git pull --rebase origin main
git push -u origin main
```

## Sacar una versión nueva

```powershell
# 1. Subí "version" en package.json (ej: 1.0.0 -> 1.0.1)
git add .
git commit -m "v1.0.1: lo que cambió"
git push

# 2. Tag con el MISMO número y "v" adelante -> arranca el build
git tag v1.0.1
git push origin v1.0.1
```

GitHub Actions corre los tests, verifica que el tag coincida con
`package.json` (si no, frena) y compila Windows → macOS → Linux, publicando
todo en `SG-Client-Releases`. Se ve en la pestaña **Actions** del repo privado.

Los jugadores reciben el update solos al abrir el launcher (solo en la app
instalada, no con `npm start`). Para saltarlo: abrir con `--skip-update`.

## Login de Microsoft

Usa el mismo Client ID de Azure que BVClient (`MS_CLIENT_ID`), no hace falta
nada nuevo. Si querés que la pantalla de Microsoft diga "SG-Client", registrá
una app nueva en Azure (Personal Microsoft accounts only, *Allow public client
flows* = Yes, y en Authentication la **misma Redirect URI** que tiene hoy la app
de BVClient; el launcher usa `http://127.0.0.1:<puerto>/callback`) y pegá su ID
en `src/main/config.js`.

## Discord Rich Presence

El nombre de la app de Discord es lo que se ve en "Jugando a …". Creá una app
llamada **SG-Client** en <https://discord.com/developers/applications>, subí
una imagen con el nombre `logo` en Rich Presence → Art Assets, y pegá el
Application ID en `DISCORD_CLIENT_ID`.

## Qué cambió respecto a BVClient

**Funciones**
- Java automático: baja el Java oficial que pide cada versión (Java 21 para
  1.21, etc.). Los jugadores ya no necesitan instalar Java. Opción "Custom" en Ajustes.
- Botón **Stop** para cerrar el juego si se cuelga, contador de sesión y
  tiempo jugado por instancia.
- Ajustes nuevos: slider de RAM según la PC, tamaño de ventana / pantalla
  completa, qué hacer con el launcher al jugar (minimizar / ocultar / nada),
  reducir animaciones, abrir carpeta del juego, limpiar caché.
- Login cancelable; un corte de internet al abrir ya no te desloguea (botón Reintentar).
- Si el backend no da los archivos de la instancia, ya no arranca Minecraft vanilla sin mods.

**Seguridad**
- Renderer en sandbox, preload sin Node, IPC que solo responde a la ventana propia.
- Navegación y popups bloqueados; links externos al navegador.
- Rutas validadas: ids con `../`, rutas del manifiesto y zips ("zip slip") ya no
  pueden escribir/borrar fuera de la carpeta de la instancia.
- Flags de JVM peligrosas (`-javaagent`, `-XX:OnError`, `-Dfabric.addMods`…) se eliminan.
- Login de Microsoft con `state` anti-CSRF; HWID también en el refresh de sesión.
- Fuses de Electron en el build: sin `ELECTRON_RUN_AS_NODE`, sin `--inspect`,
  sin `NODE_OPTIONS`, solo carga `app.asar`.
- Electron 31 (sin soporte) → Electron 44.
- En la app instalada no existe el modo "Test_Player" sin cuenta.

**Optimización**
- Índice de archivos verificados: el segundo lanzamiento no re-hashea ~4000 assets.
- Descargas por streaming con verificación sha1 al vuelo, `.part` + rename, reintentos.
- JSONs de versión, perfil de Fabric e índice de assets cacheados (arranca offline si ya jugaste).
- Archivos de la instancia en paralelo (antes de a uno).
- La sesión se descifra una vez (antes en cada llamada).
- Subidas grandes sin cargar el archivo entero en memoria.
- Reintento automático con `Retry-After` ante 429/503 del backend.

## HTTPS para el backend

Desde SG-Client 1.2.4, `API_BASE_URL` apunta a `https://api-sgclient.carlitossg.com` mediante Cloudflare Tunnel. El conector corre junto al backend y reenvía al servicio local HTTP en el puerto 4206. Configurar `TRUST_PROXY=loopback` en el backend y mantener el token del túnel exclusivamente en el servidor.

Comprobar `/api/health` antes de publicar y probar login, descarga y subida de archivos. No usar el endpoint HTTP como fallback para autenticación.

## macOS

Sin certificado de Apple la app se firma ad-hoc (ver `build/afterPack.js`).
Instalación sin avisos para los jugadores:

```
curl -fsSL https://raw.githubusercontent.com/MinecraftFacricModsSG/SG-Client-Releases/main/install-mac.sh | bash
```

Con certificado Developer ID: cargá `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_ID`,
`APPLE_APP_SPECIFIC_PASSWORD` y `APPLE_TEAM_ID` como secrets y el próximo tag
firma y notariza solo.

## Créditos

Fuentes Onest y Jersey 10 bajo SIL Open Font License (`src/renderer/fonts/`).
