//! Explicit native read routes for the original SG renderer. No arbitrary URL, HTTP method or shell commands.
use crate::{auth::{self,AuthState},instances,API};
use serde_json::{Value,json};
use std::{path::PathBuf,time::{Duration,Instant}};
use tauri::WebviewWindow;

fn checked(id:Option<&str>)->Result<&str,String>{id.filter(|s|instances::valid_id(s)).ok_or("Identificador inválido.".into())}
fn route(op:&str,id:Option<&str>,secondary:Option<&str>)->Result<String,String>{
 Ok(match op {
 "instances"=>"/api/instances".into(),
 "instance"=>format!("/api/instances/{}",checked(id)?),
 "instance-stats"=>format!("/api/instances/{}/stats",checked(id)?),
 "permissions"=>"/api/permissions".into(),
 "bans"=>"/api/bans".into(),
 "audit"=>"/api/admin/audit-log".into(),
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
 auth::json_response(auth::backend(&client,&path,Some(&token)),"SG-Client").await
}
fn legacy_root()->Option<PathBuf>{dirs::config_dir().map(|p|p.join("SG-Client"))}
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
 for (name,url) in targets {let c=client.clone();jobs.spawn(async move{if name=="SG-Client API"{let r=crate::api_health().await;return json!({"name":name,"ok":r.ok,"status":r.status.unwrap_or(0),"ms":r.ms});}let start=Instant::now();let status=c.get(url).timeout(Duration::from_secs(8)).send().await.ok().map(|r|r.status().as_u16()).unwrap_or(0);
 json!({"name":name,"ok":if name=="SG-Client API"{status==200}else{(200..300).contains(&status)||[400,401,403,404,405].contains(&status)},"status":status,"ms":start.elapsed().as_millis() as u64})});}
 let mut results=Vec::new();while let Some(r)=jobs.join_next().await{if let Ok(row)=r{results.push(row);}}
 Ok(json!(results))
}
#[cfg(test)]
mod tests{use super::*;#[test]fn routes_are_allowlisted(){assert_eq!(route("instance",Some("abc-1"),None).unwrap(),"/api/instances/abc-1");assert!(route("instance",Some("../auth/session"),None).is_err());assert!(route("https://evil.example",None,None).is_err());assert!(route("config-content",Some("abc"),Some("a/b")).is_err());}}

#[tauri::command]
pub async fn renderer_analytics(state:tauri::State<'_,AuthState>,days:Option<u32>,tz:Option<i32>)->Result<Value,String>{
 let days=days.unwrap_or(30).clamp(1,365);let tz=tz.unwrap_or(0).clamp(-840,840);
 let token=auth::token(&state).await?;let c=auth::http()?;
 auth::json_response(auth::backend(&c,&format!("/api/admin/analytics?days={days}&tz={tz}"),Some(&token)),"Analíticas").await
}
#[tauri::command]
pub async fn renderer_gallery(state:tauri::State<'_,AuthState>,before:Option<Value>)->Result<Value,String>{
 let token=auth::token(&state).await?;let c=auth::http()?;
 let mut u=reqwest::Url::parse(&format!("{API}/api/gallery")).map_err(|_|"URL inválida.")?;
 u.query_pairs_mut().append_pair("limit","60");
 if let Some(v)=before{
  let s=match v{Value::String(s)=>s,Value::Number(n)=>n.to_string(),_=>return Err("Cursor inválido.".into())};
  if s.len()>80||s.chars().any(char::is_control){return Err("Cursor inválido.".into());}
  u.query_pairs_mut().append_pair("before",&s);
 }
 auth::json_response(c.get(u).bearer_auth(token).header("X-SG-Multi-Loader","1"),"Galería").await
}
#[tauri::command]
pub async fn renderer_bug_report(state:tauri::State<'_,AuthState>,id:Option<String>,description:String,include_logs:bool)->Result<Value,String>{
 let description=description.trim();if description.is_empty()||description.chars().count()>4000{return Err("La descripción debe tener entre 1 y 4000 caracteres.".into());}
 if include_logs{return Err("La exportación segura de logs todavía no está disponible. Desmarca incluir logs para enviar el reporte de prueba.".into());}
 let token=auth::token(&state).await?;let c=auth::http()?;
 let instance=if let Some(id)=id.as_deref(){let id=checked(Some(id))?;auth::json_response(auth::backend(&c,&format!("/api/instances/{id}"),Some(&token)),"Instancia").await?}else{Value::Null};
 let sys=crate::settings::native_system_info().unwrap_or(Value::Null);
 let settings=crate::settings::native_settings_get()?;
 let body=json!({"type":"bug","instanceId":id.unwrap_or_default(),"instanceName":instance["displayName"].as_str().unwrap_or(""),"mcVersion":instance["mcVersion"].as_str().unwrap_or(""),"loader":instance["loader"].as_str().unwrap_or(""),"loaderVersion":instance["loaderVersion"].as_str().unwrap_or(""),"launcherVersion":"2.0.0-alpha.5","os":"Windows x64","ramMb":sys["totalMemoryMb"].as_u64().unwrap_or(0),"allocatedMb":settings["maxMemoryMb"].as_u64().unwrap_or(0),"description":description,"reason":"","crashReport":"","gameLog":"","launcherLog":"","gpu":"","java":""});
 auth::json_response(c.post(format!("{API}/api/reports")).header("X-SG-Multi-Loader","1").bearer_auth(token).json(&body),"Reporte").await
}
