//! Schedule Windows cleanup only after an authenticated normal startup.
#[cfg(windows)]
use crate::{auth::AuthState,game_launch::GameState,vault};
use tauri::AppHandle;
#[cfg(windows)]
use tauri::Manager;

#[cfg(windows)]
fn note(_root:&std::path::Path,message:&'static str){crate::app_log::info("cleanup",message);}

#[tauri::command]
pub async fn cleanup_electron(app:AppHandle)->Result<bool,String>{
    #[cfg(any(target_os="macos",target_os="linux"))]
    {
        use crate::{auth::AuthState,game_launch::GameState,vault};
        use tauri::Manager;
        if crate::native_update::signing_key().is_none() || std::env::args().any(|s|s.starts_with("--bridge-ready=")){return Ok(false);}
        let auth=app.state::<AuthState>();
        let Ok(_guard)=tokio::time::timeout(std::time::Duration::from_secs(60),auth.operation.lock()).await else{return Ok(false);};
        if app.state::<GameState>().has_jobs(){return Ok(false);}
        let v=vault::load()?;let Some(id)=v.active_id.as_ref() else{return Ok(false);};
        if !auth.session.lock().await.as_ref().is_some_and(|s|&s.profile.id==id){return Ok(false);}
        let root=vault::root()?;
        #[cfg(target_os="macos")]
        let cleanup_app=app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            #[cfg(target_os="macos")]
            {
                match crate::unix_cleanup::recover_shared_mac(&root,&cleanup_app) {
                    Ok(Some(done))=>return Ok(done),
                    Ok(None)=>{},
                    Err(e)=>return Err(e),
                }
            }
            crate::unix_cleanup::cleanup(&root)
        }).await.map_err(|_|"Unix cleanup worker failed".to_string())?
    }
    #[cfg(not(any(windows,target_os="macos",target_os="linux")))]
    { let _=app; Ok(false) }
    #[cfg(windows)]
    {
        let root=vault::root()?;
        note(&root,"Cleanup check started");
        macro_rules! defer { ($reason:expr) => {{note(&root,$reason);return Ok(false);}}; }
        if crate::native_update::signing_key().is_none(){defer!("Deferred: unsigned build");}
        let handoff=std::env::args().find_map(|s|s.strip_prefix("--bridge-ready=").map(str::to_owned));
        if handoff.as_ref().is_some_and(|n|n.len()!=32||!n.bytes().all(|b|b.is_ascii_hexdigit())){defer!("Deferred: invalid migration handoff");}
        if handoff.is_some()&&!crate::layout::legacy_mode(){defer!("Deferred: existing migrated installation");}
        if root.join("electron-cleanup-complete.json").is_file(){
            let source=dirs::config_dir().map(|p|p.join("SG-Client"));
            if crate::layout::legacy_mode()||!source.is_some_and(|p|p.is_dir())||root.join("recovery/previous-electron").exists(){defer!("Already completed");}
        }
        // During the first native startup, the bridge writes its completion record
        // only after it has verified the native acknowledgement. Wait for that
        // exact nonce rather than requiring a second native launch.
        let marker=if handoff.is_some(){crate::layout::legacy_root()?.join("bridge-complete.json")}else{root.join("bridge-complete.json")};
        let record=if let Some(nonce)=handoff.as_ref(){
            note(&root,"Waiting for migration handoff completion");
            let wait=async {
                loop {
                    if let Ok(raw)=std::fs::read(&marker){
                        if let Ok(v)=serde_json::from_slice::<serde_json::Value>(&raw){
                            if v["nonce"].as_str()==Some(nonce.as_str()) && v["version"].as_str()==Some(env!("CARGO_PKG_VERSION")) && v["completedAt"].as_u64().unwrap_or(0)>0{return v;}
                        }
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(250)).await;
                }
            };
            match tokio::time::timeout(std::time::Duration::from_secs(30),wait).await{
                Ok(v)=>{note(&root,"Migration handoff confirmed on first startup");v},
                Err(_)=>{defer!("Deferred: migration handoff not confirmed");}
            }
        }else{
            let Ok(raw)=std::fs::read(&marker) else{defer!("Deferred: missing migration marker");};
            serde_json::from_slice::<serde_json::Value>(&raw).map_err(|_|{note(&root,"Deferred: invalid migration marker");"Registro de migración inválido."})?
        };
        if !record["version"].as_str().is_some_and(|s|s.starts_with("2.")) || record["completedAt"].as_u64().unwrap_or(0)==0{defer!("Deferred: invalid migration record");}
        let local=std::env::var_os("LOCALAPPDATA").ok_or("LocalAppData no disponible.")?;
        let expected=std::path::PathBuf::from(local).join("SG-Client Native").join("sg-client.exe");
        let current=std::env::current_exe().map_err(|_|"Ejecutable no disponible.")?;
        let expected=dunce::canonicalize(expected).map_err(|_|{note(&root,"Deferred: expected executable unavailable");"Ruta nativa inválida."})?;
        let current=dunce::canonicalize(current).map_err(|_|{note(&root,"Deferred: current executable unavailable");"Ruta nativa inválida."})?;
        if !current.to_string_lossy().eq_ignore_ascii_case(&expected.to_string_lossy()){defer!("Deferred: executable path mismatch");}
        let auth=app.state::<AuthState>();
        
        note(&root,"Waiting for authentication");
        let _guard = match tokio::time::timeout(
            std::time::Duration::from_secs(60),
            auth.operation.lock()
        ).await {
            Ok(guard) => guard,
            Err(_) => { defer!("Deferred: authentication timeout"); }
        };
        note(&root,"Authentication lock acquired");
        if app.state::<GameState>().has_jobs(){defer!("Deferred: Minecraft active");}
        let v=vault::load().map_err(|e|{note(&root,"Deferred: vault unavailable");e})?;
        let Some(id)=v.active_id.as_ref() else{defer!("Deferred: no active account");};
        if !auth.session.lock().await.as_ref().is_some_and(|s|&s.profile.id==id){defer!("Deferred: account not validated");}
        let system=std::env::var_os("SystemRoot").ok_or("SystemRoot no disponible.")?;
        let ps=std::path::PathBuf::from(system).join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
        use std::os::windows::process::CommandExt;
        let script=format!("$nativePid = {};\n$cleanupVersion = '{}';\n$legacyLayout = ${};\n{}",std::process::id(),env!("CARGO_PKG_VERSION"),if crate::layout::legacy_mode(){"true"}else{"false"},include_str!("electron_cleanup.ps1"));
        // Detached worker waits for this process to exit before invoking the old uninstaller.
        let child=std::process::Command::new(ps).args(["-NoProfile","-NonInteractive","-Command",&script])
            .creation_flags(0x08000200).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).spawn();
        match child{
            Ok(_)=>{note(&root,"Cleanup worker scheduled for normal exit");Ok(true)},
            Err(_)=>{note(&root,"Deferred: worker could not start");Err("No se pudo iniciar la limpieza.".into())}
        }
    }
}
