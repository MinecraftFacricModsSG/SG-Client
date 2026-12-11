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
async fn metadata(c:&Client,url:&str,expected:Option<&str>)->Result<Value,String>{
 let b=bytes(c,url,MAX_META).await?;
 if let Some(h)=expected{if hex::encode(Sha1::digest(&b))!=hash(h)?{return Err("Hash de metadatos incorrecto.".into());}}
 serde_json::from_slice(&b).map_err(|_|"Metadatos JSON inválidos.".into())
}
#[derive(Clone)]
struct Download{url:String,relative:PathBuf,sha:Option<String>,size:Option<u64>}
fn download(v:&Value,relative:PathBuf)->Result<Download,String>{
 let url=field(v,"url")?.to_owned();trusted(&url)?;
 let sha=Some(hash(field(v,"sha1")?)?);let size=v["size"].as_u64();
 if size.is_some_and(|n|n>MAX_FILE){return Err("Archivo demasiado grande.".into());}
 Ok(Download{url,relative,sha,size})
}
async fn valid_file(path:&Path,h:&str,size:Option<u64>)->bool{
 let Ok(m)=fs::symlink_metadata(path).await else{return false};
 if !m.file_type().is_file()||m.len()>MAX_FILE||size.is_some_and(|n|n!=m.len()){return false;}
 let Ok(mut file)=fs::File::open(path).await else{return false};
 let mut digest=Sha1::new();let mut b=vec![0;65536];
 loop{match file.read(&mut b).await{Ok(0)=>break,Ok(n)=>digest.update(&b[..n]),Err(_)=>return false}}
 hex::encode(digest.finalize())==h
}
async fn one(c:Client,root:PathBuf,d:Download,counter:crate::transfer::Counter)->Result<bool,String>{
 let h=match d.sha{Some(h)=>h,None=>{let b=bytes(&c,&format!("{}.sha1",d.url),4096).await?;let s=std::str::from_utf8(&b).map_err(|_|"Checksum inválido.")?;hash(s.split_whitespace().next().unwrap_or(""))?}};
 let dest=parent(&root,&d.relative).await?;
 if valid_file(&dest,&h,d.size).await{return Ok(true);}
 if let Ok(m)=fs::symlink_metadata(&dest).await{if !m.file_type().is_file(){return Err("Destino local no seguro.".into());}}
 let tmp=dest.with_extension(format!("sg-{:016x}.part",rand::random::<u64>()));
 let rate=crate::download_limit::rate();
 let result=async{
  let mut r=c.get(trusted(&d.url)?).timeout(crate::download_limit::timeout(rate,240,MAX_FILE)).send().await.map_err(|_|"No se pudo descargar archivo.")?;
  if !r.status().is_success(){return Err(format!("Descarga: HTTP {}.",r.status().as_u16()));}
  let mut out=fs::OpenOptions::new().write(true).create_new(true).open(&tmp).await.map_err(|_|"No se pudo crear archivo temporal.")?;
  let mut digest=Sha1::new();let mut n=0u64;
  while let Some(chunk)=r.chunk().await.map_err(|_|"Descarga incompleta.")?{counter.add(chunk.len());n+=chunk.len() as u64;if n>MAX_FILE||d.size.is_some_and(|s|n>s){return Err("Tamaño de descarga inválido.".into());}crate::download_limit::pace(rate,chunk.len()).await;digest.update(&chunk);out.write_all(&chunk).await.map_err(|_|"Error escribiendo archivo.")?;}
  if hex::encode(digest.finalize())!=h||d.size.is_some_and(|s|s!=n){return Err("Archivo descargado no coincide con SHA-1 o tamaño.".into());}
  out.sync_all().await.map_err(|_|"No se pudo guardar archivo.")?;drop(out);
  fs::rename(&tmp,&dest).await.map_err(|_|"No se pudo instalar archivo verificado.")?;
  Ok(false)
 }.await;
 if result.is_err(){let _=fs::remove_file(&tmp).await;}
 result
}
#[derive(Clone,Serialize)]
#[serde(rename_all="camelCase")]
struct Progress{ id:String,stage:String,done:usize,total:usize,reused:usize,#[serde(flatten)] transfer:crate::transfer::Transfer }
async fn batch(app:&AppHandle,c:&Client,root:&Path,id:&str,stage:&str,list:Vec<Download>)->Result<(usize,usize),String>{
 let mut unique=HashMap::<PathBuf,Download>::new();
 for d in list{if let Some(old)=unique.get(&d.relative){if old.sha!=d.sha||old.url!=d.url{return Err("Destinos de descarga incompatibles.".into());}}else{unique.insert(d.relative.clone(),d);}}
 let total=unique.len();let total_bytes=unique.values().try_fold(0u64,|n,d|Some(n.checked_add(d.size?)?));
 let mut meter=crate::transfer::Meter::new();let mut reused_bytes=0u64;let mut verified_bytes=0u64;
 let mut iter=unique.into_values();let mut jobs=JoinSet::new();let mut p=Progress{id:id.into(),stage:stage.into(),done:0,total,reused:0,transfer:meter.sample(total_bytes,0,0,false)};
 let _=app.emit("native-game-progress",p.clone());
 let shared_counter=meter.counter.clone();
 let spawn=|jobs:&mut JoinSet<(Result<bool,String>,u64)>,d:Download|{let c=c.clone();let root=root.to_owned();let counter=shared_counter.clone();let size=d.size.unwrap_or(0);jobs.spawn(async move{(one(c,root,d,counter).await,size)});};
 // Clone the counter outside the closure so the meter can be sampled independently.
 let mut tick=tokio::time::interval(Duration::from_millis(500));tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
 for _ in 0..WORKERS{if let Some(d)=iter.next(){spawn(&mut jobs,d);}}
 let mut error=None;
 while !jobs.is_empty(){
  tokio::select!{
   _=tick.tick()=>{p.transfer=meter.sample(total_bytes,reused_bytes,verified_bytes,false);let _=app.emit("native-game-progress",p.clone());},
   result=jobs.join_next()=>{match result{Some(Ok((Ok(reused),size)))=>{p.done+=1;verified_bytes+=size;if reused{p.reused+=1;reused_bytes+=size;}},Some(Ok((Err(e),_)))=>{error=Some(e);},Some(Err(_))=>{error=Some("Descarga interrumpida.".into());},None=>break}
    if error.is_none(){if let Some(d)=iter.next(){spawn(&mut jobs,d);}}
   }
  }
 }
 p.transfer=meter.sample(total_bytes,reused_bytes,verified_bytes,true);let _=app.emit("native-game-progress",p.clone());
 if let Some(e)=error{return Err(e);}
 Ok((total,p.reused))
}
fn allowed(v:&Value)->bool{
 let Some(rules)=v.as_array() else{return true};if rules.is_empty(){return true;}
 let mut yes=false;
 for r in rules{
  let os=&r["os"];let name=os["name"].as_str().unwrap_or("windows");let arch=os["arch"].as_str().unwrap_or("x64");
  if name!="windows"||!["x64","x86_64","amd64"].contains(&arch)||os.get("version").is_some(){continue;}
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
  if let Some(classifier)=lib.pointer("/natives/windows").and_then(Value::as_str){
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
  let mut command=tokio::process::Command::new(java.with_file_name("java.exe"));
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
 let e=m["versions"].as_array().and_then(|a|a.iter().find(|v|v["id"]==mc)).ok_or("Minecraft no encontrado.")?;
 let v=metadata(c,field(e,"url")?,Some(field(e,"sha1")?)).await?;
 if v["id"]!=mc{return Err("Versión de Minecraft incorrecta.".into());}Ok(v)
}
async fn runtime(app:&AppHandle,c:&Client,root:&Path,id:&str,v:&Value)->Result<(usize,usize),String>{
 let component=version(v.pointer("/javaVersion/component").and_then(Value::as_str).unwrap_or("jre-legacy"))?;
 let index=metadata(c,RUNTIMES,None).await?;
 let m=index["windows-x64"][component].get(0).and_then(|x|x.get("manifest")).ok_or("Java oficial no disponible.")?;
 let manifest=metadata(c,field(m,"url")?,Some(field(m,"sha1")?)).await?;
 let entries=manifest["files"].as_object().ok_or("Manifiesto Java inválido.")?;
 let mut list=Vec::new();for (rel,entry) in entries{
  match entry["type"].as_str(){Some("directory")=>{},Some("file")=>{let a=entry.pointer("/downloads/raw").ok_or("Archivo Java sin descarga.")?;list.push(download(a,PathBuf::from("runtimes").join(component).join(safe_relative(rel)?))?);},_=>return Err("Tipo de archivo Java no admitido en Windows.".into())}
 }
 let n=batch(app,c,root,id,"Java",list).await?;
 if !root.join("runtimes").join(component).join("bin/javaw.exe").is_file(){return Err("Java incompleto.".into());}Ok(n)
}
fn forge_url(loader:&str,mc:&str,lv:&str)->Result<String,String>{
 version(mc)?;version(lv)?;
 let parts:Vec<_>=mc.split('.').collect();if parts.len()<2||parts[0]!="1"{return Err("Versión Forge/NeoForge no admitida.".into());}
 let minor=parts[1].parse::<u32>().map_err(|_|"Minecraft inválido.")?;let patch=parts.get(2).unwrap_or(&"0").parse::<u32>().map_err(|_|"Minecraft inválido.")?;
 if minor<20||(minor==20&&patch<if loader=="forge"{1}else{2}){return Err("Versión de Minecraft demasiado antigua.".into());}
 let (base,full)=match loader{"forge"=>(FORGE,format!("{mc}-{lv}")),"neoforge"=>{if !lv.starts_with(&format!("{minor}.{patch}.")){return Err("NeoForge no coincide con Minecraft.".into());}(NEO,lv.into())},_=>return Err("Loader inválido.".into())};
 Ok(format!("{base}/{full}/{loader}-{full}-installer.jar"))
}
#[tauri::command]
pub async fn game_prepare(app:AppHandle,state:tauri::State<'_,AuthState>,id:String)->Result<Value,String>{
 if !cfg!(all(target_os="windows",target_arch="x86_64")){return Err("Esta preparación está limitada a Windows x64.".into());}
 if !instances::valid_id(&id){return Err("Instancia inválida.".into());}
 let _guard=state.operation.try_lock().map_err(|_|"Otra operación está en curso.")?;
 let token=auth::token(&state).await?;let c=auth::http()?;
 let i=auth::json_response(auth::backend(&c,&format!("/api/instances/{id}"),Some(&token)),"Instancia").await?;
 if i["canPlay"].as_bool()!=Some(true)||i["archived"].as_bool()==Some(true){return Err("La cuenta no tiene permiso para jugar esta instancia.".into());}
 Ok(prepare_for(&app,&c,&id,&i).await?.summary)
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
  if let Some(classifier)=lib.pointer("/natives/windows").and_then(Value::as_str){let k=classifier.replace("${arch}","64");let a=lib["downloads"]["classifiers"].get(&k).ok_or("Librería nativa no encontrada.")?;out.push(PathBuf::from("libraries").join(safe_relative(field(a,"path")?)?));}
 }Ok(out)
}
fn vanilla_on_classpath(loader:&str)->bool{loader!="neoforge"}
pub async fn prepare_for(app:&AppHandle,c:&Client,id:&str,i:&Value)->Result<Prepared,String>{
 if !cfg!(all(target_os="windows",target_arch="x86_64")){return Err("Windows x64 requerido.".into());}
 let mc=version(field(i,"mcVersion")?)?;
 let loader=i["loader"].as_str().unwrap_or(if i["fabricVersion"].as_str().is_some_and(|s|!s.is_empty()){"fabric"}else{"vanilla"});
 let lv=i["loaderVersion"].as_str().or_else(||i["fabricVersion"].as_str()).unwrap_or("");
 if !["vanilla","fabric","forge","neoforge"].contains(&loader){return Err("Loader no admitido.".into());}
 if loader!="vanilla"{version(lv)?;}
 let root=crate::storage::data_root()?.join("native-game");fs::create_dir_all(&root).await.map_err(|_|"No se pudo crear directorio de juego.")?;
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
 let java=custom.unwrap_or_else(||root.join("runtimes").join(component).join("bin/javaw.exe"));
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
 let index=metadata(&c,field(idx,"url")?,Some(field(idx,"sha1")?)).await?;
 let mut assets=vec![download(idx,PathBuf::from("assets/indexes").join(format!("{asset_id}.json")))?];
 let objs=index["objects"].as_object().ok_or("Índice de assets inválido.")?;
 if objs.len()>100000{return Err("Demasiados assets.".into());}
 for o in objs.values(){let h=hash(field(o,"hash")?)?;let rel=format!("assets/objects/{}/{}",&h[..2],h);assets.push(Download{url:format!("https://resources.download.minecraft.net/{}/{}",&h[..2],h),relative:PathBuf::from(rel),sha:Some(h),size:o["size"].as_u64()});}
 let a=batch(&app,&c,&root,&id,"Assets",assets).await?;sums.0+=a.0;sums.1+=a.1;
 let native_jars=natives.iter().map(|p|root.join(p)).collect();
 Ok(Prepared{root,java,profile,classpath,native_jars,asset_id:asset_id.to_owned(),summary:json!({"files":sums.0,"reused":sums.1,"loader":loader,"installerDownloaded":installer,"launchReady":false})})
}
#[tauri::command]
pub async fn game_versions(loader:Option<String>,mc:Option<String>)->Result<Vec<String>,String>{
 let c=auth::http()?;let loader=loader.as_deref().unwrap_or("minecraft");
 match loader{
 "minecraft"=>{let m=metadata(&c,MANIFEST,None).await?;Ok(m["versions"].as_array().ok_or("Versiones inválidas.")?.iter().filter(|v|v["type"]=="release").filter_map(|v|v["id"].as_str().map(str::to_owned)).collect())},
 "vanilla"=>Ok(vec![]),
 "fabric"=>{let m=metadata(&c,"https://meta.fabricmc.net/v2/versions/loader",None).await?;Ok(m.as_array().ok_or("Versiones Fabric inválidas.")?.iter().filter_map(|v|v["version"].as_str().filter(|s|valid_version(s)).map(str::to_owned)).collect())},
 "forge"|"neoforge"=>{let mc=version(mc.as_deref().unwrap_or(""))?;let base=if loader=="forge"{FORGE}else{NEO};let xml=bytes(&c,&format!("{base}/maven-metadata.xml"),MAX_META).await?;let xml=std::str::from_utf8(&xml).map_err(|_|"Versiones inválidas.")?;
 let mut rows=Vec::new();for part in xml.split("<version>").skip(1){if let Some((v,_))=part.split_once("</version>"){if !valid_version(v){continue;}let lv=if loader=="forge"{v.strip_prefix(&format!("{mc}-")).unwrap_or("")}else{v};if forge_url(loader,mc,lv).is_ok(){rows.push(lv.to_owned());}}}rows.reverse();Ok(rows)},
 _=>Err("Loader inválido.".into())
 }
}
#[cfg(test)]
mod tests{
 use super::*;
 #[test]fn rejects_unsafe_paths(){for p in ["../x","C:/x","a\\b","a/CON.txt","a/../b","a//b","a/x."]{assert!(safe_relative(p).is_err(),"{p}");}assert!(safe_relative("a/b.jar").is_ok());}
 #[test]fn trusted_origins(){assert!(trusted(MANIFEST).is_ok());assert!(trusted("https://piston-meta.mojang.com.evil.example/a").is_err());assert!(trusted("http://piston-meta.mojang.com/a").is_err());}
 #[test]fn neoforge_does_not_load_unpatched_client(){assert!(!vanilla_on_classpath("neoforge"));for loader in ["vanilla","fabric","forge"]{assert!(vanilla_on_classpath(loader));}}
 #[test]fn loader_compatibility(){assert!(forge_url("forge","1.21.1","52.1.0").unwrap().ends_with("forge-1.21.1-52.1.0-installer.jar"));assert!(forge_url("neoforge","1.21.1","21.1.99").is_ok());assert!(forge_url("neoforge","1.21.1","21.0.99").is_err());}
}
