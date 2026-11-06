# SG-Client 1.2 — CDN, Cloudflare, ofuscación y parches

Guía de lo que necesita tu infraestructura (R2, Cloudflare) o tus builds de
mods. Lo del launcher (descargas, GPU, AppCDS, mrpack, modo liviano) ya está
hecho y no necesita nada de esto.

---

## 1. Assets de Minecraft desde tu CDN (más rápido en LatAm)

Los sonidos y texturas del juego base (~4000 archivos) se bajan de los
servidores de Mojang, que desde Venezuela a veces van lentos. Ahora el launcher
puede bajarlos de tu CDN y dejar Mojang **de respaldo** (si tu CDN falla, usa
Mojang solo, sin romper nada).

**Cómo activarlo (no hay que subir nada a mano):**

1. En Cloudflare, crea un **Worker** o una **regla de redirección cacheada** que
   apunte a `https://resources.download.minecraft.net`. La forma más simple es
   un Worker:

   ```js
   export default {
     async fetch(request) {
       const url = new URL(request.url);
       const target = 'https://resources.download.minecraft.net' + url.pathname;
       // Cloudflare cachea la respuesta; la primera vez la trae de Mojang,
       // las siguientes salen del borde (rápido).
       return fetch(target, { cf: { cacheEverything: true, cacheTtl: 2592000 } });
     }
   };
   ```

   Publícalo en un dominio tuyo, p. ej. `https://mc-assets.carlitossg.com`.

2. En el backend (Pterodactyl o `.env`), agrega:

   ```
   ASSETS_CDN_BASE=https://mc-assets.carlitossg.com
   ```

3. Listo. El launcher lee esto de `/api/config` al abrir una instancia y baja
   los assets de tu dominio. Los archivos son content-addressed (nombre = hash),
   así que Cloudflare los cachea para siempre sin riesgo.

No necesita R2 para esto: Cloudflare cachea los assets de Mojang bajo demanda.

---

## 2. Cloudflare delante de R2 (mods más rápidos y sin gastar tu VPS)

Tus mods ya se sirven por R2 cuando está configurado (`downloadUrl` en el
manifiesto). Para que además los cachee Cloudflare:

1. En Cloudflare R2, al bucket dale **"Connect Domain"** y pon un subdominio
   tuyo, p. ej. `https://cdn.carlitossg.com`.
2. Los objetos ya se suben con `Cache-Control: public, max-age=31536000,
   immutable` (lo hace el backend), así que Cloudflare los cachea para siempre.
   Como cada objeto se nombra por su `sha1`, nunca cambia: es seguro.
3. No hay que tocar código. A partir de ahí, las descargas repetidas de un mod
   salen del borde de Cloudflare y no tocan tu VPS.

---

## 3. Ofuscar tus mods (ProGuard)

Archivo listo: **`docs/mods-proguard.pro`**. Ofusca el código interno de cada
mod (clases/métodos privados) y deja intacto lo que Fabric necesita por nombre
(entrypoints, mixins, `fabric.mod.json`). Adentro está el snippet de
`build.gradle` para Fabric Loom. Cambia `com.carlitossg.**` por tu paquete real.

No es blindaje perfecto (el bytecode se puede decompilar), pero sube mucho el
costo de robarte el código. Combínalo con la **marca de agua por jugador** del
backend para rastrear quién filtró algo.

---

## 4. Blindar el launcher (bytenode) — EXPERIMENTAL

Script: **`scripts/protect-launcher.js`**. Compila el proceso principal a
bytecode V8 (`.jsc`), así nadie puede leer cómo el launcher descifra los
archivos de las instancias.

Está **apagado por defecto** porque el bytecode depende de la versión exacta de
Electron y hay que probarlo en tu Windows antes de publicar. Pasos:

```bash
npm i -D bytenode
# copia el proyecto a una carpeta de build (sin node_modules de más)
npx electron scripts/protect-launcher.js <carpeta-copia>
# empaqueta esa carpeta con electron-builder
```

Pruébalo en tu PC: abre el launcher empaquetado y revisa que todo funcione
(login, jugar, ajustes). Si algo no arranca, saca `src/preload` de la lista en
el script y vuelve a probar.

---

## 5. Parches delta (zstd) — pendiente, necesita decisión tuya

La idea: cuando un mod pasa de la v1.4 a la v1.5, bajar solo la diferencia en
vez del archivo entero. **Esto es lo único de la lista que no dejé hecho**, y es
honesto decir por qué:

- `zstd --patch-from` (lo que genera los parches) necesita el **binario de zstd**
  tanto en el backend como empaquetado en el launcher de cada jugador. No hay una
  versión en JavaScript puro confiable.
- Habría que: (a) bundlear `zstd.exe` (~1 MB) en el launcher, (b) generar los
  parches en el backend cada vez que subes una versión nueva, (c) que el cliente
  decida cuándo un parche es más chico que bajar el archivo entero.

Mi recomendación: **no hace falta todavía.** Con lo que ya quedó hecho
(reutilizar conexiones + varias conexiones por archivo + R2/Cloudflare + bajar
solo los archivos nuevos), las actualizaciones ya bajan mucho menos y más
rápido. Los parches delta valen la pena cuando tengas cientos de jugadores
actualizando mods pesados muy seguido.

Si lo quieres igual, dime y lo armo bundleando `zstd` y agregando la generación
de parches en el backend (es una tanda aparte porque toca empaquetar un binario).
