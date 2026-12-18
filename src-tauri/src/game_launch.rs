//! Experimental native Windows launch, isolated from all Electron worlds and files.
use crate::{auth::{self,AuthState,Session},cache_crypto,cache_sync,game_prepare::{self,Prepared},instances,settings,vault,API};
use serde::Serialize;
use serde_json::{Value,json};
use std::{collections::{HashMap,HashSet},io::{Cursor,Read},path::{Path,PathBuf},sync::{Arc,Mutex,atomic::{AtomicBool,Ordering}},time::{Duration,Instant,SystemTime,UNIX_EPOCH}};
use tauri::{AppHandle,Emitter,Manager};
use tokio::{fs,process::{Command,Child}};
use zip::ZipArchive;

#[derive(Clone,Serialize)]
#[serde(rename_all="camelCase")]
struct Info{id:String,name:String,username:String,account_id:String,started_at:u64,icon:Option<String>}
struct Job{info:Info,running:bool,stop:Arc<AtomicBool>,rpc:Option<crate::discord::Activity>}
#[derive(Clone,Default)]
pub struct GameState{jobs:Arc<Mutex<HashMap<String,Job>>>}
impl GameState{
 pub fn discord_activity(&self)->Option<crate::discord::Activity>{self.jobs.lock().ok()?.values().filter(|j|j.running).filter_map(|j|j.rpc.clone()).max_by_key(|a|a.started)}
 pub fn has_jobs(&self)->bool{self.jobs.lock().map(|j|!j.is_empty()).unwrap_or(true)}
 pub fn account_in_use(&self,id:&str)->bool{self.jobs.lock().map(|j|j.values().any(|x|x.info.account_id==id)).unwrap_or(true)}
 pub fn instance_in_use(&self,id:&str)->bool{self.jobs.lock().map(|j|j.contains_key(id)).unwrap_or(true)}
}
fn now()->u64{SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64}
fn event(app:&AppHandle,id:&str,phase:&str,msg:&str){match phase{"error"|"crashed"=>crate::app_log::error("minecraft","Launch or game failure"),"exited"=>crate::app_log::info("minecraft","Minecraft closed"),"checking"=>crate::app_log::info("minecraft","Preparing game"),_=>{}}let _=app.emit("native-launch-progress",json!({"instanceId":id,"phase":phase,"message":msg}));}
#[tauri::command]
pub fn game_running(games:tauri::State<'_,GameState>)->Result<Value,String>{
 let j=games.jobs.lock().map_err(|_|"Gestor de juegos no disponible.")?;
 Ok(json!({"running":j.values().filter(|x|x.running).map(|x|x.info.clone()).collect::<Vec<_>>(),"launching":j.values().filter(|x|!x.running).map(|x|x.info.id.clone()).collect::<Vec<_>>()}))
}
#[tauri::command]
pub fn game_stop(games:tauri::State<'_,GameState>,id:String)->Result<(),String>{
 let j=games.jobs.lock().map_err(|_|"Gestor de juegos no disponible.")?;
 let x=j.get(&id).ok_or("La instancia no está en ejecución.")?;x.stop.store(true,Ordering::Release);Ok(())
}
struct Reservation{games:GameState,id:String}
impl Drop for Reservation{fn drop(&mut self){if let Ok(mut j)=self.games.jobs.lock(){j.remove(&self.id);}}}
struct Stage{root:PathBuf,owned:Vec<PathBuf>}
impl Drop for Stage{
 fn drop(&mut self){for path in self.owned.iter().rev(){if path.starts_with(&self.root)&&crate::layout::metadata(path).is_ok_and(|m|m.is_some_and(|m|m.is_dir())){if std::fs::remove_dir_all(path).is_err(){crate::app_log::info("minecraft","Temporary files retained for recovery");}}}}
}
fn local_root(id:&str)->Result<PathBuf,String>{if !instances::valid_id(id){return Err("Instancia inválida.".into());}Ok(crate::storage::instances_root()?.join(id))}
async fn stage_dirs(app:&AppHandle,id:&str,key:&[u8])->Result<Stage,String>{
 let root=local_root(id)?;let copy_root=root.clone();let copy_id=id.to_owned();tokio::task::spawn_blocking(move||crate::legacy_data::migrate_instance(&copy_id,&copy_root)).await.map_err(|_|"Migración interrumpida.")??;fs::create_dir_all(&root).await.map_err(|_|"No se pudo crear instancia.")?;
 let root_meta=fs::symlink_metadata(&root).await.map_err(|_|"Instancia no disponible.")?;
 if !plain_metadata(&root_meta)||!root_meta.is_dir(){return Err("Carpeta de instancia insegura.".into());}
 // Recover only abandoned managed directory names after verifying no Java
 // process is still alive. Unknown content is never loaded or erased.
 let check_root=root.clone();
 let pending=tokio::task::spawn_blocking(move||crate::stage_recovery::pending(&check_root)).await.map_err(|_|"Recuperación interrumpida.")??;
 if !pending.is_empty(){
  event(app,id,"checking","Recuperando archivos temporales de la sesión anterior…");
  let java=crate::stage_recovery::any_java_running().await?;
  let cache=crate::storage::cache_root()?.join(id);let move_root=root.clone();let key=key.to_vec();
  let report=tokio::task::spawn_blocking(move||crate::stage_recovery::recover(&move_root,&cache,&key,java)).await.map_err(|_|"Recuperación interrumpida.")??;
  crate::app_log::count("minecraft","Recovered staging folders",report.recovered as u64);
  crate::app_log::count("minecraft","Verified duplicate bytes recovered",report.duplicates);
  let message=if report.preserved{"Archivos temporales recuperados. Los archivos no identificados se conservaron en .sg-recovery dentro de la instancia."}else{"Archivos temporales recuperados y verificados."};
  let _=app.emit("native-launch-progress",json!({"instanceId":id,"phase":"recovered","message":message,"preserved":report.preserved}));
 }
 let mut stage=Stage{root:root.clone(),owned:vec![]};
 for name in crate::stage_recovery::DIRECTORIES{
  let p=root.join(name);
  // Refuse all pre-existing files (including manually added jars). Never erase user data.
  match fs::symlink_metadata(&p).await{
   Ok(m) if plain_metadata(&m)&&m.file_type().is_dir()=>{let mut d=fs::read_dir(&p).await.map_err(|_|"Carpeta no disponible.")?;if d.next_entry().await.map_err(|_|"Carpeta no disponible.")?.is_some(){return Err(format!("La carpeta {name} no está vacía. Revisa los archivos del launcher antes de jugar."));}},
   Ok(_)=>return Err("Carpeta de instancia insegura.".into()),
   Err(e) if e.kind()==std::io::ErrorKind::NotFound=>{fs::create_dir(&p).await.map_err(|_|"No se pudo preparar instancia.")?;},
   Err(_)=>return Err("No se pudo preparar instancia.".into())
  }
  stage.owned.push(p);
 }
 Ok(stage)
}
fn safe_entry(name:&str)->Result<PathBuf,String>{game_prepare::safe_relative(name.trim_end_matches('/'))}
fn unzip(buf:&[u8],dest:&Path,natives:bool)->Result<(),String>{
 let mut z=ZipArchive::new(Cursor::new(buf)).map_err(|_|"ZIP inválido.")?;
 if z.len()>20000{return Err("ZIP demasiado grande.".into());}
 let mut total=0u64;let mut seen=HashSet::new();
 for i in 0..z.len(){
  let mut e=z.by_index(i).map_err(|_|"ZIP inválido.")?;
  if e.name().starts_with("META-INF/")&&natives{continue;}
  if e.unix_mode().is_some_and(|m|m&0o170000==0o120000){return Err("No se admiten enlaces dentro de ZIP.".into());}
  let relative=safe_entry(e.name())?;
  if e.is_dir(){continue;}
  let relative=if natives{let name=relative.file_name().ok_or("Nombre nativo inválido.")?;if !relative.extension().and_then(|x|x.to_str()).is_some_and(|ext|crate::platform::Platform::current().is_some_and(|p|p.native_extension(ext))){continue;}PathBuf::from(name)}else{relative};
  if !seen.insert(relative.to_string_lossy().to_lowercase()){return Err("Entradas ZIP duplicadas.".into());}
  total=total.checked_add(e.size()).ok_or("ZIP demasiado grande.")?;if total>1024*1024*1024{return Err("ZIP demasiado grande.".into());}
  let mut current=dest.to_owned();
  for part in relative.parent().unwrap_or(Path::new("")).components(){
   current.push(part.as_os_str());match std::fs::symlink_metadata(&current){Ok(m)if m.file_type().is_dir()=>{},Ok(_)=>return Err("Ruta ZIP insegura.".into()),Err(x)if x.kind()==std::io::ErrorKind::NotFound=>std::fs::create_dir(&current).map_err(|_|"No se pudo crear carpeta ZIP.")?,Err(_)=>return Err("Ruta ZIP insegura.".into())}
  }
  let path=dest.join(relative);let size=e.size();let mut out=std::fs::OpenOptions::new().write(true).create_new(true).open(path).map_err(|_|"Archivo ZIP duplicado o inaccesible.")?;
  let n=std::io::copy(&mut (&mut e).take(size+1),&mut out).map_err(|_|"No se pudo extraer ZIP.")?;if n!=size{return Err("ZIP corrupto.".into());}
 }
 Ok(())
}
// Legacy manifests label both config files and game-root extras as "config".
fn managed_kind(row:&Value,raw:&str,rel:&Path)->Result<&'static str,String>{
 let first=raw.split('/').next().unwrap_or("").to_ascii_lowercase();
 let category=row["category"].as_str().unwrap_or("");
 let folder=row["isFolder"]==true;
 let count=rel.components().count();
 if count>=2{
  match (first.as_str(),category){
   ("mods","mod"|"")=>return Ok("mods"),
   ("resourcepacks","resourcepack"|"")=>return Ok("resourcepacks"),
   ("shaderpacks","shaderpack"|"")=>return Ok("shaderpacks"),
   ("config","config"|"extra"|"")=>return Ok("config"),
   _=>{}
  }
 }
 // Extra files are deliberately limited to the config pipeline. Never let
 // them replace game binaries, internal state, managed mods, saves or logs.
 if ["config","extra"].contains(&category)&&!folder{
  let blocked=["mods",".active-mods","resourcepacks","shaderpacks","natives","libraries","versions","assets","runtimes","saves","logs","crash-reports","screenshots","backups",".cache","config","appcds.jsa","sg-preview-last.txt","launcher_profiles.json","launcher_accounts.json","session.dat","native-vault.bin"];
  if !first.starts_with('.')&&!blocked.contains(&first.as_str())&&!first.starts_with("sg-")&&!first.starts_with("hs_err_pid"){
   let ext=rel.extension().and_then(|s|s.to_str()).unwrap_or("").to_ascii_lowercase();
   if !["exe","dll","bat","cmd","ps1","msi","com","scr","lnk","jar","vbs","jscript","jse","wsf","reg","sys"].contains(&ext.as_str()){
    return Ok("extra");
   }
  }
 }
 Err(format!("Ruta o categoría del manifiesto no compatible: {raw} ({category})."))
}
fn plain_metadata(m:&std::fs::Metadata)->bool{
 #[cfg(windows)]{use std::os::windows::fs::MetadataExt;if m.file_attributes()&0x400!=0{return false;}}
 !m.file_type().is_symlink()
}
pub(crate) async fn scan_managed(id:&str,manifest:&Value,key:&[u8],loader:&str)->Result<Vec<String>,String>{
 let cache=crate::storage::cache_root()?.join(id);
 let manifest=manifest.clone();let key=key.to_vec();let loader=loader.to_owned();
 tokio::task::spawn_blocking(move||{
  let mut mods=crate::diagnostics::Mods::default();
  for row in manifest["files"].as_array().ok_or("Manifiesto inválido.")?{
   let raw=row["path"].as_str().ok_or("Archivo sin ruta.")?;
   let rel=game_prepare::safe_relative(raw)?;
   if managed_kind(row,raw,&rel)?!="mods"{continue;}
   let sha=row["sha1"].as_str().filter(|s|s.len()==40&&s.bytes().all(|b|b.is_ascii_hexdigit())).ok_or("Archivo sin hash.")?.to_ascii_lowercase();
   let path=cache.join(&sha);let m=std::fs::symlink_metadata(&path).map_err(|_|"Mod no disponible.")?;
   if !plain_metadata(&m)||!m.file_type().is_file()||m.len()>128*1024*1024+28{return Err("Caché de mod inválida.".into());}
   let b=std::fs::read(path).map_err(|_|"Mod no disponible.")?;let plain=cache_crypto::decrypt(&b,&key)?;
   if !cache_crypto::hash_matches(&plain,&sha){return Err("Mod alterado.".into());}
   mods.inspect(&plain,&loader);
  }Ok(mods.finish())
 }).await.map_err(|_|"Diagnóstico interrumpido.".to_owned())?
}
async fn materialize(id:&str,stage:&Stage,manifest:&Value,key:&[u8],loader:&str)->Result<Vec<String>,String>{
 let rows=manifest["files"].as_array().ok_or("Manifiesto inválido.")?;
 let cache=crate::storage::cache_root()?.join(id);
 let mut paths=HashSet::new();let mut diagnostics=crate::diagnostics::Mods::default();
 for row in rows{
  let raw=row["path"].as_str().ok_or("Archivo sin ruta.")?;
  let original=game_prepare::safe_relative(raw)?;
  let sha=row["sha1"].as_str().filter(|s|s.len()==40&&s.bytes().all(|b|b.is_ascii_hexdigit())).ok_or("Archivo sin hash.")?.to_ascii_lowercase();
  let folder=row["isFolder"].as_bool()==Some(true);
  let category=managed_kind(row,raw,&original)?;
  if category=="mods"&&(!["fabric","forge","neoforge"].contains(&loader)||folder){return Err("Mods incompatibles con el motor de prueba.".into());}
  let rel=match category{"mods"=>PathBuf::from(if loader=="fabric"{".active-mods"}else{"mods"}).join(format!("{sha}.jar")),"resourcepacks"=>PathBuf::from("resourcepacks").join(if folder{sha.clone()}else{format!("{sha}.zip")}),_=>original};
  if !paths.insert(rel.to_string_lossy().to_lowercase()){return Err("El manifiesto contiene destinos duplicados.".into());}
  let path=game_prepare::parent(&stage.root,&rel).await?;
  if category=="config"&&folder{if let Ok(m)=fs::symlink_metadata(&path).await{if !plain_metadata(&m)||!m.is_dir(){return Err("Destino de configuración inseguro.".into());}if row["templateOnly"]==true{continue;}return Err(format!("La carpeta de configuración {raw} ya existe; no se sobrescribe automáticamente."));}}
  if row["templateOnly"].as_bool()==Some(true){if let Ok(m)=fs::symlink_metadata(&path).await{if !plain_metadata(&m)||!(if folder{m.is_dir()}else{m.is_file()}){return Err("Destino de plantilla inseguro.".into());}continue;}}
  // Authenticate and inspect the very bytes that will be materialized.
  // Do not read/decrypt every mod a second time just for dependency diagnostics.
  let source=cache.join(&sha);
  let key=key.to_vec();let hash=sha.clone();let loader=loader.to_owned();let inspect=category=="mods";
  let mut diag=std::mem::take(&mut diagnostics);
  let (plain,next)=tokio::task::spawn_blocking(move||->Result<_,String>{
   let m=std::fs::symlink_metadata(&source).map_err(|_|"Falta un archivo en la caché.")?;
   if !plain_metadata(&m)||!m.is_file()||m.len()>128*1024*1024+28{return Err("Archivo cifrado inválido.".into());}
   let blob=std::fs::read(&source).map_err(|_|"Falta un archivo en la caché.")?;
   if blob.len()>128*1024*1024+28{return Err("Archivo cifrado demasiado grande.".into());}
   let plain=cache_crypto::decrypt(&blob,&key)?;
   if !cache_crypto::hash_matches(&plain,&hash){return Err("Archivo gestionado alterado.".into());}
   if inspect{diag.inspect(&plain,&loader);}
   Ok((plain,diag))
  }).await.map_err(|_|"Verificación interrumpida.")??;
  diagnostics=next;
  if folder{
   fs::create_dir(&path).await.map_err(|_|"No se pudo preparar carpeta gestionada.")?;
   tokio::task::spawn_blocking(move||unzip(&plain,&path,false)).await.map_err(|_|"Extracción interrumpida.")??;
  }else{
   if let Ok(m)=fs::symlink_metadata(&path).await{if !["config","extra"].contains(&category)||!plain_metadata(&m)||!m.file_type().is_file(){return Err("Destino gestionado inseguro.".into());}}
   // Only config files may replace existing preview files; worlds never touched.
   let mut o=fs::OpenOptions::new();o.write(true);if ["config","extra"].contains(&category){o.create(true).truncate(true);}else{o.create_new(true);}
   let mut file=o.open(&path).await.map_err(|_|"No se pudo preparar archivo gestionado.")?;
   use tokio::io::AsyncWriteExt;file.write_all(&plain).await.map_err(|_|"No se pudo escribir archivo gestionado.")?;
  }
 }
 Ok(diagnostics.finish())
}
async fn activate_packs(stage:&Stage,manifest:&Value)->Result<(),String>{
 let rows=manifest["files"].as_array().ok_or("Manifiesto inválido.")?;
 let mut packs=Vec::new();let mut shader=None;
 for row in rows.iter().filter(|r|r["active"].as_bool()==Some(true)){
  let raw=row["path"].as_str().unwrap_or("");let rel=game_prepare::safe_relative(raw)?;
  let sha=row["sha1"].as_str().filter(|s|s.len()==40&&s.bytes().all(|b|b.is_ascii_hexdigit())).ok_or("Hash de pack inválido.")?.to_ascii_lowercase();
  if raw.starts_with("resourcepacks/"){packs.push(format!("file/{}{}",sha,if row["isFolder"].as_bool()==Some(true){""}else{".zip"}));}
  if raw.starts_with("shaderpacks/")&&shader.is_none(){shader=rel.file_name().and_then(|s|s.to_str()).map(str::to_owned);}
 }
 let options=stage.root.join("options.txt");
 let old=match fs::symlink_metadata(&options).await{Ok(m)if m.file_type().is_file()&&m.len()<1024*1024=>fs::read_to_string(&options).await.map_err(|_|"Opciones de juego ilegibles.")?,Ok(_)=>return Err("Archivo de opciones inseguro.".into()),Err(e)if e.kind()==std::io::ErrorKind::NotFound=>"soundCategory_music:0.0\n".to_owned(),Err(_)=>return Err("Opciones de juego inaccesibles.".into())};
 if !packs.is_empty(){
  let mut lines:Vec<String>=old.lines().map(str::to_owned).collect();
  let index=lines.iter().position(|l|l.starts_with("resourcePacks:"));
  let mut current:Vec<String>=index.and_then(|i|serde_json::from_str(&lines[i]["resourcePacks:".len()..]).ok()).unwrap_or_else(||vec!["vanilla".into()]);
  for pack in packs{if !current.contains(&pack){current.push(pack);}}
  let line=format!("resourcePacks:{}",serde_json::to_string(&current).map_err(|_|"Packs inválidos.")?);
  if let Some(i)=index{lines[i]=line;}else{lines.push(line);}
  fs::write(&options,lines.join("\n")).await.map_err(|_|"No se pudieron activar packs.")?;
 }else if !options.exists(){fs::write(&options,old).await.map_err(|_|"No se pudieron crear opciones.")?;}
 if let Some(name)=shader{
  if name.contains('='){return Err("Nombre de shader inválido.".into());}
  let path=game_prepare::parent(&stage.root,Path::new("config/iris.properties")).await?;
  let old=match fs::symlink_metadata(&path).await{Ok(m)if m.file_type().is_file()&&m.len()<1024*1024=>fs::read_to_string(&path).await.map_err(|_|"Configuración de shader ilegible.")?,Ok(_)=>return Err("Configuración de shader insegura.".into()),Err(e)if e.kind()==std::io::ErrorKind::NotFound=>String::new(),Err(_)=>return Err("Configuración de shader inaccesible.".into())};
  let mut lines:Vec<String>=old.lines().filter(|l|!l.starts_with("shaderPack=")&&!l.starts_with("enableShaders=")).map(str::to_owned).collect();
  lines.push(format!("shaderPack={name}"));lines.push("enableShaders=true".into());
  fs::write(path,lines.join("\n")).await.map_err(|_|"No se pudo activar shader.")?;
 }Ok(())
}
fn permitted_args(rules:&Value,features:&HashMap<&str,bool>)->bool{
 let Some(rows)=rules.as_array()else{return true};if rows.is_empty(){return true;}let mut allow=false;
 for r in rows{let os=&r["os"];if !crate::platform::Platform::current().is_some_and(|p|p.matches_rule(os["name"].as_str(),os["arch"].as_str(),os.get("version").is_some())){continue;}
 if r["features"].as_object().is_some_and(|m|m.iter().any(|(k,v)|features.get(k.as_str()).copied().unwrap_or(false)!=v.as_bool().unwrap_or(false))){continue;}allow=r["action"]=="allow";}
 allow
}
fn expand(s:&str,vars:&HashMap<&str,String>)->Result<String,String>{
 let mut out=String::new();let mut rest=s;
 while let Some((a,b))=rest.split_once("${"){out.push_str(a);let(k,tail)=b.split_once('}').ok_or("Argumento de Minecraft inválido.")?;out.push_str(vars.get(k).ok_or("Argumento de Minecraft todavía no compatible.")?);rest=tail;}
 out.push_str(rest);Ok(out)
}
fn args(raw:&Value,vars:&HashMap<&str,String>,features:&HashMap<&str,bool>)->Result<Vec<String>,String>{
 let mut out=Vec::new();for item in raw.as_array().ok_or("Argumentos de versión no disponibles.")?{
  if let Some(s)=item.as_str(){out.push(expand(s,vars)?);}
  else if permitted_args(&item["rules"],features){if let Some(s)=item["value"].as_str(){out.push(expand(s,vars)?);}else if let Some(a)=item["value"].as_array(){for s in a{out.push(expand(s.as_str().ok_or("Argumento inválido.")?,vars)?);}}else{return Err("Argumento de versión inválido.".into());}}
 }Ok(out)
}
fn launch_args(p:&Prepared,stage:&Stage,s:&Session,loader:&str,settings:&Value,server:Option<&str>)->Result<Vec<String>,String>{
 let path=|p:&Path|p.to_string_lossy().into_owned();
 let profile=&p.profile;let width=settings["gameWidth"].as_u64().unwrap_or(0);let height=settings["gameHeight"].as_u64().unwrap_or(0);
 let separator=crate::platform::Platform::current().ok_or("Plataforma no admitida.")?.classpath_separator();
 let cp=p.classpath.iter().map(|p|path(p)).collect::<Vec<_>>().join(separator);
 let vars=HashMap::from([("natives_directory",path(&stage.root.join("natives"))),("launcher_name","SG-Client".into()),("launcher_version",env!("CARGO_PKG_VERSION").into()),("classpath",cp),("classpath_separator",separator.into()),("library_directory",path(&p.root.join("libraries"))),("auth_player_name",s.profile.name.clone()),("version_name",profile["id"].as_str().ok_or("ID de versión inválido.")?.into()),("game_directory",path(&stage.root)),("assets_root",path(&p.root.join("assets"))),("assets_index_name",p.asset_id.clone()),("auth_uuid",s.profile.id.clone()),("auth_access_token",s.mc_token.clone()),("clientid","816bdece-6741-4e5e-aefb-c1153e8df64c".into()),("auth_xuid",s.xuid.clone()),("user_type","msa".into()),("version_type",profile["type"].as_str().unwrap_or("release").into()),("user_properties","{}".into()),("auth_session",s.mc_token.clone()),("resolution_width",width.to_string()),("resolution_height",height.to_string()),("quickPlayPath","".into()),("quick_play_multiplayer",server.unwrap_or("").into())]);
 let features=HashMap::from([("has_custom_resolution",width>0&&height>0),("is_quick_play_multiplayer",server.is_some())]);
 let mut argv=vec![format!("-Xms{}M",settings["minMemoryMb"].as_u64().unwrap_or(1024)),format!("-Xmx{}M",settings["maxMemoryMb"].as_u64().unwrap_or(4096))];
 if let Some(flags)=settings["jvmArgs"].as_str(){argv.extend(flags.split_whitespace().map(str::to_owned));}
 argv.extend(args(&profile["arguments"]["jvm"],&vars,&features)?);
 if settings["javaMode"]=="auto"&&settings["fasterStartup"].as_bool()!=Some(false)&&["fabric","vanilla"].contains(&loader)&&profile["javaVersion"]["majorVersion"].as_u64().unwrap_or(0)>=19{argv.push("-XX:+AutoCreateSharedArchive".into());argv.push(format!("-XX:SharedArchiveFile={}",path(&stage.root.join("appcds.jsa"))));}
 if loader=="fabric"{argv.push(format!("-Dfabric.modsFolder={}",path(&stage.root.join(".active-mods"))));}
 let main=profile["mainClass"].as_str().filter(|s|!s.is_empty()&&s.bytes().all(|b|b.is_ascii_alphanumeric()||b"._$".contains(&b))).ok_or("Clase principal inválida.")?;
 argv.push(main.into());argv.extend(args(&profile["arguments"]["game"],&vars,&features)?);
 if settings["fullscreen"].as_bool()==Some(true){argv.push("--fullscreen".into());}
 if server.is_some()&&!argv.iter().any(|v|v=="--quickPlayMultiplayer"){return Err("Esta versión no admite Quick Play automático.".into());}
 if argv.iter().map(|x|x.encode_utf16().count()+3).sum::<usize>()>28000{return Err("La línea de inicio excede el límite del launcher.".into());}
 Ok(argv)
}
async fn server_event(c:&reqwest::Client,token:&str,id:&str,action:&str){
 let path=if action=="launch-event"{format!("/api/instances/{id}/launch-event")}else{format!("/api/instances/{id}/presence")};
 let mut r=c.post(format!("{API}{path}")).bearer_auth(token).header("X-SG-Multi-Loader","1").timeout(Duration::from_secs(5));if action!="launch-event"{r=r.json(&json!({"status":action}));}let _=r.send().await;
}
static PLAYTIME_LOCK:Mutex<()>=Mutex::new(());
fn playtime_file(id:&str)->Result<PathBuf,String>{Ok(local_root(id)?.join("sg-playtime.json"))}
fn total_time(id:&str)->u64{playtime_file(id).ok().and_then(|p|std::fs::read(p).ok()).filter(|v|v.len()<1024).and_then(|v|serde_json::from_slice::<Value>(&v).ok()).and_then(|v|v["totalMs"].as_u64()).unwrap_or(0)}
fn record_time(id:&str,ms:u64){
 let Ok(_guard)=PLAYTIME_LOCK.lock()else{return;};
 let Ok(p)=playtime_file(id)else{return;};let tmp=p.with_extension("part");
 let next=total_time(id).saturating_add(ms);
 if std::fs::write(&tmp,json!({"totalMs":next}).to_string()).is_ok(){let _=std::fs::rename(&tmp,p);}
}
#[tauri::command]
pub fn game_playtime(games:tauri::State<'_,GameState>,id:String)->Result<Value,String>{
 if !instances::valid_id(&id){return Err("Instancia inválida.".into());}
 let _guard=PLAYTIME_LOCK.lock().map_err(|_|"Tiempo de juego no disponible.")?;
 let j=games.jobs.lock().map_err(|_|"Gestor no disponible.")?;
 let since=j.get(&id).filter(|x|x.running).map(|x|x.info.started_at);
 Ok(json!({"totalMs":total_time(&id),"runningSince":since}))
}
// Older backends may omit canPlay from the instance detail while including it in
// the authenticated list. Never interpret a missing permission as authorization.
fn detail_access(detail:&Value)->Option<bool>{
 if detail["archived"]==true{return Some(false);}
 match detail.get("canPlay"){
  Some(Value::Bool(v))=>Some(*v),
  None|Some(Value::Null)=>None,
  _=>Some(false),
 }
}
fn listed_access(rows:&Value,id:&str)->bool{
 rows.as_array().and_then(|a|a.iter().find(|r|r["id"].as_str()==Some(id))).is_some_and(|r|r["canPlay"]==true&&r["archived"]!=true)
}
pub(crate) async fn access_allowed(c:&reqwest::Client,token:&str,id:&str,detail:&Value)->Result<bool,String>{
 if let Some(v)=detail_access(detail){return Ok(v);}
 let rows=auth::json_response(auth::backend(c,"/api/instances",Some(token)).timeout(Duration::from_secs(10)),"Permisos de instancia").await?;
 Ok(listed_access(&rows,id))
}
async fn monitor(app:AppHandle,id:String,mut child:Child,stop:Arc<AtomicBool>,session:Session,stage:Stage,reservation:Reservation,mut stderr:tokio::task::JoinHandle<Vec<u8>>,launch_time:SystemTime){
 let c=auth::http().ok();let started=Instant::now();let mut verify=Instant::now();let mut heartbeat=Instant::now();
 if let Some(c)=&c{server_event(c,&session.backend_token,&id,"start").await;server_event(c,&session.backend_token,&id,"launch-event").await;}
 let mut crashed=false;
 let message=loop{
  if stop.load(Ordering::Acquire){let _=child.kill().await;break "Minecraft detenido.";}
  match child.try_wait(){Ok(Some(status))=>{if !status.success(){if let Some(code)=status.code(){crate::app_log::count("minecraft","Java exit code",code as u32 as u64);}crashed=true;break "Minecraft terminó con un error. Consulta los logs de la instancia.";}break "Minecraft cerrado.";},Err(_)=>{let _=child.kill().await;break "No se pudo supervisar Minecraft.";},Ok(None)=>{}}
  if let Some(c)=&c{
   if verify.elapsed()>=Duration::from_secs(60){
    verify=Instant::now();
    if let Ok(r)=auth::backend(c,"/api/auth/verify",Some(&session.backend_token)).timeout(Duration::from_secs(5)).send().await{
     let status=r.status().as_u16();
     if [401,403].contains(&status){let _=child.kill().await;break "La sesión del juego dejó de ser válida.";}
     if status==200{if let Ok(v)=r.json::<Value>().await{if v["code"]=="BANNED"||v["ok"]==false{let _=child.kill().await;break "La sesión del juego dejó de ser válida.";}}}
     if let Ok(v)=auth::json_response(auth::backend(c,&format!("/api/instances/{id}"),Some(&session.backend_token)).timeout(Duration::from_secs(5)),"Instancia").await{if matches!(access_allowed(c,&session.backend_token,&id,&v).await,Ok(false)){let _=child.kill().await;break "El acceso a la instancia fue revocado.";}}
    }
   }
   if heartbeat.elapsed()>=Duration::from_secs(300){heartbeat=Instant::now();server_event(c,&session.backend_token,&id,"heartbeat").await;}
  }
  tokio::time::sleep(Duration::from_millis(500)).await;
 };
 // Ensure process is closed before cleaning only the directories owned by this alpha.
 let _=child.wait().await;
 let diagnosis=if crashed{crate::diagnostics::crash_reason(&stage.root,launch_time,&mut stderr).await}else{stderr.abort();None};
 let message=diagnosis.unwrap_or(message);
 if let Some(c)=&c{server_event(c,&session.backend_token,&id,"stop").await;}
 record_time(&id,started.elapsed().as_millis() as u64);
 let _=fs::write(stage.root.join("sg-preview-last.txt"),format!("{message}\nDuración: {} s\n",started.elapsed().as_secs())).await;
 // Windows may retain handles briefly after Java exits. Do not silently
 // assume a recursive cleanup succeeded. The next launch recovers leftovers.
 let mut stage=stage;
 if child.try_wait().is_ok_and(|s|s.is_some()){
  for _ in 0..3{
   let paths=stage.owned.clone();
   let pending=tokio::task::spawn_blocking(move||paths.into_iter().filter(|p|{
    if crate::layout::metadata(p).is_ok_and(|m|m.is_some_and(|m|m.is_dir())){let _=std::fs::remove_dir_all(p);}
    crate::layout::metadata(p).is_ok_and(|m|m.is_some())
   }).collect::<Vec<_>>()).await;
   if let Ok(paths)=pending{stage.owned=paths;}else{break;}
   if stage.owned.is_empty(){break;}tokio::time::sleep(Duration::from_millis(250)).await;
  }
 }else{stage.owned.clear();crate::app_log::info("minecraft","Java still active; deferred staging cleanup");}
 drop(stage);drop(reservation);event(&app,&id,if crashed{"crashed"}else{"exited"},message);
 let rpc_games=app.state::<GameState>().inner().clone();tauri::async_runtime::spawn(async move{crate::discord::refresh(&rpc_games).await;});
 if !app.state::<GameState>().has_jobs(){if let Some(w)=app.get_webview_window("main"){let _=w.show();}}
}
async fn prepare_and_start(app:&AppHandle,state:&AuthState,id:&str,account:&str,stop:&Arc<AtomicBool>,join:bool)->Result<(Child,Session,Stage,Value,tokio::task::JoinHandle<Vec<u8>>,SystemTime),String>{
 let launch_started=Instant::now();
 let _op=state.operation.try_lock().map_err(|_|"Otra operación de cuenta o preparación está en curso.")?;
 let c=auth::http()?;let mut s=auth::launch_session(state,account).await?;
 let get=|token:&str,path:String|auth::backend(&c,&path,Some(token));
 let i=auth::json_response(get(&s.backend_token,format!("/api/instances/{id}")),"Instancia").await?;
 if !access_allowed(&c,&s.backend_token,id,&i).await?{return Err("Esta cuenta no tiene permiso para jugar. Revisa la whitelist de la instancia.".into());}
 let loader=i["loader"].as_str().unwrap_or(if i["fabricVersion"].as_str().is_some_and(|s|!s.is_empty()){"fabric"}else{"vanilla"});
 if !["vanilla","fabric","forge","neoforge"].contains(&loader){return Err("Loader no compatible.".into());}
 let mc=i["mcVersion"].as_str().unwrap_or("");
 if !game_prepare::supported_release(mc){return Err("Se requiere Minecraft 1.20 o posterior, incluidas las versiones 26.x.".into());}
 crate::performance::phase("Launch authentication and access ms",launch_started);
 event(app,id,"checking","Preparando Java, Minecraft y archivos de la instancia…");
 // Official files and the authorized private manifest have independent
 // destinations. Share the global I/O/bandwidth budget across both tasks.
 let prep_clock=Instant::now();
 let official=async{
  let t=Instant::now();let prepared=game_prepare::prepare_for(app,&c,id,&i).await?;
  crate::performance::phase("Official game preparation ms",t);Ok::<_,String>(prepared)
 };
 let managed=async{
  let t=Instant::now();
  let manifest=auth::json_response(get(&s.backend_token,format!("/api/instances/{id}/manifest")),"Manifiesto").await?;
  let rows=manifest["files"].as_array().ok_or("Manifiesto inválido.")?;
  let mut key=vec![];
  if !rows.is_empty(){
   let k=auth::json_response(get(&s.backend_token,format!("/api/instances/{id}/encryption-key")),"Clave").await?;
   key=hex::decode(k["key"].as_str().ok_or("Clave inválida.")?).map_err(|_|"Clave inválida.")?;if key.len()!=32{return Err("Clave inválida.".into());}
   cache_sync::sync_manifest(app,&c,id,&manifest,key.clone()).await?;
  }
  crate::performance::phase("Managed file preparation ms",t);Ok::<_,String>((manifest,key))
 };
 let (p,(manifest,key))=tokio::try_join!(official,managed)?;
 crate::performance::phase("Parallel preparation elapsed ms",prep_clock);
 if stop.load(Ordering::Acquire){return Err("Inicio cancelado.".into());}
 // Revalidate the account and permissions after both transfers before
 // materializing any managed files. Never use a stale private manifest.
 let t=Instant::now();
 s=auth::launch_session(state,account).await?;
 let (latest,final_manifest)=tokio::try_join!(
  auth::json_response(get(&s.backend_token,format!("/api/instances/{id}")),"Instancia"),
  auth::json_response(get(&s.backend_token,format!("/api/instances/{id}/manifest")),"Manifiesto")
 )?;
 if !access_allowed(&c,&s.backend_token,id,&latest).await?||["mcVersion","loader","loaderVersion","fabricVersion"].iter().any(|k|latest[*k]!=i[*k]){return Err("La instancia cambió durante la preparación.".into());}
 // Signed URLs can rotate; verify the unchanged content and behavior.
 let fingerprint=|v:&Value|v["files"].as_array().map(|rows|rows.iter().map(|r|json!([r["path"],r["sha1"],r["size"],r["category"],r["isFolder"],r["active"],r["templateOnly"]])).collect::<Vec<_>>());
 if fingerprint(&manifest)!=fingerprint(&final_manifest){return Err("Los archivos de la instancia cambiaron; vuelve a preparar.".into());}
 crate::performance::phase("Post-download authorization ms",t);
 let materialize_clock=Instant::now();
 let stage=stage_dirs(app,id,&key).await?;
 for jar in &p.native_jars{let b=fs::read(jar).await.map_err(|_|"Librería nativa no disponible.")?;let dest=stage.root.join("natives");tokio::task::spawn_blocking(move||unzip(&b,&dest,true)).await.map_err(|_|"Extracción interrumpida.")??;}
 let warnings=materialize(id,&stage,&manifest,&key,loader).await?;
 if !warnings.is_empty(){let _=app.emit("native-launch-progress",json!({"instanceId":id,"phase":"diagnostic","warnings":warnings}));}
 activate_packs(&stage,&manifest).await?;
 crate::performance::phase("Materialize and dependency diagnostics ms",materialize_clock);
 let prefs=crate::recovery::effective(settings::native_settings_get()?);
 // A long managed download or extraction can outlive the token checked
 // earlier. Recheck the selected account and server authorization immediately
 // before constructing Java's actual access-token arguments.
 if stop.load(Ordering::Acquire){return Err("Inicio cancelado.".into());}
 event(app,id,"checking","Verificando sesión de Minecraft…");
 let final_auth_clock=Instant::now();
 s=auth::launch_session(state,account).await?;
 let verified=auth::json_response(get(&s.backend_token,format!("/api/instances/{id}")),"Instancia").await?;
 if !access_allowed(&c,&s.backend_token,id,&verified).await?||["mcVersion","loader","loaderVersion","fabricVersion","serverAddress","autoJoin"].iter().any(|k|verified[*k]!=latest[*k]){return Err("La instancia cambió durante la preparación; vuelve a intentar.".into());}
 if stop.load(Ordering::Acquire){return Err("Inicio cancelado.".into());}
 let server=verified["serverAddress"].as_str().filter(|v|join&&verified["autoJoin"].as_bool()!=Some(false)&&!v.is_empty());
 if server.is_some_and(|v|v.len()>255||v.starts_with('-')||v.chars().any(|c|c.is_whitespace()||c.is_control())){return Err("Dirección de servidor inválida.".into());}
 crate::performance::phase("Final session validation ms",final_auth_clock);
 let argv=launch_args(&p,&stage,&s,loader,&prefs,server)?;
 event(app,id,"launching","Iniciando Minecraft nativo…");
 let mut command=Command::new(&p.java);command.args(argv).current_dir(&stage.root).env_remove("JAVA_TOOL_OPTIONS").env_remove("JDK_JAVA_OPTIONS").env_remove("_JAVA_OPTIONS").stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::piped()).kill_on_drop(true);
 #[cfg(windows)]
 command.creation_flags(0x08000000);
 #[cfg(target_os="linux")]
 if std::env::var_os("APPIMAGE").is_some(){for k in ["APPIMAGE","APPDIR","OWD","ARGV0","LD_LIBRARY_PATH","LD_PRELOAD"]{command.env_remove(k);}}
 let launch_time=SystemTime::now();let java_clock=Instant::now();
 let mut child=command.spawn().map_err(|_|"No se pudo iniciar Java.")?;
 let mut stderr=tokio::spawn(crate::diagnostics::stderr_tail(child.stderr.take().ok_or("No se pudo supervisar Java.")?));
 for _ in 0..10{tokio::time::sleep(Duration::from_millis(500)).await;if stop.load(Ordering::Acquire){let _=child.kill().await;stderr.abort();return Err("Inicio cancelado.".into());}if child.try_wait().map_err(|_|"No se pudo supervisar Java.")?.is_some(){return Err(crate::diagnostics::crash_reason(&stage.root,launch_time,&mut stderr).await.unwrap_or("Minecraft se cerró durante el arranque. Revisa los logs de la instancia.").into());}}
 let java=p.profile.pointer("/javaVersion/majorVersion").and_then(Value::as_u64);
 crate::performance::phase("Java startup supervision ms",java_clock);
 crate::performance::phase("Total launch preparation ms",launch_started);
 let _=crate::system_report::record_last(&verified,java,id,account);
 Ok((child,s,stage,verified,stderr,launch_time))
}
#[tauri::command]
pub async fn game_play(app:AppHandle,state:tauri::State<'_,AuthState>,games:tauri::State<'_,GameState>,id:String,account_id:Option<String>,join:Option<bool>)->Result<(),String>{
 if !instances::valid_id(&id){return Err("Instancia inválida.".into());}
 let account=account_id.or(vault::load()?.active_id).ok_or("Selecciona una cuenta.")?;
 let v=vault::load()?;let profile=v.accounts.iter().find(|a|a.profile.id==account).ok_or("Cuenta no encontrada.")?.profile.clone();
 let stop=Arc::new(AtomicBool::new(false));let g=games.inner().clone();
 {let mut j=g.jobs.lock().map_err(|_|"Gestor no disponible.")?;if j.contains_key(&id){return Err("Esta instancia ya está abierta o iniciándose.".into());}j.insert(id.clone(),Job{info:Info{id:id.clone(),name:id.clone(),username:profile.name,account_id:account.clone(),started_at:now(),icon:None},running:false,stop:stop.clone(),rpc:None});}
 let reservation=Reservation{games:g.clone(),id:id.clone()};
 crate::app_log::info("minecraft","Launch requested");
 let result=prepare_and_start(&app,&state,&id,&account,&stop,join.unwrap_or(true)).await;
 match result{
  Err(e)=>{event(&app,&id,"error",&e);Err(e)},
  Ok((child,s,stage,instance,stderr,launch_time))=>{
   {let mut j=g.jobs.lock().map_err(|_|"Gestor no disponible.")?;let job=j.get_mut(&id).ok_or("Juego no registrado.")?;job.running=true;job.info.started_at=now();job.info.username=s.profile.name.clone();job.info.name=instance["displayName"].as_str().unwrap_or(&id).into();if instance["discordEnabled"].as_bool()==Some(true){job.rpc=Some(crate::discord::Activity{name:job.info.name.clone(),started:job.info.started_at});}job.info.icon=instance["icon"].as_str().or_else(||instance["thumbnail"].as_str()).map(str::to_owned);}
   crate::app_log::info("minecraft","Java process started");
   let started=g.jobs.lock().ok().and_then(|j|j.get(&id).map(|x|x.info.started_at)).unwrap_or_else(now);let _=app.emit("native-launch-progress",json!({"instanceId":id,"phase":"playing","message":"Minecraft en ejecución.","startedAt":started}));
   let rpc_games=g.clone();tauri::async_runtime::spawn(async move{crate::discord::refresh(&rpc_games).await;});
   if let Ok(prefs)=settings::native_settings_get(){if let Some(w)=app.get_webview_window("main"){match prefs["onLaunch"].as_str(){Some("minimize")=>{let _=w.minimize();},Some("hide")=>{let _=w.hide();},_=>{}}}}
   tauri::async_runtime::spawn(monitor(app.clone(),id,child,stop,s,stage,reservation,stderr,launch_time));
   Ok(())
  }
 }
}
#[tauri::command]
pub fn game_open_folder(id:String,logs:bool)->Result<(),String>{
 let root=local_root(&id)?;let p=if logs{root.join("logs")}else{root};
 if !p.is_dir(){return Err("La carpeta de prueba todavía no existe.".into());}
 tauri_plugin_opener::open_path(p.to_string_lossy().as_ref(),None::<&str>).map_err(|_|"No se pudo abrir carpeta.".into())
}
#[cfg(test)]
mod tests{use super::*;#[test]fn placeholders_fail_closed(){let v=HashMap::from([("name","Alice".into())]);assert_eq!(expand("hello ${name}",&v).unwrap(),"hello Alice");assert!(expand("${unknown}",&v).is_err());}}

#[cfg(test)]
mod access_tests{use super::*;#[test]fn detail_and_list_access_are_fail_closed(){assert_eq!(detail_access(&json!({})),None);assert_eq!(detail_access(&json!({"canPlay":false})),Some(false));assert_eq!(detail_access(&json!({"canPlay":true,"archived":true})),Some(false));assert_eq!(detail_access(&json!({"canPlay":"true"})),Some(false));assert!(listed_access(&json!([{"id":"test","canPlay":true}]),"test"));assert!(!listed_access(&json!([{"id":"other","canPlay":true}]),"test"));assert!(!listed_access(&json!([{"id":"test","canPlay":false}]),"test"));assert!(!listed_access(&json!([{"id":"test"}]),"test"));assert!(!listed_access(&json!([{"id":"test","canPlay":true,"archived":true}]),"test"));}}

#[cfg(test)]
mod manifest_path_tests{
 use super::*;
 fn kind(path:&str,category:&str,folder:bool)->Result<&'static str,String>{managed_kind(&json!({"category":category,"isFolder":folder}),path,&game_prepare::safe_relative(path)?)}
 #[test]fn supports_legacy_extra_files(){
  assert_eq!(kind("options.txt","config",false).unwrap(),"extra");
  assert_eq!(kind("servers.dat","config",false).unwrap(),"extra");
  assert_eq!(kind("defaultconfigs/example.toml","config",false).unwrap(),"extra");
  assert_eq!(kind("kubejs/server_scripts/main.js","config",false).unwrap(),"extra");
  assert_eq!(kind("config/foo.json","config",false).unwrap(),"config");
  assert_eq!(kind("mods/foo.jar","mod",false).unwrap(),"mods");
  assert_eq!(kind("resourcepacks/foo.zip","resourcepack",false).unwrap(),"resourcepacks");
  assert_eq!(kind("shaderpacks/foo.zip","shaderpack",false).unwrap(),"shaderpacks");
 }
 #[test]fn rejects_unsafe_extra_files(){
  for path in ["../escape.txt","saves/world/level.dat",".active-mods/test.jar","mods/test.jar","natives/a.dll","test.exe","test.ps1","native-vault.bin","sg-preview-last.txt","logs/latest.log"]{assert!(kind(path,"config",false).is_err(),"{path}");}
  assert!(kind("options.txt","mod",false).is_err());
  assert!(kind("unknown/file.txt","unknown",false).is_err());
 }
}
