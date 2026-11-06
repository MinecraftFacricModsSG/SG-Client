# ProGuard para mods de Fabric (SG-Client / BlockVerse)
# ---------------------------------------------------------------------------
# Ofusca el código INTERNO de tus mods (nombres de clases, métodos y campos
# privados) para que, aunque alguien saque el .jar, sea casi imposible de leer
# o copiar. Deja INTACTO lo que Fabric necesita por nombre (entrypoints,
# mixins, fabric.mod.json), porque si se ofusca eso el mod no carga.
#
# No es blindaje perfecto (el bytecode igual se puede decompilar), pero sube
# muchísimo el costo de robarte el código. Combínalo con la marca de agua por
# jugador del backend para rastrear filtraciones.

# --- Básicos ---------------------------------------------------------------
-dontwarn **
-dontnote **
-keepattributes *Annotation*,Signature,InnerClasses,EnclosingMethod
-optimizationpasses 3
# No renombrar hacia mayúsculas/minúsculas que choquen en Windows:
-dontusemixedcaseclassnames
# Mantén los números de línea para que los crash reports sigan sirviendo:
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SG

# --- Lo que Fabric carga POR NOMBRE: nunca se toca -------------------------
# Entrypoints declarados en fabric.mod.json (main/client/server). Cambia el
# paquete por el tuyo real:
-keep class com.carlitossg.** implements net.fabricmc.api.ModInitializer { *; }
-keep class com.carlitossg.** implements net.fabricmc.api.ClientModInitializer { *; }
-keep class com.carlitossg.** implements net.fabricmc.api.DedicatedServerModInitializer { *; }

# Mixins: las clases y sus miembros se referencian por nombre desde el JSON y
# por reflexión en runtime. Ofuscarlas rompe el juego.
-keep @org.spongepowered.asm.mixin.Mixin class * { *; }
-keep class * {
    @org.spongepowered.asm.mixin.* <methods>;
    @org.spongepowered.asm.mixin.injection.* <methods>;
}
-keep class **.mixin.** { *; }
-keep class **.accessor.** { *; }

# Enums (values()/valueOf se llaman por reflexión):
-keepclassmembers enum * {
    public static **[] values();
    public static ** valueOf(java.lang.String);
}

# Entry points de otras APIs que uses por reflexión (GeckoLib, registros, etc.)
# Agrega aquí tus clases de modelos/registros si algo deja de funcionar:
# -keep class com.carlitossg.tumod.registry.** { *; }

# ---------------------------------------------------------------------------
# Cómo usarlo con Fabric Loom (build.gradle). Ofusca el jar YA remapeado
# (remapJar) para no pelear con las mappings intermediary de Fabric:
#
#   plugins { id 'com.github.johnrengelman.shadow' version '8.1.1' } // opcional
#
#   configurations { proguard }
#   dependencies { proguard 'com.guardsquare:proguard-base:7.5.0' }
#
#   tasks.register('proguardJar', JavaExec) {
#       dependsOn remapJar
#       def inJar  = remapJar.archiveFile.get().asFile
#       def outJar = new File(inJar.parent, inJar.name.replace('.jar', '-min.jar'))
#       classpath = configurations.proguard
#       mainClass = 'proguard.ProGuard'
#       args '@' + file('docs/mods-proguard.pro').absolutePath
#       args '-injars',  inJar.absolutePath
#       args '-outjars', outJar.absolutePath
#       // El runtime de Java y las libs de Minecraft/Fabric como -libraryjars:
#       args '-libraryjars', "${System.getProperty('java.home')}/jmods/java.base.jmod(!**.jar;!module-info.class)"
#   }
#   build.dependsOn proguardJar
#
# Sube a tu instancia el *-min.jar. Si un mod deja de cargar, casi siempre es
# una clase que faltó agregar a un -keep de arriba (míralo en el log del juego).
