//! Storage accounting and maintenance. Never delete worlds or legacy directories.
use crate::{auth::AuthState,game_launch::GameState,instances,vault};
use serde_json::{Value,json};
use std::{fs,path::{Path,PathBuf}};
use tauri::State;
fn plain(m:&fs::Metadata)->bool{
 #[cfg(windows)] {use std::os::windows::fs::MetadataExt;if m.file_attributes()&0x400!=0{return false;}}
 !m.file_type().is_symlink()
}
fn size(path:&Path)->u64{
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
fn roots()->Result<PathBuf,String>{vault::root()}
fn children(p:&Path)->Vec<String>{fs::read_dir(p).ok().into_iter().flatten().filter_map(Result::ok).filter_map(|e|{let m=fs::symlink_metadata(e.path()).ok()?;if !plain(&m)||!m.is_dir(){return None;}let id=e.file_name().into_string().ok()?;instances::valid_id(&id).then_some(id)}).collect()}
#[tauri::command]
pub async fn storage_usage(state:State<'_,AuthState>)->Result<Value,String>{
 let root=roots()?;let token=crate::auth::token(&state).await.ok();
 let mut names=std::collections::HashMap::new();
 if let Some(t)=token{if let Ok(c)=crate::auth::http(){if let Ok(v)=crate::auth::json_response(crate::auth::backend(&c,"/api/instances",Some(&t)),"Instances").await{if let Some(rows)=v.as_array(){for i in rows{if let(Some(id),Some(n))=(i["id"].as_str(),i["displayName"].as_str()){names.insert(id.to_owned(),n.to_owned());}}}}}}
 tokio::task::spawn_blocking(move||{
 let g=root.join("native-game");let ir=root.join("native-instances");let cr=root.join("native-cache");
 let assets=size(&g.join("assets"));let libraries=size(&g.join("libraries"));let versions=size(&g.join("versions"));let java=size(&g.join("runtimes"));let installers=size(&g.join("installers"));
 let mut ids=children(&ir);ids.extend(children(&cr));ids.sort();ids.dedup();
 let mut rows=Vec::new();let mut sum=0u64;let mut logs=size(&root.join("logs"));let mut cache=0u64;
 for id in ids{let p=ir.join(&id);let c=size(&cr.join(&id));let worlds=size(&p.join("saves"));let l=size(&p.join("logs"))+size(&p.join("crash-reports"));logs=logs.saturating_add(l);let n=size(&p);sum=sum.saturating_add(n);cache=cache.saturating_add(c);rows.push(json!({"id":id,"name":names.get(&id).cloned().unwrap_or(id.clone()),"total":n+c,"saves":worlds,"cache":c,"orphan":false}));}
 Ok(json!({"usage":{"dataRoot":root.to_string_lossy(),"total":assets+libraries+versions+java+installers+cache+sum+size(&root.join("logs")),"shared":{"assets":assets,"libraries":libraries,"versions":versions,"java":java,"cache":installers},"instances":rows,"reclaimable":{"orphans":0,"logs":logs,"cache":cache}},"isDefaultLocation":true}))
 }).await.map_err(|_|"Storage calculation interrupted.")?
}
#[tauri::command]
pub fn storage_location()->Result<Value,String>{Ok(json!({"path":roots()?.to_string_lossy(),"isDefault":true}))}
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
   "instance-cache"=>{let id=id.as_deref().filter(|s|instances::valid_id(s)).ok_or("Invalid instance.")?;paths.push(root.join("native-cache").join(id));},
   "cache"|"meta"=>{paths.push(root.join("native-cache"));paths.push(root.join("native-game/installers"));},
   "java"=>paths.push(root.join("native-game/runtimes")),
   "logs"=>{paths.push(root.join("logs"));for id in children(&root.join("native-instances")){let p=root.join("native-instances").join(id);paths.push(p.join("logs"));paths.push(p.join("crash-reports"));}},
   _=>return Err("This maintenance action is not supported; worlds are preserved.".into())
  }
  // Refuse reparse points in ancestor paths too.
  let mut n=0u64;for p in paths{let mut ancestor=p.parent();while let Some(a)=ancestor{if a.starts_with(&root){if let Ok(m)=fs::symlink_metadata(a){if !plain(&m)||!m.is_dir(){return Err("Unsafe storage directory.".into());}}}else{break;}ancestor=a.parent();}n=n.saturating_add(safe_remove(&p)?);}
  Ok(json!({"freedBytes":n}))
 }).await.map_err(|_|"Maintenance interrupted.")?
}
