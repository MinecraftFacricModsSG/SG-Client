//! Downloads managed files to a separate, encrypted native preview cache.
use crate::{auth::{self,AuthState},cache_crypto,instances,API};
use serde::Serialize;
use serde_json::Value;
use reqwest::{Client,Url};
use std::{collections::HashSet,path::{Path,PathBuf},sync::Arc,time::Duration};
use tauri::{AppHandle,Emitter};
const MAX_FILE:u64=128*1024*1024;
const MAX_MANIFEST:usize=20000;
const WORKERS:usize=2;
#[derive(Clone)]
struct File{hash:String,size:Option<u64>,urls:Vec<Url>}
#[derive(Clone,Serialize)]
#[serde(rename_all="camelCase")]
struct Progress{id:String,done:usize,total:usize,reused:usize,downloaded:usize,#[serde(flatten)] transfer:crate::transfer::Transfer}
fn file_url(raw:&str)->Option<Url>{
 if raw.starts_with("//")||raw.contains('\\'){return None;}
 let u=if raw.starts_with("/api/"){Url::parse(&format!("{API}{raw}")).ok()?}else{Url::parse(raw).ok()?};
 if !u.path().starts_with("/api/"){return None;}
 if u.scheme()=="https"&&u.host_str()==Some("api-sgclient.carlitossg.com")&&u.port_or_known_default()==Some(443)&&u.username().is_empty()&&u.password().is_none(){Some(u)}else{None}
}
fn files(manifest:&Value)->Result<Vec<File>,String>{
 let rows=manifest["files"].as_array().ok_or("Manifiesto inválido.")?;
 if rows.len()>MAX_MANIFEST{return Err("Manifiesto demasiado grande.".into());}
 let mut seen=HashSet::new();let mut result=Vec::new();
 for row in rows{
  if row["isFolder"].as_bool()==Some(true)&&row["sha1"].as_str().is_none(){continue;}
  let hash=row["sha1"].as_str().filter(|s|s.len()==40&&s.bytes().all(|b|b.is_ascii_hexdigit())).ok_or("Archivo sin hash válido.")?.to_ascii_lowercase();
  if !seen.insert(hash.clone()){continue;}
  let size=row["size"].as_u64().filter(|s|*s>0);
  if size.is_some_and(|s|s>MAX_FILE){return Err("Un archivo excede el límite de 128 MiB.".into());}
  let mut urls=Vec::new();
  for k in ["fallbackUrl","url","downloadPath"]{if let Some(u)=row[k].as_str().and_then(file_url){if !urls.contains(&u){urls.push(u);}}}
  result.push(File{hash,size,urls});
 }
 Ok(result)
}
async fn verified(path:&Path,hash:&str,key:&[u8],size:Option<u64>)->bool{
 let Ok(meta)=tokio::fs::symlink_metadata(path).await else{return false};
 if !meta.file_type().is_file()||meta.len()>MAX_FILE+28||size.is_some_and(|s|s.checked_add(28)!=Some(meta.len())){return false;}
 #[cfg(windows)]{use std::os::windows::fs::MetadataExt;if meta.file_attributes()&0x400!=0{return false;}}
 let Ok(bytes)=tokio::fs::read(path).await else{return false};
 let k=key.to_vec();let h=hash.to_owned();
 tokio::task::spawn_blocking(move||cache_crypto::decrypt(&bytes,&k).is_ok_and(|data|cache_crypto::hash_matches(&data,&h))).await.unwrap_or(false)
}
// Persistent checkpoints are encrypted with the same instance key, and
// contain the expected hash and size. They are never executable or trusted
// until the entire download passes SHA-1 verification.
const CHECKPOINT_STEP:usize=16*1024*1024;
struct Checkpoint{path:PathBuf,key:Arc<Vec<u8>>,file_hash:String,size:u64}
impl Checkpoint{
 fn encode(&self,data:&[u8])->Result<Vec<u8>,String>{
  if data.is_empty()||data.len() as u64>self.size||self.size>MAX_FILE{return Err("Invalid checkpoint size.".into());}
  let mut payload=Vec::with_capacity(48+data.len());
  payload.extend_from_slice(self.file_hash.as_bytes());payload.extend_from_slice(&self.size.to_le_bytes());payload.extend_from_slice(data);
  cache_crypto::encrypt(&payload,&self.key)
 }
 fn decode(&self,blob:&[u8])->Option<Vec<u8>>{
  if blob.len() as u64>MAX_FILE+76{return None;}
  let mut v=cache_crypto::decrypt(blob,&self.key).ok()?;
  if v.len()<=48||v.get(..40)?!=self.file_hash.as_bytes()||v.get(40..48)?!=self.size.to_le_bytes().as_slice()||v.len() as u64-48>self.size{return None;}
  Some(v.split_off(48))
 }
 async fn load(&self)->Vec<u8>{
  if crate::layout::metadata(&self.path).is_ok_and(|m|m.is_some_and(|m|m.is_file()&&m.len()<=MAX_FILE+76)){
   if let Ok(v)=tokio::fs::read(&self.path).await{
    let cp=Self{path:self.path.clone(),key:self.key.clone(),file_hash:self.file_hash.clone(),size:self.size};
    if let Ok(Some(data))=tokio::task::spawn_blocking(move||cp.decode(&v)).await{return data;}
   }
  }
  Vec::new()
 }
 async fn store(&self,data:&[u8]){
  if data.is_empty(){self.clear().await;return;}
  if crate::layout::metadata(&self.path).is_err(){return;}
  // CPU-heavy encryption is off the async executor. At most one snapshot per
  // worker and 16 MiB of progress (or an interrupted request) between writes.
  let checkpoint=Self{path:self.path.clone(),key:self.key.clone(),file_hash:self.file_hash.clone(),size:self.size};
  let snapshot=data.to_vec();
  if let Ok(Ok(blob))=tokio::task::spawn_blocking(move||checkpoint.encode(&snapshot)).await{let _=save(&self.path,&blob).await;}
 }
 async fn clear(&self){if crate::layout::metadata(&self.path).is_ok_and(|m|m.is_some_and(|m|m.is_file())){let _=tokio::fs::remove_file(&self.path).await;}}
}
async fn download(client:&Client,file:&File,counter:&crate::transfer::Counter,bytes:&mut Vec<u8>,rate:u64,attempt:usize,checkpoint:Option<&Checkpoint>)->Result<(),String>{
 let url=file.urls.get(attempt%file.urls.len().max(1)).cloned().ok_or("No hay URL directa compatible para este archivo.")?;
 // Links are signed; don't send account bearer tokens to file servers.
 if file.size.is_none(){bytes.clear();}
 let offset=bytes.len() as u64;
 if offset>0&&file.size==Some(offset){
  if cache_crypto::hash_matches(bytes,&file.hash){return Ok(());}bytes.clear();return Err("Hash de descarga incorrecto.".into());
 }
 let mut req=client.get(url).timeout(crate::download_limit::timeout(rate,180,MAX_FILE));
 if offset>0{req=req.header(reqwest::header::RANGE,format!("bytes={offset}-"));}
 let mut res=req.send().await.map_err(|_|"Error de conexión al descargar.")?;
 if res.status()==reqwest::StatusCode::OK{bytes.clear();}
 else if offset>0&&res.status()==reqwest::StatusCode::PARTIAL_CONTENT{
  if !crate::resume::valid_range(res.headers().get(reqwest::header::CONTENT_RANGE).and_then(|v|v.to_str().ok()),offset,file.size.unwrap_or(0)){bytes.clear();return Err("Rango HTTP incorrecto.".into());}
 }else{if res.status()==reqwest::StatusCode::RANGE_NOT_SATISFIABLE{bytes.clear();}return Err(format!("Descarga: HTTP {}.",res.status().as_u16()));}
 if res.content_length().is_some_and(|s|s>MAX_FILE){bytes.clear();return Err("Descarga demasiado grande.".into());}
 let mut checkpoint_at=bytes.len();
 while let Some(c)=res.chunk().await.map_err(|_|"Descarga incompleta.")?{
  if bytes.len() as u64+c.len() as u64>MAX_FILE||file.size.is_some_and(|s|bytes.len() as u64+c.len() as u64>s){bytes.clear();return Err("Descarga demasiado grande.".into());}
  counter.add(c.len());
  crate::download_limit::pace(rate,c.len()).await;
  bytes.extend_from_slice(&c);
  if let Some(cp)=checkpoint{if bytes.len().saturating_sub(checkpoint_at)>=CHECKPOINT_STEP{cp.store(bytes).await;checkpoint_at=bytes.len();}}
 }
 if file.size.is_some_and(|s|s!=bytes.len() as u64){return Err("Descarga incompleta.".into());}
 if !cache_crypto::hash_matches(bytes,&file.hash){bytes.clear();return Err("El archivo no coincide con su hash.".into());}
 Ok(())
}
fn legacy_cache(id:&str)->Option<PathBuf>{
 Some(crate::legacy_data::legacy_data_root().ok()?.join("instances").join(id).join(".cache"))
}

async fn save(path:&Path,bytes:&[u8])->Result<(),String>{
 use tokio::io::AsyncWriteExt;
 let tmp=path.with_extension(format!("sg-{:016x}.part",rand::random::<u64>()));
 let mut out=tokio::fs::OpenOptions::new().write(true).create_new(true).open(&tmp).await.map_err(|_|"No se pudo crear caché temporal.")?;
 if out.write_all(bytes).await.is_err()||out.sync_all().await.is_err(){drop(out);let _=tokio::fs::remove_file(&tmp).await;return Err("No se pudo escribir caché.".into());}
 drop(out);
 if tokio::fs::rename(&tmp,path).await.is_err(){let _=tokio::fs::remove_file(&tmp).await;return Err("No se pudo guardar caché.".into());}
 Ok(())
}
async fn one(c:Client,file:File,dir:PathBuf,sources:Arc<Vec<PathBuf>>,key:Arc<Vec<u8>>,counter:crate::transfer::Counter,rate:u64)->Result<bool,String>{
 let dest=dir.join(&file.hash);
 let checkpoint=file.size.map(|size|Checkpoint{path:dest.with_extension(format!("sg-{}.part",file.hash)),key:key.clone(),file_hash:file.hash.clone(),size});
 if verified(&dest,&file.hash,&key,file.size).await{if let Some(cp)=&checkpoint{cp.clear().await;}return Ok(true);}
 for old in sources.iter(){
  let from=old.join(&file.hash);
  if verified(&from,&file.hash,&key,file.size).await{
   // Re-read and authenticate before writing to prevent a changed source being accepted.
   let encrypted=tokio::fs::read(&from).await.map_err(|_|"No se pudo leer caché anterior.")?;
   if encrypted.len() as u64<=MAX_FILE+28{
    let k=key.clone();let hash=file.hash.clone();
    let encrypted=tokio::task::spawn_blocking(move||{
      if cache_crypto::decrypt(&encrypted,&k).is_ok_and(|v|cache_crypto::hash_matches(&v,&hash)){Ok(encrypted)}else{Err("La caché anterior cambió.")}
    }).await.map_err(|_|"Error verificando caché.")??;
    save(&dest,&encrypted).await?;if let Some(cp)=&checkpoint{cp.clear().await;}return Ok(true);
   }
  }
 }
 let mut err=String::new();let mut data=if let Some(cp)=&checkpoint{cp.load().await}else{Vec::new()};
 for attempt in 0..3{
  match download(&c,&file,&counter,&mut data,rate,attempt,checkpoint.as_ref()).await{
   Ok(())=>{let k=key.clone();let encrypted=tokio::task::spawn_blocking(move||cache_crypto::encrypt(&data,&k)).await.map_err(|_|"Error cifrando caché.")??;save(&dest,&encrypted).await?;if let Some(cp)=&checkpoint{cp.clear().await;}return Ok(false);}
   Err(e)=>{err=e;if let Some(cp)=&checkpoint{cp.store(&data).await;}}
  }
  if attempt<2{tokio::time::sleep(Duration::from_millis(600*((attempt+1) as u64))).await;}
 }
 Err(err)
}
#[tauri::command]
pub async fn prepare_cache(app:AppHandle,state:tauri::State<'_,AuthState>,id:String)->Result<serde_json::Value,String>{
 if !instances::valid_id(&id){return Err("Instancia inválida.".into());}
 let _op=state.operation.try_lock().map_err(|_|"Otra operación está en curso.")?;
 let token=auth::token(&state).await?;let client=auth::http()?;
 let instance=auth::json_response(auth::backend(&client,&format!("/api/instances/{id}"),Some(&token)),"Instancia").await?;
 if instance["canPlay"].as_bool()!=Some(true){return Err("Esta cuenta no tiene permiso para jugar.".into());}
 let m=auth::json_response(auth::backend(&client,&format!("/api/instances/{id}/manifest"),Some(&token)),"Manifiesto").await?;
 let k=auth::json_response(auth::backend(&client,&format!("/api/instances/{id}/encryption-key"),Some(&token)),"Clave de instancia").await?;
 let key=hex::decode(k["key"].as_str().ok_or("Clave inválida.")?).map_err(|_|"Clave inválida.")?;
 if key.len()!=32{return Err("Clave inválida.".into());}
 sync_manifest(&app,&client,&id,&m,key).await
}
pub async fn sync_manifest(app:&AppHandle,client:&Client,id:&str,m:&Value,key:Vec<u8>)->Result<Value,String>{
 let mut entries=files(m)?;entries.sort_by_key(|f|f.size.unwrap_or(u64::MAX));
 let key=Arc::new(key);let dir=crate::storage::cache_root()?.join(id);
 crate::layout::ensure_dir(&dir)?;
 // Cross-instance reuse is permitted only when the currently authorized
 // instance's encryption key authenticates the bytes and its manifest hash matches.
 let mut sources=Vec::new();if let Some(old)=legacy_cache(id){sources.push(old);}
 if let Some(parent)=dir.parent(){if let Ok(mut rows)=tokio::fs::read_dir(parent).await{
  for _ in 0..256{let Ok(Some(row))=rows.next_entry().await else{break;};if row.path()!=dir&&row.file_type().await.is_ok_and(|t|t.is_dir()&&!t.is_symlink()){sources.push(row.path());}}
 }}
 let sources=Arc::new(sources);let total=entries.len();crate::app_log::count("cache","Managed files queued",total as u64);let total_bytes=entries.iter().try_fold(0u64,|n,d|Some(n.checked_add(d.size?)?));let mut iter=entries.into_iter();
 let mut meter=crate::transfer::Meter::new();let shared_counter=meter.counter.clone();let rate=crate::download_limit::rate();let mut reused_bytes=0u64;let mut verified_bytes=0u64;
 let mut tasks=tokio::task::JoinSet::new();let mut p=Progress{id:id.to_owned(),done:0,total,reused:0,downloaded:0,transfer:meter.sample(total_bytes,0,0,false)};
 let _=app.emit("native-cache-progress",p.clone());
 let spawn=|tasks:&mut tokio::task::JoinSet<(Result<bool,String>,u64)>,f:File|{let(c,dir,sources,key,counter)=(client.clone(),dir.clone(),sources.clone(),key.clone(),shared_counter.clone());let size=f.size.unwrap_or(0);tasks.spawn(async move{(one(c,f,dir,sources,key,counter,rate).await,size)});};
 let cap=crate::download_limit::workers(WORKERS,rate);let mut target=cap.min(2).max(1);
 for _ in 0..target{if let Some(f)=iter.next(){spawn(&mut tasks,f);}}
 let mut tick=tokio::time::interval(Duration::from_millis(500));tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
 while !tasks.is_empty(){tokio::select!{
  _=tick.tick()=>{p.transfer=meter.sample(total_bytes,reused_bytes,verified_bytes,false);
   target=crate::download_limit::observed_workers(cap,p.transfer.bytes_per_second,p.transfer.received_bytes>0);
   while tasks.len()<target{if let Some(f)=iter.next(){spawn(&mut tasks,f);}else{break;}}
   let _=app.emit("native-cache-progress",p.clone());},
  result=tasks.join_next()=>{match result{
   Some(Ok((Ok(reused),size)))=>{p.done+=1;verified_bytes+=size;if reused{p.reused+=1;reused_bytes+=size;}else{p.downloaded+=1;}},
   Some(Ok((Err(e),_)))=>{crate::app_log::error("cache","Managed download failed");tasks.abort_all();while tasks.join_next().await.is_some(){}return Err(e);},
   Some(Err(_))=>{crate::app_log::error("cache","Managed download interrupted");tasks.abort_all();while tasks.join_next().await.is_some(){}return Err("Una descarga se interrumpió.".into());},None=>break
  }while tasks.len()<target{if let Some(f)=iter.next(){spawn(&mut tasks,f);}else{break;}}}
 }}
 p.transfer=meter.sample(total_bytes,reused_bytes,verified_bytes,true);let _=app.emit("native-cache-progress",p.clone());
 crate::app_log::count("cache","Managed files verified",total as u64);
 Ok(serde_json::json!({"files":total,"reused":p.reused,"downloaded":p.downloaded}))
}
#[cfg(test)]
mod tests{use super::*;#[test]fn only_backend_downloads(){assert!(file_url("/api/files/abc?sig=xyz").is_some());assert!(file_url("https://other.example/a").is_none());assert!(file_url("//other.example").is_none());}
#[test]fn deduplicates_hashes(){let hash="a".repeat(40);let m=serde_json::json!({"files":[{"sha1":hash,"size":1,"downloadPath":"/api/file"},{"sha1":hash,"size":1,"downloadPath":"/api/file"}]});assert_eq!(files(&m).unwrap().len(),1);}
}

#[cfg(test)]mod resume_tests{
 use super::*;
 use tokio::io::{AsyncReadExt,AsyncWriteExt};
 #[tokio::test]async fn private_download_resumes_only_valid_range(){
  let listener=tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
  let url=Url::parse(&format!("http://{}/test",listener.local_addr().unwrap())).unwrap();
  let server=tokio::spawn(async move{
   let(mut stream,_)=listener.accept().await.unwrap();let mut req=Vec::new();let mut b=[0u8;512];
   while !req.ends_with(b"\r\n\r\n"){let n=stream.read(&mut b).await.unwrap();if n==0{break;}req.extend_from_slice(&b[..n]);assert!(req.len()<8192);}
   assert!(String::from_utf8_lossy(&req).to_ascii_lowercase().contains("range: bytes=2-"));
   stream.write_all(b"HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 2-3/4\r\nContent-Length: 2\r\nConnection: close\r\n\r\nst").await.unwrap();
  });
  let file=File{hash:"a94a8fe5ccb19ba61c4c0873d391e987982fbbd3".into(),size:Some(4),urls:vec![url]};
  let counter=crate::transfer::Counter::default();let mut b=b"te".to_vec();
  download(&Client::new(),&file,&counter,&mut b,0,0,None).await.unwrap();server.await.unwrap();
  assert_eq!(b,b"test");assert_eq!(counter.bytes(),2);
 }
}

