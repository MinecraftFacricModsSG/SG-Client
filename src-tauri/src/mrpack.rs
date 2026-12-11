//! Bounded, verified .mrpack import/export. Only supported client categories are accepted.
use crate::{auth::{self,AuthState},uploads,instances,vault,cache_crypto,cache_sync,game_prepare};
use serde_json::{Value,json};
use sha2::{Digest,Sha512};
use sha1::Sha1;
use std::{collections::BTreeMap,io::{Read,Write},path::{Path,PathBuf},time::Duration};
use tauri::{AppHandle,Emitter};
use tauri_plugin_dialog::DialogExt;
const MAX_FILE:u64=128*1024*1024;
const MAX_TOTAL:u64=2*1024*1024*1024;
const MAX_ENTRIES:usize=10000;
struct Temp(PathBuf);
impl Drop for Temp{fn drop(&mut self){let _=std::fs::remove_dir_all(&self.0);}}
fn temp()->Result<Temp,String>{let root=vault::root()?.join("native-imports");std::fs::create_dir_all(&root).map_err(|_|"Carpeta de importación no disponible.")?;let p=root.join(format!("{:032x}",rand::random::<u128>()));std::fs::create_dir(&p).map_err(|_|"No se pudo crear espacio temporal.")?;Ok(Temp(p))}
fn category(s:&str)->Result<&'static str,String>{
 game_prepare::safe_relative(s)?;
 let (cat,rest)=s.split_once('/').ok_or("El pack incluye archivos raíz no admitidos en esta alpha.")?;
 if rest.is_empty(){return Err("Archivo de pack inválido.".into());}
 match cat{"mods" if !rest.contains('/')&&rest.to_ascii_lowercase().ends_with(".jar")=>Ok("mod"),"resourcepacks" if !rest.contains('/')=>Ok("resourcepack"),"shaderpacks" if !rest.contains('/')=>Ok("shaderpack"),"config"=>Ok("config"),_=>Err(format!("Categoría de pack no admitida: {cat}."))}
}
fn version(v:&str)->bool{!v.is_empty()&&v.len()<=80&&!v.contains("..")&&v.bytes().all(|b|b.is_ascii_alphanumeric()||b"._+-".contains(&b))}
fn metadata(index:&Value)->Result<Value,String>{
 if index["game"]!="minecraft"||index["formatVersion"]!=1{return Err("Formato .mrpack no admitido.".into());}
 let deps=index["dependencies"].as_object().ok_or("Dependencias ausentes.")?;
 let mc=deps.get("minecraft").and_then(Value::as_str).filter(|s|version(s)).ok_or("Versión Minecraft inválida.")?;
 let mut loader="vanilla";let mut lv="";
 for(k,v)in deps{if k=="minecraft"{continue;}let l=match k.as_str(){"fabric-loader"=>"fabric","forge"=>"forge","neoforge"=>"neoforge",_=>return Err("Loader del pack no compatible.".into())};
  if loader!="vanilla"{return Err("El pack declara varios loaders.".into());}loader=l;lv=v.as_str().filter(|s|version(s)).ok_or("Versión de loader inválida.")?;
 }
 let name=index["name"].as_str().filter(|s|!s.trim().is_empty()).unwrap_or("Imported modpack").chars().take(100).collect::<String>();
 let description=index["summary"].as_str().unwrap_or("").chars().take(3000).collect::<String>();
 Ok(json!({"displayName":name,"description":description,"mcVersion":mc,"loader":loader,"loaderVersion":lv,"fabricVersion":if loader=="fabric"{lv}else{""},"isPublic":false,"archived":true}))
}
#[derive(Clone)]
enum Source{Remote{url:reqwest::Url,sha1:String,sha512:String,size:u64},Local{path:PathBuf,size:u64}}
fn hash(s:Option<&str>,n:usize)->Result<String,String>{s.filter(|s|s.len()==n&&s.bytes().all(|b|b.is_ascii_hexdigit())).map(str::to_ascii_lowercase).ok_or("El pack contiene un hash inválido.".into())}
fn url(s:&str)->Option<reqwest::Url>{let u=reqwest::Url::parse(s).ok()?;if u.scheme()=="https"&&u.host_str()==Some("cdn.modrinth.com")&&u.port_or_known_default()==Some(443)&&u.username().is_empty()&&u.password().is_none(){Some(u)}else{None}}
fn parse(file:&Path,temp:&Path)->Result<(Value,BTreeMap<String,Source>),String>{
 let file=std::fs::File::open(file).map_err(|_|"No se pudo abrir modpack.")?;
 if file.metadata().map_err(|_|"No se pudo medir modpack.")?.len()>512*1024*1024{return Err("El modpack ZIP supera 512 MiB.".into());}
 let mut zip=zip::ZipArchive::new(file).map_err(|_|"Modpack ZIP inválido.")?;
 if zip.len()>MAX_ENTRIES{return Err("Demasiados archivos.".into());}
 let index:Value={let e=zip.by_name("modrinth.index.json").map_err(|_|"Falta modrinth.index.json.")?;if e.size()>4*1024*1024{return Err("Índice demasiado grande.".into());}let mut b=Vec::new();e.take(4*1024*1024+1).read_to_end(&mut b).map_err(|_|"Índice inválido.")?;if b.len()>4*1024*1024{return Err("Índice demasiado grande.".into());}serde_json::from_slice(&b).map_err(|_|"Índice inválido.")?};
 let meta=metadata(&index)?;let rows=index["files"].as_array().ok_or("Archivos del pack inválidos.")?;
 if rows.len()>MAX_ENTRIES{return Err("Demasiados archivos.".into());}
 let mut map=BTreeMap::new();let mut names=std::collections::HashSet::new();let mut total=0u64;
 for row in rows{
  if row["env"]["client"]=="unsupported"{continue;}
  let path=row["path"].as_str().ok_or("Ruta ausente.")?;category(path)?;
  if !names.insert(path.to_ascii_lowercase()){return Err("Rutas duplicadas en pack.".into());}
  let url=row["downloads"].as_array().and_then(|a|a.iter().filter_map(Value::as_str).find_map(url)).ok_or("Solo descargas verificadas del CDN de Modrinth son compatibles en esta alpha.")?;
  let size=row["fileSize"].as_u64().filter(|n|*n<=MAX_FILE).ok_or("Archivo demasiado grande o sin tamaño.")?;
  total=total.checked_add(size).filter(|n|*n<=MAX_TOTAL).ok_or("Pack supera 2 GiB.")?;
  map.insert(path.to_owned(),Source::Remote{url,size,sha1:hash(row["hashes"]["sha1"].as_str(),40)?,sha512:hash(row["hashes"]["sha512"].as_str(),128)?});
 }
 // Client-specific overrides take precedence over common overrides, as specified by .mrpack.
 for prefix in ["overrides/","client-overrides/"]{
  let mut seen=std::collections::HashSet::new();
  for n in 0..zip.len(){
   let e=zip.by_index(n).map_err(|_|"ZIP inválido.")?;
   if e.is_dir(){continue;}
   let Some(rel)=e.name().strip_prefix(prefix).map(str::to_owned)else{continue};
   category(&rel)?;
   if e.unix_mode().is_some_and(|m|m&0o170000==0o120000)||!seen.insert(rel.to_ascii_lowercase()){return Err("Override duplicado o enlace no permitido.".into());}
   let size=e.size();if size>MAX_FILE{return Err("Override demasiado grande.".into());}
   total=total.checked_add(size).filter(|n|*n<=MAX_TOTAL).ok_or("Pack supera 2 GiB.")?;
   let p=temp.join(format!("{:032x}.blob",rand::random::<u128>()));
   let mut out=std::fs::OpenOptions::new().write(true).create_new(true).open(&p).map_err(|_|"No se pudo preparar override.")?;
   let read=std::io::copy(&mut e.take(size+1),&mut out).map_err(|_|"Override inválido.")?;
   if read!=size{return Err("Override truncado.".into());}
   if let Some(old)=map.keys().find(|k|k.eq_ignore_ascii_case(&rel)).cloned(){map.remove(&old);}
   map.insert(rel,Source::Local{path:p,size});
  }
 }
 Ok((meta,map))
}
async fn fetch(c:&reqwest::Client,url:reqwest::Url,size:u64,h1:&str,h512:&str)->Result<Vec<u8>,String>{
 let mut r=c.get(url).timeout(Duration::from_secs(240)).send().await.map_err(|_|"Descarga de pack fallida.")?;
 if !r.status().is_success(){return Err("Descarga de pack rechazada.".into());}
 let mut b=Vec::new();while let Some(chunk)=r.chunk().await.map_err(|_|"Descarga incompleta.")?{if b.len() as u64+chunk.len() as u64>size{return Err("Tamaño de archivo incorrecto.".into());}b.extend_from_slice(&chunk);}
 if b.len() as u64!=size||hex::encode(Sha1::digest(&b))!=h1||hex::encode(Sha512::digest(&b))!=h512{return Err("Hash de modpack incorrecto.".into());}Ok(b)
}
#[tauri::command]
pub async fn mrpack_import(app:AppHandle,state:tauri::State<'_,AuthState>)->Result<Value,String>{
 let _g=state.operation.try_lock().map_err(|_|"Otra operación en curso.")?;let token=auth::token(&state).await?;let c=auth::http()?;
 let app2=app.clone();let picked=tokio::task::spawn_blocking(move||app2.dialog().file().add_filter("Modrinth modpack",&["mrpack"]).blocking_pick_file()).await.map_err(|_|"Selección interrumpida.")?;
 let Some(p)=picked else{return Ok(json!({"canceled":true}));};let p=p.into_path().map_err(|_|"Ruta inválida.")?;
 let dir=temp()?;let path=dir.0.clone();let(meta,mut files)=tokio::task::spawn_blocking(move||parse(&p,&path)).await.map_err(|_|"Lectura interrumpida.")??;
 let total=files.len();let mut done=0;
 // Preflight and stage every download before creating anything on the server.
 for source in files.values_mut(){
  if let Source::Remote{url,sha1,sha512,size}=source.clone(){let bytes=fetch(&c,url,size,&sha1,&sha512).await?;let p=dir.0.join(format!("{:032x}.blob",rand::random::<u128>()));tokio::fs::write(&p,&bytes).await.map_err(|_|"No se pudo guardar descarga temporal.")?;*source=Source::Local{path:p,size};}
  done+=1;let _=app.emit("native-mrpack-progress",json!({"done":done,"total":total*2,"phase":"download"}));
 }
 let created=auth::json_response(c.post(format!("{}/api/instances",crate::API)).bearer_auth(&token).header("X-SG-Multi-Loader","1").json(&meta),"Crear instancia privada").await?;
 let id=created["id"].as_str().filter(|s|instances::valid_id(s)).ok_or("El servidor no devolvió la instancia creada.")?;
 for (rel,source) in &files{
  let Source::Local{path,size}=source else{return Err("Descarga incompleta.".into());};
  let result=async{
   let b=tokio::fs::read(path).await.map_err(|_|"Archivo temporal no disponible.")?;if b.len() as u64!=*size{return Err("Archivo temporal alterado.".into());}
   let cat=category(rel)?;let name=rel.rsplit('/').next().ok_or("Nombre inválido.")?;
   if cat=="config"{
    let folder=rel.strip_prefix("config/").unwrap_or("").rsplit_once('/').map(|(p,_)|p).unwrap_or("");
    let form=reqwest::multipart::Form::new().part("file",reqwest::multipart::Part::bytes(b).file_name(name.to_owned())).text("folder",folder.to_owned()).text("templateOnly","false").text("category","config");
    uploads::send(&c,&token,&format!("/api/instances/{id}/config-files"),reqwest::Method::POST,form).await?;
   }else{
    let form=uploads::library_form(&json!({"name":name,"version":"","category":cat,"tags":[],"active":cat!="mod","isFolder":false}),Some((b,name.to_owned())),true)?;
    uploads::send(&c,&token,&uploads::library_path(Some(id),None)?,reqwest::Method::POST,form).await?;
   }Ok::<(),String>(())
  }.await;
  if let Err(e)=result{return Err(format!("{e} · la instancia {id} queda privada y archivada; revisa sus archivos."));}
  done+=1;let _=app.emit("native-mrpack-progress",json!({"done":done,"total":total*2,"phase":"upload"}));
 }
 let mut active=meta.clone();active["archived"]=json!(false);
 auth::json_response(c.put(format!("{}/api/instances/{id}",crate::API)).bearer_auth(&token).header("X-SG-Multi-Loader","1").json(&active),"Activar instancia importada").await.map_err(|e|format!("{e}; instancia privada creada {id}, revisa su estado."))?;
 Ok(json!({"instanceId":id,"name":meta["displayName"],"files":total}))
}
#[tauri::command]
pub async fn mrpack_export(app:AppHandle,state:tauri::State<'_,AuthState>,id:String)->Result<Value,String>{
 if !instances::valid_id(&id){return Err("Instancia inválida.".into());}
 let _g=state.operation.try_lock().map_err(|_|"Otra operación en curso.")?;
 let session=state.session.lock().await;let s=session.as_ref().ok_or("Inicia sesión.")?;
 if !s.permissions.iter().any(|p|p=="Admin"||p=="Library Admin"){return Err("No tienes permiso para exportar librerías.".into());}let t=s.backend_token.clone();drop(session);
 let c=auth::http()?;let get=|p:&str|auth::backend(&c,p,Some(&t));
 let i=auth::json_response(get(&format!("/api/instances/{id}")),"Instancia").await?;
 let _=auth::json_response(get(&format!("/api/instances/{id}/libraries")),"Permisos de librerías").await?;
 let m=auth::json_response(get(&format!("/api/instances/{id}/manifest")),"Manifiesto").await?;
 let rows=m["files"].as_array().ok_or("Manifiesto inválido.")?;
 if rows.len()>MAX_ENTRIES{return Err("Demasiados archivos.".into());}
 for r in rows{if r["isFolder"]==true{return Err("Exportación de carpetas ZIP aún no compatible.".into());}category(r["path"].as_str().ok_or("Ruta inválida.")?)?;}
 let app2=app.clone();let picked=tokio::task::spawn_blocking(move||app2.dialog().file().add_filter("Modrinth modpack",&["mrpack"]).set_file_name("SG-Client.mrpack").blocking_save_file()).await.map_err(|_|"Selección interrumpida.")?;
 let Some(dest)=picked else{return Ok(json!({"canceled":true}));};let dest=dest.into_path().map_err(|_|"Ruta inválida.")?;
 let mut key=vec![];if !rows.is_empty(){let k=auth::json_response(get(&format!("/api/instances/{id}/encryption-key")),"Clave").await?;key=hex::decode(k["key"].as_str().ok_or("Clave inválida.")?).map_err(|_|"Clave inválida.")?;if key.len()!=32{return Err("Clave inválida.".into());}cache_sync::sync_manifest(&app,&c,&id,&m,key.clone()).await?;}
 let rows=rows.clone();let total=rows.len();let root=crate::storage::data_root()?.join("native-cache").join(&id);
 tokio::task::spawn_blocking(move||{
  let mut deps=json!({"minecraft":i["mcVersion"]});
  let loader=i["loader"].as_str().unwrap_or(if i["fabricVersion"].as_str().is_some_and(|s|!s.is_empty()){"fabric"}else{"vanilla"});
  let lv=i["loaderVersion"].as_str().or_else(||i["fabricVersion"].as_str()).unwrap_or("");
  if loader!="vanilla"{let k=if loader=="fabric"{"fabric-loader"}else{loader};deps[k]=json!(lv);}
  let index=json!({"formatVersion":1,"game":"minecraft","versionId":"1.0.0","name":i["displayName"],"summary":i["description"],"files":[],"dependencies":deps});
  let temp=dest.with_extension(format!("{:016x}.part",rand::random::<u64>()));
  let res=(||{
   let out=std::fs::OpenOptions::new().create_new(true).write(true).open(&temp).map_err(|_|"No se pudo crear pack.")?;
   let mut zip=zip::ZipWriter::new(out);let opt=zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
   zip.start_file("modrinth.index.json",opt).map_err(|_|"Error ZIP.")?;zip.write_all(index.to_string().as_bytes()).map_err(|_|"Error ZIP.")?;
   let mut total=0u64;let mut seen=std::collections::HashSet::new();
   for row in rows{
    let path=row["path"].as_str().ok_or("Ruta inválida.")?;category(path)?;if !seen.insert(path.to_ascii_lowercase()){return Err("Rutas duplicadas.".into());}
    let sha=hash(row["sha1"].as_str(),40)?;
    let file=root.join(&sha);let meta=std::fs::symlink_metadata(&file).map_err(|_|"Caché no disponible.")?;
    if !meta.file_type().is_file()||meta.len()>MAX_FILE+28{return Err("Caché inválida.".into());}
    let blob=std::fs::read(file).map_err(|_|"Caché no disponible.")?;let bytes=cache_crypto::decrypt(&blob,&key)?;
    if !cache_crypto::hash_matches(&bytes,&sha){return Err("Archivo alterado.".into());}
    total=total.checked_add(bytes.len() as u64).filter(|n|*n<=MAX_TOTAL).ok_or("Pack supera 2 GiB.")?;
    zip.start_file(format!("overrides/{path}"),opt).map_err(|_|"Error ZIP.")?;zip.write_all(&bytes).map_err(|_|"Error ZIP.")?;
   }zip.finish().map_err(|_|"Error ZIP.")?;std::fs::rename(&temp,&dest).map_err(|_|"No se pudo guardar pack.")?;Ok::<(),String>(())
  })();if res.is_err(){let _=std::fs::remove_file(temp);}res?;Ok(json!({"files":total}))
 }).await.map_err(|_|"Exportación interrumpida.")?
}
#[cfg(test)]
mod tests{use super::*;#[test]fn rejects_unsafe_pack_paths(){assert!(category("mods/a.jar").is_ok());assert!(category("config/a/b.toml").is_ok());assert!(category("mods/../a.jar").is_err());assert!(category("saves/world/level.dat").is_err());assert!(url("https://cdn.modrinth.com.evil.example/a").is_none());}}
