// Configuración base de SG-Client — un solo lugar para todo lo que cambia
// entre marcas/servidores. Ojo: este archivo NO es secreto (va dentro del
// instalador), así que acá nunca van contraseñas ni tokens.

module.exports = {
  APP_NAME: 'SG-Client',

  // "Application (client) ID" de la app registrada en Azure Portal (ver README,
  // "Login de Microsoft"). Es público por diseño (public client + PKCE).
  MS_CLIENT_ID: '816bdece-6741-4e5e-aefb-c1153e8df64c',

  // "consumers" = solo cuentas personales de Microsoft (lo normal para launchers).
  MS_AUTHORITY: 'https://login.microsoftonline.com/consumers',

  // Scopes necesarios para el flujo de autenticación de Xbox Live / Minecraft.
  MS_SCOPE: 'XboxLive.signin offline_access',

  // URL base del backend (instancias, permisos, whitelist, librerías).
  // Recomendado: ponerlo detrás de HTTPS (Cloudflare Tunnel / Caddy) y cambiar
  // esto a https://... — así el token de sesión no viaja en texto plano.
  API_BASE_URL: 'http://nia.boxmine.xyz:4206',

  // Client ID de la app en el Discord Developer Portal. El NOMBRE de esa app
  // es lo que sale en "Jugando a ..." en Discord, así que conviene crear una
  // app nueva llamada "SG-Client" y pegar su ID acá.
  DISCORD_CLIENT_ID: '1567351015202885692',

  // Repo público donde se publican los releases (instaladores + latest*.yml).
  // Lo usan electron-builder.js (publish) y el updater de macOS.
  UPDATE_REPO_OWNER: 'MinecraftFacricModsSG',
  UPDATE_REPO_NAME: 'SG-Client-Releases'
};
