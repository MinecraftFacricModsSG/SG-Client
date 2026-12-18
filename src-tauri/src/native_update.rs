//! Signed updates are deliberately disabled in unsigned development builds.
use crate::{auth::AuthState,game_launch::GameState,vault};
use serde_json::{Value,json};
use tauri::{AppHandle,Emitter,Manager};
use tauri_plugin_updater::UpdaterExt;
const ENDPOINT:&str="https://github.com/MinecraftFacricModsSG/SG-Client-Releases/releases/download/native-stable/native-latest.json";
// Both registration and update commands must use the same build gate.
pub fn signing_key()->Option<&'static str>{
 let key=option_env!("SG_NATIVE_UPDATER_PUBLIC_KEY").unwrap_or("").trim();
 if cfg!(debug_assertions)||env!("CARGO_PKG_VERSION").contains('-')||key.is_empty(){None}else{Some(key)}
}
#[tauri::command]
pub fn native_version()->&'static str { env!("CARGO_PKG_VERSION") }
fn note(message:&'static str){crate::app_log::info("updater",message);}
// LaunchServices must not see two copies of the same application during an update.
#[cfg(target_os="macos")]
fn mac_update_bundle()->Result<std::path::PathBuf,String>{
 let exe=tauri::process::current_binary(&tauri::Env::default()).map_err(|_|"No se pudo identificar la aplicación instalada.")?;
 let macos=exe.parent().filter(|p|p.file_name()==Some(std::ffi::OsStr::new("MacOS"))).ok_or("Ruta de aplicación inválida.")?;
 let contents=macos.parent().filter(|p|p.file_name()==Some(std::ffi::OsStr::new("Contents"))).ok_or("Ruta de aplicación inválida.")?;
 let bundle=contents.parent().filter(|p|p.extension()==Some(std::ffi::OsStr::new("app"))&&p.is_absolute()).ok_or("Ruta de aplicación inválida.")?;
 if !bundle.join("Contents/Info.plist").is_file(){return Err("Aplicación instalada no válida.".into());}
 Ok(bundle.to_path_buf())
}
#[cfg(target_os="macos")]
fn relaunch_macos_after_exit(app:&AppHandle,bundle:&std::path::Path)->Result<Value,String>{
 use std::os::unix::process::CommandExt;
 use std::process::{Command,Stdio};
 // Separate process group and no inherited terminal. Never force a new instance.
 // Bound the wait; if the old process refuses to exit, leave the app installed
 // and let the user reopen it rather than creating a second running copy.
 let script=include_str!("mac_relaunch.sh");
 let child=Command::new("/bin/sh").arg("-c").arg(script).arg("sg-update-relaunch")
  .arg(std::process::id().to_string()).arg(bundle)
  .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).process_group(0).spawn();
 if child.is_err(){note("Update installed; automatic relaunch helper could not start");return Err("Actualización instalada. Cierra y vuelve a abrir SG-Client.".into());}
 note("macOS: waiting for old process to exit before opening the same app bundle");
 app.exit(0);
 Ok(json!({"enabled":true,"updated":true}))
}
#[tauri::command]
pub async fn native_update(app:AppHandle)->Result<Value,String>{
 static UPDATE:tokio::sync::Mutex<()>=tokio::sync::Mutex::const_new(());
 let _update=UPDATE.try_lock().map_err(|_|"Ya se está comprobando una actualización.")?;
 let Some(key)=signing_key() else{return Ok(json!({"enabled":false,"updated":false}));};
 if crate::recovery::active(){note("Automatic update deferred in safe mode");return Ok(json!({"enabled":false,"updated":false}));}
 if std::env::args().any(|s|s.starts_with("--bridge-ready=")){return Ok(json!({"enabled":false,"updated":false}));}
 // Linux packages installed by a package manager must be upgraded by that
 // package manager, not overwritten with an AppImage.
 #[cfg(target_os="linux")]
 if !std::env::var_os("APPIMAGE").is_some_and(|p|{let p=std::path::PathBuf::from(p);p.is_absolute()&&p.is_file()}){
  note("Package-manager installation; AppImage self-update disabled");
  return Ok(json!({"enabled":false,"updated":false,"reason":"package-manager"}));
 }
 let games=app.state::<GameState>();let auth=app.state::<AuthState>();
 note("Waiting for authentication");
 let _guard=tokio::time::timeout(std::time::Duration::from_secs(60),auth.operation.lock()).await.map_err(|_|{note("Authentication timeout");"Hay otra operación en curso."})?;
 note("Checking for update after authentication lock acquired");
 drop(_guard);
 if games.has_jobs(){return Err("Cierra Minecraft antes de actualizar.".into());}
 let endpoint=reqwest::Url::parse(ENDPOINT).map_err(|_|"URL inválida.")?;
 let updater=app.updater_builder().pubkey(key).endpoints(vec![endpoint]).map_err(|_|"Configuración de actualizaciones inválida.")?.timeout(std::time::Duration::from_secs(12)).build().map_err(|_|"Actualizador no disponible.")?;
 let Some(update)=updater.check().await.map_err(|_|{note("Update check failed");"No se pudo comprobar la actualización."})? else{note("No update available");return Ok(json!({"enabled":true,"updated":false}));};
 let version=update.version.clone();if version.contains('-'){return Err("No se instalan versiones de prueba en el canal estable.".into());}
 let _=app.emit("native-update-progress",json!({"version":version,"stage":"download"}));
 let mut attempt=0;
 let bytes=loop {
 attempt+=1;
 let mut downloaded=0usize;
 let result=update.download(|chunk,total|{downloaded+=chunk;let _=app.emit("native-update-progress",json!({"version":version,"stage":"download","downloaded":downloaded,"total":total}));},||{}).await;
 match result { Ok(bytes)=>break bytes, Err(_) if attempt<3=>{note("Download failed; retrying");let _=app.emit("native-update-progress",json!({"version":version,"stage":"retry","attempt":attempt+1}));tokio::time::sleep(std::time::Duration::from_secs(attempt)).await;},Err(_)=>{note("Download or signature verification failed after three attempts");return Err("La descarga o firma de la actualización no es válida.".into());} }
 };
 let _install_guard=auth.operation.try_lock().map_err(|_|"Actualización aplazada: hay una operación de cuenta en curso.")?;
 if games.has_jobs(){return Err("Minecraft está abierto; vuelve a actualizar después.".into());}
 let _=app.emit("native-update-progress",json!({"version":version,"stage":"install"}));
 #[cfg(target_os="macos")]
 let bundle=mac_update_bundle()?;
 note("Verified update; handing off to installer");
 if crate::layout::blocked().is_none(){
  crate::recovery::settings_backup()?;
  let _=crate::recovery::ready();
 }
 update.install(bytes).map_err(|_|{note("Installer failed");"No se pudo instalar la actualización."})?;
 // Windows updater exits the process and asks NSIS to relaunch; do not race it.
 #[cfg(target_os="macos")]
 {relaunch_macos_after_exit(&app,&bundle)}
 #[cfg(not(any(windows,target_os="macos")))]
 {app.restart();}
 #[cfg(windows)]
 {Ok(json!({"enabled":true,"updated":true}))}
}
#[tauri::command]
pub async fn bridge_ready(app:AppHandle)->Result<(),String>{
 // A signed Electron bridge starts the native installer with a random handoff nonce.
 let Some(nonce)=std::env::args().find_map(|s|s.strip_prefix("--bridge-ready=").map(str::to_owned))else{return Ok(());};
 if nonce.len()!=32||!nonce.bytes().all(|b|b.is_ascii_hexdigit()){return Err("Identificador de migración inválido.".into());}
 if cfg!(debug_assertions){return Err("La migración requiere el instalador oficial.".into());}
 let v=vault::load()?;
 let auth=app.state::<AuthState>();
 if let Some(id)=v.active_id.as_ref(){let session=auth.session.lock().await;if !session.as_ref().is_some_and(|s|&s.profile.id==id){return Err("La cuenta migrada aún no se ha validado.".into());}}
 let window=app.get_webview_window("main").ok_or("Ventana principal no disponible.")?;
 window.show().map_err(|_|"No se pudo mostrar el launcher.")?;
 let _=window.set_focus();
 if !window.is_visible().unwrap_or(false){return Err("Launcher no visible.".into());}
 let dir=crate::layout::legacy_root()?;crate::layout::ensure_dir(&dir)?;let p=dir.join(format!("handoff-{nonce}.json"));
 let body=json!({"nonce":nonce,"version":env!("CARGO_PKG_VERSION")});
 let tmp=p.with_extension("part");
 std::fs::write(&tmp,body.to_string()).map_err(|_|"No se pudo confirmar el inicio nativo.")?;
 std::fs::rename(tmp,p).map_err(|_|"No se pudo confirmar el inicio nativo.".into())
}

#[cfg(test)]
mod tests { #[test] fn unsigned_alpha_does_not_enable_updater() { if cfg!(debug_assertions) || env!("CARGO_PKG_VERSION").contains('-') { assert!(super::signing_key().is_none()); } } }
