//! Isolated, hash-verified game preparation. Never starts a game or installer.
use crate::{auth::{self,AuthState},instances};
use reqwest::{Client,Url};
use serde::Serialize;
use serde_json::{Value,json};
use sha1::{Digest,Sha1};
use std::{collections::HashMap,path::{Path,PathBuf},time::Duration};
use tokio::{fs,io::{AsyncReadExt,AsyncWriteExt},task::JoinSet};
use tauri::{AppHandle,Emitter};

const MANIFEST:&str="https://piston-meta.mojang.com/mc/game/version_manifest_v2.json";
const RUNTIMES:&str="https://launchermeta.mojang.com/v1/products/java-runtime/2ec0cc96c44e5a76b9c8b7c39df7210883d12871/all.json";
const MAX_FILE:u64=512*1024*1024;
const MAX_META:u64=32*1024*1024;
const WORKERS:usize=8;
const FORGE:&str="https://maven.minecraftforge.net/net/minecraftforge/forge";
const NEO:&str="https://maven.neoforged.net/releases/net/neoforged/neoforge";

fn valid_version(s:&str)->bool{!s.is_empty()&&s.len()<=80&&!s.contains("..")&&s.bytes().all(|b|b.is_ascii_alphanumeric()||b"._+-".contains(&b))&&s.as_bytes()[0].is_ascii_alphanumeric()}
fn version(s:&str)->Result<&str,String>{if valid_version(s){Ok(s)}else{Err("Versión inválida.".into())}}
fn release_parts(s:&str)->Option<(u32,u32,u32)>{
 let parts:Vec<_>=s.split('.').collect();
 if !(2..=3).contains(&parts.len())||parts.iter().any(|p|p.is_empty()||!p.bytes().all(|b|b.is_ascii_digit())||(p.len()>1&&p.starts_with('0'))){return None;}
 Some((parts[0].parse().ok()?,parts[1].parse().ok()?,parts.get(2).unwrap_or(&"0").parse().ok()?))
}
pub(crate) fn supported_release(s:&str)->bool{
 release_parts(s).is_some_and(|(major,minor,_)|(major==1&&minor>=20)||(major>=26&&minor>=1))
}
fn hash(s:&str)->Result<String,String>{if s.len()==40&&s.bytes().all(|b|b.is_ascii_hexdigit()){Ok(s.to_ascii_lowercase())}else{Err("SHA-1 inválido.".into())}}
fn field<'a>(v:&'a Value,k:&str)->Result<&'a str,String>{v[k].as_str().filter(|s|!s.is_empty()).ok_or_else(||format!("Metadatos incompletos: {k}."))}
fn trusted(raw:&str)->Result<Url,String>{
 let u=Url::parse(raw).map_err(|_|"URL de descarga inválida.")?;
 let hosts=["piston-meta.mojang.com","piston-data.mojang.com","launchermeta.mojang.com","launcher.mojang.com","libraries.minecraft.net","resources.download.minecraft.net","meta.fabricmc.net","maven.fabricmc.net","maven.minecraftforge.net","maven.neoforged.net","repo.maven.apache.org","repo1.maven.org"];
 if u.scheme()!="https"||u.port_or_known_default()!=Some(443)||!u.username().is_empty()||u.password().is_some()||!u.host_str().is_some_and(|h|hosts.contains(&h)){return Err("Origen de descarga no autorizado.".into());}
 Ok(u)
}
pub(crate) fn safe_relative(s:&str)->Result<PathBuf,String>{
 if s.is_empty()||s.len()>1024||s.contains('\\')||s.contains(':')||s.contains('\0'){return Err("Ruta de archivo inválida.".into());}
 let mut p=PathBuf::new();
 for part in s.split('/'){
  let base=part.split('.').next().unwrap_or("").to_ascii_uppercase();
  if part.is_empty()||part=="."||part==".."||part.ends_with('.')||part.ends_with(' ')||part.chars().any(|c|c.is_control()||"<>\"|?*".contains(c))||["CON","PRN","AUX","NUL","COM1","COM2","COM3","COM4","COM5","COM6","COM7","COM8","COM9","LPT1","LPT2","LPT3","LPT4","LPT5","LPT6","LPT7","LPT8","LPT9"].contains(&base.as_str()){return Err("Ruta de archivo inválida.".into());}
  p.push(part);
 }
 Ok(p)
}
fn plain_dir(m:&std::fs::Metadata)->bool{
 #[cfg(windows)]{use std::os::windows::fs::MetadataExt;if m.file_attributes()&0x400!=0{return false;}}
 m.is_dir()&&!m.file_type().is_symlink()
}
pub(crate) async fn parent(root:&Path,rel:&Path)->Result<PathBuf,String>{
 let mut current=root.to_owned();
 for c in rel.parent().unwrap_or(Path::new("")).components(){
  current.push(c.as_os_str());
  match fs::symlink_metadata(&current).await{
   Ok(m) if plain_dir(&m)=>{},
   Ok(_)=>return Err("Ruta local no segura.".into()),
   Err(e) if e.kind()==std::io::ErrorKind::NotFound=>{fs::create_dir(&current).await.or_else(|e|if e.kind()==std::io::ErrorKind::AlreadyExists{Ok(())}else{Err(e)}).map_err(|_|"No se pudo crear directorio.")?;let m=fs::symlink_metadata(&current).await.map_err(|_|"Directorio no disponible.")?;if !plain_dir(&m){return Err("Ruta local no segura.".into());}},
   Err(_)=>return Err("No se pudo comprobar la ruta.".into())
  }
 }
 Ok(root.join(rel))
}
async fn bytes(c:&Client,url:&str,limit:u64)->Result<Vec<u8>,String>{
 let mut r=c.get(trusted(url)?).timeout(Duration::from_secs(60)).send().await.map_err(|_|"No se pudo descargar metadatos.")?;
 if !r.status().is_success(){return Err(format!("Metadatos: HTTP {}.",r.status().as_u16()));}
 let mut v=Vec::new();while let Some(chunk)=r.chunk().await.map_err(|_|"Metadatos incompletos.")?{if v.len() as u64+chunk.len() as u64>limit{return Err("Metadatos demasiado grandes.".into());}v.extend_from_slice(&chunk);}
 Ok(v)
}
// Only public metadata, never backend/private instance manifests, is cached.
 // Short lifetime for mutable catalogs; immutable entries retain their expected
 // hash in the cache key. Bounded RAM and no stale fallback on network failure.
 async fn metadata(c:&Client,url:&str,expected:Option<&str>)->Result<Value,String>{
  use std::{sync::Mutex,time::Instant,collections::VecDeque};
  struct Cached{url:String,hash:Option<String>,at:Instant,value:Value}
  static CACHE:Mutex<VecDeque<Cached>>=Mutex::new(VecDeque::new());
  trusted(url)?;
  let expected=expected.map(hash).transpose()?;
  if let Ok(mut cache)=CACHE.lock(){
   cache.retain(|e|e.at.elapsed()<Duration::from_secs(if e.hash.is_some(){300}else{60}));
   if let Some(row)=cache.iter().find(|e|e.url==url&&e.hash==expected){return Ok(row.value.clone());}
  }
  let b=bytes(c,url,MAX_META).await?;
  if let Some(h)=&expected{if hex::encode(Sha1::digest(&b))!=*h{return Err("Hash de metadatos incorrecto.".into());}}
  let v:Value=serde_json::from_slice(&b).map_err(|_|"Metadatos JSON inválidos.")?;
  if b.len()<=1024*1024{if let Ok(mut cache)=CACHE.lock(){
   cache.retain(|e|e.url!=url||e.hash!=expected);while cache.len()>=4{cache.pop_front();}
   cache.push_back(Cached{url:url.into(),hash:expected,at:Instant::now(),value:v.clone()});
  }}
  Ok(v)
 }
