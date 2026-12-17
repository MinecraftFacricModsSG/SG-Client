//! Isolated preview settings. Only typed, bounded keys are written.
use crate::vault;
use serde_json::{Value,json};
use std::{fs,path::PathBuf,sync::Mutex};
static LOCK:Mutex<()>=Mutex::new(());
fn destination()->Result<PathBuf,String>{Ok(vault::root()?.join("native-settings.json"))}
fn read_file(p:PathBuf)->Option<Value>{fs::read(p).ok().filter(|b|b.len()<65536).and_then(|b|serde_json::from_slice(&b).ok())}
#[cfg(windows)]
fn read_memory()->Option<(u64,u64)>{
 use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx,MEMORYSTATUSEX};
 let mut s:MEMORYSTATUSEX=unsafe{std::mem::zeroed()};s.dwLength=std::mem::size_of::<MEMORYSTATUSEX>() as u32;
 if unsafe{GlobalMemoryStatusEx(&mut s)}==0{None}else{Some((s.ullTotalPhys/1048576,s.ullAvailPhys/1048576))}
}
#[cfg(target_os="linux")]
fn read_memory()->Option<(u64,u64)>{
 let text=fs::read_to_string("/proc/meminfo").ok()?;
 let kb=|name:&str|text.lines().find_map(|line|{let(k,v)=line.split_once(':')?;if k!=name{return None;}let mut parts=v.split_whitespace();let n=parts.next()?.parse::<u64>().ok()?;if parts.next()!=Some("kB"){return None;}Some(n)});
 let total=kb("MemTotal")?/1024;let available=kb("MemAvailable")?/1024;
 Some((total,available.min(total)))
}
#[cfg(target_os="macos")]
fn read_memory()->Option<(u64,u64)>{
 let mut total=0u64;let mut size=std::mem::size_of::<u64>();
 let ok=unsafe{libc::sysctlbyname(b"hw.memsize\0".as_ptr().cast(),(&mut total as *mut u64).cast(),&mut size,std::ptr::null_mut(),0)};
 if ok!=0||size!=std::mem::size_of::<u64>()||total==0{return None;}
 let page_size=unsafe{libc::sysconf(libc::_SC_PAGESIZE)};
 if page_size<=0{return None;}
 let out=std::process::Command::new("/usr/bin/vm_stat").output().ok()?;
 if !out.status.success()||out.stdout.len()>65536{return None;}
 let text=std::str::from_utf8(&out.stdout).ok()?;
 let pages=|name:&str|text.lines().find_map(|line|{let(k,v)=line.split_once(':')?;if k.trim()!=name{return None;}v.trim().trim_end_matches('.').parse::<u64>().ok()});
 // Reclaimable estimate; not a measurement of memory pressure.
 let available=pages("Pages free")?.saturating_add(pages("Pages inactive").unwrap_or(0)).saturating_add(pages("Pages speculative").unwrap_or(0)).saturating_mul(page_size as u64);
 Some((total/1048576,available.min(total)/1048576))
}
#[cfg(not(any(windows,target_os="linux",target_os="macos")))]
fn read_memory()->Option<(u64,u64)>{None}
fn memory()->Option<(u64,u64)>{
 use std::time::{Instant,Duration};
 static MEMORY:Mutex<Option<(Instant,Option<(u64,u64)>)>>=Mutex::new(None);
 let Ok(mut cache)=MEMORY.lock()else{return read_memory();};
 if let Some((at,value))=*cache{if at.elapsed()<Duration::from_secs(10){return value;}}
 let value=read_memory();*cache=Some((Instant::now(),value));value
}
pub fn recommend_memory(total:u64)->u64{
 let reserve=if total>=8192{3072}else{1536};
 let budget=total.saturating_sub(reserve).max(512);
 ((total/2).min(budget)/512*512).clamp(512,8192)
}
fn defaults()->Value{
 let max=memory().map(|(n,_)|recommend_memory(n)).unwrap_or(4096);
 json!({"minMemoryMb":1024,"maxMemoryMb":max,"jvmArgs":"","javaMode":"auto","javaPath":"","gameWidth":0,"gameHeight":0,"fullscreen":false,"onLaunch":"minimize","reduceMotion":false,"language":"auto","lightMode":"auto","downloadLimitMbps":0,"lanSharing":false,"autoReportCrashes":false,"dismissedGpuWarning":"","forceDedicatedGpu":true,"fasterStartup":true})
}
fn normalize(base:&Value,input:&Value)->(Value,Vec<String>){
 let mut s=base.clone();let max=memory().map(|(t,_)|t.saturating_sub(512).max(1024)).unwrap_or(65536);
 for(k,lo,hi)in [("minMemoryMb",256,max),("maxMemoryMb",512,max),("gameWidth",0,7680),("gameHeight",0,4320)]{if let Some(n)=input[k].as_u64(){s[k]=json!(n.clamp(lo,hi));}}
 if s["minMemoryMb"].as_u64().unwrap_or(1024)>s["maxMemoryMb"].as_u64().unwrap_or(4096){s["minMemoryMb"]=s["maxMemoryMb"].clone();}
 for(k,allowed)in [("javaMode",&["auto","custom"][..]),("onLaunch",&["keep","minimize","hide"][..]),("language",&["auto","es","en"][..]),("lightMode",&["auto","on","off"][..])]{if let Some(v)=input[k].as_str().filter(|s|allowed.contains(s)){s[k]=json!(v);}}
 for k in ["fullscreen","reduceMotion","lanSharing","autoReportCrashes","forceDedicatedGpu","fasterStartup"]{if let Some(v)=input[k].as_bool(){s[k]=json!(v);}}
 for(k,n)in [("javaPath",1024),("dismissedGpuWarning",200)]{if let Some(v)=input[k].as_str(){s[k]=json!(v.chars().take(n).collect::<String>());}}
 if let Some(v)=input["downloadLimitMbps"].as_f64(){s["downloadLimitMbps"]=json!(v.clamp(0.,1000.));}
 let mut rejected=Vec::new();
 if let Some(args)=input["jvmArgs"].as_str(){
  let mut kept=Vec::new();
  // Conservative allowlist; preview never executes user JVM arguments.
  for token in args.split_whitespace().take(100){
   let safe=matches!(token,"-XX:+UseG1GC"|"-XX:+UseZGC"|"-XX:+UseParallelGC"|"-XX:+DisableExplicitGC")
    ||["-XX:MaxGCPauseMillis=","-XX:G1HeapRegionSize=","-XX:InitiatingHeapOccupancyPercent="].iter().any(|p|token.strip_prefix(*p).is_some_and(|v|!v.is_empty()&&v.len()<=8&&v.bytes().all(|c|c.is_ascii_digit())));
   if safe{kept.push(token);}else{rejected.push(token.chars().take(100).collect());}
  }s["jvmArgs"]=json!(kept.join(" "));
 }
 s["lanSharing"]=json!(false);s["autoReportCrashes"]=json!(false);s["forceDedicatedGpu"]=json!(false);
 (s,rejected)
}
fn load()->Value{
 let legacy=crate::layout::electron_root().ok().and_then(|p|read_file(p.join("settings.json"))).unwrap_or(Value::Null);
 let base=normalize(&defaults(),&legacy).0;
 let saved=destination().ok().and_then(read_file).unwrap_or(Value::Null);
 normalize(&base,&saved).0
}
#[tauri::command]
pub fn native_settings_get()->Result<Value,String>{let _g=LOCK.lock().map_err(|_|"Ajustes no disponibles.")?;Ok(load())}
#[tauri::command]
pub fn native_settings_save(partial:Value)->Result<Value,String>{
 let _g=LOCK.lock().map_err(|_|"Ajustes no disponibles.")?;
 if !partial.is_object()||serde_json::to_vec(&partial).map_err(|_|"Ajustes inválidos.")?.len()>65536{return Err("Ajustes inválidos.".into());}
 crate::recovery::settings_backup()?;
 let (s,rejected)=normalize(&load(),&partial);
 let path=destination()?;let tmp=path.with_extension("part");
 fs::create_dir_all(vault::root()?).map_err(|_|"No se pudo crear carpeta de ajustes.")?;
 fs::write(&tmp,serde_json::to_vec_pretty(&s).map_err(|_|"Ajustes inválidos.")?).map_err(|_|"No se pudieron guardar ajustes.")?;
 if fs::rename(&tmp,&path).is_err(){let _=fs::remove_file(&tmp);return Err("No se pudieron reemplazar ajustes.".into());}
 Ok(json!({"settings":s,"rejectedJvmArgs":rejected}))
}
#[tauri::command]
pub fn native_system_info()->Result<Value,String>{
 let mem=memory();
 let platform=match std::env::consts::OS{"windows"=>"win32","macos"=>"darwin",other=>other};
 let arch=match std::env::consts::ARCH{"x86_64"=>"x64","aarch64"=>"arm64",other=>other};
 Ok(json!({"recommendedMemoryMb":mem.map(|m|recommend_memory(m.0)), "totalMemoryMb":mem.map(|m|m.0),"freeMemoryMb":mem.map(|m|m.1),"cpus":std::thread::available_parallelism().map(|n|n.get()).unwrap_or(1),"platform":platform,"arch":arch}))
}
#[cfg(test)]
mod tests{use super::*;#[test]fn settings_validate(){let(s,r)=normalize(&defaults(),&json!({"minMemoryMb":9000,"maxMemoryMb":512,"language":"bad","jvmArgs":"-javaagent:x -XX:+UseG1GC @file"}));assert_eq!(s["minMemoryMb"],512);assert_eq!(s["language"],"auto");assert_eq!(s["jvmArgs"],"-XX:+UseG1GC");assert_eq!(r.len(),2);}}
