//! Versioned storage layout. Only relocate known launcher-owned entries; never
//! merge, overwrite or recursively delete any previous installation.
use std::{fs,io::ErrorKind,path::{Path,PathBuf},sync::{OnceLock,atomic::{AtomicBool,Ordering}}};

static ACTIVE_ROOT:OnceLock<PathBuf>=OnceLock::new();
static DEFERRED:OnceLock<String>=OnceLock::new();
static BLOCKED:OnceLock<String>=OnceLock::new();
static FLAT:AtomicBool=AtomicBool::new(false);
static CHOSEN:AtomicBool=AtomicBool::new(false);
pub fn blocked()->Option<&'static str>{BLOCKED.get().map(String::as_str)}
pub fn enter_recovery(reason:String){let _=BLOCKED.set(reason);}
pub fn explicit_choice()->bool{CHOSEN.load(Ordering::Acquire)}
fn require_active()->Result<(),String>{if blocked().is_some(){Err("Resolve storage recovery before accessing launcher data.".into())}else{Ok(())}}
pub fn migration_deferred()->bool{DEFERRED.get().is_some()}

fn preview()->bool{cfg!(debug_assertions)||env!("CARGO_PKG_VERSION").contains('-')}
pub fn legacy_root()->Result<PathBuf,String>{
 Ok(dirs::config_dir().ok_or("AppData unavailable.")?.join(if preview(){"SG-Client-Native-Preview"}else{"SG-Client-Native"}))
}
fn app_name(preview:bool)->&'static str{if preview{"SG-Client-Preview"}else{"SG-Client"}}
fn direct_root(base:&Path,preview:bool)->PathBuf{base.join(app_name(preview))}
fn nested_root(base:&Path,preview:bool)->PathBuf{base.join("CarlitosSG").join(app_name(preview))}
fn pending_electron(base:&Path,preview:bool)->PathBuf{base.join(format!(".{}-electron-migration",app_name(preview)))}
pub fn native_layout(root:&Path)->Result<bool,String>{
 plain_dir(root)?;
 // An ordinary legacy Electron config file is not a native config directory.
 if !metadata(&root.join("config"))?.is_some_and(|m|m.is_dir()){return Ok(false);}
 Ok(metadata(&root.join("config/layout-v2"))?.is_some_and(|m|m.is_file())||
    metadata(&root.join("config/native-vault.bin"))?.is_some_and(|m|m.is_file()))
}
pub fn app_root()->Result<PathBuf,String>{
 require_active()?;
 if let Some(root)=ACTIVE_ROOT.get(){return Ok(root.clone());}
 let base=dirs::config_dir().ok_or("AppData unavailable.")?;
 let direct=direct_root(&base,preview());
 // Old signed bridges retain their original protocol during the handoff.
 // An already-migrated nested installation is used only for that invocation.
 let previous=nested_root(&base,preview());
 if bridge_invocation()&&!native_layout(&direct)?&&native_layout(&previous)?{return Ok(previous);}
 Ok(direct)
}
pub fn electron_root_at(base:&Path)->Result<PathBuf,String>{
 let original=direct_root(base,false);
 let previous=nested_root(base,false);
 for root in [&original,&previous]{
  if native_layout(root)?{
   let archived=root.join("config/recovery/previous-electron");
   if metadata(&archived)?.is_some(){plain_dir(&archived)?;return Ok(archived);}
   let alternate=root.join("config/recovery/previous-electron-additional");
   if metadata(&alternate)?.is_some(){plain_dir(&alternate)?;return Ok(alternate);}
  }
 }
 if !native_layout(&original)?&&metadata(&original)?.is_some(){return Ok(original);}
 let pending=pending_electron(base,false);
 if metadata(&pending)?.is_some(){plain_dir(&pending)?;return Ok(pending);}
 // An active native directory is never a source of Electron files.
 Ok(original.join("config/recovery/previous-electron"))
}
pub fn electron_root()->Result<PathBuf,String>{
 electron_root_at(&dirs::config_dir().ok_or("AppData unavailable.")?)
}
pub fn bridge_invocation()->bool{
 std::env::args().any(|s|s.starts_with("--bridge-ready=")||s=="--import-legacy-vault")
}
// The deployed Electron bridge still exchanges files in the original folder.
// Complete that protocol first; migrate on the next independent startup.
pub fn legacy_mode()->bool{
 if FLAT.load(Ordering::Acquire){return true;}
 static MODE:OnceLock<bool>=OnceLock::new();
 *MODE.get_or_init(||bridge_invocation()&&!app_root().is_ok_and(|p|p.join("config/native-vault.bin").is_file()))
}
pub fn config_root()->Result<PathBuf,String>{
 require_active()?;
 if legacy_mode(){legacy_root()}else{Ok(app_root()?.join("config"))}
}
pub fn default_data()->Result<PathBuf,String>{
 require_active()?;
 if legacy_mode(){legacy_root()}else{Ok(app_root()?.join("data"))}
}
pub fn logs()->Result<PathBuf,String>{Ok(default_data()?.join("logs"))}
pub fn imports()->Result<PathBuf,String>{
 require_active()?;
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
// Path rebasing also handles the case-insensitive Windows spelling of a
// previously selected default/internal data directory.
pub fn rebase_path(path:&Path,old:&Path,new:&Path)->Option<PathBuf>{
 if let Ok(rest)=path.strip_prefix(old){if rest.components().any(|c|!matches!(c,std::path::Component::Normal(_))){return None;}return Some(new.join(rest));}
 #[cfg(windows)]{
  let mut a=path.components();for b in old.components(){
   if !a.next()?.as_os_str().to_string_lossy().eq_ignore_ascii_case(&b.as_os_str().to_string_lossy()){return None;}
  }
  let mut result=new.to_owned();for part in a{if !matches!(part,std::path::Component::Normal(_)){return None;}result.push(part.as_os_str());}return Some(result);
 }
 #[cfg(not(windows))] None
}
fn rebase_native_location(old:&Path,new:&Path)->Result<(),String>{
 let pointer=new.join("config/native-location.json");
 let Some(m)=metadata(&pointer)? else{return Ok(());};
 if !m.is_file()||m.len()>16384{return Err("Storage location setting invalid.".into());}
 let mut v:serde_json::Value=serde_json::from_slice(&fs::read(&pointer).map_err(|_|"Storage location unreadable.")?).map_err(|_|"Storage location invalid.")?;
 let p=PathBuf::from(v["path"].as_str().ok_or("Storage location invalid.")?);
 let Some(dest)=rebase_path(&p,old,new)else{return Ok(());};
 plain_dir(&dest)?;
 if !metadata(&dest.join(".sg-native-data"))?.is_some_and(|m|m.is_file()){return Err("Migrated custom game folder unavailable.".into());}
 v["path"]=serde_json::Value::String(dest.to_string_lossy().into_owned());
 let tmp=pointer.with_extension(format!("sg-{:016x}.part",rand::random::<u64>()));
 use std::io::Write;
 let mut f=fs::OpenOptions::new().write(true).create_new(true).open(&tmp).map_err(|_|"Could not save migrated location.")?;
 if f.write_all(v.to_string().as_bytes()).and_then(|_|f.sync_all()).is_err(){drop(f);let _=fs::remove_file(&tmp);return Err("Could not save migrated location.".into());}
 drop(f);
 if fs::rename(&tmp,&pointer).is_err(){let _=fs::remove_file(&tmp);return Err("Could not activate migrated location.".into());}
 Ok(())
}
fn nonempty_dir(path:&Path)->Result<bool,String>{
 match metadata(path)?{None=>Ok(false),Some(m)if m.is_dir()=>Ok(fs::read_dir(path).map_err(|_|"Storage directory unreadable.")?.next().transpose().map_err(|_|"Storage directory unreadable.")?.is_some()),_=>Err("Storage directory conflict.".into())}
}
// Names are intentionally deterministic so every interrupted rename can be
// resumed. The old Electron directory is held intact until the new native
// directory has been established. No merging or recursive deletion.
fn needs_root_move(base:&Path,preview:bool,previous:&Path)->Result<bool,String>{
 let target=direct_root(base,preview);let nested=nested_root(base,preview);
 let pending=pending_electron(base,preview);
 plain_dir(&target)?;plain_dir(&nested)?;plain_dir(previous)?;
 let complete=metadata(&target.join("config/layout-v2"))?.is_some_and(|m|m.is_file())&&
  (metadata(&target.join("config/native-vault.bin"))?.is_some()||metadata(&previous.join("native-vault.bin"))?.is_none());
 plain_dir(previous)?;
 Ok(nonempty_dir(&nested)?||metadata(&pending)?.is_some()||
   (nonempty_dir(&target)?&&!native_layout(&target)?)||(!complete&&nonempty_dir(previous)?))
}
fn promote_layout(base:&Path,preview:bool,legacy:&Path)->Result<(),String>{
 plain_dir(base)?;
 let target=direct_root(base,preview);let nested=nested_root(base,preview);
 let pending=pending_electron(base,preview);
 plain_dir(&nested)?;plain_dir(&target)?;plain_dir(&pending)?;
 let old_present=nonempty_dir(&nested)?;
 let target_present=nonempty_dir(&target)?;
 let held=metadata(&pending)?.is_some();
 let target_native=native_layout(&target)?;
 if held&&target_present&&!target_native&&!old_present{
  // An interrupted old-native migration creates precisely these directories.
  // Do not merge an unrelated directory into the new layout.
  for entry in fs::read_dir(&target).map_err(|_|"Storage directory unreadable.")?{
   let entry=entry.map_err(|_|"Storage directory unreadable.")?;
   if !["config","data"].iter().any(|n|entry.file_name().as_os_str()==std::ffi::OsStr::new(*n))||!entry.file_type().map_err(|_|"Storage directory unreadable.")?.is_dir(){return Err("Storage migration conflict; both copies preserved.".into());}
  }
 }
 if old_present {
  if !native_layout(&nested)?&&!(nested.join("config").is_dir()&&nested.join("data").is_dir()){return Err("Previous native layout unrecognized; data preserved.".into());}
  if target_native||(target_present&&held){return Err("Storage migration conflict; both copies preserved.".into());}
 }
 if target_present&&!target_native&&!held{
  // Only displace the original Electron folder if a native migration already
  // exists. A player who still needs the original bridge must keep its data.
  if preview||(!old_present&&!metadata(&legacy.join("native-vault.bin"))?.is_some_and(|m|m.is_file())){
   return Err("Previous installation found; finish the Electron bridge before changing storage.".into());
  }
  relocate(&target,&pending)?;
 }
 if old_present{
  // relocate refuses any occupied target; same-volume rename moves the entire
  // vault, data and all unknown entries without following nested links.
  relocate(&nested,&target)?;
 }
 if native_layout(&target)?||metadata(&target.join("config/native-location.json"))?.is_some(){
  rebase_native_location(&nested,&target)?;
 }
 remove_empty(&nested);
 if let Some(parent)=nested.parent(){remove_empty(parent);}
 Ok(())
}
fn finish_root_move(base:&Path,preview:bool)->Result<(),String>{
 let target=direct_root(base,preview);let pending=pending_electron(base,preview);
 if metadata(&pending)?.is_some(){
  let recovery=target.join("config/recovery");
  let first=recovery.join("previous-electron");
  let dest=if metadata(&first)?.is_some(){recovery.join("previous-electron-additional")}else{first};
  if metadata(&dest)?.is_some(){return Err("Previous Electron archives already exist; all copies preserved.".into());}
  relocate(&pending,&dest)?;
 }
 Ok(())
}
// A failed rename or a busy Java process must not destroy startup access to
// the one established native installation. Never select between two native
// copies, never invent a new vault, and never merge data in this fallback.
fn ready_native_root(root:&Path)->Result<bool,String>{
 if !native_layout(root)?{return Ok(false);}
 plain_dir(&root.join("data"))?;
 Ok(metadata(&root.join("config/layout-v2"))?.is_some_and(|m|m.is_file())&&
    metadata(&root.join("config/native-vault.bin"))?.is_some_and(|m|m.is_file())&&
    metadata(&root.join("data"))?.is_some_and(|m|m.is_dir()))
}
fn vault_present(root:&Path)->Result<bool,String>{
 plain_dir(&root.join("config"))?;
 Ok(metadata(&root.join("config/native-vault.bin"))?.is_some_and(|m|m.is_file()))
}
fn ready_flat(root:&Path)->Result<bool,String>{
 plain_dir(root)?;
 if !metadata(&root.join("native-vault.bin"))?.is_some_and(|m|m.is_file()){return Ok(false);}
 // A partially relocated flat installation may still have its vault but no
 // game data. Never automatically fall back to that partial copy.
 for dir in ["native-game","native-instances","native-cache"]{
  if metadata(&root.join(dir))?.is_some_and(|m|m.is_dir()){return Ok(true);}
 }
 Ok(false)
}
fn recover_root(base:&Path,preview:bool,previous:&Path,allow_flat:bool)->Result<Option<PathBuf>,String>{
 let nested=nested_root(base,preview);let direct=direct_root(base,preview);
 let n=vault_present(&nested)?;let d=vault_present(&direct)?;
 plain_dir(previous)?;
 let f=metadata(&previous.join("native-vault.bin"))?.is_some_and(|m|m.is_file());
 // If there are multiple possible account stores, a human must choose.
 if (n as u8)+(d as u8)+(f as u8)>1{return Ok(None);}
 if n&&ready_native_root(&nested)?{return Ok(Some(nested));}
 if d&&ready_native_root(&direct)?{return Ok(Some(direct));}
 // Keep the entire previous layout in place if migration never began. A
 // partially migrated structured root is not safe to mix with a flat root.
 if allow_flat&&f&&ready_flat(previous)?&&!nonempty_dir(&nested)?&&
    !native_layout(&direct)?&&!direct.join("data").exists()&&!direct.join("config").is_dir()&&
    metadata(&pending_electron(base,preview))?.is_none(){
  return Ok(Some(previous.to_owned()));
 }
 Ok(None)
}
fn choice_path(base:&Path,preview:bool)->PathBuf{base.join(format!(".{}-storage-choice",app_name(preview)))}
fn candidate(base:&Path,preview:bool,previous:&Path,id:&str)->Result<PathBuf,String>{
 let root=match id{"direct"=>direct_root(base,preview),"nested"=>nested_root(base,preview),"flat"=>previous.to_owned(),_=>return Err("Invalid storage choice.".into())};
 let ready=if id=="flat"{ready_flat(&root)?}else{ready_native_root(&root)?};
 if !ready{return Err("The selected storage copy is incomplete or unavailable.".into());}
 Ok(root)
}
fn read_choice(base:&Path,preview:bool,previous:&Path)->Result<Option<PathBuf>,String>{
 let path=choice_path(base,preview);plain_dir(base)?;
 let Some(m)=metadata(&path)?else{return Ok(None);};
 if !m.is_file()||m.len()>16{return Err("Invalid saved storage choice.".into());}
 let id=fs::read_to_string(path).map_err(|_|"Storage choice unreadable.")?;
 candidate(base,preview,previous,&id).map(Some)
}
fn save_choice(base:&Path,preview:bool,previous:&Path,id:&str)->Result<(),String>{
 candidate(base,preview,previous,id)?;
 let path=choice_path(base,preview);plain_dir(base)?;
 if metadata(&path)?.is_some_and(|m|!m.is_file()){return Err("Unsafe storage choice.".into());}
 let tmp=base.join(format!(".sg-storage-choice-{:016x}.part",rand::random::<u64>()));
 use std::io::Write;
 let mut f=fs::OpenOptions::new().write(true).create_new(true).open(&tmp).map_err(|_|"Storage choice unavailable.")?;
 let ok=f.write_all(id.as_bytes()).and_then(|_|f.sync_all()).is_ok();drop(f);
 if !ok||fs::rename(&tmp,&path).is_err(){let _=fs::remove_file(&tmp);return Err("Could not save storage choice.".into());}
 Ok(())
}
pub fn storage_choices()->serde_json::Value{
 let Ok(previous)=legacy_root()else{return serde_json::json!([]);};
 let Some(base)=dirs::config_dir()else{return serde_json::json!([]);};
 let mut out=vec![];
 for id in ["direct","nested","flat"]{
  let root=match id{"direct"=>direct_root(&base,preview()),"nested"=>nested_root(&base,preview()),_=>previous.clone()};
  if !metadata(&root).is_ok_and(|m|m.is_some()){continue;}
  let available=candidate(&base,preview(),&previous,id).is_ok();
  // Metadata only. Never open or expose a vault, logs or account information.
  let config=if id=="flat"{root.clone()}else{root.join("config")};
  let modified=plain_dir(&config).ok().and_then(|_|metadata(&config.join("native-vault.bin")).ok().flatten()).and_then(|m|m.modified().ok()).and_then(|p|p.duration_since(std::time::UNIX_EPOCH).ok()).map(|p|p.as_secs());
  out.push(serde_json::json!({"id":id,"path":root.to_string_lossy(),"available":available,"modified":modified}));
 }
 serde_json::json!(out)
}
pub fn select_storage(id:&str)->Result<(),String>{
 if blocked().is_none(){return Err("Storage selection is only allowed during recovery.".into());}
 let base=dirs::config_dir().ok_or("AppData unavailable.")?;
 save_choice(&base,preview(),&legacy_root()?,id)
}
pub fn clear_choice()->Result<(),String>{
 let base=dirs::config_dir().ok_or("AppData unavailable.")?;
 let path=choice_path(&base,preview());plain_dir(&base)?;
 if let Some(m)=metadata(&path)?{
  if !m.is_file(){return Err("Unsafe storage choice.".into());}
  fs::remove_file(&path).map_err(|_|"Could not clear storage choice.")?;
 }
 Ok(())
}
fn prepare_root<F>(base:&Path,preview:bool,previous:&Path,busy:F)->Result<(PathBuf,Option<String>),String>
where F:FnOnce()->Result<bool,String>{
 let target=direct_root(base,preview);
 if let Some(chosen)=read_choice(base,preview,previous)?{return Ok((chosen,Some("Using explicitly selected storage; all other copies preserved.".into())));}
 // Do not inspect unrelated processes on a clean or already migrated install.
 // Unknown Java activity defers actual relocation, not the launcher itself.
 let mut untouched=true;
 let result=(||->Result<(),String>{
  if needs_root_move(base,preview,previous)?&&busy()?{
   return Err("Storage relocation deferred while Minecraft or another application may be using the files.".into());
  }
  untouched=false;
  promote_layout(base,preview,previous)?;
  migrate(previous,&target)?;
  finish_root_move(base,preview)?;
  Ok(())
 })();
 match result{
  Ok(())=>Ok((target,None)),
  Err(reason)=>{
   if let Some(root)=recover_root(base,preview,previous,untouched)?{Ok((root,Some(reason)))}else{Err(reason)}
  }
 }
}
pub fn initialize()->Result<(),String>{
 if legacy_mode(){ensure_dir(&legacy_root()?)?;}else if !bridge_invocation(){
  let base=dirs::config_dir().ok_or("AppData unavailable.")?;
  let previous=legacy_root()?;
  let (root,deferred)=prepare_root(&base,preview(),&previous,||crate::stage_recovery::migration_busy())?;
  if root==previous{FLAT.store(true,Ordering::Release);}
  if read_choice(&base,preview(),&previous)?.is_some(){CHOSEN.store(true,Ordering::Release);}
  let _=ACTIVE_ROOT.set(root);
  if let Some(reason)=deferred{crate::startup_diagnostics::record(&reason);let _=DEFERRED.set(reason);}
 }
 ensure_dir(&config_root()?)?;ensure_dir(&logs()?)?;
 if !preview()&&!bridge_invocation()&&!migration_deferred(){if let Some(base)=dirs::config_dir(){remove_empty(&base.join("SG-Client-Native-Preview"));}}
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
 #[test]fn promotes_nested_root_and_archives_electron_without_losing_any_bytes(){
  let p=fixture();let old=nested_root(&p,false);let target=direct_root(&p,false);
  fs::create_dir_all(old.join("config")).unwrap();fs::create_dir_all(old.join("data/instances/id/saves")).unwrap();
  fs::write(old.join("config/layout-v2"),b"").unwrap();fs::write(old.join("config/native-vault.bin"),b"vault").unwrap();
  fs::write(old.join("data/instances/id/saves/world"),b"world").unwrap();
  fs::create_dir_all(&target).unwrap();fs::write(target.join("session.dat"),b"electron").unwrap();
  promote_layout(&p,false,&p.join("native")).unwrap();finish_root_move(&p,false).unwrap();
  promote_layout(&p,false,&p.join("native")).unwrap();finish_root_move(&p,false).unwrap();
  assert_eq!(fs::read(target.join("config/native-vault.bin")).unwrap(),b"vault");
  assert_eq!(fs::read(target.join("data/instances/id/saves/world")).unwrap(),b"world");
  assert_eq!(fs::read(electron_root_at(&p).unwrap().join("session.dat")).unwrap(),b"electron");
  assert!(!p.join("CarlitosSG").exists());assert!(!pending_electron(&p,false).exists());
  fs::remove_dir_all(p).unwrap();
 }
 #[test]fn resumes_interrupted_root_rename_and_rebases_internal_custom_storage(){
  let p=fixture();let old=nested_root(&p,false);let target=direct_root(&p,false);
  fs::create_dir_all(old.join("config")).unwrap();fs::create_dir_all(old.join("custom")).unwrap();
  fs::write(old.join("config/layout-v2"),b"").unwrap();fs::write(old.join("custom/.sg-native-data"),b"marker").unwrap();
  fs::write(old.join("config/native-location.json"),serde_json::json!({"path":old.join("custom")}).to_string()).unwrap();
  fs::create_dir_all(pending_electron(&p,false)).unwrap();fs::write(pending_electron(&p,false).join("settings.json"),b"keep").unwrap();
  promote_layout(&p,false,&p.join("native")).unwrap();finish_root_move(&p,false).unwrap();
  assert_eq!(custom_location(&target.join("config/native-location.json")).unwrap().unwrap(),target.join("custom"));
  assert!(electron_root_at(&p).unwrap().join("settings.json").is_file());fs::remove_dir_all(p).unwrap();
 }
 #[test]fn refuses_two_native_roots_and_unmigrated_electron(){
  let p=fixture();let old=nested_root(&p,false);let target=direct_root(&p,false);
  fs::create_dir_all(&target).unwrap();fs::write(target.join("session.dat"),b"legacy").unwrap();
  assert!(promote_layout(&p,false,&p.join("native")).is_err());assert!(target.join("session.dat").exists());
  for root in [&old,&target]{fs::create_dir_all(root.join("config")).unwrap();fs::write(root.join("config/layout-v2"),b"").unwrap();}
  assert!(promote_layout(&p,false,&p.join("native")).is_err());assert!(old.join("config/layout-v2").exists());assert!(target.join("config/layout-v2").exists());fs::remove_dir_all(p).unwrap();
 }
 #[test]fn busy_migration_keeps_existing_native_root_and_never_creates_new_vault(){
  let p=fixture();let old=nested_root(&p,false);let target=direct_root(&p,false);
  fs::create_dir_all(old.join("config")).unwrap();fs::create_dir_all(old.join("data/instances/id/saves")).unwrap();
  fs::write(old.join("config/layout-v2"),b"").unwrap();fs::write(old.join("config/native-vault.bin"),b"vault").unwrap();
  fs::write(old.join("data/instances/id/saves/world"),b"world").unwrap();
  fs::create_dir_all(&target).unwrap();fs::write(target.join("session.dat"),b"electron").unwrap();
  let (chosen,deferred)=prepare_root(&p,false,&p.join("legacy"),||Ok(true)).unwrap();
  assert_eq!(chosen,old);assert!(deferred.is_some());assert!(!pending_electron(&p,false).exists());
  assert_eq!(fs::read(target.join("session.dat")).unwrap(),b"electron");
  assert_eq!(fs::read(chosen.join("config/native-vault.bin")).unwrap(),b"vault");
  let (chosen,deferred)=prepare_root(&p,false,&p.join("legacy"),||Err("inventory failed".into())).unwrap();
  assert_eq!(chosen,old);assert!(deferred.is_some());
  let (chosen,deferred)=prepare_root(&p,false,&p.join("legacy"),||Ok(false)).unwrap();
  assert_eq!(chosen,target);assert!(deferred.is_none());
  assert_eq!(fs::read(chosen.join("data/instances/id/saves/world")).unwrap(),b"world");
  fs::remove_dir_all(p).unwrap();
 }
 #[test]fn fallback_refuses_multiple_native_roots_and_unmigrated_electron(){
  let p=fixture();let old=nested_root(&p,false);let target=direct_root(&p,false);
  fs::create_dir_all(&target).unwrap();fs::write(target.join("session.dat"),b"legacy").unwrap();
  assert!(prepare_root(&p,false,&p.join("legacy"),||Ok(true)).is_err());
  for root in [&old,&target]{fs::create_dir_all(root.join("config")).unwrap();fs::create_dir_all(root.join("data")).unwrap();fs::write(root.join("config/layout-v2"),b"").unwrap();fs::write(root.join("config/native-vault.bin"),b"vault").unwrap();}
  assert!(prepare_root(&p,false,&p.join("legacy"),||Ok(true)).is_err());
  assert!(old.join("config/native-vault.bin").exists());assert!(target.join("config/native-vault.bin").exists());fs::remove_dir_all(p).unwrap();
 }
 #[test]fn busy_flat_installation_stays_usable_without_moving_any_files(){
  let p=fixture();let previous=p.join("legacy");let target=direct_root(&p,false);
  fs::create_dir_all(previous.join("native-instances/id/saves")).unwrap();
  fs::write(previous.join("native-vault.bin"),b"old-vault").unwrap();
  fs::write(previous.join("native-instances/id/saves/world"),b"world").unwrap();
  let (chosen,deferred)=prepare_root(&p,false,&previous,||Ok(true)).unwrap();
  assert_eq!(chosen,previous);assert!(deferred.is_some());assert!(!target.exists());
  assert_eq!(fs::read(chosen.join("native-instances/id/saves/world")).unwrap(),b"world");
  let (chosen,deferred)=prepare_root(&p,false,&previous,||Ok(false)).unwrap();
  assert_eq!(chosen,target);assert!(deferred.is_none());
  assert_eq!(fs::read(chosen.join("data/instances/id/saves/world")).unwrap(),b"world");fs::remove_dir_all(p).unwrap();
 }
 #[test]fn busy_current_root_can_open_with_an_incomplete_nested_copy(){
  let p=fixture();let direct=direct_root(&p,false);let nested=nested_root(&p,false);
  fs::create_dir_all(direct.join("config")).unwrap();fs::create_dir_all(direct.join("data")).unwrap();
  fs::write(direct.join("config/layout-v2"),b"").unwrap();fs::write(direct.join("config/native-vault.bin"),b"current").unwrap();
  fs::create_dir_all(nested.join("data")).unwrap();fs::write(nested.join("data/keep"),b"keep").unwrap();
  let (chosen,deferred)=prepare_root(&p,false,&p.join("flat"),||Ok(true)).unwrap();
  assert_eq!(chosen,direct);assert!(deferred.is_some());assert_eq!(fs::read(nested.join("data/keep")).unwrap(),b"keep");fs::remove_dir_all(p).unwrap();
 }
 #[test]fn conflicting_copies_require_explicit_choice_and_remain_untouched(){
  let p=fixture();let direct=direct_root(&p,false);let nested=nested_root(&p,false);let prev=p.join("flat");
  for (root,value) in [(&direct,b"current".as_slice()),(&nested,b"previous".as_slice())]{
   fs::create_dir_all(root.join("config")).unwrap();fs::create_dir_all(root.join("data/instances")).unwrap();
   fs::write(root.join("config/layout-v2"),b"").unwrap();fs::write(root.join("config/native-vault.bin"),value).unwrap();
   fs::write(root.join("data/instances/world"),value).unwrap();
  }
  assert!(prepare_root(&p,false,&prev,||Ok(true)).is_err());
  assert!(save_choice(&p,false,&prev,"../unsafe").is_err());
  assert!(save_choice(&p,false,&prev,"flat").is_err());
  save_choice(&p,false,&prev,"nested").unwrap();
  let (chosen,deferred)=prepare_root(&p,false,&prev,||panic!("Selected storage must not move")).unwrap();
  assert_eq!(chosen,nested);assert!(deferred.is_some());
  assert_eq!(fs::read(direct.join("config/native-vault.bin")).unwrap(),b"current");
  assert_eq!(fs::read(nested.join("data/instances/world")).unwrap(),b"previous");
  fs::remove_file(nested.join("config/native-vault.bin")).unwrap();
  assert!(prepare_root(&p,false,&prev,||Ok(false)).is_err());
  fs::remove_dir_all(p).unwrap();
 }
 #[test]fn clean_install_does_not_consult_unrelated_java_processes(){
  let p=fixture();let (root,deferred)=prepare_root(&p,false,&p.join("flat"),||panic!("No files require relocation")).unwrap();
  assert_eq!(root,direct_root(&p,false));assert!(deferred.is_none());fs::remove_dir_all(p).unwrap();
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
