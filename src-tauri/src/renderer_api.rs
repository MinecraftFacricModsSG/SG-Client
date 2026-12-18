//! Explicit native read routes for the original SG renderer. No arbitrary URL, HTTP method or shell commands.
use crate::{auth::{self,AuthState},instances,API};
use serde_json::{Value,json};
use std::path::PathBuf;
use tauri::WebviewWindow;

fn checked(id:Option<&str>)->Result<&str,String>{id.filter(|s|instances::valid_id(s)).ok_or("Identificador inválido.".into())}
fn route(op:&str,id:Option<&str>,secondary:Option<&str>)->Result<String,String>{
 Ok(match op {
 "instances"=>"/api/instances".into(),
 "instance"=>format!("/api/instances/{}",checked(id)?),
 "instance-stats"=>format!("/api/instances/{}/stats",checked(id)?),
 "permissions"=>"/api/permissions".into(),
 "bans"=>"/api/bans".into(),
 "audit"=>"/api/admin/audit-log?limit=5000".into(),
 "stats"=>"/api/admin/stats".into(),
 "instance-permissions"=>format!("/api/instances/{}/permissions",checked(id)?),
 "whitelist"=>format!("/api/instances/{}/whitelist",checked(id)?),
 "libraries"=>if id.is_some(){format!("/api/instances/{}/libraries",checked(id)?)}else{"/api/libraries".into()},
 "config-files"=>format!("/api/instances/{}/config-files",checked(id)?),
 "config-content"=>format!("/api/instances/{}/config-files/{}/content",checked(id)?,checked(secondary)?),
 "live"=>"/api/live".into(),
 _=>return Err("Operación no disponible.".into()),
 })
}
#[tauri::command]
pub async fn renderer_read(state:tauri::State<'_,AuthState>,op:String,id:Option<String>,secondary:Option<String>)->Result<Value,String>{
 let path=route(&op,id.as_deref(),secondary.as_deref())?;
 let _guard=state.operation.lock().await;
 let token=auth::token(&state).await?;
 let client=auth::http()?;
 let data=auth::json_response(auth::backend(&client,&path,Some(&token)),"SG-Client").await?;
 if op=="instances"{
  if let Some(account)=state.session.lock().await.as_ref().map(|s|s.profile.id.clone()){
   let _=save_startup_catalog(&account,&data);
  }
 }
 Ok(data)
}
fn catalog_path()->Result<PathBuf,String>{Ok(crate::vault::root()?.join("startup-catalog.json"))}
fn catalog_names(rows:&Value)->Vec<String>{
 rows.as_array().into_iter().flatten().filter(|r|r["archived"]!=true&&r["canPlay"]==true).take(8)
  .filter_map(|r|r["displayName"].as_str().map(|n|n.chars().filter(|c|!c.is_control()).take(100).collect())).collect()
}
fn save_startup_catalog(account:&str,rows:&Value)->Result<(),String>{
 let path=catalog_path()?;crate::layout::plain_dir(path.parent().ok_or("Catalog path unavailable.")?)?;crate::layout::metadata(&path)?;
 let temp=path.with_extension(format!("sg-{:016x}.part",rand::random::<u64>()));
 use std::io::Write;
 let mut f=std::fs::OpenOptions::new().write(true).create_new(true).open(&temp).map_err(|_|"Catalog unavailable.")?;
 let bytes=json!({"account":account,"names":catalog_names(rows)}).to_string();
 if f.write_all(bytes.as_bytes()).is_err(){drop(f);let _=std::fs::remove_file(&temp);return Err("Catalog unavailable.".into());}drop(f);
 if std::fs::rename(&temp,&path).is_err(){let _=std::fs::remove_file(&temp);return Err("Catalog unavailable.".into());}Ok(())
}
#[tauri::command]
pub async fn startup_catalog()->Vec<String>{
 tokio::task::spawn_blocking(||{
 // Local display only: never return IDs, tokens, permissions or launch actions.
 let result=(||->Option<Vec<String>>{
  let v=crate::vault::load_optional().ok()??;let id=v.active_id?;
  let path=catalog_path().ok()?;crate::layout::plain_dir(path.parent()?).ok()?;
  let m=crate::layout::metadata(&path).ok()??;if !m.is_file()||m.len()>16384{return None;}
  let raw=std::fs::read(path).ok()?;let rows:Value=serde_json::from_slice(&raw).ok()?;
  if rows["account"].as_str()!=Some(id.as_str()){return None;}
  Some(rows["names"].as_array()?.iter().take(8).filter_map(|n|n.as_str().map(|s|s.chars().filter(|c|!c.is_control()).take(100).collect())).collect())
 })();result.unwrap_or_default()
 }).await.unwrap_or_default()
}
fn legacy_root()->Option<PathBuf>{crate::layout::electron_root().ok()}
#[tauri::command]
pub fn renderer_settings()->Value{
 // Read existing preferences only; do not share a mutable settings file with Electron.
 let defaults=json!({"minMemoryMb":1024,"maxMemoryMb":4096,"jvmArgs":"","javaMode":"auto","javaPath":"","gameWidth":0,"gameHeight":0,"fullscreen":false,"onLaunch":"minimize","reduceMotion":false,"language":"auto","lightMode":"auto","downloadLimitMbps":0,"lanSharing":false,"autoReportCrashes":false,"forceDedicatedGpu":true,"fasterStartup":true});
 let mut result=defaults.as_object().cloned().unwrap_or_default();
 if let Some(old)=legacy_root().and_then(|p|std::fs::read(p.join("settings.json")).ok()).filter(|b|b.len()<65536).and_then(|b|serde_json::from_slice::<Value>(&b).ok()){
  for(k,v) in result.iter_mut(){if let Some(next)=old.get(k){if std::mem::discriminant(v)==std::mem::discriminant(next){*v=next.clone();}}}
 }
 Value::Object(result)
}
#[tauri::command]
pub fn renderer_window(window:WebviewWindow,action:String)->Result<(),String>{
 let result=match action.as_str(){"minimize"=>window.minimize(),"maximize"=>if window.is_maximized().unwrap_or(false){window.unmaximize()}else{window.maximize()},"close"=>window.close(),"drag"=>window.start_dragging(),_=>return Err("Acción inválida.".into())};
 result.map_err(|_|"No se pudo controlar la ventana.".into())
}
#[tauri::command]
pub fn renderer_external(url:String)->Result<(),String>{
 let u=reqwest::Url::parse(&url).map_err(|_|"Enlace inválido.")?;
 if u.scheme()!="https"||!u.username().is_empty()||u.password().is_some(){return Err("Solo se permiten enlaces HTTPS sin credenciales.".into());}
 tauri_plugin_opener::open_url(u.as_str(),None::<&str>).map_err(|_|"No se pudo abrir el navegador.".into())
}
#[tauri::command]
pub async fn renderer_diagnostics()->Result<Value,String>{
 let client=auth::http()?;
 let targets=[("SG-Client API",format!("{API}/api/health")),("Microsoft","https://login.microsoftonline.com/consumers/v2.0/.well-known/openid-configuration".into()),("Xbox Live","https://user.auth.xboxlive.com/user/authenticate".into()),("XSTS","https://xsts.auth.xboxlive.com/xsts/authorize".into()),("Minecraft","https://api.minecraftservices.com/minecraft/profile".into()),("Mojang","https://piston-meta.mojang.com/mc/game/version_manifest_v2.json".into()),("Assets","https://resources.download.minecraft.net/".into()),("Libraries","https://libraries.minecraft.net/".into()),("Fabric","https://meta.fabricmc.net/v2/versions/loader".into()),("Forge","https://maven.minecraftforge.net/net/minecraftforge/forge/maven-metadata.xml".into()),("NeoForge","https://maven.neoforged.net/releases/net/neoforged/neoforge/maven-metadata.xml".into())];
 let mut jobs=tokio::task::JoinSet::new();
 for (name,url) in targets {let c=client.clone();jobs.spawn(async move{
  if name=="SG-Client API"{crate::network::api_probe(&url).await}else{crate::network::probe(&c,name,&url).await}
 });}
 let mut results=Vec::new();while let Some(r)=jobs.join_next().await{if let Ok(row)=r{results.push(row);}}
 results.sort_by_key(|r|(!r["ok"].as_bool().unwrap_or(false),r["ms"].as_u64().unwrap_or(u64::MAX)));
 Ok(json!(results))
}
#[cfg(test)]
mod tests{use super::*;#[test]fn routes_are_allowlisted(){assert_eq!(route("instance",Some("abc-1"),None).unwrap(),"/api/instances/abc-1");assert!(route("instance",Some("../auth/session"),None).is_err());assert!(route("https://evil.example",None,None).is_err());assert!(route("config-content",Some("abc"),Some("a/b")).is_err());}}

#[tauri::command]
pub async fn renderer_bug_report(state:tauri::State<'_,AuthState>,id:Option<String>,description:String,include_logs:bool)->Result<Value,String>{
 let description=description.trim();if description.is_empty()||description.chars().count()>4000{return Err("La descripción debe tener entre 1 y 4000 caracteres.".into());}
 if include_logs{return Err("La exportación segura de logs todavía no está disponible. Desmarca incluir logs para enviar el reporte de prueba.".into());}
 let token=auth::token(&state).await?;let c=auth::http()?;
 let instance=if let Some(id)=id.as_deref(){let id=checked(Some(id))?;auth::json_response(auth::backend(&c,&format!("/api/instances/{id}"),Some(&token)),"Instancia").await?}else{Value::Null};
 let sys=crate::settings::native_system_info().unwrap_or(Value::Null);
 let settings=crate::settings::native_settings_get()?;
 let body=json!({"type":"bug","instanceId":id.unwrap_or_default(),"instanceName":instance["displayName"].as_str().unwrap_or(""),"mcVersion":instance["mcVersion"].as_str().unwrap_or(""),"loader":instance["loader"].as_str().unwrap_or(""),"loaderVersion":instance["loaderVersion"].as_str().unwrap_or(""),"launcherVersion":env!("CARGO_PKG_VERSION"),"os":format!("{} {}",std::env::consts::OS,std::env::consts::ARCH),"ramMb":sys["totalMemoryMb"].as_u64().unwrap_or(0),"allocatedMb":settings["maxMemoryMb"].as_u64().unwrap_or(0),"description":description,"reason":"","crashReport":"","gameLog":"","launcherLog":"","gpu":"","java":""});
 auth::json_response(c.post(format!("{API}/api/reports")).header("X-SG-Multi-Loader","1").bearer_auth(token).json(&body),"Reporte").await
}
