//! Non-destructive startup recovery and local maintenance.
//! Never downgrade executable or delete accounts/instance data.
use std::{fs,io::Write,path::{Path,PathBuf},sync::atomic::{AtomicBool,Ordering},time::{Duration,SystemTime}};
use serde_json::{Value,json};
use tauri::{AppHandle,State};
static SAFE:AtomicBool=AtomicBool::new(false);
const VERSION:&str=env!("CARGO_PKG_VERSION");
fn marker(name:&str)->Result<PathBuf,String>{Ok(crate::layout::config_root()?.join(name))}
fn write_new(p:&Path,bytes:&[u8])->Result<(),String>{
 if let Some(parent)=p.parent(){crate::layout::ensure_dir(parent)?;}
 let mut f=fs::OpenOptions::new().write(true).create_new(true).open(p).map_err(|_|"Recovery file unavailable.")?;
 f.write_all(bytes).and_then(|_|f.sync_all()).map_err(|_|"Could not save recovery file.".into())
}
fn remove_marker(p:&Path)->Result<(),String>{
 if let Some(m)=crate::layout::metadata(p)?{
  if !m.is_file(){return Err("Invalid recovery marker.".into());}
  fs::remove_file(p).map_err(|_|"Could not clear recovery marker.")?;
 }
 Ok(())
}
fn previous(p:&Path)->Result<u64,String>{
 let Some(m)=crate::layout::metadata(p)?else{return Ok(0);};
 if !m.is_file()||m.len()>1024{return Err("Invalid startup marker.".into());}
 let v:Value=serde_json::from_slice(&fs::read(p).map_err(|_|"Startup marker unreadable.")?).unwrap_or(Value::Null);
 Ok(if v["version"].as_str()==Some(VERSION){v["attempt"].as_u64().unwrap_or(0).min(100)}else{0})
}
pub fn begin()->Result<(),String>{
 let startup=marker("startup-pending.json")?;let safe=marker("safe-mode")?;
 let attempts=previous(&startup)?.saturating_add(1);
 let forced=crate::layout::metadata(&safe)?.is_some_and(|m|m.is_file());
 if forced||attempts>=3{
  if !forced{write_new(&safe,b"SG-Client safe mode")?;}
  SAFE.store(true,Ordering::Release);
 }
 remove_marker(&startup)?;
 write_new(&startup,json!({"version":VERSION,"attempt":attempts}).to_string().as_bytes())?;
 if active(){crate::app_log::info("recovery","Safe mode enabled");}
 Ok(())
}
pub fn active()->bool{SAFE.load(Ordering::Acquire)}
pub fn ready()->Result<(),String>{remove_marker(&marker("startup-pending.json")?)}
#[tauri::command]
pub fn recovery_status()->Value{
 let blocked=crate::layout::blocked();
 json!({"safeMode":active(),"migrationDeferred":crate::layout::migration_deferred(),
  "storageBlocked":blocked.is_some(),"storageReason":blocked,"storageChoice":crate::layout::explicit_choice(),
  "storageChoices":if blocked.is_some(){crate::layout::storage_choices()}else{json!([])}})
}
#[tauri::command]
pub async fn recovery_select_storage(app:AppHandle,id:String)->Result<(),String>{
 crate::layout::select_storage(&id)?;
 app.restart();
 #[allow(unreachable_code)] Ok(())
}
#[tauri::command]
pub async fn recovery_retry_storage(app:AppHandle,state:State<'_,crate::auth::AuthState>,games:State<'_,crate::game_launch::GameState>)->Result<(),String>{
 let _guard=state.operation.try_lock().map_err(|_|"Wait for the current operation.")?;
 if games.has_jobs(){return Err("Close Minecraft before restarting the launcher.".into());}
 if crate::layout::blocked().is_none()&&!crate::layout::explicit_choice(){return Err("No storage recovery is pending.".into());}
 crate::layout::clear_choice()?;
 if crate::layout::blocked().is_none(){ready()?;}
 app.restart();
 #[allow(unreachable_code)] Ok(())
}
#[tauri::command]
pub fn recovery_ready()->Result<(),String>{ready()?;crate::performance::ready();Ok(())}
#[tauri::command]
pub async fn recovery_restart(app:AppHandle,state:State<'_,crate::auth::AuthState>,games:State<'_,crate::game_launch::GameState>,safe:bool)->Result<(),String>{
 let _guard=state.operation.try_lock().map_err(|_|"Wait for the current operation.")?;
 if games.has_jobs(){return Err("Close Minecraft before restarting the launcher.".into());}
 let p=marker("safe-mode")?;
 if safe{if crate::layout::metadata(&p)?.is_none(){write_new(&p,b"SG-Client safe mode")?;}}else{remove_marker(&p)?;}
 ready()?;
 app.restart();
 #[allow(unreachable_code)] Ok(())
}
pub fn effective(mut prefs:Value)->Value{
 if active(){
  prefs["jvmArgs"]=json!("");
  prefs["javaMode"]=json!("auto");
  prefs["reduceMotion"]=json!(true);
  prefs["fasterStartup"]=json!(false);
 }
 prefs
}
// Keep only bounded copies of launcher settings, never the encrypted vault.
pub fn settings_backup()->Result<(),String>{
 let config=crate::layout::config_root()?;let source=config.join("native-settings.json");
 let Some(m)=crate::layout::metadata(&source)?else{return Ok(());};
 if !m.is_file()||m.len()>65536{return Err("Invalid settings backup source.".into());}
 let data=fs::read(&source).map_err(|_|"Settings backup unavailable.")?;

 let folder=config.join("recovery/settings");crate::layout::ensure_dir(&folder)?;
 let name=format!("settings.{}-{:016x}.json",chrono::DateTime::<chrono::Utc>::from(SystemTime::now()).format("%Y-%m-%d-%H%M%S"),rand::random::<u64>());
 write_new(&folder.join(name),&data)?;
 let mut logs=fs::read_dir(&folder).map_err(|_|"Settings recovery unavailable.")?.flatten().filter(|e|{
  let n=e.file_name();let n=n.to_string_lossy();
  let key=n.strip_prefix("settings.").and_then(|s|s.strip_suffix(".json"));
  key.is_some_and(|s|s.len()==34&&s.bytes().all(|b|b.is_ascii_hexdigit()||b==b'-'))&&crate::layout::metadata(&e.path()).is_ok_and(|m|m.is_some_and(|m|m.is_file()))
 }).map(|e|e.path()).collect::<Vec<_>>();
 logs.sort();let n=logs.len().saturating_sub(5);for p in logs.into_iter().take(n){let _=fs::remove_file(p);}
 Ok(())
}
#[tauri::command]
pub async fn recovery_restore_settings(state:State<'_,crate::auth::AuthState>,games:State<'_,crate::game_launch::GameState>)->Result<Value,String>{
 let _guard=state.operation.try_lock().map_err(|_|"Wait for the current operation.")?;
 if games.has_jobs(){return Err("Close Minecraft before restoring settings.".into());}
 let folder=crate::layout::config_root()?.join("recovery/settings");
 crate::layout::plain_dir(&folder)?;
 let mut files=fs::read_dir(&folder).map_err(|_|"No previous settings backup.")?.flatten().filter_map(|e|{
  let name=e.file_name();let n=name.to_str()?;
  let key=n.strip_prefix("settings.")?.strip_suffix(".json")?;
  if key.len()!=34||!key.bytes().all(|b|b.is_ascii_hexdigit()||b==b'-'){return None;}
  let m=crate::layout::metadata(&e.path()).ok()??;
  (m.is_file()&&m.len()<=65536).then(||e.path())
 }).collect::<Vec<_>>();
 files.sort();
 for p in files.into_iter().rev(){
  let Ok(bytes)=fs::read(p)else{continue;};let Ok(v)=serde_json::from_slice::<Value>(&bytes)else{continue;};
  if v.is_object(){crate::settings::native_settings_save(v)?;crate::app_log::info("recovery","Previous settings restored");return Ok(json!({"restored":true}));}
 }
 Err("No valid previous settings backup.".into())
}
// Only launcher-generated partial-download filename shapes in managed storage.
// Keep resumable downloads for 30 days; never traverse links or instance folders.
fn partial_name(n:&str)->bool{
 n.strip_suffix(".part").and_then(|s|s.rsplit_once(".sg-")).is_some_and(|(_,h)|(h.len()==16||h.len()==40||h.len()==64)&&h.bytes().all(|b|b.is_ascii_hexdigit()))
}
fn sweep(root:&Path,depth:u8,budget:&mut usize)->u64{
 if depth==0||*budget==0||crate::layout::plain_dir(root).is_err(){return 0;}
 let Ok(rows)=fs::read_dir(root)else{return 0;};let mut freed=0u64;
 for e in rows.flatten(){
  if *budget==0{break;}*budget-=1;
  let p=e.path();let Ok(Some(m))=crate::layout::metadata(&p)else{continue;};
  if m.is_dir(){freed=freed.saturating_add(sweep(&p,depth-1,budget));}
  else if m.is_file()&&partial_name(&e.file_name().to_string_lossy())&&m.modified().ok().and_then(|t|t.elapsed().ok()).is_some_and(|age|age>Duration::from_secs(30*86400)){
   if fs::remove_file(&p).is_ok(){freed=freed.saturating_add(m.len());}
  }
 }
 freed
}
pub fn clean_stale()->u64{
 if crate::layout::legacy_mode(){return 0;}
 let Ok(game)=crate::storage::game_root()else{return 0;};let mut budget=30_000;let mut bytes=0u64;
 for name in ["assets","libraries","versions","runtimes","installers"]{bytes=bytes.saturating_add(sweep(&game.join(name),18,&mut budget));}
 if let Ok(cache)=crate::storage::cache_root(){bytes=bytes.saturating_add(sweep(&cache,12,&mut budget));}
 crate::app_log::count("maintenance","Expired partial bytes removed",bytes);bytes
}
#[cfg(test)]
mod tests{
 use super::*;
 #[test]fn only_owned_partial_names(){assert!(partial_name("thing.sg-0123456789abcdef.part"));assert!(partial_name(&format!("file.sg-{}.part","a".repeat(40))));for n in ["world.part","settings.json","a.sg-not-a-hash.part","a.sg-0123456789abcdef.zip"]{assert!(!partial_name(n));}}
 #[test]fn marker_counts_only_current_version(){let p=std::env::temp_dir().join(format!("sg-startup-test-{:032x}",rand::random::<u128>()));fs::write(&p,json!({"version":VERSION,"attempt":2}).to_string()).unwrap();assert_eq!(previous(&p).unwrap(),2);fs::write(&p,json!({"version":"old","attempt":9}).to_string()).unwrap();assert_eq!(previous(&p).unwrap(),0);fs::remove_file(p).unwrap();}
}
