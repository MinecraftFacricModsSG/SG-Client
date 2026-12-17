//! Opt-in diagnostics and verified local backups; no account tokens or uploads.
use crate::{auth::AuthState,game_launch::GameState,layout,storage};
use serde_json::{Value,json};
use std::{fs,path::Path,io::Write,time::SystemTime};
use tauri::{AppHandle,State};
use tauri_plugin_dialog::DialogExt;

fn writable(path:&Path)->bool{
 if layout::ensure_dir(path).is_err(){return false;}
 let p=path.join(format!(".sg-write-test-{:032x}",rand::random::<u128>()));
 let Ok(mut f)=fs::OpenOptions::new().write(true).create_new(true).open(&p)else{return false;};
 let good=f.write_all(b"SG").and_then(|_|f.sync_all()).is_ok();drop(f);
 fs::remove_file(p).is_ok()&&good
}
fn row(name:&'static str,status:&'static str,detail:&'static str)->Value{json!({"name":name,"state":status,"detail":detail})}
#[tauri::command]
pub async fn maintenance_status()->Result<Value,String>{
 let (connections,java,gpu)=tokio::join!(crate::renderer_api::renderer_diagnostics(),crate::java_settings::java_status(),crate::gpu::gpu_report());
 let config=layout::config_root()?;
 let config_ok=layout::plain_dir(&config).is_ok()&&config.is_dir();
 let data_ok=storage::data_root().is_ok_and(|p|layout::plain_dir(&p).is_ok()&&p.is_dir());
 // Diagnostics never execute a custom Java binary or claim the vault is authenticated.
 let saved=layout::metadata(&config.join("native-vault.bin")).is_ok_and(|m|m.is_some_and(|m|m.is_file()));
 let java_installed=java.as_ref().ok().and_then(|v|v["installed"].as_array()).is_some_and(|v|!v.is_empty());
 let java_custom=java.as_ref().is_ok_and(|v|v["mode"]=="custom");
 let gpu_state=match gpu{Ok(v)if v["worst"]=="missing"=>row("Graphics driver","warning","Basic display driver detected"),Ok(_)=>row("Graphics driver","info","Adapter detected; driver freshness not verified"),Err(_)=>row("Graphics driver","info","Automatic detection unavailable on this platform")};
 let mut rows=vec![
  if config_ok{row("Configuration","ok","Configuration directory available")}else{row("Configuration","warning","Configuration directory unavailable")},
  if data_ok{row("Game storage","ok","Selected game folder available")}else{row("Game storage","warning","Selected game folder unavailable")},
  if layout::logs().is_ok_and(|p|writable(&p)){row("Local logging","ok","Log folder writable")}else{row("Local logging","warning","Log folder is not writable")},
  if saved{row("Saved credentials","info","Encrypted vault found; not authenticated by this test")}else{row("Saved credentials","info","No local vault yet")},
  if java_custom{row("Java","info","Custom Java selected; use the Java test in Settings")}else if java_installed{row("Java","ok","Downloaded runtime detected")}else{row("Java","info","Runtime will be downloaded when needed")},
  gpu_state,
  if crate::native_update::signing_key().is_some(){row("Signed updates","ok","Updater configured")}else{row("Signed updates","info","Signed updater unavailable in this build")},
  if crate::recovery::active(){row("Startup recovery","warning","Safe mode active")}else{row("Startup recovery","ok","Normal mode")},
  row("File integrity","info","Use Repair instance for full verified file checks")
 ];
 if let Ok(Value::Array(v))=connections{for c in v{
  rows.push(json!({"name":c["name"],"state":if c["ok"]==true{"ok"}else{"warning"},"detail":format!("HTTP {} · {} ms",c["status"].as_u64().unwrap_or(0),c["ms"].as_u64().unwrap_or(0))}));
 }}else{rows.push(row("Services","warning","Connection test unavailable"));}
 let info=crate::settings::native_system_info().unwrap_or(Value::Null);
 Ok(json!({"results":rows,"safeMode":crate::recovery::active(),"recommendedMemoryMb":info["recommendedMemoryMb"]}))
}

#[tauri::command]
pub async fn maintenance_cleanup(state:State<'_,AuthState>,games:State<'_,GameState>)->Result<Value,String>{
 let _guard=state.operation.try_lock().map_err(|_|"Wait for the current operation.")?;
 if games.has_jobs(){return Err("Close Minecraft before maintenance.".into());}
 let bytes=tokio::task::spawn_blocking(crate::recovery::clean_stale).await.map_err(|_|"Maintenance interrupted.")?;
 Ok(json!({"freedBytes":bytes}))
}
#[tauri::command]
pub async fn maintenance_backup(app:AppHandle,state:State<'_,AuthState>,games:State<'_,GameState>,id:Option<String>)->Result<Value,String>{
 let _guard=state.operation.try_lock().map_err(|_|"Wait for the current operation.")?;
 if games.has_jobs(){return Err("Close Minecraft before backing up worlds.".into());}
 if id.as_ref().is_some_and(|s|!crate::instances::valid_id(s)){return Err("Invalid instance.".into());}
 let picker=app.clone();
 let dest=tokio::task::spawn_blocking(move||picker.dialog().file().blocking_pick_folder()).await.map_err(|_|"Selection interrupted.")?;
 let Some(dest)=dest else{return Ok(json!({"canceled":true}));};
 let dest=dest.into_path().map_err(|_|"Invalid destination.")?;
 tokio::task::spawn_blocking(move||{
  layout::plain_dir(&dest)?;
  let dest=dunce::canonicalize(dest).map_err(|_|"Destination unavailable.")?;
  let config=layout::config_root()?;let data=storage::data_root()?;
  // Refuse any destination inside live launcher storage, also after canonicalization.
  for p in [config.clone(),data.clone(),layout::default_data()?]{
   if dunce::canonicalize(p).is_ok_and(|p|dest.starts_with(p)){return Err("Choose a backup destination outside launcher storage.".into());}
  }
  let mut entries=Vec::new();
  for name in ["native-settings.json","wardrobe.json"]{let p=config.join(name);if layout::metadata(&p)?.is_some(){entries.push((p,std::path::PathBuf::from("config").join(name)));}}
  if let Some(id)=id{
   let instance=storage::instances_root()?.join(id);
   layout::plain_dir(&instance)?;
   for name in ["saves","config","options.txt","servers.dat"]{let p=instance.join(name);if layout::metadata(&p)?.is_some(){entries.push((p,std::path::PathBuf::from("instance").join(name)));}}
  }
  if entries.is_empty(){return Err("No local configuration or world data found to back up.".into());}
  let target=dest.join(format!("SG-Client-backup-{}-{:08x}",chrono::DateTime::<chrono::Utc>::from(SystemTime::now()).format("%Y-%m-%d-%H%M%S"),rand::random::<u32>()));
  fs::create_dir(&target).map_err(|_|"Could not create backup folder.")?;
  let incomplete=target.join("INCOMPLETE");fs::write(&incomplete,b"Backup not yet fully verified").map_err(|_|"Could not mark backup.")?;
  let total=entries.iter().fold(0u64,|n,(p,_)|n.saturating_add(storage::size(p)));let mut done=0u64;
  for (source,relative) in entries{let p=target.join(relative);if let Some(parent)=p.parent(){layout::ensure_dir(parent)?;}storage::copy_verified(&source,&p,&app,&mut done,total)?;}
  if total!=done{return Err("Source changed while backing up. Original data preserved.".into());}
  fs::remove_file(incomplete).map_err(|_|"Could not finalize backup.")?;
  crate::app_log::count("maintenance","Backup bytes verified",done);
  Ok(json!({"canceled":false,"verifiedBytes":done,"path":target.to_string_lossy()}))
 }).await.map_err(|_|"Backup interrupted.")?
}

// This deliberately does not ask the backend which instances the account can
// launch. No cached permissions, account tokens or private modpack contents
// are exposed. It is useful even on the sign-in screen during an outage.
#[tauri::command]
pub async fn maintenance_local_storage()->Result<Value,String>{
 tokio::task::spawn_blocking(||{
  let root=storage::data_root()?;let instances=layout::instances_at(&root);let cache=layout::cache_at(&root);
  let mut ids=std::collections::BTreeSet::new();
  for folder in [&instances,&cache]{
   layout::plain_dir(folder)?;
   for entry in fs::read_dir(folder).ok().into_iter().flatten().filter_map(Result::ok){
    if let Some(id)=entry.file_name().to_str().filter(|s|crate::instances::valid_id(s)){
     if layout::metadata(&entry.path()).is_ok_and(|m|m.is_some_and(|m|m.is_dir())){ids.insert(id.to_owned());}
    }
   }
  }
  let mut rows=Vec::new();for id in ids{let data=storage::size(&instances.join(&id));let cached=storage::size(&cache.join(&id));rows.push(json!({"id":id,"bytes":data.saturating_add(cached),"cacheBytes":cached}));}
  let game=layout::game_at(&root);let shared=["assets","libraries","versions","runtimes","installers"].into_iter().fold(0u64,|n,x|n.saturating_add(storage::size(&game.join(x))));
  Ok(json!({"instances":rows,"sharedBytes":shared,"offline":true,"launchAllowed":false}))
 }).await.map_err(|_|"Local storage inspection interrupted.")?
}