#[derive(Clone)]
struct Download{url:String,relative:PathBuf,sha:Option<String>,size:Option<u64>}
fn download(v:&Value,relative:PathBuf)->Result<Download,String>{
 let url=field(v,"url")?.to_owned();trusted(&url)?;
 let sha=Some(hash(field(v,"sha1")?)?);let size=v["size"].as_u64();
 if size.is_some_and(|n|n>MAX_FILE){return Err("Archivo demasiado grande.".into());}
 Ok(Download{url,relative,sha,size})
}
fn plain_file(m:&std::fs::Metadata)->bool{
 #[cfg(windows)]{use std::os::windows::fs::MetadataExt;if m.file_attributes()&0x400!=0{return false;}}
 m.file_type().is_file()
}
async fn valid_file(path:&Path,h:&str,size:Option<u64>)->bool{
 let Ok(m)=fs::symlink_metadata(path).await else{return false};
 if !plain_file(&m)||m.len()>MAX_FILE||size.is_some_and(|n|n!=m.len()){return false;}
 let Ok(mut file)=fs::File::open(path).await else{return false};
 let mut digest=Sha1::new();let mut b=vec![0;262144];
 loop{match file.read(&mut b).await{Ok(0)=>break,Ok(n)=>digest.update(&b[..n]),Err(_)=>return false}}
 hex::encode(digest.finalize())==h
}
// Only reuse official files whose bytes match the same size/SHA-1 required by
// the download. No hard links: native updates must never modify the old game.
async fn copy_legacy_file(root:&Path,relative:&Path,tmp:&Path,hash:&str,size:Option<u64>)->Result<(),String>{
 use std::path::Component;
 let mut source=root.to_owned();
 let m=fs::symlink_metadata(&source).await.map_err(|_|"Legacy cache unavailable")?;
 if !plain_dir(&m){return Err("Unsafe legacy cache".into());}
 if !matches!(relative.components().next(),Some(Component::Normal(n)) if ["assets","libraries","versions","runtimes"].iter().any(|s|n==std::ffi::OsStr::new(*s))){return Err("Unsupported legacy file".into());}
 for part in relative.parent().unwrap_or(Path::new("")).components(){
  let Component::Normal(part)=part else{return Err("Unsafe legacy path".into());};source.push(part);
  let m=fs::symlink_metadata(&source).await.map_err(|_|"Legacy cache unavailable")?;if !plain_dir(&m){return Err("Unsafe legacy path".into());}
 }
 source.push(relative.file_name().ok_or("Invalid legacy filename")?);
 let m=fs::symlink_metadata(&source).await.map_err(|_|"Legacy cache unavailable")?;
 if !m.file_type().is_file()||m.len()>MAX_FILE||size.is_some_and(|n|n!=m.len()){return Err("Legacy file does not match".into());}
 #[cfg(windows)]{use std::os::windows::fs::MetadataExt;if m.file_attributes()&0x400!=0{return Err("Unsafe legacy file".into());}}
 let mut input=fs::File::open(&source).await.map_err(|_|"Legacy cache unavailable")?;
 let mut out=fs::OpenOptions::new().write(true).create_new(true).open(tmp).await.map_err(|_|"Cannot stage legacy file")?;
 let mut digest=Sha1::new();let mut n=0u64;let mut b=vec![0;65536];
 loop{let count=input.read(&mut b).await.map_err(|_|"Legacy read failed")?;if count==0{break;}n+=count as u64;if n>MAX_FILE||size.is_some_and(|s|n>s){return Err("Legacy file changed".into());}digest.update(&b[..count]);out.write_all(&b[..count]).await.map_err(|_|"Legacy copy failed")?;}
 if n!=m.len()||size.is_some_and(|s|s!=n)||hex::encode(digest.finalize())!=hash{return Err("Legacy file hash mismatch".into());}
 out.sync_all().await.map_err(|_|"Legacy copy failed")?;Ok(())
}
async fn one(c:Client,root:PathBuf,legacy:Option<PathBuf>,d:Download,counter:crate::transfer::Counter,rate:u64)->Result<bool,String>{
 let _io=crate::download_limit::io_slot().await?;
 let h=match d.sha{Some(h)=>h,None=>{let b=bytes(&c,&format!("{}.sha1",d.url),4096).await?;let s=std::str::from_utf8(&b).map_err(|_|"Checksum inválido.")?;hash(s.split_whitespace().next().unwrap_or(""))?}};
 let dest=parent(&root,&d.relative).await?;
 if valid_file(&dest,&h,d.size).await{return Ok(true);}
 if let Ok(m)=fs::symlink_metadata(&dest).await{if !plain_file(&m){return Err("Destino local no seguro.".into());}}
 let tmp=dest.with_extension(format!("sg-{:016x}.part",rand::random::<u64>()));
 if let Some(old)=legacy{
  if copy_legacy_file(&old,&d.relative,&tmp,&h,d.size).await.is_ok()&&fs::rename(&tmp,&dest).await.is_ok(){return Ok(true);}
  let _=fs::remove_file(&tmp).await;
 }
 // Only public official artifacts may be persisted partially. The expected
 // content hash is part of the partial filename; nothing is executed until verified.
 let partial=dest.with_extension(format!("sg-{h}.part"));
 let mut last=String::new();
 for attempt in 0..3{
  let result=async{
   let mut offset=match fs::symlink_metadata(&partial).await{
    Ok(m) if plain_file(&m)=>m.len(),
    Ok(_)=>return Err("Archivo parcial inseguro.".to_owned()),
    Err(e) if e.kind()==std::io::ErrorKind::NotFound=>0,
    Err(_)=>return Err("No se pudo leer archivo parcial.".to_owned()),
   };
   if offset>MAX_FILE||d.size.is_none()||d.size.is_some_and(|n|offset>n){
    if fs::symlink_metadata(&partial).await.is_ok(){fs::remove_file(&partial).await.map_err(|_|"No se pudo reiniciar descarga.")?;}
    offset=0;
   }
   if offset>0&&d.size==Some(offset){
    if valid_file(&partial,&h,d.size).await{fs::rename(&partial,&dest).await.map_err(|_|"No se pudo instalar archivo verificado.")?;return Ok(false);}
    fs::remove_file(&partial).await.map_err(|_|"No se pudo reparar archivo parcial.")?;offset=0;
   }
   let mut request=c.get(trusted(&d.url)?).timeout(crate::download_limit::timeout(rate,240,MAX_FILE));
   if offset>0{request=request.header(reqwest::header::RANGE,format!("bytes={offset}-"));}
   let mut r=request.send().await.map_err(|_|"No se pudo descargar archivo.")?;
   if offset>0&&r.status()==reqwest::StatusCode::PARTIAL_CONTENT{
    if !crate::resume::valid_range(r.headers().get(reqwest::header::CONTENT_RANGE).and_then(|v|v.to_str().ok()),offset,d.size.unwrap_or(0)){
     fs::remove_file(&partial).await.map_err(|_|"No se pudo reiniciar descarga.")?;return Err("Rango HTTP incorrecto; se reiniciará la descarga.".into());
    }
   }else if r.status()==reqwest::StatusCode::OK{
    if offset>0||fs::symlink_metadata(&partial).await.is_ok(){fs::remove_file(&partial).await.map_err(|_|"No se pudo reiniciar descarga.")?;}
    offset=0;
   }else{
    if offset>0&&r.status()==reqwest::StatusCode::RANGE_NOT_SATISFIABLE{let _=fs::remove_file(&partial).await;}
    return Err(format!("Descarga: HTTP {}.",r.status().as_u16()));
   }
   let mut out=fs::OpenOptions::new().write(true).append(offset>0).create_new(offset==0).open(&partial).await.map_err(|_|"No se pudo abrir archivo parcial.")?;
   let mut n=offset;
   while let Some(chunk)=r.chunk().await.map_err(|_|"Descarga incompleta.")?{
    counter.add(chunk.len());n+=chunk.len() as u64;
    if n>MAX_FILE||d.size.is_some_and(|s|n>s){drop(out);let _=fs::remove_file(&partial).await;return Err("Tamaño de descarga inválido.".into());}
    crate::download_limit::pace(rate,chunk.len()).await;out.write_all(&chunk).await.map_err(|_|"Error escribiendo archivo.")?;
   }
   out.sync_all().await.map_err(|_|"No se pudo guardar archivo.")?;drop(out);
   if d.size.is_some_and(|s|s!=n){return Err("Descarga incompleta.".into());}
   if !valid_file(&partial,&h,d.size).await{let _=fs::remove_file(&partial).await;return Err("Archivo descargado no coincide con SHA-1 o tamaño.".into());}
   fs::rename(&partial,&dest).await.map_err(|_|"No se pudo instalar archivo verificado.")?;
   Ok(false)
  }.await;
  match result{Ok(v)=>return Ok(v),Err(e)=>last=e}
  if attempt<2{tokio::time::sleep(Duration::from_millis(600*(attempt+1))).await;}
 }
 Err(last)
}

