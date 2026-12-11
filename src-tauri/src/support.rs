use crate::{vault,settings,instances};
use serde_json::{Value,json};
use std::{fs,io::{Read,Seek,SeekFrom,Write},path::{Path,PathBuf}};
use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_clipboard_manager::ClipboardExt;
fn system_text()->Result<String,String>{
 let s=settings::native_system_info()?;let p=settings::native_settings_get()?;
 Ok(format!("SG-Client {}\nWindows x64\nCPU logical cores: {}\nRAM: {} MiB; allocated: {} MiB\n",env!("CARGO_PKG_VERSION"),s["cpus"],s["totalMemoryMb"],p["maxMemoryMb"]))
}
fn safe_tail(p:&Path,max:u64)->Option<String>{
 let m=fs::symlink_metadata(p).ok()?;if !m.file_type().is_file(){return None;}
 let mut f=fs::File::open(p).ok()?;let start=m.len().saturating_sub(max);f.seek(SeekFrom::Start(start)).ok()?;let mut b=Vec::new();f.take(max).read_to_end(&mut b).ok()?;
 let text=String::from_utf8_lossy(&b);
 // Drop entire lines mentioning credentials or headers; redact JWTs and long opaque values.
 let secret=regex::Regex::new(r"(?i)access.?token|refresh.?token|authorization|bearer|password|cookie|session.?id|--session|--xuid|--clientid|secret|api.?key").ok()?;
 let opaque=regex::Regex::new(r"[A-Za-z0-9_+/=-]{40,}(?:\.[A-Za-z0-9_+/=-]+)*").ok()?;
 let out=text.lines().filter(|l|!secret.is_match(l)).map(|l|opaque.replace_all(l,"[redacted]").into_owned()).collect::<Vec<_>>().join("\n");
 Some(out)
}
fn log_root()->Result<PathBuf,String>{let p=vault::root()?.join("logs");fs::create_dir_all(&p).map_err(|_|"No se pudo crear carpeta de logs.")?;Ok(p)}
#[tauri::command]
pub fn support_open_logs()->Result<(),String>{tauri_plugin_opener::open_path(log_root()?.to_string_lossy().as_ref(),None::<&str>).map_err(|_|"No se pudo abrir carpeta.".into())}
#[tauri::command]
pub fn support_copy_system(app:AppHandle)->Result<Value,String>{let text=system_text()?;app.clipboard().write_text(text.clone()).map_err(|_|"No se pudo copiar.")?;Ok(json!({"text":text}))}
#[tauri::command]
pub async fn support_save_logs(app:AppHandle,id:Option<String>)->Result<Value,String>{
 if id.as_deref().is_some_and(|s|!instances::valid_id(s)){return Err("Instancia inválida.".into());}
 tokio::task::spawn_blocking(move||{
 let Some(dest)=app.dialog().file().add_filter("ZIP",&["zip"]).set_file_name("SG-Client-support.zip").blocking_save_file()else{return Ok(json!({"canceled":true}));};
 let dest=dest.into_path().map_err(|_|"Destino inválido.")?;
 let mut files=vec![("system.txt",system_text()?),
 ("README.txt","Filtered local diagnostics. Review before sharing; game mods can log personal information. No automatic upload.\n".to_owned())];
 if let Some(id)=id{
  let root=crate::storage::data_root()?.join("native-instances").join(id);
  for (name,rel) in [("minecraft/latest.log","logs/latest.log"),("launcher/last.txt","sg-preview-last.txt")]{
   if let Some(t)=safe_tail(&root.join(rel),512*1024){files.push((name,t));}
  }
 }
 if let Some(t)=safe_tail(&log_root()?.join("app.log"),256*1024){files.push(("launcher/app.log",t));}
 let mut zip=zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
 for (name,content) in files{zip.start_file(name,zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated)).map_err(|_|"No se pudo crear ZIP.")?;zip.write_all(content.as_bytes()).map_err(|_|"No se pudo crear ZIP.")?;}
 let data=zip.finish().map_err(|_|"No se pudo finalizar ZIP.")?.into_inner();
 fs::write(dest,data).map_err(|_|"No se pudo guardar ZIP.")?;
 Ok(json!({"canceled":false}))
 }).await.map_err(|_|"Exportación interrumpida.")?
}
#[cfg(test)]
mod tests{use super::*;#[test]fn removes_secret_lines(){let d=std::env::temp_dir().join(format!("sg-redact-{}.txt",std::process::id()));fs::write(&d,"ready\naccessToken=do-not-export\nhello\n").unwrap();let t=safe_tail(&d,4096).unwrap();let _=fs::remove_file(d);assert_eq!(t,"ready\nhello");}}
