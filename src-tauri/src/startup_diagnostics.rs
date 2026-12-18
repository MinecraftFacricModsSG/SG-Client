//! Startup failures are logged outside the storage root that is being moved.
//! Messages are static launcher errors; never include account data or command lines.
use std::{fs,io::Write,path::PathBuf,sync::atomic::{AtomicBool,Ordering}};
static READY:AtomicBool=AtomicBool::new(false);
static RECORDED:AtomicBool=AtomicBool::new(false);
static FATAL:AtomicBool=AtomicBool::new(false);
pub fn ready(){READY.store(true,Ordering::Release);}
pub fn is_ready()->bool{READY.load(Ordering::Acquire)}
pub fn record(reason:&str)->Option<PathBuf>{
 let base=dirs::cache_dir()?;
 crate::layout::plain_dir(&base).ok()?;
 crate::layout::ensure_dir(&base).ok()?;
 let path=base.join("SG-Client-startup.log");
 // Never follow a preexisting link; no AppData/Roaming data is created.
 if crate::layout::metadata(&path).ok()?.is_some_and(|m|!m.is_file()){return None;}
 let tmp=base.join(format!(".sg-client-startup-{:016x}.part",rand::random::<u64>()));
 let mut f=fs::OpenOptions::new().create_new(true).write(true).open(&tmp).ok()?;
 let bounded:String=reason.chars().filter(|c|!c.is_control()).take(500).collect();
 let stamp:chrono::DateTime<chrono::Utc>=std::time::SystemTime::now().into();
 let ok=writeln!(f,"{} SG-Client {}: {}",stamp.to_rfc3339(),env!("CARGO_PKG_VERSION"),bounded).and_then(|_|f.sync_all()).is_ok();
 drop(f);
 if !ok||fs::rename(&tmp,&path).is_err(){let _=fs::remove_file(&tmp);return None;}
 RECORDED.store(true,Ordering::Release);
 Some(path)
}
pub fn record_panic(){if !RECORDED.load(Ordering::Acquire){record("Rust panic during launcher startup");}}
pub fn fatal(reason:&str){
 if FATAL.swap(true,Ordering::AcqRel){return;}
 let path=record(reason);
 eprintln!("SG-Client could not start: {reason}");
 #[cfg(windows)]{
  use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW,MB_OK,MB_ICONERROR};
  let log=path.as_ref().map(|p|p.to_string_lossy().into_owned()).unwrap_or_else(||"%LOCALAPPDATA%".into());
  let message=format!("SG-Client no pudo iniciar.\n\n{reason}\n\nNo se han borrado tus datos. Cierra Minecraft y otros launchers y vuelve a intentar.\nLog: {log}");
  let text:Vec<u16>=message.encode_utf16().chain(std::iter::once(0)).collect();
  let title:Vec<u16>="SG-Client".encode_utf16().chain(std::iter::once(0)).collect();
  unsafe{MessageBoxW(std::ptr::null_mut(),text.as_ptr(),title.as_ptr(),MB_OK|MB_ICONERROR);}
 }
 #[cfg(not(windows))]let _=path;
}