#[derive(Clone,Serialize)]
#[serde(rename_all="camelCase")]
struct Progress{ id:String,stage:String,done:usize,total:usize,reused:usize,#[serde(flatten)] transfer:crate::transfer::Transfer }
async fn batch(app:&AppHandle,c:&Client,root:&Path,id:&str,stage:&str,list:Vec<Download>)->Result<(usize,usize),String>{
 let mut unique=HashMap::<PathBuf,Download>::new();
 for d in list{if let Some(old)=unique.get(&d.relative){if old.sha!=d.sha||old.url!=d.url{return Err("Destinos de descarga incompatibles.".into());}}else{unique.insert(d.relative.clone(),d);}}
 let total=unique.len();crate::app_log::count("downloads","Game files queued",total as u64);let total_bytes=unique.values().try_fold(0u64,|n,d|Some(n.checked_add(d.size?)?));
 let mut meter=crate::transfer::Meter::new();let mut reused_bytes=0u64;let mut verified_bytes=0u64;
 let mut ordered=unique.into_values().collect::<Vec<_>>();ordered.sort_by(|a,b|a.size.unwrap_or(u64::MAX).cmp(&b.size.unwrap_or(u64::MAX)).then_with(||a.relative.cmp(&b.relative)));let mut iter=ordered.into_iter();let mut jobs=JoinSet::new();let mut p=Progress{id:id.into(),stage:stage.into(),done:0,total,reused:0,transfer:meter.sample(total_bytes,0,0,false)};
 let _=app.emit("native-game-progress",p.clone());
 let shared_counter=meter.counter.clone();let rate=crate::download_limit::rate();let legacy=crate::legacy_data::legacy_game_root();
 let spawn=|jobs:&mut JoinSet<(Result<bool,String>,u64)>,d:Download|{let c=c.clone();let root=root.to_owned();let legacy=legacy.clone();let counter=shared_counter.clone();let size=d.size.unwrap_or(0);jobs.spawn(async move{(one(c,root,legacy,d,counter,rate).await,size)});};
 // Clone the counter outside the closure so the meter can be sampled independently.
 let mut tick=tokio::time::interval(Duration::from_millis(500));tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
 let cap=crate::download_limit::workers(WORKERS,rate);let mut target=cap.min(2).max(1);let mut local_pace=crate::download_limit::LocalPace::new();
 for _ in 0..target{if let Some(d)=iter.next(){spawn(&mut jobs,d);}}
 let mut error=None;
 while !jobs.is_empty(){
  tokio::select!{
   _=tick.tick()=>{p.transfer=meter.sample(total_bytes,reused_bytes,verified_bytes,false);
    target=local_pace.workers(cap,verified_bytes,p.done,p.transfer.bytes_per_second,p.transfer.received_bytes>0);
    if error.is_none(){while jobs.len()<target{if let Some(d)=iter.next(){spawn(&mut jobs,d);}else{break;}}}
    let _=app.emit("native-game-progress",p.clone());},
   result=jobs.join_next()=>{match result{Some(Ok((Ok(reused),size)))=>{p.done+=1;verified_bytes+=size;if reused{p.reused+=1;reused_bytes+=size;}},Some(Ok((Err(e),_)))=>{error=Some(e);},Some(Err(_))=>{error=Some("Descarga interrumpida.".into());},None=>break}
    if error.is_none(){while jobs.len()<target{if let Some(d)=iter.next(){spawn(&mut jobs,d);}else{break;}}}
   }
  }
 }
 p.transfer=meter.sample(total_bytes,reused_bytes,verified_bytes,true);let _=app.emit("native-game-progress",p.clone());
 if let Some(e)=error{crate::app_log::error("downloads","Game file preparation failed");return Err(e);}
 crate::app_log::count("downloads","Game files verified",total as u64);
 crate::app_log::count("downloads","Game files reused",p.reused as u64);
 Ok((total,p.reused))
}
fn allowed(v:&Value)->bool{
 let Some(rules)=v.as_array() else{return true};if rules.is_empty(){return true;}
 let mut yes=false;
 for r in rules{
  let os=&r["os"];
  if !crate::platform::Platform::current().is_some_and(|p|p.matches_rule(os["name"].as_str(),os["arch"].as_str(),os.get("version").is_some())){continue;}
  if r["features"].as_object().is_some_and(|m|m.values().any(|x|x.as_bool()!=Some(false))){continue;}
  yes=r["action"]=="allow";
 }
 yes
}
fn libraries(profile:&Value)->Result<Vec<Download>,String>{
 let mut list=Vec::new();
 let libs=profile["libraries"].as_array().ok_or("Librerías inválidas.")?;
 for lib in libs{
  if !allowed(&lib["rules"]){continue;}
  if let Some(a)=lib.pointer("/downloads/artifact"){if a["url"].as_str().is_some_and(|s|!s.is_empty()){let rel=PathBuf::from("libraries").join(safe_relative(field(a,"path")?)?);list.push(download(a,rel)?);}}
  else if let (Some(name),Some(base))=(lib["name"].as_str(),lib["url"].as_str()){
   let parts:Vec<_>=name.split(':').collect();if !(3..=4).contains(&parts.len())||parts.iter().any(|x|!valid_version(x)){return Err("Coordenada Maven inválida.".into());}
   let filename=format!("{}-{}{}.jar",parts[1],parts[2],parts.get(3).map(|s|format!("-{s}")).unwrap_or_default());
   let relative=format!("{}/{}/{}/{}",parts[0].replace('.',"/"),parts[1],parts[2],filename);
   let url=format!("{}/{}",base.trim_end_matches('/'),relative);trusted(&url)?;
   let sha=lib["sha1"].as_str().map(hash).transpose()?;
   list.push(Download{url,relative:PathBuf::from("libraries").join(safe_relative(&relative)?),sha,size:lib["size"].as_u64()});
  }
  if let Some(classifier)=crate::platform::Platform::current().and_then(|p|lib["natives"][p.minecraft_os()].as_str()){
   let key=classifier.replace("${arch}","64");let a=lib["downloads"]["classifiers"].get(&key).ok_or("Librería nativa no encontrada.")?;
   list.push(download(a,PathBuf::from("libraries").join(safe_relative(field(a,"path")?)?))?);
  }
 }
 Ok(list)
}
async fn generated_libraries(root:&Path,profile:&Value)->Result<Vec<PathBuf>,String>{
 let mut result=Vec::new();
 for lib in profile["libraries"].as_array().ok_or("Perfil de loader sin librerías.")?{
  if !allowed(&lib["rules"]){continue;}
  if let Some(a)=lib.pointer("/downloads/artifact"){
   if a["url"].as_str().is_some_and(|s|!s.is_empty()){continue;}
   let rel=PathBuf::from("libraries").join(safe_relative(field(a,"path")?)?);
   let path=parent(root,&rel).await?;let m=fs::symlink_metadata(&path).await.map_err(|_|"Falta una librería generada por el instalador.")?;
   if !m.file_type().is_file()||m.len()==0||m.len()>MAX_FILE||a["size"].as_u64().is_some_and(|n|n>0&&n!=m.len()){return Err("Librería generada inválida.".into());}
   if let Some(h)=a["sha1"].as_str().filter(|s|!s.is_empty()){if !valid_file(&path,&hash(h)?,None).await{return Err("Hash de librería generada incorrecto.".into());}}
   result.push(path);
  }
 }
 Ok(result)
}
fn installer_profile(jar:&Path,mc:&str)->Result<Value,String>{
 use std::io::Read;
 let file=std::fs::File::open(jar).map_err(|_|"Instalador no disponible.")?;
 let mut z=zip::ZipArchive::new(file).map_err(|_|"Instalador inválido.")?;
 fn entry(z:&mut zip::ZipArchive<std::fs::File>,name:&str)->Result<Value,String>{
  let mut e=z.by_name(name).map_err(|_|"Perfil de instalador ausente.")?;
  if e.size()>4*1024*1024{return Err("Perfil demasiado grande.".into());}
  let mut bytes=Vec::new();(&mut e).take(4*1024*1024+1).read_to_end(&mut bytes).map_err(|_|"Perfil ilegible.")?;
  if bytes.len()>4*1024*1024{return Err("Perfil demasiado grande.".into());}
  serde_json::from_slice(&bytes).map_err(|_|"Perfil inválido.".into())
 }
 let expected=entry(&mut z,"version.json")?;let install=entry(&mut z,"install_profile.json")?;
 version(field(&expected,"id")?)?;field(&expected,"mainClass")?;
 if expected["inheritsFrom"]!=mc||install["minecraft"].as_str().is_some_and(|s|s!=mc){return Err("El instalador no corresponde a Minecraft.".into());}
 Ok(expected)
}
async fn install_loader(app:&AppHandle,c:&Client,root:&Path,id:&str,loader:&str,mc:&str,lv:&str,vanilla:&Value,java:&Path)->Result<Value,String>{
 let relative=PathBuf::from("installers").join(loader).join(mc).join(lv).join("installer.jar");
 batch(app,c,root,id,"Instalador de mods",vec![Download{url:forge_url(loader,mc,lv)?,relative:relative.clone(),sha:None,size:None}]).await?;
 let jar=root.join(relative);let copy=jar.clone();let mc_copy=mc.to_owned();
 let expected=tokio::task::spawn_blocking(move||installer_profile(&copy,&mc_copy)).await.map_err(|_|"No se pudo leer instalador.")??;
 let target_id=version(field(&expected,"id")?)?;
 let target=parent(root,&PathBuf::from("versions").join(target_id).join(format!("{target_id}.json"))).await?;
 // The installer's embedded version profile is the reference. Do not trust edited local metadata.
 if let Ok(bytes)=fs::read(&target).await{if bytes.len()<4*1024*1024{if let Ok(old)=serde_json::from_slice::<Value>(&bytes){if old==expected&&generated_libraries(root,&expected).await.is_ok(){return Ok(expected);}}}}
 let vanilla_path=parent(root,&PathBuf::from("versions").join(mc).join(format!("{mc}.json"))).await?;
 fs::write(vanilla_path,serde_json::to_vec(vanilla).map_err(|_|"Perfil vanilla inválido.")?).await.map_err(|_|"No se pudo guardar perfil vanilla.")?;
 let profiles=root.join("launcher_profiles.json");
 if !profiles.exists(){fs::write(&profiles,b"{\"profiles\":{},\"settings\":{}}").await.map_err(|_|"No se pudo preparar launcher_profiles.")?;}
 let _=app.emit("native-game-progress",Progress{id:id.into(),stage:format!("Instalando {loader}"),done:0,total:1,reused:0,transfer:Default::default()});
 // Run only the hash-verified official installer, not a renderer-supplied command.
 let run=|flag:&str|{
  let executable=crate::platform::Platform::current().map(|p|p.console_java(java)).unwrap_or_else(||java.to_owned());
  let mut command=tokio::process::Command::new(executable);
  #[cfg(windows)]
  command.creation_flags(0x08000000);
  command.arg("-Djava.awt.headless=true").arg("-jar").arg(&jar).arg(flag).arg(root).current_dir(jar.parent().unwrap_or(root))
   .env_remove("JAVA_TOOL_OPTIONS").env_remove("JDK_JAVA_OPTIONS").env_remove("_JAVA_OPTIONS")
   .stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).kill_on_drop(true);
  command
 };
 let mut cmd=run("--installClient");
 let result=tokio::time::timeout(Duration::from_secs(900),cmd.status()).await.map_err(|_|"El instalador excedió el tiempo límite.")?.map_err(|_|"No se pudo abrir instalador Java.")?;
 if !result.success(){if loader!="neoforge"{return Err("El instalador oficial Forge falló.".into());}
  let mut retry=run("--install-client");let status=tokio::time::timeout(Duration::from_secs(900),retry.status()).await.map_err(|_|"El instalador excedió el tiempo límite.")?.map_err(|_|"No se pudo abrir instalador Java.")?;
  if !status.success(){return Err("El instalador oficial NeoForge falló.".into());}
 }
 let raw=fs::read(&target).await.map_err(|_|"El instalador no creó el perfil.")?;
 if raw.len()>4*1024*1024{return Err("Perfil instalado demasiado grande.".into());}
 let actual:Value=serde_json::from_slice(&raw).map_err(|_|"Perfil instalado inválido.")?;
 if actual!=expected{return Err("El perfil instalado difiere del perfil oficial del instalador.".into());}
 generated_libraries(root,&expected).await?;
 let _=app.emit("native-game-progress",Progress{id:id.into(),stage:format!("Instalando {loader}"),done:1,total:1,reused:0,transfer:Default::default()});
 Ok(expected)
}
async fn vanilla(c:&Client,mc:&str)->Result<Value,String>{
 let m=metadata(c,MANIFEST,None).await?;
 let e=m["versions"].as_array().and_then(|a|a.iter().find(|v|v["id"]==mc&&v["type"]=="release")).ok_or("Versión oficial de Minecraft no encontrada.")?;
 let v=metadata(c,field(e,"url")?,Some(field(e,"sha1")?)).await?;
 if v["id"]!=mc{return Err("Versión de Minecraft incorrecta.".into());}Ok(v)
}
async fn runtime(app:&AppHandle,c:&Client,root:&Path,id:&str,v:&Value)->Result<(usize,usize),String>{
 let component=version(v.pointer("/javaVersion/component").and_then(Value::as_str).unwrap_or("jre-legacy"))?;
 let index=metadata(c,RUNTIMES,None).await?;
 let platform=crate::platform::Platform::current().ok_or("Plataforma no admitida.")?;
 let m=index[platform.runtime_key()][component].get(0).and_then(|x|x.get("manifest")).ok_or("Java oficial no disponible.")?;
 let manifest=metadata(c,field(m,"url")?,Some(field(m,"sha1")?)).await?;
 let entries=manifest["files"].as_object().ok_or("Manifiesto Java inválido.")?;
 let prefix=PathBuf::from("runtimes").join(component);
 let mut list=Vec::new();let mut directories=Vec::new();let mut executables=Vec::new();let mut links=Vec::new();
 for (rel,entry) in entries{
  let relative=prefix.join(safe_relative(rel)?);
  match entry["type"].as_str(){
   Some("directory")=>directories.push(relative),
   Some("file")=>{let a=entry.pointer("/downloads/raw").ok_or("Archivo Java sin descarga.")?;if entry["executable"].as_bool()==Some(true){executables.push(relative.clone());}list.push(download(a,relative)?);},
   Some("link") if cfg!(unix)=>links.push((relative,field(entry,"target")?.to_owned())),
   _=>return Err("Tipo de archivo Java no admitido.".into())
  }
 }
 for dir in directories{let dest=parent(root,&dir.join(".sg-directory" )).await?;let _=dest;}
 let n=batch(app,c,root,id,"Java",list).await?;
 #[cfg(unix)]{
  use std::os::unix::fs::PermissionsExt;
  for rel in executables{let dest=parent(root,&rel).await?;let m=fs::symlink_metadata(&dest).await.map_err(|_|"Archivo Java no disponible.")?;if !m.is_file()||m.file_type().is_symlink(){return Err("Archivo Java no seguro.".into());}fs::set_permissions(&dest,std::fs::Permissions::from_mode(0o755)).await.map_err(|_|"No se pudo hacer ejecutable Java.")?;}
  // Runtime links must remain inside this component. Resolve existing targets
  // first; reject dangling, absolute or external paths rather than
  // installing an unverified link.
  let base=fs::canonicalize(root.join(&prefix)).await.map_err(|_|"Runtime no disponible.")?;
  for (rel,target) in links{
   let target_path=Path::new(&target);
   if target_path.is_absolute()||target.contains('\\')||target.contains(':'){return Err("Enlace Java no seguro.".into());}
   let dest=parent(root,&rel).await?;let target_full=dest.parent().ok_or("Ruta Java no válida.")?.join(target_path);
   let resolved=fs::canonicalize(&target_full).await.map_err(|_|"Destino de enlace Java no disponible.")?;
   if !resolved.starts_with(&base){return Err("Enlace Java fuera del runtime.".into());}
   match fs::symlink_metadata(&dest).await{
    Ok(m) if m.file_type().is_symlink()&&fs::read_link(&dest).await.map_err(|_|"Enlace Java inválido.")?==target_path=>{},
    Ok(_)=>return Err("Enlace Java existente no seguro.".into()),
    Err(e) if e.kind()==std::io::ErrorKind::NotFound=>std::os::unix::fs::symlink(target_path,&dest).map_err(|_|"No se pudo instalar enlace Java.")?,
    Err(_)=>return Err("No se pudo comprobar enlace Java.".into()),
   }
  }
 }
 if !platform.runtime_java(&root.join("runtimes").join(component)).is_file(){return Err("Java incompleto.".into());}Ok(n)
}
fn forge_url(loader:&str,mc:&str,lv:&str)->Result<String,String>{
 version(mc)?;version(lv)?;
 let (major,minor,patch)=release_parts(mc).filter(|_|supported_release(mc)).ok_or("Versión de Minecraft no admitida.")?;
 if major==1&&minor==20&&patch<if loader=="forge"{1}else{2}{return Err("Versión de Minecraft demasiado antigua para este loader.".into());}
 let (base,full)=match loader{
 "forge"=>{if lv.split('.').next().and_then(|x|x.parse::<u32>().ok()).is_none_or(|n|n<1){return Err("Versión Forge inválida; selecciona una versión oficial.".into());}(FORGE,format!("{mc}-{lv}"))},
 "neoforge"=>{let prefix=if major==1{format!("{minor}.{patch}.")}else{format!("{major}.{minor}.{patch}.")};if !lv.starts_with(&prefix){return Err("NeoForge no coincide con Minecraft.".into());}(NEO,lv.into())},
 _=>return Err("Loader inválido.".into())};
 Ok(format!("{base}/{full}/{loader}-{full}-installer.jar"))
}
#[tauri::command]
pub async fn game_prepare(app:AppHandle,state:tauri::State<'_,AuthState>,games:tauri::State<'_,crate::game_launch::GameState>,id:String)->Result<Value,String>{
 if crate::platform::Platform::current().is_none(){return Err("Plataforma no admitida.".into());}
 if !instances::valid_id(&id){return Err("Instancia inválida.".into());}
 let _guard=state.operation.try_lock().map_err(|_|"Otra operación está en curso.")?;
 let token=auth::token(&state).await?;let c=auth::http()?;
 let i=auth::json_response(auth::backend(&c,&format!("/api/instances/{id}"),Some(&token)),"Instancia").await?;
 if !crate::game_launch::access_allowed(&c,&token,&id,&i).await?{return Err("La cuenta no tiene permiso para jugar esta instancia.".into());}
 if games.has_jobs(){return Err("Cierra Minecraft antes de reparar.".into());}
 crate::recovery::settings_backup()?;
 let prepared=prepare_for(&app,&c,&id,&i).await?;
 let manifest=auth::json_response(auth::backend(&c,&format!("/api/instances/{id}/manifest"),Some(&token)),"Manifiesto").await?;
 let rows=manifest["files"].as_array().ok_or("Manifiesto inválido.")?;
 let mut key=vec![];
 let managed=if rows.is_empty(){json!({"files":0,"reused":0,"downloaded":0})}else{
  let k=auth::json_response(auth::backend(&c,&format!("/api/instances/{id}/encryption-key"),Some(&token)),"Clave").await?;
  key=hex::decode(k["key"].as_str().ok_or("Clave inválida.")?).map_err(|_|"Clave inválida.")?;
  if key.len()!=32{return Err("Clave inválida.".into());}
  crate::cache_sync::sync_manifest(&app,&c,&id,&manifest,key.clone()).await?
 };
 let loader=i["loader"].as_str().unwrap_or(if i["fabricVersion"].as_str().is_some_and(|s|!s.is_empty()){"fabric"}else{"vanilla"});
 let warnings=crate::game_launch::scan_managed(&id,&manifest,&key,loader).await?;
 Ok(json!({"official":prepared.summary,"managed":managed,"warnings":warnings}))
}
pub struct Prepared {pub root:PathBuf,pub java:PathBuf,pub profile:Value,pub classpath:Vec<PathBuf>,pub native_jars:Vec<PathBuf>,pub asset_id:String,pub summary:Value}
fn key(v:&Value)->String{
 let n=v["name"].as_str().unwrap_or("");let parts:Vec<_>=n.split(':').collect();
 if parts.len()>=3{format!("{}:{}:{}:{}:{}",parts[0],parts[1],parts.get(3).unwrap_or(&""),v["rules"],v["natives"])}else{v.pointer("/downloads/artifact/path").and_then(Value::as_str).unwrap_or(n).to_owned()}
}
fn merge(v:&Value,child:&Value)->Result<Value,String>{
 let mut out=v.clone();let child_libs=child["libraries"].as_array().ok_or("Librerías Fabric inválidas.")?;
 let mut libs=child_libs.clone();let keys:std::collections::HashSet<_>=child_libs.iter().map(key).collect();
 libs.extend(v["libraries"].as_array().ok_or("Librerías inválidas.")?.iter().filter(|x|!keys.contains(&key(x))).cloned());
 out["libraries"]=json!(libs);out["mainClass"]=child["mainClass"].clone();out["id"]=child["id"].clone();
 for k in ["jvm","game"]{let mut args=v["arguments"][k].as_array().cloned().unwrap_or_default();args.extend(child["arguments"][k].as_array().cloned().unwrap_or_default());out["arguments"][k]=json!(args);}
 Ok(out)
}
fn native_archives(profile:&Value)->Result<Vec<PathBuf>,String>{
 let mut out=Vec::new();for lib in profile["libraries"].as_array().ok_or("Librerías inválidas.")?{
  if !allowed(&lib["rules"]){continue;}
  if let Some(classifier)=crate::platform::Platform::current().and_then(|p|lib["natives"][p.minecraft_os()].as_str()){let k=classifier.replace("${arch}","64");let a=lib["downloads"]["classifiers"].get(&k).ok_or("Librería nativa no encontrada.")?;out.push(PathBuf::from("libraries").join(safe_relative(field(a,"path")?)?));}
 }Ok(out)
}
fn vanilla_on_classpath(loader:&str)->bool{loader!="neoforge"}
// Very small, bounded foreground-idle prefetch only. No private manifests,
 // no Java processes, no binary installation, no persistent authorization.
