use crate::settings;
use serde_json::{Value,json};
use std::{path::{Path,PathBuf},time::Duration};
use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;
use tokio::process::Command;
fn executable(path:&Path)->Result<PathBuf,String>{
 if !path.is_absolute(){return Err("Choose an absolute Java executable path.".into());}
 let name=path.file_name().and_then(|x|x.to_str()).unwrap_or("").to_ascii_lowercase();
 let platform=crate::platform::Platform::current().ok_or("Unsupported platform.")?;
 if cfg!(windows){if !["java.exe","javaw.exe"].contains(&name.as_str()){return Err("Choose java.exe or javaw.exe.".into());}}
 else if name!="java"{return Err("Choose the Java executable named java.".into());}
 let console=platform.console_java(path);
 if !console.is_file(){return Err("Java executable not found.".into());}
 Ok(console)
}
pub async fn verify(path:&Path,required:Option<u64>)->Result<Value,String>{
 let exe=executable(path)?;
 let mut cmd=Command::new(&exe);
 cmd.arg("-version").env_remove("JAVA_TOOL_OPTIONS").env_remove("JDK_JAVA_OPTIONS").env_remove("_JAVA_OPTIONS").stdin(std::process::Stdio::null()).kill_on_drop(true);
 #[cfg(windows)] {cmd.creation_flags(0x08000000);}
 let out=tokio::time::timeout(Duration::from_secs(8),cmd.output()).await.map_err(|_|"Java did not respond.")?.map_err(|_|"Java could not start.")?;
 if !out.status.success(){return Err("Java returned an error.".into());}
 let bytes=[out.stderr,out.stdout].concat();if bytes.len()>65536{return Err("Invalid Java output.".into());}
 let text=String::from_utf8_lossy(&bytes);
 let v=text.lines().find_map(|s|s.split_once("version \"").and_then(|(_,s)|s.split_once('"').map(|(v,_)|v))).ok_or("Could not detect the Java version.")?;
 let mut parts=v.split(|c:char|!c.is_ascii_digit());let first=parts.next().and_then(|p|p.parse::<u64>().ok()).ok_or("Invalid Java version.")?;
 let major=if first==1{parts.next().and_then(|p|p.parse().ok()).unwrap_or(1)}else{first};
 if required.is_some_and(|n|n!=major){return Err(format!("This Minecraft version requires Java {}. Selected Java: {major}.",required.unwrap_or(0)));}
 let game=if cfg!(windows){exe.with_file_name("javaw.exe")}else{exe.clone()};let game=if game.is_file(){game}else{exe};
 Ok(json!({"version":v,"major":major,"path":game.to_string_lossy()}))
}
#[tauri::command]
pub async fn java_test(path:String)->Result<Value,String>{verify(Path::new(&path),None).await}
#[tauri::command]
pub async fn java_pick(app:AppHandle)->Result<Value,String>{
 let p=tokio::task::spawn_blocking(move||{let picker=app.dialog().file();if cfg!(windows){picker.add_filter("Java",&["exe"]).blocking_pick_file()}else{picker.blocking_pick_file()}}).await.map_err(|_|"Selection interrupted.")?;
 let Some(p)=p else{return Ok(json!({"canceled":true}));};let p=p.into_path().map_err(|_|"Invalid path.")?;
 verify(&p,None).await
}
#[tauri::command]
pub async fn java_status()->Result<Value,String>{
 let root=crate::storage::game_root()?.join("runtimes");let mut rows=Vec::new();
 if let Ok(mut d)=tokio::fs::read_dir(root).await{while let Some(e)=d.next_entry().await.map_err(|_|"Java folder unavailable.")?{
  if !e.file_type().await.map_err(|_|"Java folder unavailable.")?.is_dir(){continue;}
  let platform=crate::platform::Platform::current().ok_or("Unsupported platform.")?;let exe=platform.console_java(&platform.runtime_java(&e.path()));if !exe.is_file(){continue;}
  // Do not execute every downloaded binary merely to show Settings.
  let release=tokio::fs::read_to_string(e.path().join("release")).await.unwrap_or_default();
  let v=release.lines().find_map(|l|l.strip_prefix("JAVA_VERSION=").map(|s|s.trim_matches('"'))).unwrap_or("");
  rows.push(json!({"component":e.file_name().to_string_lossy(),"version":v,"path":exe.to_string_lossy()}));
 }}
 let prefs=settings::native_settings_get()?;Ok(json!({"installed":rows,"mode":prefs["javaMode"]}))
}
pub async fn custom(required:u64)->Result<Option<PathBuf>,String>{
 let p=crate::recovery::effective(settings::native_settings_get()?);if p["javaMode"]!="custom"{return Ok(None);}
 let path=p["javaPath"].as_str().ok_or("Choose a Java executable.")?;
 let r=verify(Path::new(path),Some(required)).await?;
 Ok(Some(PathBuf::from(r["path"].as_str().ok_or("Java unavailable.")?)))
}
