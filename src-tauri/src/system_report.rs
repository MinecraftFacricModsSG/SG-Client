//! Local, opt-in support diagnostics. Only selected non-secret fields are collected.
use crate::{settings,vault};
use serde_json::{Value,json};
use std::{fs,sync::Mutex,time::{Duration,SystemTime,UNIX_EPOCH}};
use tauri::{AppHandle,Manager};
static LAST_LOCK:Mutex<()>=Mutex::new(());
fn clean(s:&str)->String{
 let mut out=String::new();
 for c in s.chars().take(180){
  if c.is_control(){out.push(' ');}
  else if "*_~\x60\\<>[]|@".contains(c){out.push('\\');out.push(c);}
  else{out.push(c);}
 }
 out.trim().to_owned()
}
fn label(v:&Value)->String{v.as_str().map(clean).filter(|s|!s.is_empty()).unwrap_or_else(||"Unavailable".into())}
fn number(v:&Value)->String{v.as_u64().map(|n|n.to_string()).unwrap_or_else(||"unknown".into())}
fn gib(v:&Value)->String{v.as_u64().map(|n|format!("{:.1} GiB",n as f64/1024.)).unwrap_or_else(||"unknown".into())}
fn last_path()->Result<std::path::PathBuf,String>{Ok(vault::root()?.join("last-instance.json"))}
pub fn record_last(instance:&Value,java:Option<u64>,id:&str,account:&str)->Result<(),String>{
 let _g=LAST_LOCK.lock().map_err(|_|"Last instance unavailable.")?;
 let p=last_path()?;let tmp=p.with_extension("part");
 let value=json!({
  "id":id,"accountId":account,
  "name":instance["displayName"].as_str().unwrap_or("Unknown instance").chars().take(180).collect::<String>(),
  "mc":instance["mcVersion"].as_str().unwrap_or("").chars().take(80).collect::<String>(),
  "loader":instance["loader"].as_str().unwrap_or(if instance["fabricVersion"].as_str().is_some_and(|s|!s.is_empty()){"fabric"}else{"vanilla"}),
  "loaderVersion":instance["loaderVersion"].as_str().filter(|s|!s.is_empty()).or_else(||instance["fabricVersion"].as_str()).unwrap_or("").chars().take(80).collect::<String>(),
  "java":java,
  "startedAt":SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs()
 });
 fs::create_dir_all(vault::root()?).map_err(|_|"Last instance unavailable.")?;
 fs::write(&tmp,value.to_string()).map_err(|_|"Last instance unavailable.")?;
 fs::rename(&tmp,&p).map_err(|_|"Last instance unavailable.".to_owned())
}
pub(crate) fn last()->Value{
 let Ok(_g)=LAST_LOCK.lock()else{return Value::Null;};
 last_path().ok().and_then(|p|{let m=fs::symlink_metadata(&p).ok()?;if !m.file_type().is_file()||m.len()>16384{return None;}fs::read(p).ok()}).and_then(|b|serde_json::from_slice(&b).ok()).unwrap_or(Value::Null)
}
#[cfg(windows)]
async fn hardware()->Value{
 let Some(root)=std::env::var_os("SystemRoot")else{return Value::Null;};
 let exe=std::path::PathBuf::from(root).join("System32/WindowsPowerShell/v1.0/powershell.exe");
 // Explicit property projection: no serial numbers, computer name, user name or network information.
 let script=r#"$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false); $os=Get-CimInstance Win32_OperatingSystem | Select-Object Caption,BuildNumber; $cpu=@(Get-CimInstance Win32_Processor | Select-Object Name,NumberOfCores,NumberOfLogicalProcessors); $gpu=@(Get-CimInstance Win32_VideoController | Select-Object Name,DriverVersion); @{os=$os;cpu=$cpu;gpu=$gpu} | ConvertTo-Json -Compress -Depth 4"#;
 let mut cmd=tokio::process::Command::new(exe);
 cmd.args(["-NoProfile","-NonInteractive","-Command",script]).creation_flags(0x08000000).kill_on_drop(true);
 let Ok(Ok(o))=tokio::time::timeout(Duration::from_secs(12),cmd.output()).await else{return Value::Null;};
 if !o.status.success()||o.stdout.len()>262144{return Value::Null;}
 serde_json::from_slice(&o.stdout).unwrap_or(Value::Null)
}
#[cfg(not(windows))]
async fn hardware()->Value{Value::Null}
fn format_report(hw:&Value,sys:&Value,prefs:&Value,window:Option<(u32,u32,f64)>,last:&Value)->String{
 let mut lines=vec![format!("### SG-Client {}",env!("CARGO_PKG_VERSION"))];
 let os=hw["os"]["Caption"].as_str().map(clean).filter(|s|!s.is_empty()).unwrap_or_else(||match std::env::consts::OS{"windows"=>"Windows","macos"=>"macOS","linux"=>"Linux",other=>other}.into());
 let build=hw["os"]["BuildNumber"].as_str().map(clean).unwrap_or_else(||"unknown".into());
 lines.push(format!("**OS:** {os}, build {build} · {}",std::env::consts::ARCH));
 if let Some(cpus)=hw["cpu"].as_array().filter(|a|!a.is_empty()){
  for cpu in cpus.iter().take(16){lines.push(format!("**CPU:** {} ({} cores, {} threads)",label(&cpu["Name"]),number(&cpu["NumberOfCores"]),number(&cpu["NumberOfLogicalProcessors"])));}
 }else{lines.push(format!("**CPU:** Model unavailable ({} logical cores)",number(&sys["cpus"])));}
 lines.push(format!("**RAM:** {} ({} free)",gib(&sys["totalMemoryMb"]),gib(&sys["freeMemoryMb"])));
 if let Some(gpus)=hw["gpu"].as_array().filter(|a|!a.is_empty()){
  for gpu in gpus.iter().take(16){
   let name=label(&gpu["Name"]);
   let kind=if name.to_ascii_lowercase().contains("basic render driver"){"software, "}else{""};
   lines.push(format!("**GPU:** {name} ({kind}driver {})",label(&gpu["DriverVersion"])));
  }
 }else{lines.push("**GPU:** Unavailable".into());}
 lines.push(format!("**Game memory:** {}–{}",gib(&prefs["minMemoryMb"]),gib(&prefs["maxMemoryMb"])));
 lines.push(match window{Some((w,h,scale)) if scale.is_finite()&&scale>0.0=>format!("**Window (launcher):** {w}×{h} at {:.0}%",scale*100.),_=>"**Window (launcher):** Unavailable".into()});
 let width=prefs["gameWidth"].as_u64().unwrap_or(0);let height=prefs["gameHeight"].as_u64().unwrap_or(0);
 let resolution=if width>0&&height>0{format!("{width}×{height}")}else{"Minecraft default".into()};
 lines.push(format!("**Game window:** {}{}",resolution,if prefs["fullscreen"]==true{" · fullscreen"}else{""}));
 if last["name"].is_string(){
  let loader=match last["loader"].as_str(){Some("vanilla")=>"Vanilla",Some("fabric")=>"Fabric",Some("forge")=>"Forge",Some("neoforge")=>"NeoForge",_=>"Unknown loader"};
  let lv=last["loaderVersion"].as_str().map(clean).filter(|s|!s.is_empty()).unwrap_or_default();
  let loader=if lv.is_empty(){loader.to_owned()}else{format!("{loader} {lv}")};
  let date=last["startedAt"].as_i64().and_then(|t|chrono::DateTime::<chrono::Utc>::from_timestamp(t,0)).map(|t|t.format("%Y-%m-%d %H:%M UTC").to_string()).unwrap_or_else(||"unknown date".into());
  lines.push(format!("**Last instance:** {} (Minecraft {}, {}, Java {}), {}",label(&last["name"]),label(&last["mc"]),loader,number(&last["java"]),date));
 }else{lines.push("**Last instance:** Not recorded yet".into());}
 lines.join("\n")+"\n"
}
pub async fn collect(app:&AppHandle)->Result<String,String>{
 let hw=hardware().await;
 let sys=settings::native_system_info().unwrap_or(Value::Null);let prefs=settings::native_settings_get()?;
 let window=app.get_webview_window("main").and_then(|w|{let s=w.inner_size().ok()?;Some((s.width,s.height,w.scale_factor().ok()?))});
 Ok(format_report(&hw,&sys,&prefs,window,&last()))
}
#[cfg(test)]
mod tests{
 use super::*;
 #[test]fn formats_support_markdown_and_utc(){
  let hw=json!({"os":{"Caption":"Windows 11 Pro","BuildNumber":"26300"},"cpu":[{"Name":"Intel CPU","NumberOfCores":8,"NumberOfLogicalProcessors":16}],"gpu":[{"Name":"RTX 3050","DriverVersion":"32.0.16.2147"},{"Name":"Microsoft Basic Render Driver","DriverVersion":"10.0"}]});
  let s=format_report(&hw,&json!({"totalMemoryMb":32605,"freeMemoryMb":16384,"cpus":16}),&json!({"minMemoryMb":1024,"maxMemoryMb":8192}),Some((1280,720,1.0)),&json!({"name":"TEST Fabric","mc":"1.21.1","loader":"fabric","loaderVersion":"0.20.1","java":21,"startedAt":0}));
  assert!(s.starts_with("### SG-Client "));assert!(s.contains("8 cores, 16 threads"));assert!(s.contains("31.8 GiB (16.0 GiB free)"));assert!(s.contains("1.0 GiB–8.0 GiB"));assert!(s.contains("software, driver 10.0"));assert!(s.contains("1280×720 at 100%"));assert!(s.contains("TEST Fabric (Minecraft 1.21.1, Fabric 0.20.1, Java 21), 1970-01-01 00:00 UTC"));
 }
 #[test]fn missing_values_and_markdown_are_safe(){let s=format_report(&Value::Null,&Value::Null,&Value::Null,None,&Value::Null);assert!(s.contains("**GPU:** Unavailable"));assert!(s.contains("Not recorded yet"));assert_eq!(clean("name\n@everyone"),"name \\@everyone");}
}