#[tauri::command]
pub async fn warm_last_instance(state:tauri::State<'_,AuthState>,games:tauri::State<'_,crate::game_launch::GameState>)->Result<bool,String>{
 if crate::recovery::active()||games.has_jobs(){return Ok(false);}
 if crate::settings::native_system_info().ok().and_then(|v|v["freeMemoryMb"].as_u64()).is_some_and(|m|m<1536){return Ok(false);}
 let last=crate::system_report::last();
 let Some(id)=last["id"].as_str().filter(|id|instances::valid_id(id))else{return Ok(false);};
 let Some(account)=last["accountId"].as_str()else{return Ok(false);};
 let Ok(lock)=state.operation.try_lock()else{return Ok(false);};
 let session=state.session.lock().await.clone();
 let Some(session)=session.filter(|s|s.profile.id==account)else{return Ok(false);};
 drop(lock);
 let c=auth::http()?;
 let i=auth::json_response(auth::backend(&c,&format!("/api/instances/{id}"),Some(&session.backend_token)).timeout(Duration::from_secs(5)),"Instancia").await?;
 if !crate::game_launch::access_allowed(&c,&session.backend_token,id,&i).await?{return Ok(false);}
 if games.has_jobs(){return Ok(false);}
 let warm=async{
  let mc=version(field(&i,"mcVersion")?)?;
  if !supported_release(mc){return Ok::<bool,String>(false);}
  let v=vanilla(&c,mc).await?;
  if games.has_jobs(){return Ok(false);}
  let loader=i["loader"].as_str().unwrap_or(if i["fabricVersion"].as_str().is_some_and(|s|!s.is_empty()){"fabric"}else{"vanilla"});
  if loader=="fabric"{
   let lv=version(i["loaderVersion"].as_str().filter(|s|!s.is_empty()).or_else(||i["fabricVersion"].as_str()).unwrap_or(""))?;
   let _=metadata(&c,&format!("https://meta.fabricmc.net/v2/versions/loader/{mc}/{lv}/profile/json"),None).await?;
  }
  if games.has_jobs(){return Ok(false);}
  let _=metadata(&c,RUNTIMES,None).await?;
  // The cached official profile includes the library list and asset index
  // reference; verified binary/assets payloads are deferred until Play.
  let _=v;
  Ok(true)
 };
 let result=tokio::time::timeout(Duration::from_secs(10),warm).await.unwrap_or(Ok(false))?;
 if result{crate::app_log::info("performance","Idle official dependency metadata warmed");}
 Ok(result)
}
pub async fn prepare_for(app:&AppHandle,c:&Client,id:&str,i:&Value)->Result<Prepared,String>{
 if crate::platform::Platform::current().is_none(){return Err("Plataforma no admitida.".into());}
 let mc=version(field(i,"mcVersion")?)?;
 if !supported_release(mc){return Err("Se requiere Minecraft 1.20 o posterior, incluidas las versiones 26.x.".into());}
 let loader=i["loader"].as_str().unwrap_or(if i["fabricVersion"].as_str().is_some_and(|s|!s.is_empty()){"fabric"}else{"vanilla"});
 let lv=i["loaderVersion"].as_str().filter(|s|!s.is_empty()).or_else(||if loader=="fabric"{i["fabricVersion"].as_str()}else{None}).unwrap_or("");
 if !["vanilla","fabric","forge","neoforge"].contains(&loader){return Err("Loader no admitido.".into());}
 if loader!="vanilla"{version(lv)?;}
 if matches!(loader,"forge"|"neoforge"){
  forge_url(loader,mc,lv)?;
  if !loader_versions(c,loader,Some(mc)).await?.iter().any(|v|v==lv){return Err(format!("La versión {lv} de {loader} no está publicada para Minecraft {mc}. Edita la instancia y elige una versión compatible."));}
 }
 let root=crate::storage::game_root()?;fs::create_dir_all(&root).await.map_err(|_|"No se pudo crear directorio de juego.")?;
 if !fs::symlink_metadata(&root).await.map_err(|_|"Directorio no disponible.")?.file_type().is_dir(){return Err("Directorio de juego no seguro.".into());}
 let v=vanilla(&c,mc).await?;
 let custom=crate::java_settings::custom(v.pointer("/javaVersion/majorVersion").and_then(Value::as_u64).unwrap_or(8)).await?;
 let mut sums=if custom.is_some(){(0,0)}else{runtime(&app,&c,&root,&id,&v).await?};
 let mut profile=v.clone();
 let mut installer=false;
 if loader=="fabric"{
  let child=metadata(c,&format!("https://meta.fabricmc.net/v2/versions/loader/{mc}/{lv}/profile/json"),None).await?;
  if child["inheritsFrom"]!=mc{return Err("Perfil Fabric incompatible.".into());}
  profile=merge(&v,&child)?;
 }
 let component=version(v.pointer("/javaVersion/component").and_then(Value::as_str).unwrap_or("jre-legacy"))?;
 let platform=crate::platform::Platform::current().ok_or("Plataforma no admitida.")?;
 let java=if let Some(custom)=custom{custom}else{
  let java=platform.runtime_java(&root.join("runtimes").join(component));
  // Official runtime artifacts are hash-verified by runtime() before this
  // executable check. Never search or run unapproved third-party Java binaries.
  let required=v.pointer("/javaVersion/majorVersion").and_then(Value::as_u64).unwrap_or(8);
  let checked=crate::java_settings::verify(&java,Some(required)).await?;
  PathBuf::from(checked["path"].as_str().ok_or("Java no disponible.")?)
 };
 let client_path=PathBuf::from("versions").join(mc).join(format!("{mc}.jar"));
 let client_download=download(v.pointer("/downloads/client").ok_or("Cliente de Minecraft no disponible.")?,client_path.clone())?;
 if loader=="forge"||loader=="neoforge"{
  batch(app,c,&root,id,"Minecraft",vec![client_download.clone()]).await?;
  let child=install_loader(app,c,&root,id,loader,mc,lv,&v,&java).await?;
  profile=merge(&v,&child)?;installer=true;
 }
 let mut libs=libraries(&profile)?;let natives=native_archives(&profile)?;
 let mut classpath:Vec<PathBuf>=libs.iter().filter(|d|!natives.contains(&d.relative)).map(|d|root.join(&d.relative)).collect();
 if installer{classpath.extend(generated_libraries(&root,&profile).await?);}
 // NeoForge's production client provider loads the generated SRG client itself.
 // Adding the original Mojang jar creates a second automatic module (_1._21._1).
 if vanilla_on_classpath(loader){classpath.push(root.join(&client_path));}
 libs.push(client_download);
 let a=batch(&app,&c,&root,&id,"Librerías y cliente",libs).await?;sums.0+=a.0;sums.1+=a.1;
 let idx=v.get("assetIndex").ok_or("Índice de assets no disponible.")?;
 let asset_id=version(field(idx,"id")?)?;
 let index_rel=PathBuf::from("assets/indexes").join(format!("{asset_id}.json"));
 let index_file=download(idx,index_rel.clone())?;
 let index_result=batch(app,c,&root,id,"Asset index",vec![index_file]).await?;
 sums.0+=index_result.0;sums.1+=index_result.1;
 let index_path=parent(&root,&index_rel).await?;
 let meta=fs::symlink_metadata(&index_path).await.map_err(|_|"Índice de assets no disponible.")?;
 if !plain_file(&meta)||meta.len()>MAX_META{return Err("Índice de assets inválido.".into());}
 let raw=fs::read(&index_path).await.map_err(|_|"No se pudo leer índice de assets.")?;
 if raw.len() as u64>MAX_META||hex::encode(Sha1::digest(&raw))!=hash(field(idx,"sha1")?)?{return Err("Hash del índice de assets incorrecto.".into());}
 let index:Value=serde_json::from_slice(&raw).map_err(|_|"Índice de assets inválido.")?;
 let mut assets=Vec::new();
 let objs=index["objects"].as_object().ok_or("Índice de assets inválido.")?;
 if objs.len()>100000{return Err("Demasiados assets.".into());}
 for o in objs.values(){let h=hash(field(o,"hash")?)?;let rel=format!("assets/objects/{}/{}",&h[..2],h);assets.push(Download{url:format!("https://resources.download.minecraft.net/{}/{}",&h[..2],h),relative:PathBuf::from(rel),sha:Some(h),size:o["size"].as_u64()});}
 let a=batch(&app,&c,&root,&id,"Assets",assets).await?;sums.0+=a.0;sums.1+=a.1;
 let native_jars=natives.iter().map(|p|root.join(p)).collect();
 Ok(Prepared{root,java,profile,classpath,native_jars,asset_id:asset_id.to_owned(),summary:json!({"files":sums.0,"reused":sums.1,"loader":loader,"installerDownloaded":installer,"launchReady":false})})
}
#[tauri::command]
pub async fn game_versions(loader:Option<String>,mc:Option<String>)->Result<Vec<String>,String>{
 let c=auth::http()?;loader_versions(&c,loader.as_deref().unwrap_or("minecraft"),mc.as_deref()).await
}
async fn loader_versions(c:&Client,loader:&str,mc:Option<&str>)->Result<Vec<String>,String>{
 match loader{
 "minecraft"=>{let m=metadata(&c,MANIFEST,None).await?;Ok(m["versions"].as_array().ok_or("Versiones inválidas.")?.iter().filter(|v|v["type"]=="release").filter_map(|v|v["id"].as_str().filter(|s|supported_release(s)).map(str::to_owned)).collect())},
 "vanilla"=>Ok(vec![]),
 "fabric"=>{let url=if let Some(mc)=mc.filter(|s|!s.is_empty()){version(mc)?;if !supported_release(mc){return Ok(vec![]);}format!("https://meta.fabricmc.net/v2/versions/loader/{mc}")}else{"https://meta.fabricmc.net/v2/versions/loader".into()};let m=metadata(c,&url,None).await?;Ok(m.as_array().ok_or("Versiones Fabric inválidas.")?.iter().filter_map(|v|v["loader"]["version"].as_str().or_else(||v["version"].as_str()).filter(|s|valid_version(s)).map(str::to_owned)).collect())},
 "forge"|"neoforge"=>{let mc=version(mc.unwrap_or(""))?;let base=if loader=="forge"{FORGE}else{NEO};let xml=bytes(&c,&format!("{base}/maven-metadata.xml"),MAX_META).await?;let xml=std::str::from_utf8(&xml).map_err(|_|"Versiones inválidas.")?;
 let mut rows=Vec::new();for part in xml.split("<version>").skip(1){if let Some((v,_))=part.split_once("</version>"){if !valid_version(v){continue;}let lv=if loader=="forge"{v.strip_prefix(&format!("{mc}-")).unwrap_or("")}else{v};if forge_url(loader,mc,lv).is_ok(){rows.push(lv.to_owned());}}}rows.reverse();Ok(rows)},
 _=>Err("Loader inválido.".into())
 }
}
#[cfg(test)]
mod tests{
 #[tokio::test]async fn legacy_copy_reuses_verified_bytes_and_refuses_corruption(){
  use super::*;
  let root=std::env::temp_dir().join(format!("sg-legacy-assets-{:016x}",rand::random::<u64>()));
  let old=root.join("old");let rel=Path::new("assets/objects/a/file");let source=old.join(rel);std::fs::create_dir_all(source.parent().unwrap()).unwrap();
  std::fs::write(&source,b"verified").unwrap();let expected=hex::encode(Sha1::digest(b"verified"));let tmp=root.join("candidate.part");
  copy_legacy_file(&old,rel,&tmp,&expected,Some(8)).await.unwrap();assert_eq!(std::fs::read(&tmp).unwrap(),b"verified");
  std::fs::write(&tmp,b"changed").unwrap();assert_eq!(std::fs::read(&source).unwrap(),b"verified");std::fs::remove_file(&tmp).unwrap();
  std::fs::write(&source,b"modified").unwrap();assert!(copy_legacy_file(&old,rel,&tmp,&expected,Some(8)).await.is_err());
  std::fs::remove_dir_all(root).unwrap();
 }

 use super::*;
 #[test]fn rejects_unsafe_paths(){for p in ["../x","C:/x","a\\b","a/CON.txt","a/../b","a//b","a/x."]{assert!(safe_relative(p).is_err(),"{p}");}assert!(safe_relative("a/b.jar").is_ok());}
 #[test]fn trusted_origins(){assert!(trusted(MANIFEST).is_ok());assert!(trusted("https://piston-meta.mojang.com.evil.example/a").is_err());assert!(trusted("http://piston-meta.mojang.com/a").is_err());}
 #[test]fn neoforge_does_not_load_unpatched_client(){assert!(!vanilla_on_classpath("neoforge"));for loader in ["vanilla","fabric","forge"]{assert!(vanilla_on_classpath(loader));}}
 #[test]fn calendar_releases(){for v in ["1.20","1.21.11","26.1","26.4","26.4.1","27.1"]{assert!(supported_release(v),"{v}");}for v in ["1.19.4","26.0","26.4-pre1","26.04","26.4.1.2","25.4","../x"]{assert!(!supported_release(v),"{v}");}assert!(forge_url("forge","26.4","67.0.3").unwrap().ends_with("forge-26.4-67.0.3-installer.jar"));assert!(forge_url("forge","26.4","0.19.5").is_err());assert!(forge_url("neoforge","26.4","26.4.0.9-beta").is_ok());assert!(forge_url("neoforge","26.4","26.4.1.9-beta").is_err());assert!(forge_url("neoforge","26.1.2","26.1.2.10").is_ok());}
 #[test]fn loader_compatibility(){assert!(forge_url("forge","1.21.1","52.1.0").unwrap().ends_with("forge-1.21.1-52.1.0-installer.jar"));assert!(forge_url("neoforge","1.21.1","21.1.99").is_ok());assert!(forge_url("neoforge","1.21.1","21.0.99").is_err());}
}
