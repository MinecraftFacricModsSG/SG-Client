//! Native picker capabilities: opaque handles, not arbitrary filesystem paths.
use crate::{auth::{self,AuthState},instances,API};
use serde_json::{Value,json};
use std::{collections::HashMap,path::PathBuf,sync::{Arc,Mutex},time::{Instant,Duration}};
use sha1::{Digest,Sha1};
use base64::{Engine,engine::general_purpose::STANDARD};
use tauri::{AppHandle,Emitter,Manager};
use tauri_plugin_dialog::DialogExt;
const MAX:u64=128*1024*1024;
#[derive(Clone)]
struct Selected{path:PathBuf,name:String,size:u64,at:Instant}
#[derive(Clone,Default)]
pub struct Selection{items:Arc<Mutex<HashMap<String,Selected>>>,folders:Arc<Mutex<HashMap<String,FolderZip>>>,dropped:Arc<Mutex<Option<(Instant,Vec<PathBuf>)>>>}
#[derive(Clone)]
struct FolderZip{bytes:Arc<Vec<u8>>,name:String,at:Instant}
fn id(v:&str)->Result<&str,String>{if instances::valid_id(v){Ok(v)}else{Err("Identificador inválido.".into())}}
pub fn library_path(scope:Option<&str>,lib:Option<&str>)->Result<String,String>{
 let p=if let Some(s)=scope{format!("/api/instances/{}/libraries",id(s)?)}else{"/api/libraries".into()};
 if let Some(l)=lib{Ok(format!("{p}/{}",id(l)?))}else{Ok(p)}
}
fn name(s:&str)->Result<String,String>{if s.is_empty()||s.len()>240||s.chars().any(|c|c.is_control()||"\\/:*?\"<>|".contains(c)){Err("Nombre de archivo inválido.".into())}else{Ok(s.to_owned())}}
fn selected(store:&Selection,key:&str)->Result<Selected,String>{
 let items=store.items.lock().map_err(|_|"Selector no disponible.")?;
 let s=items.get(key).filter(|s|s.at.elapsed()<Duration::from_secs(7200)).cloned().ok_or("Selecciona nuevamente el archivo.")?;
 let m=std::fs::symlink_metadata(&s.path).map_err(|_|"Archivo no disponible.")?;
 if !plain(&m)||!m.file_type().is_file()||m.len()!=s.size||m.len()>MAX{return Err("El archivo seleccionado cambió.".into());}Ok(s)
}
#[tauri::command]
pub async fn upload_pick(app:AppHandle,store:tauri::State<'_,Selection>,kind:String,multiple:bool)->Result<Value,String>{
 if !["library","config"].contains(&kind.as_str()){return Err("Selector inválido.".into());}
 let store=store.inner().clone();
 tokio::task::spawn_blocking(move||{
  let d=app.dialog().file();let d=if kind=="library"{d.add_filter("Files",&["jar","zip","json","toml","cfg","properties","txt","png","jpg","jpeg"])}else{d};
  let selected_paths=if multiple{d.blocking_pick_files()}else{d.blocking_pick_file().map(|p|vec![p])};
  let Some(paths)=selected_paths else{return Ok(Value::Null);};
  if paths.len()>200{return Err("Selecciona hasta 200 archivos.".into());}
  let mut rows=Vec::new();let mut items=store.items.lock().map_err(|_|"Selector no disponible.")?;
  items.retain(|_,s|s.at.elapsed()<Duration::from_secs(7200));
  if items.len()+paths.len()>1000{return Err("Demasiados archivos seleccionados. Reinicia el launcher.".into());}
  for p in paths{
   let path=p.into_path().map_err(|_|"Ruta inválida.")?;let m=std::fs::symlink_metadata(&path).map_err(|_|"Archivo no disponible.")?;
   if !plain(&m)||!m.file_type().is_file()||m.len()>MAX{return Err("Solo archivos de hasta 128 MiB.".into());}
   let filename=name(path.file_name().and_then(|s|s.to_str()).ok_or("Nombre inválido.")?)?;
   let key=format!("picked-{:032x}",rand::random::<u128>());
   items.insert(key.clone(),Selected{path,name:filename.clone(),size:m.len(),at:Instant::now()});
   rows.push(json!({"filePath":key,"fileName":filename,"isFolder":false,"relativeFolder":""}));
  }
  if multiple{Ok(json!(rows))}else{Ok(rows.into_iter().next().unwrap_or(Value::Null))}
 }).await.map_err(|_|"Selección interrumpida.")?
}
#[tauri::command]
pub async fn upload_inspect(store:tauri::State<'_,Selection>,handles:Vec<String>)->Result<Value,String>{
 if handles.len()>200{return Err("Demasiados archivos.".into());}let store=store.inner().clone();
 tokio::task::spawn_blocking(move||{
  let mut rows=Vec::new();
  for key in handles{
   let s=selected(&store,&key)?;let b=std::fs::read(s.path).map_err(|_|"Archivo no disponible.")?;
   if b.len() as u64!=s.size{return Err("Archivo modificado.".into());}
   let info=if s.name.to_ascii_lowercase().ends_with(".jar"){jar_metadata(&b)}else{Value::Null};
   rows.push(json!({"filePath":key,"fileName":s.name,"size":s.size,"sha1":hex::encode(Sha1::digest(&b)),"info":info}));
  }Ok(json!({"files":rows}))
 }).await.map_err(|_|"Inspección interrumpida.")?
}
pub fn library_form(payload:&Value,file:Option<(Vec<u8>,String)>,create:bool)->Result<reqwest::multipart::Form,String>{
 let mut form=reqwest::multipart::Form::new();
 if let Some((b,n))=file{form=form.part("file",reqwest::multipart::Part::bytes(b).file_name(name(&n)?));}else if create{return Err("Selecciona un archivo.".into());}
 for k in ["name","version","category"]{
  if let Some(v)=payload[k].as_str(){if v.len()>240{return Err("Metadatos demasiado grandes.".into());}if k=="category"&&!["mod","resourcepack","shaderpack"].contains(&v){return Err("Categoría inválida.".into());}form=form.text(k,v.to_owned());}
 }
 if let Some(tags)=payload["tags"].as_array(){if tags.len()>50||tags.iter().any(|x|!x.as_str().is_some_and(|s|s.len()<=80)){return Err("Etiquetas inválidas.".into());}form=form.text("tags",payload["tags"].to_string());}
 for k in ["active","isFolder"]{if let Some(v)=payload[k].as_bool(){form=form.text(k,v.to_string());}}
 Ok(form)
}
pub async fn send(c:&reqwest::Client,token:&str,path:&str,method:reqwest::Method,form:reqwest::multipart::Form)->Result<Value,String>{
 auth::json_response(c.request(method,format!("{API}{path}")).header("X-SG-Multi-Loader","1").bearer_auth(token).timeout(Duration::from_secs(300)).multipart(form),"Subida de archivo").await
}
#[tauri::command]
pub async fn upload_file(state:tauri::State<'_,AuthState>,store:tauri::State<'_,Selection>,kind:String,scope:Option<String>,library:Option<String>,payload:Value)->Result<Value,String>{
 if !payload.is_object(){return Err("Datos inválidos.".into());}
 let _g=state.operation.try_lock().map_err(|_|"Otra operación en curso.")?;let token=auth::token(&state).await?;let c=auth::http()?;
 let file=if let Some(k)=payload["filePath"].as_str(){
  if k.starts_with("folder-"){
   if kind!="library"||library.is_some()||payload["isFolder"]!=true||!["resourcepack","shaderpack"].contains(&payload["category"].as_str().unwrap_or("")){return Err("Solo se admiten carpetas nuevas de resource packs o shaders.".into());}
   let selected=store.folders.lock().map_err(|_|"Selector no disponible.")?.get(k).filter(|s|s.at.elapsed()<Duration::from_secs(7200)).cloned().ok_or("Selecciona nuevamente la carpeta.")?;
   Some((selected.bytes.as_ref().clone(),selected.name))
  }else{if payload["isFolder"]==true{return Err("Selecciona una carpeta válida.".into());}let s=selected(&store,k)?;let b=tokio::fs::read(s.path).await.map_err(|_|"Archivo no disponible.")?;if b.len() as u64!=s.size{return Err("Archivo modificado.".into());}Some((b,s.name))}
 }else{None};
 match kind.as_str(){
 "library"=>{let path=library_path(scope.as_deref(),library.as_deref())?;let create=library.is_none();let form=library_form(&payload,file,create)?;send(&c,&token,&path,if create{reqwest::Method::POST}else{reqwest::Method::PUT},form).await},
 "config"=>{let id=id(scope.as_deref().ok_or("Instancia requerida.")?)?;let (b,n)=file.ok_or("Selecciona archivo.")?;
 let folder=payload["folder"].as_str().unwrap_or("");if !folder.is_empty(){crate::game_prepare::safe_relative(folder)?;}
 let category=payload["category"].as_str().unwrap_or("config");if !["config","extra"].contains(&category){return Err("Categoría inválida.".into());}
 let form=reqwest::multipart::Form::new().part("file",reqwest::multipart::Part::bytes(b).file_name(name(&n)?)).text("folder",folder.to_owned()).text("templateOnly",payload["templateOnly"].as_bool().unwrap_or(false).to_string()).text("category",category.to_owned());
 send(&c,&token,&format!("/api/instances/{id}/config-files"),reqwest::Method::POST,form).await},
 _=>Err("Tipo de subida inválido.".into())
 }
}
#[tauri::command]
pub async fn image_pick(app:AppHandle)->Result<Value,String>{
 tokio::task::spawn_blocking(move||{let Some(p)=app.dialog().file().add_filter("Images",&["png","jpg","jpeg","webp"]).blocking_pick_file()else{return Ok(Value::Null)};
 let path=p.into_path().map_err(|_|"Ruta inválida.")?;let m=std::fs::metadata(&path).map_err(|_|"Imagen no disponible.")?;if !m.is_file()||m.len()>16*1024*1024{return Err("Imagen demasiado grande.".into());}
 let mime=match path.extension().and_then(|s|s.to_str()).unwrap_or("").to_ascii_lowercase().as_str(){"png"=>"png","jpg"|"jpeg"=>"jpeg","webp"=>"webp",_=>return Err("Imagen inválida.".into())};
 let b=std::fs::read(path).map_err(|_|"Imagen no disponible.")?;Ok(json!({"dataUrl":format!("data:image/{mime};base64,{}",STANDARD.encode(b))}))
 }).await.map_err(|_|"Selección interrumpida.")?
}
#[tauri::command]
pub async fn image_upload(state:tauri::State<'_,AuthState>,data_url:String)->Result<Value,String>{
 if data_url.len()>12*1024*1024{return Err("Imagen demasiado grande.".into());}
 let (head,body)=data_url.split_once(',').ok_or("Imagen inválida.")?;
 let mime=match head{"data:image/webp;base64"=>"webp","data:image/png;base64"=>"png","data:image/jpeg;base64"=>"jpeg",_=>return Err("Imagen inválida.".into())};
 let bytes=STANDARD.decode(body).map_err(|_|"Imagen inválida.")?;if bytes.len()>8*1024*1024{return Err("Imagen demasiado grande.".into());}
 let _g=state.operation.try_lock().map_err(|_|"Otra operación en curso.")?;let c=auth::http()?;let t=auth::token(&state).await?;
 let part=reqwest::multipart::Part::bytes(bytes).file_name(format!("instance.{mime}")).mime_str(&format!("image/{mime}")).map_err(|_|"Imagen inválida.")?;
 send(&c,&t,"/api/instance-images",reqwest::Method::POST,reqwest::multipart::Form::new().part("file",part)).await
}

