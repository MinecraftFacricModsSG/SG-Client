#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::{Deserialize, Serialize};
use tauri::Manager;
use std::{path::{Path, PathBuf}, time::{Duration, Instant}};

mod vault;
mod layout;
mod app_log;
mod startup_diagnostics;
mod recovery;
mod maintenance;
mod network;
mod performance;
mod auth;
mod instances;
mod cache_crypto;
mod cache_sync;
mod resume;
mod diagnostics;
mod renderer_api;
mod game_prepare;
mod admin;
mod settings;
mod game_launch;
mod stage_recovery;
mod support;
mod system_report;
mod skins;
mod uploads;
mod modrinth;
mod native_update;
mod electron_cleanup;
#[cfg(any(target_os="macos",target_os="linux"))]
mod unix_cleanup;
mod mrpack;
mod discord;
mod legacy_data;
mod java_settings;
mod storage;
mod download_limit;
mod transfer;
mod gpu;
mod hardware;
mod platform;
const API: &str = "https://api-sgclient.carlitossg.com";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Probe { ok: bool, status: Option<u16>, ms: u64, detail: String, protocol: Option<String> }

#[derive(Deserialize)]
struct Health { ok: bool, service: String }

#[tauri::command]
async fn api_health() -> Probe {
    let start = Instant::now();
    let result: Result<(bool, u16, &'static str, String), &'static str> = async {
        let client = auth::http().map_err(|_| "No se pudo inicializar HTTPS")?;
        let response = client.get(format!("{API}/api/health")).timeout(Duration::from_secs(12)).send().await
            .map_err(|_| "No se pudo conectar a la API")?;
        let status = response.status().as_u16();
        let protocol=format!("{:?}",response.version());
        if status != 200 { return Ok((false, status, "Respuesta HTTP inesperada",protocol)); }
        // The expected health payload is tiny; bound the bytes even for chunked bodies.
        let mut response = response;
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| "Respuesta incompleta")? {
            if bytes.len() + chunk.len() > 4096 { return Ok((false,status,"Respuesta demasiado grande",protocol)); }
            bytes.extend_from_slice(&chunk);
        }
        let valid = serde_json::from_slice::<Health>(&bytes).map(|h|h.ok && h.service=="sg-client-backend").unwrap_or(false);
        Ok((valid,status,if valid {"API verificada"} else {"Respuesta no válida de SG-Client"},protocol))
    }.await;
    let ms = start.elapsed().as_millis() as u64;
    match result {
        Ok((ok,status,detail,protocol)) => Probe {ok,status:Some(status),ms,detail:detail.into(),protocol:Some(protocol)},
        Err(detail) => Probe {ok:false,status:None,ms,detail:detail.into(),protocol:None},
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Legacy { found: bool, settings_present: bool, accounts_present: bool, instances: usize, custom_location: bool }

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Location { data_dir: PathBuf }

fn inspect_legacy(root: &Path) -> Legacy {
    // Read-only discovery: do not decrypt sessions or modify Electron data.
    let custom = std::fs::read(root.join("location.json")).ok()
        .filter(|bytes| bytes.len() < 16_384)
        .and_then(|bytes|serde_json::from_slice::<Location>(&bytes).ok())
        .map(|v|{let p=v.data_dir;if let Some(base)=dirs::config_dir(){let original=base.join("SG-Client");if root!=original.as_path(){return layout::rebase_path(&p,&original,root).unwrap_or(p);}}p}).filter(|p|p.is_absolute() && p.is_dir());
    let data = custom.as_deref().unwrap_or(root);
    let instances = std::fs::read_dir(data.join("instances")).ok().map(|entries|
        entries.filter_map(Result::ok).filter(|e|e.file_type().map(|t|t.is_dir()).unwrap_or(false)).count()
    ).unwrap_or(0);
    Legacy {found:root.is_dir(),settings_present:root.join("settings.json").is_file(),
        accounts_present:root.join("session.dat").is_file(),instances,custom_location:custom.is_some()}
}

#[tauri::command]
fn legacy_status() -> Legacy {
    match layout::electron_root() {
        Ok(p) => inspect_legacy(&p),
        Err(_) => Legacy {found:false,settings_present:false,accounts_present:false,instances:0,custom_location:false}
    }
}

fn main() {
    performance::begin();
    let previous=std::panic::take_hook();
    std::panic::set_hook(Box::new(move|info|{
        if startup_diagnostics::is_ready(){app_log::panic();}
        else{startup_diagnostics::record_panic();}
        previous(info);
    }));
    #[cfg(any(target_os="macos",target_os="linux"))]
    if std::env::args().len()==2 && std::env::args().nth(1).as_deref()==Some("--import-legacy-vault") {
        std::process::exit(if vault::import_from_stdin().is_ok(){0}else{1});
    }
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| { if let Some(w)=app.get_webview_window("main"){let _=w.show();let _=w.set_focus();} }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .manage(auth::AuthState::default())
        .manage(game_launch::GameState::default())
        .manage(uploads::Selection::default());
    // Preview/debug builds must not initialize an updater without signing configuration.
    let builder = if let Some(key) = native_update::signing_key() {
        builder.plugin(tauri_plugin_updater::Builder::new().pubkey(key).build())
    } else { builder };
    let startup_error=std::sync::Arc::new(std::sync::Mutex::new(None::<String>));
    let setup_error=startup_error.clone();
    let result=builder
        .setup(move|_app|{
            // The single-instance plugin has acquired its lock before setup.
            if let Err(e)=layout::initialize(){
                startup_diagnostics::record(&e);
                if let Ok(mut error)=setup_error.lock(){*error=Some(e.clone());}
                // Fail closed instead of opening an incomplete vault or game data.
                if let Ok(config)=layout::config_root(){
                    if layout::metadata(&config).is_ok_and(|m|m.is_some_and(|m|m.is_dir()))&&layout::plain_dir(&config).is_ok(){
                        let path=config.join("migration-error.txt");
                        if let Ok(mut f)=std::fs::OpenOptions::new().write(true).create_new(true).open(path){
                            use std::io::Write;let _=writeln!(f,"{e}");
                        }
                    }
                }
                startup_diagnostics::fatal(&e);
                return Err(std::io::Error::other(e).into());
            }
            let _=app_log::start();
            if let Err(_)=recovery::begin(){app_log::error("recovery","Startup marker unavailable");}
            app_log::info("storage","Storage layout ready");
            if storage::data_root().is_err(){app_log::error("storage","Configured game drive unavailable");}
            if layout::migration_deferred(){app_log::info("storage","Root migration deferred; existing native data retained");}
            startup_diagnostics::ready();
            Ok(())
        })
        .on_window_event(|window,event|{if let tauri::WindowEvent::DragDrop(drop)=event{uploads::native_drop(window,drop);}if let tauri::WindowEvent::CloseRequested{api,..}=event{if window.state::<game_launch::GameState>().has_jobs(){api.prevent_close();let _=window.hide();}}})
        .invoke_handler(tauri::generate_handler![api_health, legacy_status, auth::account_status, auth::account_restore, auth::account_login, auth::account_cancel, auth::account_switch, auth::account_remove, instances::list_instances, instances::manifest_summary, cache_sync::prepare_cache, renderer_api::renderer_read, renderer_api::startup_catalog, game_prepare::warm_last_instance, renderer_api::renderer_settings, renderer_api::renderer_window, renderer_api::renderer_external, renderer_api::renderer_diagnostics, game_prepare::game_prepare, game_prepare::game_versions, admin::renderer_mutate, settings::native_settings_get, settings::native_settings_save, settings::native_system_info, game_launch::game_play, game_launch::game_running, game_launch::game_stop, game_launch::game_open_folder, game_launch::game_playtime, renderer_api::renderer_bug_report, recovery::recovery_status, recovery::recovery_ready, recovery::recovery_restart, recovery::recovery_restore_settings, performance::performance_sample, maintenance::maintenance_status, maintenance::maintenance_local_storage, maintenance::maintenance_backup, maintenance::maintenance_cleanup, support::support_open_logs, support::support_copy_system, support::support_save_logs, skins::skin_profile, skins::skin_change, skins::skin_reset, skins::skin_cape, skins::wardrobe_list, skins::wardrobe_edit, skins::wardrobe_apply, skins::skin_pick, skins::skin_export, skins::skin_import_player, uploads::upload_pick, uploads::upload_take_drop, uploads::upload_pick_mod_folder, uploads::config_pick_folder, uploads::library_pick_folder, uploads::whitelist_pick_csv, uploads::upload_inspect, uploads::upload_file, uploads::image_pick, uploads::image_upload, modrinth::modrinth_credits, modrinth::modrinth_search, modrinth::modrinth_install, modrinth::modrinth_check_updates, modrinth::modrinth_apply_update, native_update::native_update, native_update::native_version, native_update::bridge_ready, electron_cleanup::cleanup_electron, mrpack::mrpack_import, mrpack::mrpack_export, java_settings::java_test, java_settings::java_pick, java_settings::java_status, storage::storage_usage, storage::storage_location, storage::storage_open, storage::storage_clean, storage::storage_move, gpu::gpu_report, hardware::hardware_compatibility])
        .build(tauri::generate_context!());
    match result{
        Ok(app)=>app.run(|_,event|{if matches!(event,tauri::RunEvent::Exit){let _=recovery::ready();app_log::info("launcher","Launcher exited");}}),
        Err(_)=>{let reason=startup_error.lock().ok().and_then(|e|e.clone()).unwrap_or_else(||"Launcher initialization failed.".into());startup_diagnostics::fatal(&reason);}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn health_requires_expected_service() {
        let valid = serde_json::from_str::<Health>(r#"{"ok":true,"service":"sg-client-backend"}"#).unwrap();
        assert!(valid.ok && valid.service == "sg-client-backend");
        assert!(serde_json::from_str::<Health>("null").is_err());
    }
    #[test]
    fn discovery_missing_is_non_destructive() {
        let p = std::env::temp_dir().join(format!("sg-preview-missing-{}",std::process::id()));
        assert!(!p.exists());
        let result = inspect_legacy(&p);
        assert!(!result.found);
        assert!(!p.exists());
    }
}
