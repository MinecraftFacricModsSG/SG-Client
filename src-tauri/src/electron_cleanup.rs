//! Windows-only cleanup after a successful handoff and authenticated normal startup.
#[cfg(windows)]
use crate::{auth::AuthState,game_launch::GameState,vault};
use tauri::AppHandle;
#[cfg(windows)]
use tauri::Manager;

#[tauri::command]
pub async fn cleanup_electron(app:AppHandle)->Result<bool,String>{
    #[cfg(not(windows))]
    { let _=app; Ok(false) }
    #[cfg(windows)]
    {
        if crate::native_update::signing_key().is_none() || std::env::args().any(|s|s.starts_with("--bridge-ready=")){return Ok(false);}
        let root=vault::root()?;
        let marker=root.join("electron-cleanup-complete.json");
        if marker.is_file(){return Ok(false);}
        let Ok(raw)=std::fs::read(root.join("bridge-complete.json")) else{return Ok(false);};
        let record:serde_json::Value=serde_json::from_slice(&raw).map_err(|_|"Registro de migración inválido.")?;
        if !record["version"].as_str().is_some_and(|s|s.starts_with("2.")) || record["completedAt"].as_u64().unwrap_or(0)==0{return Ok(false);}
        let local=std::env::var_os("LOCALAPPDATA").ok_or("LocalAppData no disponible.")?;
        let expected=std::path::PathBuf::from(local).join("SG-Client Native").join("sg-client.exe");
        let current=std::env::current_exe().map_err(|_|"Ejecutable no disponible.")?;
        if !current.to_string_lossy().eq_ignore_ascii_case(&expected.to_string_lossy()){return Ok(false);}
        let auth=app.state::<AuthState>();
        let _guard=auth.operation.try_lock().map_err(|_|"Otra operación en curso.")?;
        if app.state::<GameState>().has_jobs(){return Ok(false);}
        let v=vault::load()?;
        let Some(id)=v.active_id.as_ref() else{return Ok(false);};
        if !auth.session.lock().await.as_ref().is_some_and(|s|&s.profile.id==id){return Ok(false);}
        let system=std::env::var_os("SystemRoot").ok_or("SystemRoot no disponible.")?;
        let ps=std::path::PathBuf::from(system).join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
        let output=tauri::async_runtime::spawn_blocking(move || {
            use std::os::windows::process::CommandExt;
            std::process::Command::new(ps).args(["-NoProfile","-NonInteractive","-Command",include_str!("electron_cleanup.ps1")]).creation_flags(0x08000000).output()
        }).await.map_err(|_|"No se pudo iniciar la limpieza.")?.map_err(|_|"No se pudo ejecutar la limpieza.")?;
        let ok=output.status.success();
        let log=if ok{"Electron cleanup completed"}else{"Electron cleanup deferred; see Windows installation and shortcuts"};
        let _=std::fs::write(root.join("electron-cleanup.log"),log);
        if !ok{return Err("Limpieza aplazada; los datos originales se conservan.".into());}
        std::fs::write(marker,serde_json::json!({"version":env!("CARGO_PKG_VERSION"),"completed":true}).to_string()).map_err(|_|"No se pudo registrar la limpieza.")?;
        Ok(true)
    }
}
