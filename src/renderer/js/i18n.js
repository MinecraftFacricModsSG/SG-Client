// Español / English para SG-Client.
//
// El texto de la interfaz está escrito en inglés (en el HTML y en el JS). Este
// archivo lo traduce al español en vivo: recorre el DOM y, con un
// MutationObserver, también todo lo que se agrega después (listas, toasts,
// errores que vienen del proceso principal o del backend).
//
// - Solo se traducen coincidencias EXACTAS (o los patrones de abajo), así que
//   nombres de instancias, mods o descripciones nunca se tocan.
// - Para textos nuevos con datos adentro, usar i18n.t('Texto {var}', { var }).
// - El idioma sale de Ajustes (auto = el del sistema). Se guarda una copia en
//   localStorage para poder traducir antes del primer pintado.

(function () {
  const ES = {
    'This account does not have permission to play this instance.':'Esta cuenta no tiene permiso para jugar esta instancia.','Account session ended before launch.':'La sesión de la cuenta terminó antes de iniciar.','Preparing shared game files…':'Preparando archivos compartidos…','Checks connectivity, not account ownership.':'Comprueba la conexión, no la propiedad de la cuenta.','Save a local ZIP of recent, redacted logs. Review it before sharing.':'Guarda un ZIP local de logs recientes con datos sensibles ocultados. Revísalo antes de compartirlo.','Copies OS, CPU, RAM, GPU and launcher version.':'Copia sistema operativo, CPU, RAM, GPU y versión del launcher.','Local log folder.':'Carpeta local de logs.','Local game files.':'Archivos locales del juego.','Independent Minecraft launcher. Not an official Minecraft product or approved by Mojang or Microsoft.':'Launcher independiente de Minecraft. No es un producto oficial ni aprobado por Mojang o Microsoft.',
    'Accounts':'Cuentas','Switch account':'Cambiar cuenta','Add another account':'Agregar otra cuenta','Active account':'Cuenta activa','Saved accounts':'Cuentas guardadas','Remove account':'Eliminar cuenta','Use account':'Usar cuenta','Running instances':'Instancias en ejecución','Running':'En juego','Play as':'Jugar como','Help & feedback':'Ayuda y soporte','Help':'Ayuda','About':'Acerca de','Terms of service':'Términos del servicio','Privacy policy':'Política de privacidad','Connection test':'Prueba de conexión','Test connections':'Probar conexiones','Save logs':'Guardar logs','Copy system information':'Copiar información del sistema','Open launcher logs':'Abrir logs del launcher','Open instance folder':'Abrir carpeta de instancia','No instances running':'No hay instancias en ejecución','Starting game…':'Iniciando juego…','No account saved':'No hay cuentas guardadas','Playing now':'Jugando ahora','Account ready':'Cuenta lista','Connecting…':'Conectando…','Connection failed':'Error de conexión','Reachable':'Accesible','Stop game':'Cerrar juego','Support diagnostics':'Diagnóstico de soporte','Secure account storage is unavailable on this computer.':'El almacenamiento seguro de cuentas no está disponible en este equipo.','Close games using this account before removing it.':'Cierra los juegos que usan esta cuenta antes de eliminarla.','An account operation is already in progress.':'Ya hay una operación de cuenta en curso.','Open website':'Abrir página web','Third-party licenses':'Licencias de terceros','Report a problem':'Reportar un problema','Account not found.':'Cuenta no encontrada.',

    // --- Generales ---
    'Cancel': 'Cancelar', 'Confirm': 'Confirmar', 'Are you sure?': '¿Seguro?', 'OK': 'Aceptar', 'Close': 'Cerrar',
    'Save': 'Guardar', 'Save changes': 'Guardar cambios', 'Delete': 'Borrar', 'Edit': 'Editar', 'Remove': 'Quitar',
    'Add': 'Agregar', 'Upload': 'Subir', 'Open': 'Abrir', 'Open folder': 'Abrir carpeta', 'Copy': 'Copiar', 'Rename': 'Renombrar',
    'Reset': 'Restablecer', 'Use': 'Usar', 'Done': 'Listo', 'Load more': 'Cargar más', 'Clear': 'Limpiar', 'Details': 'Detalles',
    'Name': 'Nombre', 'Version': 'Versión', 'Version (optional)': 'Versión (opcional)', 'Icon': 'Ícono', 'Preview': 'Vista previa',
    'Home': 'Inicio', 'Settings': 'Ajustes', 'Skins': 'Skins', 'Screenshots': 'Capturas', 'Analytics': 'Analíticas',
    'Minimize': 'Minimizar', 'Maximize': 'Maximizar', 'Dismiss': 'Cerrar aviso', 'Sort': 'Ordenar', 'Sort by': 'Ordenar por',
    'Range': 'Rango', 'Language': 'Idioma', 'English': 'English', 'Español': 'Español', 'Enter': 'Entrar', 'Escape': 'Salir',
    '(optional)': '(opcional)', 'just now': 'justo ahora', 'less than a minute': 'menos de un minuto', 'this instance': 'esta instancia',
    'Starting…': 'Iniciando…', 'Preparing…': 'Preparando…', 'Checking…': 'Revisando…', 'Calculating…': 'Calculando…',
    'Applying…': 'Aplicando…', 'Installing…': 'Instalando…', 'Moving files…': 'Moviendo archivos…', 'Browse…': 'Examinar…',
    'Unauthorized': 'Sin acceso', 'Kick': 'Kick', 'Twitch': 'Twitch', 'Fabric': 'Fabric', 'Vanilla': 'Vanilla', 'SG-Client': 'SG-Client',

    'Update SG-Client to play Forge or NeoForge instances.': 'Actualiza SG-Client para jugar instancias Forge o NeoForge.',
    'Could not create an SG-Client session. Try again.': 'No se pudo crear la sesión de SG-Client. Inténtalo de nuevo.',
    'Mod loader': 'Cargador de mods', 'Loader version': 'Versión del loader', 'Choose a version': 'Elige una versión', 'Choose a loader version.': 'Elige una versión del loader.',
    'Installing Forge...': 'Instalando Forge...', 'Installing NeoForge...': 'Instalando NeoForge...',
    // --- Login / sesión ---
    'The SG-Client server did not return a valid session. Please try again.': 'El servidor de SG-Client no devolvió una sesión válida. Inténtalo de nuevo.',
    'Microsoft returned an invalid authentication response.': 'Microsoft devolvió una respuesta de autenticación inválida.',
    'Xbox Live returned an invalid authentication response.': 'Xbox Live devolvió una respuesta de autenticación inválida.',
    'XSTS returned an invalid authentication response.': 'XSTS devolvió una respuesta de autenticación inválida.',
    'Minecraft Services returned an invalid authentication response.': 'Minecraft devolvió una respuesta de autenticación inválida.',
    'Minecraft Services returned an invalid profile.': 'Minecraft devolvió un perfil inválido.',
    'Sign in with Microsoft': 'Iniciar sesión con Microsoft',
    'Finish signing in in your browser…': 'Termina de iniciar sesión en tu navegador…',
    'Cancel sign-in': 'Cancelar inicio de sesión',
    'Copies hardware, game settings and last instance as Markdown for Discord.':'Copia el hardware, los ajustes del juego y la última instancia en formato Markdown para Discord.','System information copied.':'Información del sistema copiada.',
    'Hardware compatibility':'Compatibilidad del equipo','Compares the original and native hardware identity without displaying it.':'Compara la identidad anterior y la nativa sin mostrarla.','Check compatibility':'Comprobar compatibilidad','Hardware identity matches.':'La identidad del equipo coincide.','Hardware identity differs. Original identity is preserved.':'La identidad no coincide. Se conserva la identidad anterior.',
    'Retry saved session': 'Reintentar con la sesión guardada',
    'Retry': 'Reintentar', 'Copy error': 'Copiar error', 'Dismiss': 'Cerrar',
    'Signing in…': 'Iniciando sesión…',
    'Your instances, your mods, one Play button. Sign in with the Microsoft account that owns Minecraft: Java Edition.': 'Tus instancias, tus mods, un solo botón de Jugar. Inicia sesión con la cuenta de Microsoft que tiene Minecraft: Java Edition.',
    'The sign-in page opens in your browser. SG-Client never sees your password.': 'La página de inicio de sesión se abre en tu navegador. SG-Client nunca ve tu contraseña.',
    'Could not sign in.': 'No se pudo iniciar sesión.',
    'Login cancelled.': 'Inicio de sesión cancelado.',
    'Login timed out — nothing came back after 5 minutes.': 'El inicio de sesión expiró: no llegó respuesta en 5 minutos.',
    'Could not reach Microsoft / Minecraft servers. Check your connection and retry.': 'No se pudo conectar con los servidores de Microsoft / Minecraft. Revisa tu conexión y reintenta.',
    'Your Microsoft session expired, sign in again.': 'Tu sesión de Microsoft expiró, vuelve a iniciar sesión.',
    'This Microsoft account does not own Minecraft: Java Edition.': 'Esta cuenta de Microsoft no tiene Minecraft: Java Edition.',
    'This Microsoft account does not have an Xbox profile yet (create one at xbox.com).': 'Esta cuenta de Microsoft todavía no tiene perfil de Xbox (créalo en xbox.com).',
    'This account belongs to a minor and needs to be part of a Microsoft family group.': 'Esta cuenta es de un menor y tiene que estar en un grupo familiar de Microsoft.',
    'Xbox Live authentication failed.': 'Falló la autenticación con Xbox Live.',
    'XSTS authentication failed.': 'Falló la autenticación XSTS.',
    'Could not fetch the Minecraft profile.': 'No se pudo obtener el perfil de Minecraft.',
    'You are not signed in.': 'No iniciaste sesión.',
    'You need to sign in with your Microsoft account to play.': 'Tienes que iniciar sesión con tu cuenta de Microsoft para jugar.',
    'You need to be signed in with a real Microsoft account to do this.': 'Para esto tienes que iniciar sesión con una cuenta real de Microsoft.',
    'Sign out': 'Cerrar sesión', 'Signed out': 'Sesión cerrada', 'Log Out': 'Cerrar sesión',
    'Account Banned': 'Cuenta baneada',
    'This account has been banned from SG-Client and cannot sign in.': 'Esta cuenta fue baneada de SG-Client y no puede iniciar sesión.',
    'This account has been banned.': 'Esta cuenta fue baneada.',
    'Your session was ended: this account was banned.': 'Se cerró tu sesión: esta cuenta fue baneada.',
    'You are currently logged in as': 'Iniciaste sesión como',
    'Membership to instances is restricted at this moment. If you are anticipating participation in an event, kindly provide your Minecraft username to the event organizer via the appropriate Discord channel.': 'Por ahora el acceso a las instancias está restringido. Si vas a participar en un evento, pásale tu usuario de Minecraft al organizador por el canal de Discord correspondiente.',

    // --- Inicio ---
    'Welcome,': 'Hola,', 'Your Minecraft instances': 'Tus instancias de Minecraft', 'Search instances…': 'Buscar instancias…',
    'Available instances': 'Instancias disponibles', 'Instances you manage': 'Instancias que administras', 'Archived instances': 'Instancias archivadas',
    'Archived': 'Archivada', 'Manage only': 'Solo administrar', 'New instance': 'Nueva instancia',
    'No instances yet. Create the first one with the "+" button on the sidebar.': 'Todavía no hay instancias. Crea la primera con el botón "+" de la barra lateral.',
    'You can manage files/whitelist here, but you\'re not whitelisted to play them.': 'Aquí puedes administrar archivos/whitelist, pero no estás en la whitelist para jugarlas.',
    '1 player online': '1 jugador conectado',
    'Report a problem': 'Reportar un problema',
    'LIVE': 'EN VIVO', 'Watch': 'Ver',
    'Carlitos_sg is live': 'Carlitos_sg está en vivo',
    '{name} is live': '{name} está en vivo',
    '{name} is live on {platform}': '{name} está en vivo en {platform}',
    'Watch on {platform}': 'Ver en {platform}',
    '{n} watching': '{n} viendo',
    'offline': 'apagado',

    // --- Jugar ---
    'Play': 'Jugar', 'Playing': 'Jugando', 'Stop': 'Detener', 'Force Minecraft to close': 'Forzar el cierre de Minecraft',
    'Stop Minecraft?': '¿Cerrar Minecraft?',
    'Minecraft will close right away. Anything not saved in your world may be lost.': 'Minecraft se va a cerrar al instante. Lo que no esté guardado en tu mundo se puede perder.',
    'Could not stop the game.': 'No se pudo cerrar el juego.',
    'Join Discord': 'Entrar al Discord', 'What\'s new': 'Novedades', 'Minecraft closed.': 'Minecraft se cerró.',
    'Minecraft was stopped.': 'Minecraft se detuvo.', 'Minecraft crashed': 'Minecraft crasheó',
    'View log': 'Ver log', 'View crash log': 'Ver crash log',
    'Crash report sent to the staff.': 'Se envió el reporte del crash al staff.',
    'This instance is already running or starting.': 'Esta instancia ya está abierta o arrancando.',
    'This instance is not running.': 'Esta instancia no está abierta.',
    'Instance not found.': 'No se encontró la instancia.', 'The instance does not exist.': 'La instancia no existe.',
    'Invalid instance.': 'Instancia inválida.',
    'This instance does not have a Minecraft version configured.': 'Esta instancia no tiene una versión de Minecraft configurada.',
    'There is no log saved for this instance yet.': 'Todavía no hay log guardado para esta instancia.',
    'There is no crash report saved for this instance yet.': 'Todavía no hay crash report guardado para esta instancia.',
    'Close the instance before repairing it.': 'Cierra la instancia antes de repararla.',
    'Checking server…': 'Revisando el servidor…', 'Server offline': 'Servidor apagado', 'Join server': 'Entrar al server',
    'Join this server as soon as the game opens': 'Entrar a este servidor apenas abra el juego',
    '{online} / {max} players online': '{online} / {max} jugadores conectados',
    'Update driver': 'Actualizar driver',
    'Your graphics driver is not installed. Minecraft will run very badly or not at all.': 'El driver de tu tarjeta gráfica no está instalado. Minecraft va a andar muy mal o no va a abrir.',
    'Your {gpu} driver is {months} months old. Updating it usually fixes crashes and black screens.': 'El driver de tu {gpu} tiene {months} meses. Actualizarlo suele arreglar crashes y pantallas negras.',
    'First download: {size}': 'Primera descarga: {size}',
    'Update ready: {n} new files ({size})': 'Actualización lista: {n} archivos nuevos ({size})',

    // --- Progreso de lanzamiento ---
    'Checking Minecraft client...': 'Revisando el cliente de Minecraft...', 'Preparing Java...': 'Preparando Java...',
    'Resolving libraries...': 'Resolviendo librerías...', 'Resolving assets...': 'Resolviendo assets...',
    'Checking instance files...': 'Revisando archivos de la instancia...', 'Verifying instance files...': 'Verificando archivos de la instancia...',
    'Checking Java installation...': 'Revisando Java...', 'Extracting natives...': 'Extrayendo nativos...',
    'Preparing files...': 'Preparando archivos...', 'Launching Minecraft...': 'Abriendo Minecraft...', 'Starting Minecraft...': 'Abriendo Minecraft...',
    'This Minecraft version has no client download.': 'Esta versión de Minecraft no tiene descarga del cliente.',
    'Could not fetch the Minecraft version manifest (are you offline?).': 'No se pudo obtener la lista de versiones de Minecraft (¿estás sin internet?).',
    'Could not fetch the asset index.': 'No se pudo obtener el índice de assets.',
    'The asset index arrived corrupted.': 'El índice de assets llegó dañado.',
    'Invalid asset index in the version JSON.': 'Índice de assets inválido en el JSON de la versión.',
    'Could not fetch the Fabric profile for that version combination.': 'No se pudo obtener el perfil de Fabric para esa combinación de versiones.',
    'Fabric returned an invalid profile.': 'Fabric devolvió un perfil inválido.',
    'The Java runtime manifest arrived corrupted.': 'El manifiesto de Java llegó dañado.',
    'The Java runtime was downloaded but its executable is missing.': 'Java se descargó pero falta su ejecutable.',

    // --- Formulario de instancia ---
    'Create instance': 'Crear instancia', 'Edit instance': 'Editar instancia', 'Display name *': 'Nombre visible *',
    'E.g: Instance Name': 'Ej: Nombre de la instancia', 'Description *': 'Descripción *', 'Briefly describe the instance': 'Describe brevemente la instancia',
    'Minecraft version *': 'Versión de Minecraft *', 'Minecraft version': 'Versión de Minecraft', 'Fabric Loader version': 'Versión de Fabric Loader',
    'Thumbnail (16:9)': 'Miniatura (16:9)', 'Upload icon': 'Subir ícono', 'Upload thumbnail': 'Subir miniatura', 'Public': 'Pública',
    'Changelog / patch notes': 'Novedades / notas del parche', '(optional — shown on the Play screen)': '(opcional — se muestra en la pantalla de Jugar)',
    'E.g: Added new boss fight, fixed lag near spawn...': 'Ej: Nuevo jefe, arreglado el lag cerca del spawn...',
    'Discord invite link': 'Link de invitación de Discord',
    'Minecraft server': 'Servidor de Minecraft', '(optional — host or host:port)': '(opcional — host o host:puerto)',
    'Join this server automatically when pressing Play': 'Entrar a este servidor automáticamente al darle a Jugar',
    'Show Discord Rich Presence while playing this instance': 'Mostrar la actividad en Discord mientras se juega esta instancia',
    'Details line': 'Línea de detalles', 'State line': 'Línea de estado', 'Playing {instance}': 'Jugando {instance}',
    'anywhere to insert this instance\'s name. Leave blank to use the defaults shown above.': 'en cualquier parte para poner el nombre de la instancia. Déjalo vacío para usar los de arriba.',
    'Could not save the instance.': 'No se pudo guardar la instancia.', 'Name, description and Minecraft version are required.': 'El nombre, la descripción y la versión de Minecraft son obligatorios.',
    'Invalid server address (use host or host:port).': 'Dirección de servidor inválida (usa host o host:puerto).',
    'Instance created': 'Instancia creada', 'Instance updated': 'Instancia actualizada', 'Instance deleted': 'Instancia borrada', 'Instance cloned': 'Instancia clonada',
    'Delete this instance? This cannot be undone.': '¿Borrar esta instancia? No se puede deshacer.',
    'Edit details': 'Editar detalles', 'Edit files': 'Editar archivos', 'Edit whitelist': 'Editar whitelist', 'Instance permissions': 'Permisos de la instancia',
    'Clone instance': 'Clonar instancia', 'Delete instance': 'Borrar instancia', 'Open instance folder': 'Abrir carpeta de la instancia',
    'Repair': 'Reparar', 'Repair instance': 'Reparar instancia', 'Could not repair the instance': 'No se pudo reparar la instancia',
    'Instance repaired — next launch will re-download everything': 'Instancia reparada: en el próximo arranque se vuelve a bajar todo',

    // --- Permisos / baneos / whitelist / auditoría ---
    'Global permissions': 'Permisos globales', 'Who can manage instances, libraries and users': 'Quién puede administrar instancias, librerías y usuarios',
    'Add permission': 'Agregar permiso', 'Minecraft username': 'Usuario de Minecraft', 'Permission type': 'Tipo de permiso', 'Permission': 'Permiso',
    'Admin': 'Admin', 'Admin (full access)': 'Admin (acceso total)', 'Library Admin': 'Admin de librerías', 'Library Admin (upload files anywhere)': 'Admin de librerías (subir archivos en todas partes)',
    'Whitelist Management': 'Gestión de whitelist', 'Whitelist Management (add/remove players)': 'Gestión de whitelist (agregar/quitar jugadores)',
    'Create Instance': 'Crear instancias', 'Delete Instance': 'Borrar instancias',
    'Whitelist Management lets someone add/remove players from any instance\'s whitelist — it doesn\'t give them access to play those instances themselves.': 'La gestión de whitelist permite agregar/quitar jugadores de la whitelist de cualquier instancia, pero no le da acceso para jugarlas.',
    'Remove permission': 'Quitar permiso', 'Remove this permission?': '¿Quitar este permiso?', 'Permission removed': 'Permiso quitado',
    'Could not load permissions.': 'No se pudieron cargar los permisos.', 'Registered users': 'Usuarios registrados', 'Admins': 'Admins', 'Playing now': 'Jugando ahora',
    'Blacklist': 'Lista negra', 'Accounts banned from signing in at all': 'Cuentas que no pueden iniciar sesión', 'Ban': 'Banear', 'Ban a user': 'Banear a un usuario',
    'Reason': 'Motivo', 'E.g: Cheating, toxicity, chargeback...': 'Ej: Trampas, toxicidad, contracargo...', '(optional, shown to nobody but admins)': '(opcional, solo lo ven los admins)',
    'Banned users can\'t sign in at all, even if they\'d otherwise be whitelisted somewhere.': 'Los usuarios baneados no pueden iniciar sesión, aunque estén en alguna whitelist.',
    'Banned by': 'Baneado por', 'Unban': 'Desbanear', 'Unban this user?': '¿Desbanear a este usuario?', 'User unbanned': 'Usuario desbaneado', 'Remove ban': 'Quitar ban',
    'No banned users.': 'No hay usuarios baneados.', 'Could not load the blacklist.': 'No se pudo cargar la lista negra.',
    'Audit log': 'Registro de actividad', 'Who did what, and when — bans and permission changes': 'Quién hizo qué y cuándo: baneos y cambios de permisos',
    'When': 'Cuándo', 'Who': 'Quién', 'Action': 'Acción', 'Target': 'Objetivo', 'No activity logged yet.': 'Todavía no hay actividad registrada.', 'Could not load the audit log.': 'No se pudo cargar el registro.',
    'Whitelist': 'Whitelist', 'Add a player': 'Agregar jugador', 'Username': 'Usuario', 'User': 'Usuario', 'Add all': 'Agregar todos',
    'Add several players at once (CSV)': 'Agregar varios jugadores a la vez (CSV)', 'Import CSV…': 'Importar CSV…',
    'One nick per line, or separated by commas: Notch, jeb_, Dinnerbone...': 'Un nick por línea, o separados por comas: Notch, jeb_, Dinnerbone...',
    'Add at least one nick first.': 'Agrega al menos un nick primero.', 'Added to whitelist': 'Agregado a la whitelist',
    'Remove from whitelist': 'Quitar de la whitelist', 'Remove this player from the whitelist?': '¿Quitar a este jugador de la whitelist?',
    'Removed from the whitelist': 'Quitado de la whitelist', 'Removed from whitelist': 'Quitado de la whitelist', 'Could not load the whitelist.': 'No se pudo cargar la whitelist.',
    'Enter a Minecraft username.': 'Escribe un usuario de Minecraft.', 'That is not a valid Minecraft username.': 'Ese no es un usuario de Minecraft válido.',
    'Usernames are 1–16 letters, numbers or underscores.': 'Los usuarios tienen de 1 a 16 letras, números o guiones bajos.',
    'Grant a permission (only for this instance)': 'Dar un permiso (solo en esta instancia)', 'Remove this instance permission?': '¿Quitar este permiso de la instancia?',
    'No instance-specific permissions yet.': 'Todavía no hay permisos solo de esta instancia.',
    'You do not have permission to do this.': 'No tienes permiso para hacer esto.',
    'E.g: Carlitos_sg': 'Ej: Carlitos_sg',

    // --- Archivos / librerías ---
    'Global Files': 'Archivos globales', 'Available to every instance': 'Disponibles para todas las instancias',
    'Mods, resource packs, shaders and config specific to this instance': 'Mods, resource packs, shaders y configs de esta instancia',
    'Upload file(s)': 'Subir archivo(s)', 'Upload file': 'Subir archivo', 'Upload files': 'Subir archivos', 'Copy from another instance': 'Copiar de otra instancia',
    'Copy files from another instance': 'Copiar archivos de otra instancia', 'Source instance': 'Instancia de origen',
    'Copies ALL mods/resources/shaders/config from that instance into this one. Files already here aren\'t checked for duplicates.': 'Copia TODOS los mods/recursos/shaders/configs de esa instancia a esta. No revisa duplicados con lo que ya hay.',
    'Mods': 'Mods', 'Resource Packs': 'Resource packs', 'Shaders': 'Shaders', 'Config': 'Configs', 'Extra': 'Extra',
    'Search mods…': 'Buscar mods…', 'Search files…': 'Buscar archivos…', 'Sort: Name': 'Orden: nombre', 'Sort: Recently updated': 'Orden: actualizados', 'Sort: Largest': 'Orden: más pesados',
    'Select all': 'Seleccionar todo', 'Deselect all': 'Deseleccionar todo', 'Delete selected': 'Borrar seleccionados', '0 selected': '0 seleccionados',
    'Duplicate': 'Duplicado', 'Folder': 'Carpeta', 'Auto-enabled': 'Se activa solo',
    'Another file in this list is the same mod. Two versions of one mod usually crash the game.': 'Otro archivo de esta lista es el mismo mod. Dos versiones de un mismo mod suelen crashear el juego.',
    'Update with a new file': 'Actualizar con un archivo nuevo', 'Previous version': 'Versión anterior',
    'mods': 'mods', 'mod': 'mod', 'resource packs': 'resource packs', 'resource pack': 'resource pack', 'shaders': 'shaders', 'shader pack': 'shader pack',
    'Drop files here': 'Suelta archivos aquí', 'Drop files to upload or update': 'Suelta archivos para subir o actualizar',
    'Click or drop file(s) here': 'Haz clic o suelta archivo(s) aquí', 'Click or drop a folder here': 'Haz clic o suelta una carpeta aquí',
    'Click or drop a file here to replace it': 'Haz clic o suelta un archivo aquí para reemplazarlo', 'Click to choose a folder': 'Haz clic para elegir una carpeta',
    'Choose files': 'Elegir archivos', 'Choose folder': 'Elegir carpeta', 'or choose them manually': 'o elígelos a mano',
    'Pick files, or an entire folder — nested structure is kept automatically': 'Elige archivos o una carpeta entera; las subcarpetas se mantienen solas',
    'No files chosen yet.': 'Todavía no elegiste archivos.', 'Choose at least one file or folder first.': 'Elige al menos un archivo o carpeta primero.',
    'Those files are not supported here (use .jar, .zip, .json, .toml...).': 'Esos archivos no se aceptan aquí (usa .jar, .zip, .json, .toml...).',
    'Enable automatically when the instance launches': 'Activar automáticamente al abrir la instancia',
    'Update the name/version, or drop a new file to replace it — no need to delete and re-upload.': 'Cambia el nombre/versión, o suelta un archivo nuevo para reemplazarlo; no hace falta borrar y volver a subir.',
    'Looks like an update of': 'Parece una actualización de', 'Update for': 'Actualización de', 'older than current': 'más viejo que el actual',
    '⚠ The new file is older than the current one.': '⚠ El archivo nuevo es más viejo que el actual.',
    'That is exactly the same file that is already uploaded.': 'Es exactamente el mismo archivo que ya está subido.',
    'This is the same file that is already uploaded.': 'Es el mismo archivo que ya está subido.',
    'Different mod': 'Mod distinto', 'Older version': 'Versión más vieja', 'Replace anyway': 'Reemplazar igual',
    'Could not load libraries.': 'No se pudieron cargar los archivos.', 'Could not update the file': 'No se pudo actualizar el archivo', 'Could not update the file.': 'No se pudo actualizar el archivo.',
    'Could not delete the files': 'No se pudieron borrar los archivos', 'Upload failed': 'Falló la subida', 'File updated': 'Archivo actualizado', 'File deleted': 'Archivo borrado',
    'Updated': 'Actualizado', 'Libraries': 'Librerías', 'No matches.': 'Sin resultados.', 'No files yet.': 'Todavía no hay archivos.',
    'Upload config files': 'Subir archivos de config', 'Folder path (leave empty for the config/ root)': 'Ruta de carpeta (vacío = raíz de config/)',
    'Only place these if the player doesn\'t already have them (don\'t overwrite their changes)': 'Ponerlos solo si el jugador no los tiene (no pisar sus cambios)',
    'Files here go straight in the instance\'s root folder — not inside config/. Use this for things like options.txt or servers.dat.': 'Estos archivos van directo a la carpeta raíz de la instancia, no dentro de config/. Úsalo para cosas como options.txt o servers.dat.',
    'Select a file on the left to view or edit it.': 'Elige un archivo a la izquierda para verlo o editarlo.',
    'This file type can\'t be previewed here — you can still delete or replace it by uploading a new version with the same name.': 'Este tipo de archivo no se puede previsualizar aquí; igual puedes borrarlo o reemplazarlo subiendo una versión nueva con el mismo nombre.',
    'Delete this file?': '¿Borrar este archivo?', 'Delete file': 'Borrar archivo', 'Delete folder': 'Borrar carpeta', 'Delete this folder': 'Borrar esta carpeta',
    'Edit file': 'Editar archivo', 'File saved': 'Archivo guardado', 'Could not load config files.': 'No se pudieron cargar los archivos de config.',
    'All instance files are always encrypted at rest — there\'s nothing to toggle here anymore.': 'Todos los archivos de la instancia se guardan siempre cifrados; aquí ya no hay nada que activar.',
    'Browse Modrinth': 'Buscar en Modrinth', 'Check for updates': 'Buscar actualizaciones', 'Update all': 'Actualizar todo',
    'Search Modrinth…': 'Buscar en Modrinth…', 'Relevance': 'Relevancia', 'Most downloaded': 'Más descargados', 'Recently updated': 'Actualizados hace poco', 'Newest': 'Más nuevos',
    'Install': 'Instalar', 'Installed': 'Instalado', 'Could not install it.': 'No se pudo instalar.', 'Nothing found for this version.': 'No se encontró nada para esta versión.',
    'Browse Modrinth: {what}': 'Modrinth: {what}', 'by {author}': 'de {author}', '{n} downloads': '{n} descargas',
    'Installed {name} {version}': 'Instalado {name} {version}', 'Installed {name} {version} (+ {deps})': 'Instalado {name} {version} (+ {deps})',
    'Could not check for updates.': 'No se pudo buscar actualizaciones.', 'Everything is up to date.': 'Todo está al día.',
    '1 update available on Modrinth': '1 actualización disponible en Modrinth', '{n} updates available on Modrinth': '{n} actualizaciones disponibles en Modrinth',
    'Updating {i} of {n}…': 'Actualizando {i} de {n}…', '{n} file(s) updated': '{n} archivo(s) actualizado(s)', 'Update from Modrinth': 'Actualizar desde Modrinth',
    'That project is already in this list.': 'Ese proyecto ya está en esta lista.', 'That version has no file.': 'Esa versión no tiene archivo.',
    'Modrinth took too long to answer.': 'Modrinth tardó demasiado en responder.', 'Modrinth is rate limiting us, try again in a minute.': 'Modrinth nos está limitando, intenta en un minuto.',
    'Unexpected download host.': 'Servidor de descarga inesperado.',
    'Heads up about the mods you just uploaded': 'Ojo con los mods que acabas de subir',
    'They were uploaded anyway — this is just a warning.': 'Se subieron igual, esto es solo un aviso.',
    'Got it': 'Entendido', 'Mod check': 'Revisión de mods',
    'This mod is server-side only — it won\'t do anything on the client.': 'Este mod es solo de servidor; en el cliente no hace nada.',
    'This looks like a {loader} mod, but the instance is {expected}.': 'Esto parece un mod de {loader}, pero la instancia es {expected}.',
    'This mod targets Minecraft {need}, but the instance is {have}.': 'Este mod es para Minecraft {need}, pero la instancia es {have}.',
    'Needs Fabric API, which isn\'t in this instance.': 'Necesita Fabric API, que no está en esta instancia.',
    'Needs "{dep}", which isn\'t in this instance.': 'Necesita "{dep}", que no está en esta instancia.',

    // --- Ajustes ---
    'Applies to every instance on this computer': 'Aplica a todas las instancias de esta PC', 'Save settings': 'Guardar ajustes', 'Settings saved': 'Ajustes guardados',
    'Could not load settings.': 'No se pudieron cargar los ajustes.', 'Could not save settings.': 'No se pudieron guardar los ajustes.',
    'Memory': 'Memoria', 'How much RAM Minecraft can use': 'Cuánta RAM puede usar Minecraft', 'Maximum memory': 'Memoria máxima', 'Minimum (MiB)': 'Mínima (MiB)', 'Maximum (MiB)': 'Máxima (MiB)',
    'Minimum memory cannot be higher than maximum.': 'La memoria mínima no puede ser mayor que la máxima.',
    'Java': 'Java', 'Java mode': 'Modo de Java', 'Automatic': 'Automático', 'Custom': 'Personalizado',
    'Automatic downloads the exact Java each Minecraft version needs': 'Automático baja el Java exacto que necesita cada versión de Minecraft',
    'Path to java / javaw.exe': 'Ruta a java / javaw.exe', 'Choose a Java executable, or switch Java back to Automatic.': 'Elige un ejecutable de Java, o vuelve Java a Automático.',
    'That file is not a working Java executable.': 'Ese archivo no es un Java que funcione.', 'Java did not respond.': 'Java no respondió.', 'File not found.': 'No se encontró el archivo.',
    'Nothing downloaded yet. The right Java is fetched the first time you press Play.': 'Todavía no se bajó nada. El Java correcto se baja la primera vez que le das a Jugar.',
    'Game window': 'Ventana del juego', 'Leave at 0 to use Minecraft\'s default size': 'Deja 0 para usar el tamaño normal de Minecraft', 'Width': 'Ancho', 'Height': 'Alto',
    'Start in fullscreen': 'Abrir en pantalla completa', 'When the game starts': 'Cuando arranca el juego', 'What SG-Client does with its own window': 'Qué hace SG-Client con su ventana',
    'Minimize SG-Client': 'Minimizar SG-Client', 'Hide SG-Client until the game closes': 'Ocultar SG-Client hasta que se cierre el juego', 'Keep SG-Client open': 'Dejar SG-Client abierto',
    'Reduce animations': 'Reducir animaciones', 'JVM arguments': 'Argumentos de JVM',
    'Advanced. Flags that run programs or load agents are removed for safety.': 'Avanzado. Por seguridad se quitan las flags que ejecutan programas o cargan agentes.',
    'Maintenance': 'Mantenimiento', 'Clearing the cache never touches your worlds or instances': 'Limpiar la caché nunca toca tus mundos ni tus instancias',
    'Open game folder': 'Abrir carpeta del juego', 'Clear download cache': 'Limpiar caché de descargas', 'Open app logs': 'Abrir logs del launcher',
    'Download cache cleared': 'Caché de descargas limpiada', 'Could not clear the cache': 'No se pudo limpiar la caché',
    'Language of the launcher · Idioma del launcher': 'Idioma del launcher', 'In game': 'En el juego', 'Mods are read automatically: if one is already uploaded you can update it instead of duplicating it.': 'Los mods se leen solos: si uno ya está subido, puedes actualizarlo en vez de duplicarlo.', 'General / launcher': 'General / launcher', 'Automatic (system language)': 'Automático (idioma del sistema)',
    'Downloads': 'Descargas', 'Download speed limit': 'Límite de velocidad de descarga', 'Limit the speed so your stream or calls don\'t lag': 'Limita la velocidad para que tu stream o tus llamadas no se laggeen',
    'No limit': 'Sin límite', 'Share downloads with other SG-Client players on my local network': 'Compartir descargas con otros jugadores de SG-Client en mi red local',
    'Off. When on, Windows may ask to allow SG-Client on private networks.': 'Apagado. Al activarlo, Windows puede pedir permiso para SG-Client en redes privadas.',
    '{n} PC(s) found · received {received} · shared {shared}': '{n} PC(s) encontradas · recibido {received} · compartido {shared}',
    'Crash reports': 'Reportes de crash', 'Helps the staff fix problems without asking you for logs': 'Ayuda al staff a arreglar problemas sin pedirte logs',
    'Send crash reports to the staff automatically': 'Enviar los crash reports al staff automáticamente',
    'Your PC': 'Tu PC', 'Graphics card and driver': 'Tarjeta gráfica y driver', 'Could not detect your graphics card.': 'No se pudo detectar tu tarjeta gráfica.',
    'Driver': 'Driver', 'Driver up to date': 'Driver al día', 'Driver is old': 'Driver viejo', 'Driver is very old': 'Driver muy viejo', 'Driver not installed': 'Driver no instalado',
    'This PC has two graphics cards. If Minecraft runs slowly, set Java to "High performance" in Windows Settings > System > Display > Graphics.': 'Esta PC tiene dos tarjetas gráficas. Si Minecraft anda lento, pon Java en "Alto rendimiento" en Configuración de Windows > Sistema > Pantalla > Gráficos.',
    'Storage': 'Almacenamiento', 'Shared game files':'Archivos compartidos del juego','Local instances':'Instancias locales',
    'Minecraft assets': 'Assets de Minecraft', 'Minecraft versions': 'Versiones de Minecraft', 'Download cache': 'Caché de descargas',
    'Removed instance': 'Instancia eliminada', 'removed': 'eliminada', 'worlds {size}': 'mundos {size}',
    'Free cache': 'Liberar caché', 'Delete everything': 'Borrar todo', 'Mods are downloaded again next time': 'Los mods se vuelven a bajar la próxima vez',
    'No instances downloaded yet.': 'Todavía no hay instancias descargadas.',
    'Delete removed instances': 'Borrar instancias eliminadas', 'Delete removed instances ({size})': 'Borrar instancias eliminadas ({size})',
    'Delete old logs': 'Borrar logs viejos', 'Delete old logs ({size})': 'Borrar logs viejos ({size})', 'Delete downloaded Java': 'Borrar Java descargado',
    'Move game folder…': 'Mover carpeta del juego…', 'Move game folder': 'Mover carpeta del juego', 'Move back to default': 'Volver a la ubicación normal',
    'Delete the files of instances that no longer exist? Their worlds will be deleted too.': '¿Borrar los archivos de instancias que ya no existen? Sus mundos también se borran.',
    'Delete old game logs and crash reports?': '¿Borrar los logs viejos y los crash reports?',
    'Delete the Java downloaded by SG-Client? It is downloaded again when you press Play.': '¿Borrar el Java que bajó SG-Client? Se vuelve a bajar al darle a Jugar.',
    'Free the cache of {name}? Its mods are downloaded again next time you play.': '¿Liberar la caché de {name}? Sus mods se vuelven a bajar la próxima vez que juegues.',
    'Delete EVERYTHING from {name} on this PC, including your single-player worlds, screenshots and settings?': '¿Borrar TODO lo de {name} en esta PC, incluidos tus mundos de un jugador, capturas y ajustes?',
    'Choose a folder on another drive. SG-Client copies everything there, checks it, and then deletes the old copy. This can take a while.': 'Elige una carpeta en otro disco. SG-Client copia todo ahí, lo verifica y recién después borra la copia vieja. Puede tardar un rato.',
    'Game folder moved to {path}': 'Carpeta del juego movida a {path}',
    'Close Minecraft before moving the game folder.': 'Cierra Minecraft antes de mover la carpeta del juego.',
    'Close the game first.': 'Cierra el juego primero.', 'That is already the current folder.': 'Esa ya es la carpeta actual.',
    'Choose a folder outside the current one.': 'Elige una carpeta fuera de la actual.',
    'The copy is incomplete (not enough space?). Nothing was deleted.': 'La copia quedó incompleta (¿sin espacio?). No se borró nada.',
    'Connect to the internet first, so SG-Client knows which instances still exist.': 'Conéctate a internet primero, así SG-Client sabe qué instancias siguen existiendo.',
    'Unknown action.': 'Acción desconocida.', 'High performance': 'Alto rendimiento',

    // --- Reportar un problema ---
    'Goes straight to the staff\'s Discord with your logs attached. Your password and session never leave your PC.': 'Le llega directo al Discord del staff con tus logs adjuntos. Tu contraseña y tu sesión nunca salen de tu PC.',
    'Instance': 'Instancia', 'Instances': 'Instancias', 'What happened?': '¿Qué pasó?', 'E.g: the game closes when I enter the Nether': 'Ej: el juego se cierra cuando entro al Nether',
    'Attach logs': 'Adjuntar logs', 'Send report': 'Enviar reporte', 'General / launcher': 'General / launcher', 'Describe what happened.': 'Cuenta qué pasó.',
    'Could not send the report.': 'No se pudo enviar el reporte.', 'Report sent. Thanks!': 'Reporte enviado. ¡Gracias!',
    'Too many reports, try again later.': 'Demasiados reportes, intenta más tarde.',

    // --- Capturas ---
    'Press F2 in game to take one': 'Presiona F2 en el juego para sacar una', 'Shared by the community': 'Compartidas por la comunidad',
    'My screenshots': 'Mis capturas', 'Community': 'Comunidad', 'No instances yet.': 'Todavía no hay instancias.',
    'No screenshots in this instance yet.': 'Todavía no hay capturas en esta instancia.', 'Nobody has shared a screenshot yet.': 'Nadie compartió una captura todavía.',
    'Open one of yours and press "Share with the community".': 'Abre una tuya y dale a "Compartir con la comunidad".',
    'Add a caption (optional)': 'Agrega un texto (opcional)', 'Also post on Discord': 'Publicarla también en Discord', 'Share with the community': 'Compartir con la comunidad',
    'Shared with the community!': '¡Compartida con la comunidad!', 'Could not share the screenshot.': 'No se pudo compartir la captura.',
    'Copied to the clipboard': 'Copiada al portapapeles', 'Delete screenshot': 'Borrar captura', 'Move this screenshot to the recycle bin?': '¿Mandar esta captura a la papelera?',
    'Delete this screenshot from the community gallery?': '¿Borrar esta captura de la galería de la comunidad?', 'That screenshot no longer exists.': 'Esa captura ya no existe.',
    'Too many uploads, try again later.': 'Demasiadas subidas, intenta más tarde.', 'Only PNG or JPEG images.': 'Solo imágenes PNG o JPEG.',
    'You can only delete your own screenshots.': 'Solo puedes borrar tus propias capturas.', 'Invalid file.': 'Archivo inválido.', 'Invalid id.': 'Id inválido.',

    // --- Analíticas ---
    'Who plays what, and when': 'Quién juega qué y cuándo', '7 days': '7 días', '30 days': '30 días', '90 days': '90 días',
    'players': 'jugadores', 'sessions': 'sesiones', 'hours played': 'horas jugadas', 'average session': 'sesión promedio', 'playing now': 'jugando ahora',
    'Players per day': 'Jugadores por día', 'When people play': 'Cuándo juega la gente',
    'Minutes played by weekday and hour (your time zone). The darker, the busier — a good time for events.': 'Minutos jugados por día y hora (tu zona horaria). Mientras más oscuro, más gente: buen momento para eventos.',
    'Players': 'Jugadores', 'Sessions': 'Sesiones', 'Hours': 'Horas', 'Avg. session': 'Sesión prom.', 'No sessions yet in this range.': 'Todavía no hay sesiones en este rango.',
    'max {n}/day': 'máx {n}/día', 'Sun': 'Dom', 'Mon': 'Lun', 'Tue': 'Mar', 'Wed': 'Mié', 'Thu': 'Jue', 'Fri': 'Vie', 'Sat': 'Sáb',

    // --- Skins ---
    'Preview in 3D, keep a wardrobe, and apply to your account': 'Vista 3D, guardarropa y aplicar a tu cuenta',
    'Copy a player\'s skin': 'Copiar la skin de un jugador', 'Add skin': 'Agregar skin', 'Equipped skin': 'Skin equipada', 'Current skin': 'Skin actual',
    'Your skin': 'Tu skin', 'My skin': 'Mi skin', 'Account skin': 'Skin de la cuenta', 'Idle': 'Quieto', 'Walk': 'Caminar', 'Classic': 'Clásico', 'Slim': 'Delgado',
    'Auto-rotate': 'Rotar solo', 'Reset view': 'Restablecer vista', 'Save model': 'Guardar modelo', 'Save skin as PNG': 'Guardar skin como PNG',
    'Drag to rotate · scroll to zoom · double-click to reset · drop a PNG here': 'Arrastra para rotar · rueda para zoom · doble clic para restablecer · suelta un PNG aquí',
    'Save to wardrobe': 'Guardar en el guardarropa', 'Apply to my account': 'Aplicar a mi cuenta', 'Wardrobe': 'Guardarropa',
    'Capes': 'Capas', 'Only the ones you own': 'Solo las que tienes', 'You do not own any capes.': 'No tienes capas.',
    'Sign in with a Microsoft account to see your capes.': 'Inicia sesión con una cuenta de Microsoft para ver tus capas.',
    'Sign in with a Microsoft account to change your skin': 'Inicia sesión con una cuenta de Microsoft para cambiar tu skin',
    'Go back to the default Steve/Alex skin on your Minecraft account.': 'Vuelve a la skin por defecto de Steve/Alex en tu cuenta de Minecraft.',
    'Reset to default skin': 'Volver a la skin por defecto', 'Reset skin': 'Restablecer skin',
    'Your Minecraft account will go back to the default Steve/Alex skin. Your wardrobe is not affected.': 'Tu cuenta de Minecraft vuelve a la skin por defecto de Steve/Alex. Tu guardarropa no se toca.',
    'Skin reset to default': 'Skin restablecida', 'Skin updated on your account': 'Skin actualizada en tu cuenta', 'Saved to your wardrobe': 'Guardada en tu guardarropa', 'Skin saved': 'Skin guardada',
    'Remove from wardrobe': 'Quitar del guardarropa', 'Rename skin': 'Renombrar skin', 'Remove skin': 'Quitar skin', 'Cape equipped': 'Capa equipada', 'Cape removed': 'Capa quitada',
    'Copy skin': 'Copiar skin', 'Give this skin a name so you can find it later.': 'Ponle un nombre a esta skin para encontrarla después.',
    'Type a Minecraft username. Their skin is added to your wardrobe so you can preview it before applying.': 'Escribe un usuario de Minecraft. Su skin se agrega a tu guardarropa para verla antes de aplicarla.',
    'No skin yet': 'Todavía no hay skin', 'Add a PNG to preview it in 3D.': 'Agrega un PNG para verlo en 3D.', 'Drop a PNG skin file.': 'Suelta un archivo PNG de skin.',
    'Preview — not applied to your account yet': 'Vista previa: todavía no se aplicó a tu cuenta',
    'That file is not a valid PNG image.': 'Ese archivo no es una imagen PNG válida.', 'That image is too large to be a Minecraft skin.': 'Esa imagen es demasiado grande para ser una skin.',
    'Choose a PNG file.': 'Elige un archivo PNG.', 'Could not draw that skin.': 'No se pudo dibujar esa skin.', 'Could not load the image.': 'No se pudo cargar la imagen.',
    'That player has no skin.': 'Ese jugador no tiene skin.', 'That player uses the default skin — nothing to copy.': 'Ese jugador usa la skin por defecto: no hay nada que copiar.',
    'Could not load that player\'s profile. Try again in a minute.': 'No se pudo cargar el perfil de ese jugador. Intenta en un minuto.',
    'That skin is no longer in your wardrobe.': 'Esa skin ya no está en tu guardarropa.', 'Skin not found.': 'No se encontró la skin.',
    'Name cannot be empty.': 'El nombre no puede estar vacío.', 'This cannot be empty.': 'Esto no puede estar vacío.', 'Invalid image data.': 'Datos de imagen inválidos.',
    'Unexpected skin location.': 'Ubicación de skin inesperada.', 'Click to preview': 'Clic para ver',

    // --- v1.2: accesos del Inicio, skins en Ajustes, modo liviano, mrpack ---
    'Permissions': 'Permisos',
    'Your account & skins': 'Tu cuenta y skins',
    'Preview skins in 3D, keep a wardrobe, and apply them to your Minecraft account': 'Prueba skins en 3D, guarda un guardarropa y aplícalas a tu cuenta de Minecraft',
    'Open skins': 'Abrir skins',
    'Back to settings': 'Volver a Ajustes',
    'Interface mode': 'Modo de interfaz',
    'Automatic (light on weaker PCs)': 'Automático (liviano en PCs flojas)',
    'Light (fewer animations)': 'Liviano (menos animaciones)',
    'Full': 'Completo',
    'Light mode turns off heavy animations and backgrounds so the launcher stays smooth.': 'El modo liviano apaga animaciones y fondos pesados para que el launcher vaya fluido.',
    'Run Minecraft on the dedicated graphics card': 'Correr Minecraft en la tarjeta gráfica dedicada',
    'On laptops with two GPUs, this stops the game from using the slow integrated one. Windows only.': 'En laptops con dos gráficas, evita que el juego use la integrada (la lenta). Solo en Windows.',
    'Faster startup (class cache)': 'Arranque más rápido (caché de clases)',
    'Caches Java classes per instance so the game opens quicker after the first launch.': 'Guarda las clases de Java por instancia para que el juego abra más rápido después de la primera vez.',
    'Import modpack': 'Importar modpack',
    'Create an instance from a Modrinth modpack (.mrpack)': 'Crear una instancia desde un modpack de Modrinth (.mrpack)',
    'Export as .mrpack': 'Exportar como .mrpack',
    'Reading modpack…': 'Leyendo el modpack…',
    'Could not import the modpack.': 'No se pudo importar el modpack.',
    'Imported "{name}" · {files} mods': 'Importado "{name}" · {files} mods',
    'Importing modpack… {done}/{total}': 'Importando modpack… {done}/{total}',
    'Preparing the modpack…': 'Preparando el modpack…',
    'Could not export the modpack.': 'No se pudo exportar el modpack.',
    'Modpack saved · {files} files': 'Modpack guardado · {files} archivos',

    // --- Updater ---
    'Checking for updates…': 'Buscando actualizaciones…'
  };

  // Textos con datos variables (mensajes del proceso principal, del backend
  // y templates del renderer). $1, $2... = lo capturado (se traduce también).
  const PATTERNS = [
    [/^Downloading game files (\d+)\/(\d+)\.\.\.$/, 'Descargando archivos del juego $1/$2...'],
    [/^Syncing instance files (\d+)\/(\d+)\.\.\.$/, 'Sincronizando archivos de la instancia $1/$2...'],
    [/^Downloading (\d+) new file\(s\) \((.+)\)\.\.\.$/, 'Descargando $1 archivo(s) nuevo(s) ($2)...'],
    [/^Downloading Java (\d+)\/(\d+)…$/, 'Descargando Java $1/$2…'],
    [/^Downloading Java \((.+)\)…$/, 'Descargando Java ($1)…'],
    [/^Downloading (\d+)\/(\d+) files\.\.\.$/, 'Descargando $1/$2 archivos...'],
    [/^(\d+) players online$/, '$1 jugadores conectados'],
    [/^(.+) played on this PC$/, '$1 jugados en esta PC'],
    [/^(\d+) h (\d+) min$/, '$1 h $2 min'],
    [/^Minecraft (\S+) with Fabric (\S+)$/, 'Minecraft $1 con Fabric $2'],
    [/^Files for "(.+)"$/, 'Archivos de "$1"'],
    [/^Select all \((\d+)\)$/, 'Seleccionar todo ($1)'],
    [/^(\d+) selected$/, '$1 seleccionados'],
    [/^SG-Client v(.+)$/, 'SG-Client v$1'],
    [/^Welcome back, (.+)$/, 'Hola de nuevo, $1'],
    [/^Downloaded by SG-Client: Java (.+)$/, 'Descargado por SG-Client: Java $1'],
    [/^How much RAM Minecraft can use \(this PC has (.+)\)$/, 'Cuánta RAM puede usar Minecraft (esta PC tiene $1)'],
    [/^That leaves little RAM for Windows and Discord \(this PC has (.+)\)$/, 'Eso deja poca RAM para Windows y Discord (esta PC tiene $1)'],
    [/^Saved\. Removed unsafe JVM flags: (.+)$/, 'Guardado. Se quitaron flags de JVM peligrosas: $1'],
    [/^Works: (.+)$/, 'Funciona: $1'],
    [/^(\d+) min ago$/, 'hace $1 min'],
    [/^(\d+) h ago$/, 'hace $1 h'],
    [/^(\d+) d ago$/, 'hace $1 d'],
    [/^(\d+) files deleted$/, '$1 archivos borrados'],
    [/^Folder deleted \((\d+) file\(s\)\)$/, 'Carpeta borrada ($1 archivo(s))'],
    [/^(\d+) added, (\d+) already on the list\.$/, '$1 agregados, $2 ya estaban en la lista.'],
    [/^(\d+) player\(s\) added to the whitelist$/, '$1 jugador(es) agregado(s) a la whitelist'],
    [/^(.+) added to the whitelist$/, '$1 agregado a la whitelist'],
    [/^(.+)'s skin added to your wardrobe$/, 'La skin de $1 se agregó a tu guardarropa'],
    [/^(\d+) nick\(s\) loaded from the CSV$/, '$1 nick(s) cargados del CSV'],
    [/^(.+) granted to (.+) for this instance$/, '$1 otorgado a $2 en esta instancia'],
    [/^(.+) granted to (.+)$/, '$1 otorgado a $2'],
    [/^(.+) \(manage only\)$/, '$1 (solo administrar)'],
    [/^Your skin on (.+)$/, 'Tu skin en $1'],
    [/^Remove “(.+)” from your wardrobe\?$/, '¿Quitar “$1” de tu guardarropa?'],
    [/^Delete “(.+)”\? Players will stop receiving it on their next launch\.$/, '¿Borrar “$1”? Los jugadores dejan de recibirlo en su próximo arranque.'],
    [/^Delete "(.+)"\? This cannot be undone\.$/, '¿Borrar "$1"? No se puede deshacer.'],
    [/^Replacing with: (.+)$/, 'Reemplazando con: $1'],
    [/^Installing update v(.+)…$/, 'Instalando la actualización v$1…'],
    [/^(.+) updated: (.+) → (.+)$/, '$1 actualizado: $2 → $3'],
    [/^(.+) updated$/, '$1 actualizado'],
    [/^Could not get this instance's files from the server: (.+)$/, 'No se pudieron obtener los archivos de la instancia desde el servidor: $1'],
    [/^Could not get (Java \d+|Java) automatically \((.+)\)\. Check your internet connection\.$/, 'No se pudo conseguir $1 automáticamente ($2). Revisa tu conexión a internet.'],
    [/^This Minecraft version needs Java (\d+)\+, but your custom Java is (\d+)\. Switch Java to "Automatic" in Settings\.$/, 'Esta versión de Minecraft necesita Java $1+, pero tu Java personalizado es $2. Pon Java en "Automático" en Ajustes.'],
    [/^The custom Java in Settings does not work: (.+)$/, 'El Java personalizado de Ajustes no funciona: $1'],
    [/^Minecraft closed by itself \(exit code (-?\d+)\)\. Click "View log" for details\.$/, 'Minecraft se cerró solo (código $1). Dale a "Ver log" para ver los detalles.'],
    [/^Minecraft crashed \(exit code (-?\d+)\)\.$/, 'Minecraft crasheó (código $1).'],
    [/^Could not start Java: (.+)$/, 'No se pudo iniciar Java: $1'],
    [/^Minecraft version "(.+)" does not exist\.$/, 'La versión de Minecraft "$1" no existe.'],
    [/^Could not fetch the Minecraft (.+) version JSON\.$/, 'No se pudo obtener el JSON de Minecraft $1.'],
    [/^Could not download "(.+)" \(HTTP (\d+)\)\.$/, 'No se pudo bajar "$1" (HTTP $2).'],
    [/^"(.+)" arrived corrupted \(hash mismatch\)\.$/, '"$1" llegó dañado (hash distinto).'],
    [/^(.+) arrived corrupted \(hash mismatch\)\.$/, '$1 llegó dañado (hash distinto).'],
    [/^Timed out downloading (.+)\.$/, 'Se agotó el tiempo bajando $1.'],
    [/^Timed out connecting to (.+)\.$/, 'Se agotó el tiempo conectando con $1.'],
    [/^Downloaded file is corrupted: (.+)$/, 'El archivo descargado está dañado: $1'],
    [/^Incomplete download: (.+)$/, 'Descarga incompleta: $1'],
    [/^Refusing (?:unsafe path|path outside the instance folder): (.+)$/, 'Se rechazó una ruta insegura: $1'],
    [/^No version for Minecraft (.+) with this loader\.$/, 'No hay versión para Minecraft $1 con este loader.'],
    [/^Modrinth error \(HTTP (\d+)\)\.$/, 'Error de Modrinth (HTTP $1).'],
    [/^Download failed \(HTTP (\d+)\)\.$/, 'Falló la descarga (HTTP $1).'],
    [/^Server error \(HTTP (\d+)\)\.$/, 'Error del servidor (HTTP $1).'],
    [/^Could not connect to the (.+) server\.$/, 'No se pudo conectar con el servidor de $1.'],
    [/^The (.+) server took too long to answer\.$/, 'El servidor de $1 tardó demasiado en responder.'],
    [/^The folder already has a "(.+)" folder\. Choose an empty folder\.$/, 'Esa carpeta ya tiene una carpeta "$1". Elige una carpeta vacía.'],
    [/^No player called "(.+)" exists\.$/, 'No existe ningún jugador llamado "$1".'],
    [/^Skins must be 64×64 \(or the old 64×32\)\. This image is (\d+)×(\d+)\.$/, 'Las skins tienen que ser de 64×64 (o la vieja de 64×32). Esta imagen es de $1×$2.'],
    [/^The new file \((.+)\) is OLDER than the current one \((.+)\)\. Replace anyway\?$/, 'El archivo nuevo ($1) es MÁS VIEJO que el actual ($2). ¿Reemplazar igual?'],
    [/^Your (.+) driver is (\d+) years old\. Updating it usually fixes crashes and black screens\.$/, 'El driver de tu $1 tiene $2 años. Actualizarlo suele arreglar crashes y pantallas negras.'],
    [/^Your (.+) driver is over (\d+) months old\. Consider updating it\.$/, 'El driver de tu $1 tiene más de $2 meses. Conviene actualizarlo.'],
    [/^Failed on "(.+)": (.+)$/, 'Falló en "$1": $2'],
    [/^Mojang has no (.+) Java runtime for (.+)\.$/, 'Mojang no tiene el Java $1 para $2.'],
    [/^This instance has mods that aren't allowed \((.+)\)\. Remove them from the instance folder to play\.$/, 'Esta instancia tiene mods que no están permitidos ($1). Quítalos de la carpeta de la instancia para poder jugar.']
  ];

  // Contenido del usuario: nunca se traduce.
  const SKIP = '[data-no-i18n], .mod-name, .mod-desc, .mod-sub, .instance-card-name, .play-hero-title, .play-hero-desc, #user-name, #unauthorized-username, .changelog-content, .mr-title strong, .mr-desc, .shot-tile-meta, #play-server-motd, .config-file-editor, code, pre, textarea, .sidebar-instance-icon, .progress-card-name, #live-sub';
  const ATTRS = ['placeholder', 'title', 'aria-label'];

  function detect() {
    let saved = null;
    try { saved = localStorage.getItem('sg.lang'); } catch (err) { /* sin storage */ }
    const pref = saved || 'auto';
    if (pref === 'es' || pref === 'en') return pref;
    return /^es\b/i.test(navigator.language || '') ? 'es' : 'en';
  }

  let lang = detect();
  document.documentElement.lang = lang;

  function fill(text, vars) {
    if (!vars) return text;
    return text.replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : m));
  }

  function translateString(raw) {
    if (lang !== 'es' || !raw) return null;
    const lead = raw.match(/^\s*/)[0];
    const trail = raw.match(/\s*$/)[0];
    const core = raw.trim();
    if (!core || core.length > 600) return null;
    if (Object.prototype.hasOwnProperty.call(ES, core)) return lead + ES[core] + trail;
    for (const [re, rep] of PATTERNS) {
      const m = core.match(re);
      if (m) {
        const out = rep.replace(/\$(\d)/g, (_, i) => {
          const part = m[Number(i)] || '';
          const inner = translateString(part);
          return inner !== null ? inner.trim() : part;
        });
        return lead + out + trail;
      }
    }
    return null;
  }

  function t(key, vars) {
    const translated = lang === 'es' && Object.prototype.hasOwnProperty.call(ES, key) ? ES[key] : key;
    return fill(translated, vars);
  }

  function skip(el) {
    return !!(el && el.closest && el.closest(SKIP));
  }

  function translateNode(node) {
    if (lang !== 'es' || !node) return;
    if (node.nodeType === Node.TEXT_NODE) {
      if (skip(node.parentElement)) return;
      const out = translateString(node.nodeValue);
      if (out !== null && out !== node.nodeValue) node.nodeValue = out;
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    if (node.tagName === 'SCRIPT' || node.tagName === 'STYLE' || skip(node)) return;
    ATTRS.forEach((a) => {
      const v = node.getAttribute(a);
      if (v) {
        const out = translateString(v);
        if (out !== null && out !== v) node.setAttribute(a, out);
      }
    });
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    let n = walker.nextNode();
    while (n) {
      if (n.nodeType === Node.TEXT_NODE) {
        if (!skip(n.parentElement)) {
          const out = translateString(n.nodeValue);
          if (out !== null && out !== n.nodeValue) n.nodeValue = out;
        }
      } else if (!skip(n)) {
        ATTRS.forEach((a) => {
          const v = n.getAttribute(a);
          if (v) {
            const out = translateString(v);
            if (out !== null && out !== v) n.setAttribute(a, out);
          }
        });
      }
      n = walker.nextNode();
    }
  }

  function start() {
    if (lang !== 'es') return;
    translateNode(document.body);
    const observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.type === 'childList') m.addedNodes.forEach(translateNode);
        else if (m.type === 'characterData') translateNode(m.target);
        else if (m.type === 'attributes') translateAttr(m.target, m.attributeName);
      }
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  }

  function translateAttr(el, attr) {
    if (!el || skip(el)) return;
    const v = el.getAttribute(attr);
    const out = translateString(v);
    if (out !== null && out !== v) el.setAttribute(attr, out);
  }

  function setLanguage(pref) {
    try { localStorage.setItem('sg.lang', pref); } catch (err) { /* nada */ }
  }

  // El idioma "oficial" vive en settings.json; si difiere del guardado acá
  // (primera vez, o cambiado en otra PC), se aplica y se recarga una vez.
  function syncWithSettings() {
    if (!window.sg || !window.sg.settings) return;
    window.sg.settings.get().then((r) => {
      if (!r || !r.ok) return;
      let saved = null;
      try { saved = localStorage.getItem('sg.lang'); } catch (err) { /* nada */ }
      const pref = r.settings.language || 'auto';
      if (saved === pref) return;
      setLanguage(pref);
      const wanted = pref === 'auto' ? (/^es\b/i.test(navigator.language || '') ? 'es' : 'en') : pref;
      if (wanted !== lang) location.reload();
    }).catch(() => {});
  }

  window.i18n = {
    t,
    translate: (s) => translateString(s) || s,
    setLanguage,
    lang: () => lang,
    locale: () => (lang === 'es' ? 'es' : 'en')
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => { start(); syncWithSettings(); });
  else { start(); syncWithSettings(); }
})();
