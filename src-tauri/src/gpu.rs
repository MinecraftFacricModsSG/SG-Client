//! Read-only hardware diagnostics. Windows chooses the GPU; no registry writes.
use serde_json::{Value,json};
use std::{path::PathBuf,time::Duration};
#[tauri::command]
pub async fn gpu_report()->Result<Value,String>{
 #[cfg(not(windows))]{return Err("GPU diagnostics are only available on Windows.".into());}
 #[cfg(windows)]{
  let root=std::env::var_os("SystemRoot").ok_or("Windows directory unavailable.")?;
  let exe=PathBuf::from(root).join("System32/WindowsPowerShell/v1.0/powershell.exe");
  let mut command=tokio::process::Command::new(exe);
  command.args(["-NoProfile","-NonInteractive","-Command","$ErrorActionPreference='Stop'; Get-CimInstance Win32_VideoController | Select-Object Name,DriverVersion,DriverDate,AdapterRAM | ConvertTo-Json -Compress"]).creation_flags(0x08000000).kill_on_drop(true);
  let output=tokio::time::timeout(Duration::from_secs(12),command.output()).await.map_err(|_|"GPU detection timed out.")?.map_err(|_|"GPU detection unavailable.")?;
  if !output.status.success()||output.stdout.len()>262144{return Err("GPU detection failed.".into());}
  let v:Value=serde_json::from_slice(&output.stdout).map_err(|_|"Invalid GPU information.")?;
  let rows=match v{Value::Array(a)=>a,Value::Object(_)=>vec![v],_=>vec![]};
  let mut gpus=Vec::new();
  for r in rows.into_iter().take(16){
   let name=r["Name"].as_str().unwrap_or("Graphics adapter");
   let driver=r["DriverVersion"].as_str().unwrap_or("");
   let status=if name.to_ascii_lowercase().contains("basic display"){"missing"}else{"unknown"};
   // WMI AdapterRAM is a 32-bit value and unreliable for modern GPUs; do not show it.
   gpus.push(json!({"name":name,"driverVersion":driver,"driverDate":"","status":status,"vramMb":0}));
  }
  let worst=if gpus.iter().any(|g|g["status"]=="missing"){"missing"}else{"unknown"};
  Ok(json!({"gpus":gpus,"hybrid":gpus.len()>1,"worst":worst}))
 }
}