fn plain(m:&std::fs::Metadata)->bool{
 #[cfg(windows)]{use std::os::windows::fs::MetadataExt;if m.file_attributes()&0x400!=0{return false;}}
 !m.file_type().is_symlink()
}
fn walk_folder(root:&std::path::Path,dir:&std::path::Path,rows:&mut Vec<(PathBuf,String,u64)>,depth:usize,total:&mut u64)->Result<(),String>{
 if depth>24{return Err("Carpeta demasiado profunda.".into());}
 let meta=std::fs::symlink_metadata(dir).map_err(|_|"Carpeta no disponible.")?;
 if !plain(&meta)||!meta.is_dir(){return Err("No se permiten enlaces en la carpeta.".into());}
 for entry in std::fs::read_dir(dir).map_err(|_|"Carpeta no disponible.")?{
  let entry=entry.map_err(|_|"Archivo no disponible.")?;let path=entry.path();let m=std::fs::symlink_metadata(&path).map_err(|_|"Archivo no disponible.")?;
  if !plain(&m){return Err("No se permiten enlaces en la carpeta.".into());}
  if m.is_dir(){walk_folder(root,&path,rows,depth+1,total)?;continue;}
  if !m.is_file()||rows.len()>=200||m.len()>MAX{return Err("Carpeta supera el límite de 200 archivos o 128 MiB.".into());}
  let rel=path.strip_prefix(root).map_err(|_|"Ruta inválida.")?.components().map(|c|c.as_os_str().to_str().ok_or("Nombre inválido.")).collect::<Result<Vec<_>,_>>()?.join("/");
  crate::game_prepare::safe_relative(&rel)?;
  *total=total.checked_add(m.len()).filter(|n|*n<=MAX).ok_or("Carpeta supera 128 MiB.")?;
  rows.push((path,rel,m.len()));
 }
 Ok(())
}
#[tauri::command]
pub async fn config_pick_folder(app:AppHandle,store:tauri::State<'_,Selection>)->Result<Value,String>{
 let store=store.inner().clone();
 tokio::task::spawn_blocking(move||{
  let Some(p)=app.dialog().file().blocking_pick_folder()else{return Ok(Value::Null);};
  let root=p.into_path().map_err(|_|"Ruta inválida.")?;let prefix=name(root.file_name().and_then(|s|s.to_str()).ok_or("Nombre inválido.")?)?;
  let mut rows=Vec::new();let mut total=0;walk_folder(&root,&root,&mut rows,0,&mut total)?;
  let mut items=store.items.lock().map_err(|_|"Selector no disponible.")?;
  items.retain(|_,s|s.at.elapsed()<Duration::from_secs(7200));
  if items.len()+rows.len()>1000{return Err("Demasiados archivos seleccionados.".into());}
  let mut result=Vec::new();
  for (path,rel,size) in rows{
   let filename=name(path.file_name().and_then(|s|s.to_str()).ok_or("Nombre inválido.")?)?;
   let folder=rel.rsplit_once('/').map(|(p,_)|format!("{prefix}/{p}")).unwrap_or_else(||prefix.clone());
   let key=format!("picked-{:032x}",rand::random::<u128>());
   items.insert(key.clone(),Selected{path,name:filename.clone(),size,at:Instant::now()});
   result.push(json!({"filePath":key,"fileName":filename,"relativeFolder":folder,"isFolder":false}));
  }
  Ok(json!(result))
 }).await.map_err(|_|"Selección interrumpida.")?
}
fn csv_names(text:&str)->Result<Vec<String>,String>{
 let mut names=Vec::new();let mut seen=std::collections::HashSet::new();
 for part in text.trim_start_matches('\u{feff}').split(['\r','\n',',',';']){
  let s=part.trim();let lower=s.to_ascii_lowercase();
  if s.is_empty()||["username","usuario","nick","nickname","player","jugador"].contains(&lower.as_str()){continue;}
  if seen.insert(lower){if names.len()>=10000{return Err("CSV demasiado grande.".into());}names.push(s.to_owned());}
 }
 Ok(names)
}
#[tauri::command]
pub async fn whitelist_pick_csv(app:AppHandle)->Result<Value,String>{
 tokio::task::spawn_blocking(move||{
  let Some(p)=app.dialog().file().add_filter("CSV",&["csv","txt"]).blocking_pick_file()else{return Ok(Value::Null);};
  let p=p.into_path().map_err(|_|"Ruta inválida.")?;
  let m=std::fs::symlink_metadata(&p).map_err(|_|"CSV no disponible.")?;
  if !plain(&m)||!m.is_file()||m.len()>1024*1024{return Err("CSV inválido o superior a 1 MiB.".into());}
  let text=std::fs::read_to_string(p).map_err(|_|"No se pudo leer CSV UTF-8.")?;
  Ok(json!({"usernames":csv_names(&text)?}))
 }).await.map_err(|_|"Selección interrumpida.")?
}
#[cfg(test)]
mod csv_tests{use super::*;#[test]fn removes_headers_and_duplicates(){assert_eq!(csv_names("\u{feff}username\nPlayerOne,playerone;PlayerTwo").unwrap(),vec!["PlayerOne","PlayerTwo"]);}}

fn pack_folder(root:&std::path::Path)->Result<Vec<u8>,String>{
 use std::io::{Read,Write};
 let mut rows=Vec::new();let mut total=0;walk_folder(root,root,&mut rows,0,&mut total)?;
 if rows.is_empty(){return Err("La carpeta está vacía.".into());}
 let mut zip=zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
 let options=zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
 for (path,rel,size) in rows{
  let m=std::fs::symlink_metadata(&path).map_err(|_|"Archivo no disponible.")?;
  if !plain(&m)||!m.is_file()||m.len()!=size{return Err("La carpeta cambió.".into());}
  let mut b=Vec::new();std::fs::File::open(path).map_err(|_|"Archivo no disponible.")?.take(size+1).read_to_end(&mut b).map_err(|_|"No se pudo leer archivo.")?;
  if b.len() as u64!=size{return Err("La carpeta cambió.".into());}
  zip.start_file(rel,options).map_err(|_|"No se pudo crear ZIP.")?;zip.write_all(&b).map_err(|_|"No se pudo crear ZIP.")?;
 }
 let bytes=zip.finish().map_err(|_|"No se pudo cerrar ZIP.")?.into_inner();
 if bytes.len() as u64>MAX{return Err("ZIP supera 128 MiB.".into());}Ok(bytes)
}
#[tauri::command]
pub async fn library_pick_folder(app:AppHandle,store:tauri::State<'_,Selection>)->Result<Value,String>{
 let store=store.inner().clone();
 tokio::task::spawn_blocking(move||{
  let Some(p)=app.dialog().file().blocking_pick_folder()else{return Ok(Value::Null);};
  let root=p.into_path().map_err(|_|"Ruta inválida.")?;let folder=name(root.file_name().and_then(|s|s.to_str()).ok_or("Nombre inválido.")?)?;
  let filename=name(&format!("{folder}.zip"))?;
  let bytes=pack_folder(&root)?;let size=bytes.len();let sha=hex::encode(Sha1::digest(&bytes));
  let mut items=store.folders.lock().map_err(|_|"Selector no disponible.")?;
  items.retain(|_,s|s.at.elapsed()<Duration::from_secs(7200));
  if items.len()>=8||items.values().map(|s|s.bytes.len()).sum::<usize>()+size>MAX as usize{return Err("Demasiadas carpetas seleccionadas. Reinicia el launcher.".into());}
  let key=format!("folder-{:032x}",rand::random::<u128>());
  items.insert(key.clone(),FolderZip{bytes:Arc::new(bytes),name:filename.clone(),at:Instant::now()});
  Ok(json!({"filePath":key,"fileName":filename,"folderName":folder,"isFolder":true,"size":size,"sha1":sha}))
 }).await.map_err(|_|"Selección interrumpida.")?
}
#[cfg(test)]
mod folder_tests{use super::*;#[test]fn packs_relative_files(){let p=std::env::temp_dir().join(format!("sg-folder-{:032x}",rand::random::<u128>()));std::fs::create_dir_all(p.join("assets")).unwrap();std::fs::write(p.join("assets/test.txt"),b"ok").unwrap();let b=pack_folder(&p).unwrap();let mut z=zip::ZipArchive::new(std::io::Cursor::new(b)).unwrap();assert_eq!(z.by_name("assets/test.txt").unwrap().size(),2);std::fs::remove_dir_all(p).unwrap();}}

pub fn native_drop(window:&tauri::Window,event:&tauri::DragDropEvent){
 if window.label()!="main"{return;}
 match event{
  tauri::DragDropEvent::Enter{..}=>{let _=window.emit("sg-file-drag","enter");},
  tauri::DragDropEvent::Leave=>{let _=window.emit("sg-file-drag","leave");},
  tauri::DragDropEvent::Drop{paths,..}=>{
   if let Ok(mut slot)=window.state::<Selection>().dropped.lock(){*slot=Some((Instant::now(),paths.clone()));}
   let _=window.emit("sg-file-drag","drop");
  },_=>{}
 }
}
fn register_paths(store:&Selection,paths:Vec<PathBuf>,kind:&str)->Result<Value,String>{
 if !["mod","resourcepack","shaderpack","config"].contains(&kind)||paths.len()>200{return Err("Selección inválida.".into());}
 let mut rows=Vec::new();let mut files=Vec::new();let mut ignored=0;
 for path in paths{
  let m=std::fs::symlink_metadata(&path).map_err(|_|"Archivo no disponible.")?;
  if !plain(&m){return Err("No se permiten enlaces.".into());}
  if m.is_dir(){
   if ["resourcepack","shaderpack"].contains(&kind){
    let folder=name(path.file_name().and_then(|s|s.to_str()).ok_or("Nombre inválido.")?)?;
    let filename=name(&format!("{folder}.zip"))?;let bytes=pack_folder(&path)?;let size=bytes.len();let sha=hex::encode(Sha1::digest(&bytes));
    let mut items=store.folders.lock().map_err(|_|"Selector no disponible.")?;
    items.retain(|_,s|s.at.elapsed()<Duration::from_secs(7200));
    if items.len()>=8||items.values().map(|s|s.bytes.len()).sum::<usize>()+size>MAX as usize{return Err("Demasiadas carpetas seleccionadas.".into());}
    let key=format!("folder-{:032x}",rand::random::<u128>());
    items.insert(key.clone(),FolderZip{bytes:Arc::new(bytes),name:filename.clone(),at:Instant::now()});
    rows.push(json!({"filePath":key,"fileName":filename,"folderName":folder,"isFolder":true,"size":size,"sha1":sha}));continue;
   }
   let prefix=name(path.file_name().and_then(|s|s.to_str()).ok_or("Nombre inválido.")?)?;
   let mut children=Vec::new();let mut total=0;if kind=="mod"{let mut visited=0;walk_mod_folder(&path,&mut children,0,&mut visited,&mut ignored)?;}else{walk_folder(&path,&path,&mut children,0,&mut total)?;}
   for (child,rel,size) in children{let folder=if kind=="config"{rel.rsplit_once('/').map(|(p,_)|format!("{prefix}/{p}")).unwrap_or_else(||prefix.clone())}else{String::new()};files.push((child,size,folder));}
  }else if m.is_file(){files.push((path,m.len(),String::new()));}else{ignored+=1;}
 }
 if files.len()+rows.len()>200{return Err("Selecciona hasta 200 archivos por lote.".into());}
 let mut items=store.items.lock().map_err(|_|"Selector no disponible.")?;items.retain(|_,s|s.at.elapsed()<Duration::from_secs(7200));
 if items.len()+files.len()>1000{return Err("Demasiados archivos seleccionados.".into());}
 for (path,size,folder) in files{
  let filename=name(path.file_name().and_then(|s|s.to_str()).ok_or("Nombre inválido.")?)?;
  let ext=path.extension().and_then(|s|s.to_str()).unwrap_or("").to_ascii_lowercase();
  if size==0||size>MAX||(kind=="mod"&&ext!="jar")||(["resourcepack","shaderpack"].contains(&kind)&&ext!="zip"){ignored+=1;continue;}
  let key=format!("picked-{:032x}",rand::random::<u128>());
  items.insert(key.clone(),Selected{path,name:filename.clone(),size,at:Instant::now()});
  rows.push(json!({"filePath":key,"fileName":filename,"size":size,"relativeFolder":folder,"isFolder":false}));
 }
 Ok(json!({"files":rows,"ignored":ignored}))
}
#[tauri::command]
pub async fn upload_take_drop(store:tauri::State<'_,Selection>,kind:String)->Result<Value,String>{
 let store=store.inner().clone();
 let (at,paths)=store.dropped.lock().map_err(|_|"Selector no disponible.")?.take().ok_or("No hay archivos arrastrados.")?;
 if at.elapsed()>Duration::from_secs(15){return Err("Vuelve a arrastrar los archivos.".into());}
 tokio::task::spawn_blocking(move||register_paths(&store,paths,&kind)).await.map_err(|_|"Selección interrumpida.")?
}
#[tauri::command]
pub async fn upload_pick_mod_folder(app:AppHandle,store:tauri::State<'_,Selection>)->Result<Value,String>{
 let store=store.inner().clone();tokio::task::spawn_blocking(move||{
 let Some(p)=app.dialog().file().blocking_pick_folder()else{return Ok(json!({"files":[],"ignored":0}));};
 register_paths(&store,vec![p.into_path().map_err(|_|"Ruta inválida.")?],"mod")
 }).await.map_err(|_|"Selección interrumpida.")?
}
fn jar_metadata(b:&[u8])->Value{
 use std::io::Read;
 let Ok(mut z)=zip::ZipArchive::new(std::io::Cursor::new(b))else{return Value::Null;};
 for (entry,loader) in [("fabric.mod.json","Fabric"),("quilt.mod.json","Quilt"),("mcmod.info","Forge"),("META-INF/neoforge.mods.toml","NeoForge"),("META-INF/mods.toml","Forge")]{
  let Ok(e)=z.by_name(entry)else{continue;};if e.size()>65536{continue;}
  let mut s=String::new();if e.take(65537).read_to_string(&mut s).is_err()||s.len()>65536{continue;}
  if entry.ends_with(".toml"){
   let mut fields=serde_json::Map::new();let mut active=false;
   for line in s.lines(){let line=line.trim();if line=="[[mods]]"{if active{break;}active=true;continue;}if line.starts_with('[')&&active{break;}if !active{continue;}
    if let Some((k,v))=line.split_once('='){let k=k.trim();let v=v.trim();if let Some(v)=v.strip_prefix('"').and_then(|s|s.strip_suffix('"')){if ["modId","displayName","version","authors"].contains(&k){fields.insert(k.into(),json!(v.chars().take(240).collect::<String>()));}}}
   }
   return json!({"name":fields.get("displayName"),"version":fields.get("version").and_then(Value::as_str).filter(|s|!s.contains("$")),"modId":fields.get("modId"),"loader":loader,"authors":fields.get("authors").and_then(Value::as_str).map(|s|vec![s]).unwrap_or_default()});
  }
  let Ok(v)=serde_json::from_str::<Value>(&s)else{continue;};
  let v=if entry=="quilt.mod.json"{&v["quilt_loader"]}else if v.is_array(){&v[0]}else{&v};
  let meta=if entry=="quilt.mod.json"{&v["metadata"]}else{v};
  let authors=if entry=="quilt.mod.json"{meta["contributors"].as_object().map(|o|o.keys().take(20).cloned().collect::<Vec<_>>()).unwrap_or_default()}else{v["authors"].as_array().or_else(||v["authorList"].as_array()).map(|a|a.iter().filter_map(|x|x.as_str().or_else(||x["name"].as_str())).map(|s|s.chars().take(120).collect::<String>()).take(20).collect()).unwrap_or_default()};
  let mut result=json!({"name":meta["name"],"version":v["version"],"modId":v["id"].as_str().or_else(||v["modid"].as_str()),"loader":loader,"authors":authors});
  if let Some(icon)=meta["icon"].as_str().or_else(||meta["logoFile"].as_str()).filter(|s|crate::game_prepare::safe_relative(s).is_ok()){
   if let Ok(e)=z.by_name(icon){if e.size()<=262144{let mut bytes=Vec::new();if e.take(262145).read_to_end(&mut bytes).is_ok()&&bytes.len()<=262144{let mime=if bytes.starts_with(b"\x89PNG\r\n\x1a\n"){Some("image/png")}else if bytes.starts_with(&[255,216,255]){Some("image/jpeg")}else{None};if let Some(m)=mime{result["iconDataUrl"]=json!(format!("data:{m};base64,{}",STANDARD.encode(bytes)));}}}}
  }
  return result;
 }
 Value::Null
}
#[cfg(test)]
mod drop_tests{use super::*;#[test]fn metadata_reads_authors(){use std::io::Write;let mut z=zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));z.start_file("fabric.mod.json",zip::write::SimpleFileOptions::default()).unwrap();z.write_all(br#"{"id":"test","name":"Test","authors":["Alice",{"name":"Bob"}]}"#).unwrap();let b=z.finish().unwrap().into_inner();assert_eq!(jar_metadata(&b)["authors"],json!(["Alice","Bob"]));}
#[test]fn folder_registers_jars_not_text(){let p=std::env::temp_dir().join(format!("sg-drop-{:032x}",rand::random::<u128>()));std::fs::create_dir_all(&p).unwrap();std::fs::write(p.join("a.jar"),b"test").unwrap();std::fs::write(p.join("readme.txt"),b"text").unwrap();let s=Selection::default();let v=register_paths(&s,vec![p.clone()],"mod").unwrap();assert_eq!(v["files"].as_array().unwrap().len(),1);assert_eq!(v["ignored"],1);std::fs::remove_dir_all(p).unwrap();}}

fn walk_mod_folder(dir:&std::path::Path,rows:&mut Vec<(PathBuf,String,u64)>,depth:usize,visited:&mut usize,ignored:&mut usize)->Result<(),String>{
 if depth>24{return Err("Carpeta demasiado profunda.".into());}
 for entry in std::fs::read_dir(dir).map_err(|_|"Carpeta no disponible.")?{let entry=entry.map_err(|_|"Archivo no disponible.")?;*visited+=1;if *visited>10000{return Err("Demasiadas entradas en la carpeta.".into());}let path=entry.path();let m=std::fs::symlink_metadata(&path).map_err(|_|"Archivo no disponible.")?;if !plain(&m){*ignored+=1;continue;}if m.is_dir(){walk_mod_folder(&path,rows,depth+1,visited,ignored)?;}else if m.is_file()&&m.len()>0&&m.len()<=MAX&&path.extension().and_then(|e|e.to_str()).is_some_and(|e|e.eq_ignore_ascii_case("jar")){if rows.len()>=200{return Err("Selecciona hasta 200 mods por lote.".into());}rows.push((path,String::new(),m.len()));}else{*ignored+=1;}}
 Ok(())
}
