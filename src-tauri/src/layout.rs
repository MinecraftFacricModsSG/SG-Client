//! Versioned storage layout. Only relocate known launcher-owned entries; never
//! merge, overwrite or recursively delete any previous installation.
use std::{fs,io::ErrorKind,path::{Path,PathBuf},sync::OnceLock};

fn preview()->bool{cfg!(debug_assertions)||env!("CARGO_PKG_VERSION").contains('-')}
pub fn legacy_root()->Result<PathBuf,String>{
 Ok(dirs::config_dir().ok_or("AppData unavailable.")?.join(if preview(){"SG-Client-Native-Preview"}else{"SG-Client-Native"}))
}
pub fn app_root()->Result<PathBuf,String>{
 Ok(dirs::config_dir().ok_or("AppData unavailable.")?.join("CarlitosSG").join(if preview(){"SG-Client-Preview"}else{"SG-Client"}))
}
// Retired Electron data is still the fallback source for lazy world migration.
pub fn electron_root()->Result<PathBuf,String>{
 let base=dirs::config_dir().ok_or("AppData unavailable.")?;
 let original=base.join("SG-Client");
 if metadata(&original)?.is_some(){return Ok(original);}
 let archived=base.join("CarlitosSG/SG-Client/config/recovery/previous-electron");
 if metadata(&archived)?.is_some(){plain_dir(&archived)?;return Ok(archived);}
 Ok(original)
}
pub fn bridge_invocation()->bool{
 std::env::args().any(|s|s.starts_with("--bridge-ready=")||s=="--import-legacy-vault")
}
// The deployed Electron bridge still exchanges files in the original folder.
// Complete that protocol first; migrate on the next independent startup.
pub fn legacy_mode()->bool{
 static MODE:OnceLock<bool>=OnceLock::new();
 *MODE.get_or_init(||bridge_invocation()&&!app_root().is_ok_and(|p|p.join("config/native-vault.bin").is_file()))
}
pub fn config_root()->Result<PathBuf,String>{
 if legacy_mode(){legacy_root()}else{Ok(app_root()?.join("config"))}
}
pub fn default_data()->Result<PathBuf,String>{
 if legacy_mode(){legacy_root()}else{Ok(app_root()?.join("data"))}
}
pub fn logs()->Result<PathBuf,String>{Ok(default_data()?.join("logs"))}
pub fn imports()->Result<PathBuf,String>{
 if legacy_mode(){Ok(legacy_root()?.join("native-imports"))}else{Ok(default_data()?.join("temp/imports"))}
}
pub fn game_at(data:&Path)->PathBuf{if legacy_mode(){data.join("native-game")}else{data.to_owned()}}
pub fn instances_at(data:&Path)->PathBuf{data.join(if legacy_mode(){"native-instances"}else{"instances"})}
pub fn cache_at(data:&Path)->PathBuf{data.join(if legacy_mode(){"native-cache"}else{"cache"})}
pub const GAME_ENTRIES:&[&str]=&["assets","libraries","versions","runtimes","installers","launcher_profiles.json","launcher_profiles_microsoft_store.json"];
pub fn data_entries()->Vec<&'static str>{
 if legacy_mode(){vec!["native-game","native-cache","native-instances"]}else{GAME_ENTRIES.iter().copied().chain(["instances","cache"]).collect()}
}
pub fn metadata(path:&Path)->Result<Option<fs::Metadata>,String>{
 match fs::symlink_metadata(path){
  Ok(m)=>{
   #[cfg(windows)]{use std::os::windows::fs::MetadataExt;if m.file_attributes()&0x400!=0{return Err("Storage reparse point refused.".into());}}
   if m.file_type().is_symlink()||!(m.is_file()||m.is_dir()){return Err("Unsafe storage entry.".into());}Ok(Some(m))
  },
  Err(e)if e.kind()==ErrorKind::NotFound=>Ok(None),
  Err(_)=>Err("Storage entry unavailable.".into())
 }
}
pub fn plain_dir(path:&Path)->Result<(),String>{
 for p in path.ancestors(){if !p.is_absolute(){break;}if let Some(m)=metadata(p)?{if !m.is_dir(){return Err("Unsafe storage directory.".into());}}}
 Ok(())
}
pub fn ensure_dir(path:&Path)->Result<(),String>{
 plain_dir(path)?;fs::create_dir_all(path).map_err(|_|"Could not create storage directory.".into())
}
fn relocate(from:&Path,to:&Path)->Result<(),String>{
 if from==to{return Ok(());}
 if let Some(parent)=from.parent(){plain_dir(parent)?;}
 if let Some(parent)=to.parent(){plain_dir(parent)?;}
 let Some(_)=metadata(from)? else{return Ok(());};
 if let Some(m)=metadata(to)?{
  // Empty directories may have been created by a clean install or interrupted
  // startup before the old bridge delivered its vault. Never remove nonempty ones.
  if !m.is_dir()||!metadata(from)?.is_some_and(|m|m.is_dir())||fs::remove_dir(to).is_err(){return Err("Storage migration conflict; both copies preserved.".into());}
 }
 if let Some(parent)=to.parent(){ensure_dir(parent)?;}
 // Same-volume rename retains all bytes, permissions and encrypted credentials.
 fs::rename(from,to).map_err(|_|"Could not move previous storage; close other applications.".into())
}
fn remove_empty(path:&Path){
 // No recursive removal, even for unknown leftovers or legacy preview data.
 if metadata(path).is_ok_and(|m|m.is_some_and(|m|m.is_dir())){let _=fs::remove_dir(path);}
}
fn game_layout(old:&Path,new:&Path)->Result<(),String>{
 plain_dir(old)?;ensure_dir(new)?;
 let game=old.join("native-game");
 if let Some(m)=metadata(&game)?{
  if !m.is_dir(){return Err("Previous game folder is invalid.".into());}
  for name in GAME_ENTRIES{relocate(&game.join(name),&new.join(name))?;}
  // Forge may have created additional files; keep them intact in the old folder.
  remove_empty(&game);
 }
 relocate(&old.join("native-instances"),&new.join("instances"))?;
 relocate(&old.join("native-cache"),&new.join("cache"))?;
 Ok(())
}
fn custom_location(pointer:&Path)->Result<Option<PathBuf>,String>{
 let Some(m)=metadata(pointer)? else{return Ok(None);};
 if !m.is_file()||m.len()>16384{return Err("Storage location setting invalid.".into());}
 let raw=fs::read(pointer).map_err(|_|"Storage location unreadable.")?;
 let v:serde_json::Value=serde_json::from_slice(&raw).map_err(|_|"Storage location invalid.")?;
 let p=PathBuf::from(v["path"].as_str().ok_or("Storage location invalid.")?);
 if !p.is_absolute(){return Err("Storage location invalid.".into());}
 plain_dir(&p)?;
 if !metadata(&p)?.is_some_and(|m|m.is_dir())||!metadata(&p.join(".sg-native-data"))?.is_some_and(|m|m.is_file()){return Err("Reconnect the selected game drive before migrating.".into());}
 Ok(Some(p))
}
fn migrate(old:&Path,app:&Path)->Result<(),String>{
 plain_dir(old)?;ensure_dir(app)?;
 let config=app.join("config");let data=app.join("data");let marker=config.join("layout-v2");
 ensure_dir(&config)?;ensure_dir(&data)?;
 let completed=metadata(&marker)?.is_some_and(|m|m.is_file());
 if completed&&(metadata(&config.join("native-vault.bin"))?.is_some()||metadata(&old.join("native-vault.bin"))?.is_none()){return Ok(());}
 if metadata(&old.join("unix-bridge.lock"))?.is_some(){return Err("Finish the previous launcher migration before restarting.".into());}
 // The pointer may have been relocated on a previous interrupted attempt.
 let old_pointer=old.join("native-location.json");
 let pointer=if metadata(&old_pointer)?.is_some(){old_pointer}else{config.join("native-location.json")};
 let custom=custom_location(&pointer)?;
 if let Some(custom)=custom.as_ref(){
  // Do not move a custom disk's data to the system disk. An unusual pointer
  // into the config root must be reviewed rather than losing its contents.
  if custom.as_path()==old||custom.starts_with(&app.join("config")){return Err("Previous custom storage requires review.".into());}
  game_layout(custom,custom)?;
 }
 game_layout(old,&data)?;
 let logs=data.join("logs");
 // Move old logs directory as a unit before creating any new app.log.
 let old_logs=old.join("logs");
 if metadata(&old_logs)?.is_some(){
  if metadata(&logs)?.is_some(){
   relocate(&old_logs,&logs.join("previous-layout"))?;
  }else{relocate(&old_logs,&logs)?;}
 }
 ensure_dir(&logs)?;
 for name in ["native-update.log","electron-cleanup.log"]{
  let dest=logs.join(name);
  let dest=if metadata(&dest)?.is_some(){logs.join("previous-layout").join(name)}else{dest};
  relocate(&old.join(name),&dest)?;
 }
 relocate(&old.join("native-imports"),&data.join("temp/imports"))?;
 for name in ["native-settings.json","wardrobe.json","last-instance.json","native-location.json",
              "bridge-complete.json","electron-cleanup-complete.json","unix-electron-cleanup.json",
              "unix-electron-retired.json",".vault.lock","native-vault.bin"]{
  relocate(&old.join(name),&config.join(name))?;
 }
 if !completed{fs::OpenOptions::new().write(true).create_new(true).open(&marker).map_err(|_|"Could not complete storage migration.")?;}
 remove_empty(old);
 // Keep all unknown/native leftovers together as a recovery archive. A custom
 // location nested inside the old directory must retain its exact absolute path.
 if metadata(old)?.is_some()&&!custom.as_ref().is_some_and(|p|p.starts_with(old)){
  let archive=config.join("recovery").join("previous-native");
  if metadata(&archive)?.is_none(){let _=relocate(old,&archive);}
 }
 Ok(())
}
pub fn initialize()->Result<(),String>{
 if legacy_mode(){ensure_dir(&legacy_root()?)?;}else if !bridge_invocation(){migrate(&legacy_root()?,&app_root()?)?;}
 ensure_dir(&config_root()?)?;ensure_dir(&logs()?)?;
 if !preview()&&!bridge_invocation(){if let Some(base)=dirs::config_dir(){remove_empty(&base.join("SG-Client-Native-Preview"));}}
 let data=match crate::storage::data_root(){Ok(p)=>p,Err(_)=>{
  // After a successful migration a disconnected game disk must not block the
  // GUI or cause data to be written to a different drive.
  return Ok(());
 }};
 let game=game_at(&data);
 for name in ["assets/indexes","assets/objects","assets/skins","libraries","versions","runtimes","installers"]{ensure_dir(&game.join(name))?;}
 ensure_dir(&instances_at(&data))?;ensure_dir(&cache_at(&data))?;
 Ok(())
}

