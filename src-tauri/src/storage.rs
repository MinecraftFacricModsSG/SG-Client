//! Storage accounting and maintenance. Never delete worlds or legacy directories.
use crate::{auth::AuthState,game_launch::GameState,instances,vault};
use serde_json::{Value,json};
use std::{fs,path::{Path,PathBuf}};
use tauri::State;
fn plain(m:&fs::Metadata)->bool{
 #[cfg(windows)] {use std::os::windows::fs::MetadataExt;if m.file_attributes()&0x400!=0{return false;}}
 !m.file_type().is_symlink()
}
pub(crate) fn size(path:&Path)->u64{
 let Ok(m)=fs::symlink_metadata(path)else{return 0;};if !plain(&m){return 0;}
 if m.is_file(){return m.len();}if !m.is_dir(){return 0;}
 fs::read_dir(path).ok().map(|r|r.filter_map(Result::ok).fold(0u64,|n,e|n.saturating_add(size(&e.path())))).unwrap_or(0)
}
fn safe_remove(path:&Path)->Result<u64,String>{
 let m=match fs::symlink_metadata(path){Ok(m)=>m,Err(e)if e.kind()==std::io::ErrorKind::NotFound=>return Ok(0),Err(_)=>return Err("Cannot access cache.".into())};
 if !plain(&m){return Err("Unsafe cache path.".into());}
 if m.is_file(){let n=m.len();fs::remove_file(path).map_err(|_|"Cannot remove cache file.")?;return Ok(n);}
 if !m.is_dir(){return Err("Unsafe cache path.".into());}
 let mut n=0u64;for e in fs::read_dir(path).map_err(|_|"Cannot read cache.")?{let e=e.map_err(|_|"Cannot read cache entry.")?;n=n.saturating_add(safe_remove(&e.path())?);}
 fs::remove_dir(path).map_err(|_|"Cannot remove cache directory.")?;Ok(n)
}