#[cfg(test)]mod checkpoint_tests{
 use super::*;
 #[tokio::test]async fn checkpoint_is_encrypted_bound_and_recoverable(){
  let root=std::env::temp_dir().canonicalize().unwrap().join(format!("sg-cp-{:032x}",rand::random::<u128>()));
  crate::layout::ensure_dir(&root).unwrap();
  let cp=Checkpoint{path:root.join("checkpoint.part"),key:Arc::new(vec![7;32]),file_hash:"a".repeat(40),size:100};
  cp.store(b"private mod fragment").await;
  let raw=std::fs::read(&cp.path).unwrap();
  assert!(!raw.windows(20).any(|x|x==b"private mod fragment"));
  assert_eq!(cp.load().await,b"private mod fragment");
  let other=Checkpoint{path:cp.path.clone(),key:cp.key.clone(),file_hash:"b".repeat(40),size:100};
  assert!(other.load().await.is_empty());
  let mut bad=raw;bad[30]^=1;std::fs::write(&cp.path,bad).unwrap();assert!(cp.load().await.is_empty());
  cp.clear().await;assert!(!cp.path.exists());std::fs::remove_dir_all(root).unwrap();
 }
 #[test]fn mirrors_are_authorized_and_unique(){
  let m=serde_json::json!({"files":[{"sha1":"a".repeat(40),"size":1,"url":"/api/file/2","fallbackUrl":"/api/file/1","downloadPath":"https://other.example/file"}]});
  let r=files(&m).unwrap();assert_eq!(r[0].urls.len(),2);
 }
}
