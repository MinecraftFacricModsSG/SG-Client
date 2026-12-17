//! Bounded local diagnostics. Only static event labels and numeric counters
//! are accepted: never request bodies, URLs, account IDs, tokens or Java args.
use std::{fs,io::Write,path::Path,sync::Mutex,time::SystemTime};
static LOCK:Mutex<()>=Mutex::new(());
const MAX_BYTES:u64=2*1024*1024;
const RETAIN:usize=10;

fn timestamp()->chrono::DateTime<chrono::Utc>{SystemTime::now().into()}
pub fn archive_name(name:&str)->bool{
 let Some(key)=name.strip_prefix("app.").and_then(|n|n.strip_suffix(".log"))else{return false;};
 key.len()==34&&key.bytes().all(|b|b.is_ascii_hexdigit()||b==b'-')&&
 chrono::NaiveDateTime::parse_from_str(&key[..17],"%Y-%m-%d-%H%M%S").is_ok()&&key.as_bytes()[17]==b'-'&&key[18..].bytes().all(|b|b.is_ascii_hexdigit())
}
fn rotate(root:&Path)->Result<(),String>{
 let active=root.join("app.log");
 if let Some(m)=crate::layout::metadata(&active)?{
  if !m.is_file(){return Err("Invalid launcher log.".into());}
  if m.len()>0{
   let name=format!("app.{}-{:016x}.log",timestamp().format("%Y-%m-%d-%H%M%S"),rand::random::<u64>());
   let dest=root.join(name);
   if crate::layout::metadata(&dest)?.is_some(){return Err("Log rotation conflict.".into());}
   fs::rename(&active,dest).map_err(|_|"Could not rotate log.")?;
  }
 }
 let mut archives=Vec::new();
 for e in fs::read_dir(root).map_err(|_|"Could not list logs.")?.flatten(){
  let name=e.file_name();let Some(name)=name.to_str()else{continue};
  if !archive_name(name){continue;}
  if crate::layout::metadata(&e.path()).is_ok_and(|m|m.is_some_and(|m|m.is_file())){archives.push(e.path());}
 }
 archives.sort();let remove=archives.len().saturating_sub(RETAIN);
 for p in archives.into_iter().take(remove){let _=fs::remove_file(p);}
 Ok(())
}
fn write_record(root:&Path,level:&str,component:&str,event:&str,number:Option<u64>,new_session:bool)->Result<(),String>{
 crate::layout::ensure_dir(root)?;
 let p=root.join("app.log");
 let m=crate::layout::metadata(&p)?;
 if m.as_ref().is_some_and(|m|!m.is_file()){return Err("Invalid launcher log.".into());}
 if new_session||m.is_some_and(|m|m.len()>=MAX_BYTES){rotate(root)?;}
 let mut opts=fs::OpenOptions::new();opts.create(true).append(true);
 #[cfg(unix)]{use std::os::unix::fs::OpenOptionsExt;opts.mode(0o600).custom_flags(libc::O_NOFOLLOW);}
 #[cfg(windows)]{use std::os::windows::fs::OpenOptionsExt;opts.custom_flags(0x00200000);}
 let mut f=opts.open(&p).map_err(|_|"Could not open launcher log.")?;
 let tail=number.map(|n|format!(" value={n}")).unwrap_or_default();
 writeln!(f,"{} [{}] [{}] {}{}",timestamp().format("%Y-%m-%dT%H:%M:%S%.3fZ"),level,component,event,tail).map_err(|_|"Could not write launcher log.".into())
}
fn record(level:&'static str,component:&'static str,event:&'static str,number:Option<u64>){
 if let Ok(_g)=LOCK.lock(){if let Ok(root)=crate::layout::logs(){let _=write_record(&root,level,component,event,number,false);}}
}
pub fn panic(){if let Ok(_g)=LOCK.try_lock(){if let Ok(root)=crate::layout::logs(){let _=write_record(&root,"ERROR","launcher","Rust panic",None,false);}}}
pub fn start()->Result<(),String>{
 let _g=LOCK.lock().map_err(|_|"Launcher log unavailable.")?;
 write_record(&crate::layout::logs()?,"INFO","launcher",concat!("Starting SG-Client ",env!("CARGO_PKG_VERSION")),None,true)
}
pub fn info(component:&'static str,event:&'static str){record("INFO",component,event,None);}
pub fn error(component:&'static str,event:&'static str){record("ERROR",component,event,None);}
pub fn count(component:&'static str,event:&'static str,n:u64){record("INFO",component,event,Some(n));}

#[cfg(test)]
mod tests{
 use super::*;
 #[test]fn logs_rotate_and_remain_bounded(){
  let p=std::env::temp_dir().canonicalize().unwrap().join(format!("sg-log-{:032x}",rand::random::<u128>()));
  for _ in 0..20{write_record(&p,"INFO","test","session",Some(123),true).unwrap();}
  let t=fs::read_to_string(p.join("app.log")).unwrap();assert!(t.contains("[INFO] [test] session value=123"));
  assert_eq!(fs::read_dir(&p).unwrap().count(),RETAIN+1);
  fs::write(p.join("app.log"),vec![0;MAX_BYTES as usize]).unwrap();
  write_record(&p,"INFO","test","rotated",None,false).unwrap();
  assert!(fs::metadata(p.join("app.log")).unwrap().len()<MAX_BYTES);
  fs::remove_dir_all(p).unwrap();
 }
}