pub fn data_root()->Result<PathBuf,String>{
 let home=vault::root()?;let pointer=home.join("native-location.json");
 crate::layout::metadata(&pointer)?;
 let raw=match fs::read(&pointer){Ok(b)if b.len()<16384=>b,Err(e)if e.kind()==std::io::ErrorKind::NotFound=>return crate::layout::default_data(),_=>return Err("Game folder setting is unreadable.".into())};
 let v:Value=serde_json::from_slice(&raw).map_err(|_|"Game folder setting is invalid.")?;
 let p=PathBuf::from(v["path"].as_str().ok_or("Game folder is invalid.")?);
 if !p.is_absolute(){return Err("Game folder is invalid.".into());}
 crate::layout::plain_dir(&p)?;let m=fs::symlink_metadata(&p).map_err(|_|"The selected game drive is unavailable.")?;
 if !plain(&m)||!m.is_dir()||!crate::layout::metadata(&p.join(".sg-native-data"))?.is_some_and(|m|m.is_file()){return Err("The selected game folder is unavailable.".into());}Ok(p)
}
pub fn game_root()->Result<PathBuf,String>{Ok(crate::layout::game_at(&data_root()?))}
pub fn instances_root()->Result<PathBuf,String>{Ok(crate::layout::instances_at(&data_root()?))}
pub fn cache_root()->Result<PathBuf,String>{Ok(crate::layout::cache_at(&data_root()?))}
fn roots()->Result<PathBuf,String>{data_root()}
fn default_parent()->Result<PathBuf,String>{
 let home=crate::layout::default_data()?;
 if crate::layout::legacy_mode(){Ok(home)}else{Ok(home.parent().ok_or("Default location invalid.")?.to_owned())}
}
fn default_location(path:&Path)->bool{crate::layout::default_data().is_ok_and(|home|path==home)||default_parent().is_ok_and(|parent|path.parent()==Some(parent.as_path())&&path.file_name().and_then(|n|n.to_str()).is_some_and(|s|s.starts_with("native-data-")))}
pub(crate) fn copy_verified(src:&Path,dest:&Path,app:&tauri::AppHandle,done:&mut u64,total:u64)->Result<(),String>{
 use std::io::{Read,Write};use sha2::{Sha256,Digest};use tauri::Emitter;
 let m=fs::symlink_metadata(src).map_err(|_|"Source folder unavailable.")?;
 if !plain(&m){return Err("Links and reparse points are not copied.".into());}
 if m.is_dir(){fs::create_dir(dest).map_err(|_|"Destination folder unavailable.")?;for e in fs::read_dir(src).map_err(|_|"Source folder unavailable.")?{let e=e.map_err(|_|"Source entry unavailable.")?;copy_verified(&e.path(),&dest.join(e.file_name()),app,done,total)?;}return Ok(());}
 if !m.is_file(){return Err("Unsupported file type.".into());}
 let mut input=fs::File::open(src).map_err(|_|"Source file unavailable.")?;
 let mut out=fs::OpenOptions::new().create_new(true).write(true).open(dest).map_err(|_|"Destination file unavailable.")?;
 let mut b=vec![0u8;1024*1024];let mut h=Sha256::new();let mut n=0u64;
 loop{let count=input.read(&mut b).map_err(|_|"Read failed.")?;if count==0{break;}h.update(&b[..count]);out.write_all(&b[..count]).map_err(|_|"Write failed (check disk space).")?;n+=count as u64;*done=done.saturating_add(count as u64);let _=app.emit("native-data-progress",json!({"copied":*done,"totalBytes":total}));}
 out.sync_all().map_err(|_|"Could not flush copied file.")?;drop(out);
 let after=fs::symlink_metadata(src).map_err(|_|"Source file changed.")?;
 if n!=m.len()||after.len()!=m.len()||after.modified().ok()!=m.modified().ok(){return Err("Source file changed during copying.".into());}
 let mut verify=fs::File::open(dest).map_err(|_|"Copied file unavailable.")?;let mut actual=Sha256::new();loop{let count=verify.read(&mut b).map_err(|_|"Verification failed.")?;if count==0{break;}actual.update(&b[..count]);}
 if actual.finalize()!=h.finalize(){return Err("Copied file failed verification.".into());}Ok(())
}
#[tauri::command]
pub async fn storage_move(app:tauri::AppHandle,state:State<'_,AuthState>,games:State<'_,GameState>,reset:bool)->Result<Value,String>{
 use tauri_plugin_dialog::DialogExt;
 let _g=state.operation.try_lock().map_err(|_|"Another operation is running.")?;
 if games.has_jobs(){return Err("Close Minecraft before changing the game folder.".into());}
 let from=data_root()?;let home=vault::root()?;
 let parent=if reset{default_parent()?}else{
  let a=app.clone();let p=tokio::task::spawn_blocking(move||a.dialog().file().blocking_pick_folder()).await.map_err(|_|"Selection interrupted.")?;
  let Some(p)=p else{return Ok(json!({"canceled":true}));};p.into_path().map_err(|_|"Invalid destination.")?
 };
 if reset&&default_location(&from){return Ok(json!({"canceled":true}));}
 tokio::task::spawn_blocking(move||{
  fs::create_dir_all(&home).map_err(|_|"Settings folder unavailable.")?;
  let source=dunce::canonicalize(&from).map_err(|_|"Source folder unavailable.")?;let parent=dunce::canonicalize(parent).map_err(|_|"Destination folder unavailable.")?;
  let m=fs::symlink_metadata(&parent).map_err(|_|"Destination unavailable.")?;
  if !plain(&m)||!m.is_dir(){return Err("Invalid destination folder.".into());}
  let old_default=dunce::canonicalize(default_parent()?).map_err(|_|"Settings folder unavailable.")?;
  // Selecting an inner game folder would create a recursive copy.
  if parent.starts_with(&source)&&parent!=old_default{return Err("Choose a folder outside the current game directory.".into());}
  let target=parent.join(format!("native-data-{:016x}",rand::random::<u64>()));
  for name in crate::layout::data_entries(){if target.starts_with(source.join(name)){return Err("Destination is inside game data.".into());}}
  fs::create_dir(&target).map_err(|_|"Could not create destination folder.")?;
  let result=(||{
   let total=crate::layout::data_entries().iter().map(|name|size(&source.join(name))).fold(0u64,u64::saturating_add);let mut copied=0u64;
   for name in crate::layout::data_entries(){let p=source.join(name);match fs::symlink_metadata(&p){Ok(_)=>copy_verified(&p,&target.join(name),&app,&mut copied,total)?,Err(e)if e.kind()==std::io::ErrorKind::NotFound=>{},Err(_)=>return Err("Source folder unavailable.".into())}}
   if total!=copied{return Err("Game data changed during copying.".into());}
   fs::write(target.join(".sg-native-data"),b"SG-Client native data v1").map_err(|_|"Could not mark destination.")?;
   let pointer=home.join("native-location.json");let tmp=pointer.with_extension("part");
   fs::write(&tmp,json!({"path":target.to_string_lossy()}).to_string()).map_err(|_|"Could not save location.")?;
   fs::rename(tmp,pointer).map_err(|_|"Could not activate new location.")?;
   Ok(json!({"to":target.to_string_lossy(),"from":from.to_string_lossy(),"backupPreserved":true}))
  })();
  // Never remove the source or overwrite existing user data, even on success.
  if result.is_err(){let _=safe_remove(&target);}result
 }).await.map_err(|_|"Game folder copy interrupted.")?
}
fn children(p:&Path)->Vec<String>{fs::read_dir(p).ok().into_iter().flatten().filter_map(Result::ok).filter_map(|e|{let m=fs::symlink_metadata(e.path()).ok()?;if !plain(&m)||!m.is_dir(){return None;}let id=e.file_name().into_string().ok()?;instances::valid_id(&id).then_some(id)}).collect()}
#[tauri::command]
pub async fn storage_usage(state:State<'_,AuthState>)->Result<Value,String>{
 let root=roots()?;let token=crate::auth::token(&state).await.ok();
 let mut names=std::collections::HashMap::new();
 if let Some(t)=token{if let Ok(c)=crate::auth::http(){if let Ok(v)=crate::auth::json_response(crate::auth::backend(&c,"/api/instances",Some(&t)),"Instances").await{if let Some(rows)=v.as_array(){for i in rows{if let(Some(id),Some(n))=(i["id"].as_str(),i["displayName"].as_str()){names.insert(id.to_owned(),n.to_owned());}}}}}}
 tokio::task::spawn_blocking(move||{
 let g=crate::layout::game_at(&root);let ir=crate::layout::instances_at(&root);let cr=crate::layout::cache_at(&root);
 let assets=size(&g.join("assets"));let libraries=size(&g.join("libraries"));let versions=size(&g.join("versions"));let java=size(&g.join("runtimes"));let installers=size(&g.join("installers"));
 let mut ids=children(&ir);ids.extend(children(&cr));ids.sort();ids.dedup();
 let mut rows=Vec::new();let mut sum=0u64;let launcher_logs=crate::layout::logs().ok().map(|p|size(&p)).unwrap_or(0);let mut logs=launcher_logs;let mut cache=0u64;
 for id in ids{let p=ir.join(&id);let c=size(&cr.join(&id));let worlds=size(&p.join("saves"));let l=size(&p.join("logs"))+size(&p.join("crash-reports"));logs=logs.saturating_add(l);let n=size(&p);sum=sum.saturating_add(n);cache=cache.saturating_add(c);rows.push(json!({"id":id,"name":names.get(&id).cloned().unwrap_or(id.clone()),"total":n+c,"saves":worlds,"cache":c,"orphan":false}));}
 Ok(json!({"usage":{"dataRoot":root.to_string_lossy(),"total":assets+libraries+versions+java+installers+cache+sum+launcher_logs,"shared":{"assets":assets,"libraries":libraries,"versions":versions,"java":java,"cache":installers},"instances":rows,"reclaimable":{"orphans":0,"logs":logs,"cache":cache}},"isDefaultLocation":default_location(&root)}))
 }).await.map_err(|_|"Storage calculation interrupted.")?
}
#[tauri::command]
pub fn storage_location()->Result<Value,String>{let p=roots()?;Ok(json!({"path":p.to_string_lossy(),"isDefault":default_location(&p)}))}
#[tauri::command]
pub fn storage_open()->Result<(),String>{let p=roots()?;fs::create_dir_all(&p).map_err(|_|"Folder unavailable.")?;tauri_plugin_opener::open_path(p.to_string_lossy().as_ref(),None::<&str>).map_err(|_|"Could not open folder.".into())}
#[tauri::command]
pub async fn storage_clean(state:State<'_,AuthState>,games:State<'_,GameState>,action:String,id:Option<String>)->Result<Value,String>{
 let _g=state.operation.try_lock().map_err(|_|"Another operation is running.")?;
 if games.has_jobs(){return Err("Close all Minecraft instances before clearing storage.".into());}
 let root=roots()?;
 tokio::task::spawn_blocking(move||{
  let mut paths=Vec::new();
  match action.as_str(){
   "instance-cache"=>{let id=id.as_deref().filter(|s|instances::valid_id(s)).ok_or("Invalid instance.")?;paths.push(crate::layout::cache_at(&root).join(id));},
   "cache"|"meta"=>{paths.push(crate::layout::cache_at(&root));paths.push(crate::layout::game_at(&root).join("installers"));},
   "java"=>paths.push(crate::layout::game_at(&root).join("runtimes")),
   "logs"=>{paths.push(crate::layout::logs()?);for id in children(&crate::layout::instances_at(&root)){let p=crate::layout::instances_at(&root).join(id);paths.push(p.join("logs"));paths.push(p.join("crash-reports"));}},
   _=>return Err("This maintenance action is not supported; worlds are preserved.".into())
  }
  // Refuse reparse points in ancestor paths too.
  let mut n=0u64;for p in paths{if let Some(parent)=p.parent(){crate::layout::plain_dir(parent)?;}let mut ancestor=p.parent();while let Some(a)=ancestor{if a.starts_with(&root)||crate::layout::default_data().is_ok_and(|home|a.starts_with(home)){if let Ok(m)=fs::symlink_metadata(a){if !plain(&m)||!m.is_dir(){return Err("Unsafe storage directory.".into());}}}else{break;}ancestor=a.parent();}n=n.saturating_add(safe_remove(&p)?);}
  Ok(json!({"freedBytes":n}))
 }).await.map_err(|_|"Maintenance interrupted.")?
}
