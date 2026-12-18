//! On-demand launcher-process measurements only. WebView subprocesses and
//! Minecraft are excluded; never present these numbers as total app RAM.
use std::{sync::OnceLock,time::{Instant,Duration}};
use serde_json::{Value,json};
static START:OnceLock<Instant>=OnceLock::new();
static READY:OnceLock<u64>=OnceLock::new();
pub fn begin(){let _=START.set(Instant::now());}
pub fn phase(label:&'static str,start:Instant){crate::app_log::count("performance",label,start.elapsed().as_millis().min(u64::MAX as u128) as u64);}
pub fn ready(){if let Some(start)=START.get(){let _=READY.set(start.elapsed().as_millis() as u64);}}
#[cfg(windows)]
fn metrics()->(Option<u64>,Option<f64>){
 use windows_sys::Win32::{Foundation::FILETIME,System::{Threading::{GetCurrentProcess,GetProcessTimes},ProcessStatus::{K32GetProcessMemoryInfo,PROCESS_MEMORY_COUNTERS}}};
 let handle=unsafe{GetCurrentProcess()};
 let mut memory:PROCESS_MEMORY_COUNTERS=unsafe{std::mem::zeroed()};
 let size=std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32;memory.cb=size;
 let rss=if unsafe{K32GetProcessMemoryInfo(handle,&mut memory,size)}!=0{Some(memory.WorkingSetSize as u64)}else{None};
 let (mut created,mut exited,mut kernel,mut user):(FILETIME,FILETIME,FILETIME,FILETIME)=unsafe{std::mem::zeroed()};
 let ticks=|t:FILETIME|((t.dwHighDateTime as u64)<<32)|t.dwLowDateTime as u64;
 let cpu=if unsafe{GetProcessTimes(handle,&mut created,&mut exited,&mut kernel,&mut user)}!=0{Some(ticks(kernel).saturating_add(ticks(user)) as f64/10_000_000.0)}else{None};
 (rss,cpu)
}
#[cfg(unix)]
fn metrics()->(Option<u64>,Option<f64>){
 let mut r:libc::rusage=unsafe{std::mem::zeroed()};
 let cpu=if unsafe{libc::getrusage(libc::RUSAGE_SELF,&mut r)}==0{
  Some(r.ru_utime.tv_sec as f64+r.ru_utime.tv_usec as f64/1e6+r.ru_stime.tv_sec as f64+r.ru_stime.tv_usec as f64/1e6)
 }else{None};
 #[cfg(target_os="linux")]
 let rss=std::fs::read_to_string("/proc/self/statm").ok().and_then(|s|s.split_whitespace().nth(1)?.parse::<u64>().ok()).and_then(|n|{let page=unsafe{libc::sysconf(libc::_SC_PAGESIZE)};if page>0{n.checked_mul(page as u64)}else{None}});
 #[cfg(target_os="macos")]
 // ps is a system utility; invoked only on explicit user request (not background).
 let rss=std::process::Command::new("/bin/ps").args(["-o","rss=","-p",&std::process::id().to_string()]).output().ok().filter(|o|o.status.success()).and_then(|o|std::str::from_utf8(&o.stdout).ok()?.trim().parse::<u64>().ok()).and_then(|k|k.checked_mul(1024));
 (rss,cpu)
}
#[cfg(not(any(unix,windows)))]
fn metrics()->(Option<u64>,Option<f64>){(None,None)}
fn percent(first:f64,last:f64,elapsed:f64,cores:usize)->Option<f64>{
 if !first.is_finite()||!last.is_finite()||elapsed<=0.0||last<first||cores==0{return None;}
 Some(((last-first)/elapsed/cores as f64*100.0).clamp(0.0,100.0))
}
#[tauri::command]
pub async fn performance_sample()->Result<Value,String>{
 let (_,a)=tokio::task::spawn_blocking(metrics).await.map_err(|_|"Performance sampling interrupted.")?;
 let start=Instant::now();
 tokio::time::sleep(Duration::from_millis(500)).await;
 let (rss,b)=tokio::task::spawn_blocking(metrics).await.map_err(|_|"Performance sampling interrupted.")?;
 let elapsed=start.elapsed().as_secs_f64();
 let cores=std::thread::available_parallelism().map(|n|n.get()).unwrap_or(1);
 let cpu=a.zip(b).and_then(|(a,b)|percent(a,b,elapsed,cores));
 Ok(json!({"rssBytes":rss,"cpuPercent":cpu,"startupReadyMs":READY.get(),"sampleMs":(elapsed*1000.) as u64,"scope":"launcher-process","logicalCores":cores}))
}
#[cfg(test)]mod tests{use super::*;#[test]fn cpu_is_normalized(){assert_eq!(percent(1.,2.,1.,4),Some(25.));assert_eq!(percent(2.,1.,1.,4),None);assert_eq!(percent(1.,2.,0.,4),None);}}
