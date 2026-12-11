# SG-Client 2.0.1 — candidato Windows

No publicar todavía. Electron 1.3.2 es el nuevo candidato al puente. No crear tags `v*` (el workflow antiguo publica releases). La versión pública 1.2.4 debe permanecer intacta.

La limpieza se ejecuta en un inicio normal posterior al handoff, con cuenta activa validada, manifiesto de migración previamente confirmado, compilación firmada y ejecutable en la ruta canónica. No se ejecuta durante el handoff, ni si hay trabajos de Minecraft activos. Solo reconoce el registro per-user de Electron 1.x observado. No elimina Roaming, mundos, sesiones, datos Preview ni archivos de Minecraft. El desinstalador oficial de Electron se ejecuta en modo silencioso y se recrean los accesos directos. La caché del actualizador solo se elimina si no contiene puntos de reanálisis. Si hay error, no se escribe el marcador de éxito.

Prueba en Windows con respaldo: actualizar 2.0.0 a 2.0.1 mediante Tauri; abrir normalmente, comprobar `electron-cleanup-complete.json` y `electron-cleanup.log` en `%APPDATA%\SG-Client-Native`, cuentas, mundos, accesos directos, juego y ausencia de Electron. La limpieza de instalaciones antiguas que no coincidan con el registro esperado requiere revisión. La recuperación tras desinstalación depende del instalador anterior y del respaldo de datos, no es un rollback automático. Mantener el instalador antiguo disponible para recuperación.

Antes de publicar: repetir 1.2.4 → 1.3.2 → 2.0.1 en una VM con canal de prueba, comprobar actualización nativa y limpieza. La primera ejecución del puente no realiza la limpieza: cerrar y abrir Rust normalmente después de validar el funcionamiento. No borrar los datos de Electron, pues la migración de mundos es diferida por instancia. Los cambios de canal `native-stable` afectan a las instalaciones nativas que consultan ese canal.

macOS/Linux: workflow manual de comprobación de compilación, sin publicar ni generar instaladores. Aún se deben adaptar credenciales, HWID, migración, empaquetado, actualizador y pruebas. No es soporte funcional.