#[cfg(test)]
mod tests{
 use super::*;
 fn fixture()->PathBuf{let p=std::env::temp_dir().canonicalize().unwrap().join(format!("sg-layout-{:032x}",rand::random::<u128>()));fs::create_dir(&p).unwrap();p}
 #[test]fn migrates_without_losing_vault_worlds_or_unknown_files(){
  let p=fixture();let old=p.join("old");let app=p.join("new");
  fs::create_dir_all(old.join("native-game/assets/objects")).unwrap();
  fs::create_dir_all(old.join("native-instances/id/saves")).unwrap();
  fs::write(old.join("native-vault.bin"),b"encrypted").unwrap();
  fs::write(old.join("native-instances/id/saves/world"),b"world").unwrap();
  fs::write(old.join("unknown"),b"keep").unwrap();
  migrate(&old,&app).unwrap();migrate(&old,&app).unwrap();
  assert_eq!(fs::read(app.join("config/native-vault.bin")).unwrap(),b"encrypted");
  assert_eq!(fs::read(app.join("data/instances/id/saves/world")).unwrap(),b"world");
  assert!(app.join("data/assets/objects").is_dir());assert!(app.join("config/recovery/previous-native/unknown").is_file());assert!(!old.exists());
  fs::remove_dir_all(p).unwrap();
 }
 #[test]fn conflicts_preserve_both_copies(){
  let p=fixture();let a=p.join("a");let b=p.join("b");fs::write(&a,b"old").unwrap();fs::write(&b,b"new").unwrap();
  assert!(relocate(&a,&b).is_err());assert_eq!(fs::read(&a).unwrap(),b"old");assert_eq!(fs::read(&b).unwrap(),b"new");fs::remove_dir_all(p).unwrap();
 }
 #[test]fn custom_drive_stays_in_place_and_missing_drive_is_rejected(){
  let p=fixture();let old=p.join("old");let app=p.join("new");let drive=p.join("custom");
  fs::create_dir_all(&old).unwrap();fs::create_dir_all(drive.join("native-instances")).unwrap();
  fs::write(old.join("native-location.json"),serde_json::json!({"path":drive}).to_string()).unwrap();
  assert!(migrate(&old,&app).is_err());assert!(old.join("native-location.json").exists());
  fs::write(drive.join(".sg-native-data"),b"marker").unwrap();
  migrate(&old,&app).unwrap();assert!(drive.join("instances").is_dir());assert!(app.join("config/native-location.json").is_file());
  fs::remove_dir_all(p).unwrap();
 }
 #[cfg(unix)]#[test]fn symlinks_are_not_followed(){
  let p=fixture();let a=p.join("a");let b=p.join("b");fs::write(&a,b"keep").unwrap();std::os::unix::fs::symlink(&a,&b).unwrap();
  assert!(relocate(&b,&p.join("c")).is_err());assert_eq!(fs::read(&a).unwrap(),b"keep");fs::remove_dir_all(p).unwrap();
 }
}
