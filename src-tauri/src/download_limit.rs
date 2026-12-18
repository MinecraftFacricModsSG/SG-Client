//! Shared bandwidth budget across native managed files and official game downloads.
use std::time::Duration;
use tokio::{sync::Mutex,time::{Instant,sleep_until}};
static NEXT:Mutex<Option<Instant>>=Mutex::const_new(None);
fn mbps_to_bytes(n:f64)->u64{if n.is_finite(){(n.clamp(0.,1000.)*125000.).round() as u64}else{0}}
pub fn rate()->u64{mbps_to_bytes(crate::settings::native_settings_get().ok().and_then(|s|s["downloadLimitMbps"].as_f64()).unwrap_or(0.))}
pub fn timeout(rate:u64,default:u64,max:u64)->Duration{Duration::from_secs(if rate==0{default}else{default+max.saturating_mul(8).div_ceil(rate)})}
pub async fn pace(rate:u64,n:usize){
 if rate==0||n==0{return;}
 let target={let mut next=NEXT.lock().await;let now=Instant::now();let start=next.unwrap_or(now).max(now);let end=start+Duration::from_secs_f64(n as f64/rate as f64);*next=Some(end);end};
 sleep_until(target).await;
}
#[cfg(test)]
mod tests{use super::*;#[test]fn slow_connection_gets_time(){assert!(timeout(125000,240,512*1024*1024)>Duration::from_secs(240));}}

// Bound parallel work by CPU and user-selected throughput. A small initial
// fan-out avoids saturating slow links or low-core PCs.
fn memory_cap(free:Option<u64>)->usize{match free{Some(n)if n<768=>1,Some(n)if n<1536=>2,Some(n)if n<3072=>4,Some(_)=>8,None=>3}}
fn hardware_cap()->usize{
 let cpus=std::thread::available_parallelism().map(|n|n.get()).unwrap_or(2);
 let free=crate::settings::native_system_info().ok().and_then(|v|v["freeMemoryMb"].as_u64());
 cpus.max(2).min(memory_cap(free)).min(8)
}
pub async fn io_slot()->Result<tokio::sync::OwnedSemaphorePermit,String>{
 static LIMIT:std::sync::OnceLock<std::sync::Arc<tokio::sync::Semaphore>>=std::sync::OnceLock::new();
 LIMIT.get_or_init(||std::sync::Arc::new(tokio::sync::Semaphore::new(hardware_cap()))).clone().acquire_owned().await.map_err(|_|"I/O budget unavailable.".into())
}
// Observe local progress separately from network transfer. Fast cached SSD
// reads can use additional workers; slow disk or no progress stays conservative.
pub struct LocalPace{last:std::time::Instant,bytes:u64,files:usize}
impl LocalPace{
 pub fn new()->Self{Self{last:std::time::Instant::now(),bytes:0,files:0}}
 pub fn workers(&mut self,cap:usize,verified:u64,done:usize,network_speed:u64,has_traffic:bool)->usize{
  let elapsed=self.last.elapsed().as_secs_f64();if elapsed<0.4{return cap.min(2).max(1);}
  let speed=(verified.saturating_sub(self.bytes) as f64/elapsed) as u64;
  let files=done.saturating_sub(self.files);
  self.last=std::time::Instant::now();self.bytes=verified;self.files=done;
  if has_traffic&&network_speed>0{return observed_workers(cap,network_speed,true);}
  let n=if speed>=64*1024*1024||files>=100{cap}else if speed>=12*1024*1024||files>=25{4}else if speed>0||files>0{2}else{1};
  cap.min(n).max(1)
 }
}
pub fn workers(max:usize,rate:u64)->usize{
 let cpus=hardware_cap();
 let network=if rate==0{max}else if rate<500_000{1}else if rate<2_000_000{2}else if rate<5_000_000{4}else{max};
 max.min(network).min(cpus).max(1)
}

pub fn observed_workers(cap:usize,speed:u64,has_traffic:bool)->usize{
 if !has_traffic||speed==0{return cap.min(2).max(1);}
 let measured=if speed<256_000{1}else if speed<1_000_000{2}else if speed<4_000_000{4}else{cap};
 cap.min(measured).max(1)
}
#[cfg(test)]
mod adaptive_tests{use super::*;#[test]fn bounded(){assert_eq!(observed_workers(8,100_000,true),1);assert_eq!(observed_workers(8,2_000_000,true),4);assert_eq!(observed_workers(2,9_000_000,true),2);assert_eq!(observed_workers(8,0,false),2);assert_eq!(workers(8,100_000),1);assert_eq!(memory_cap(Some(512)),1);assert_eq!(memory_cap(Some(2000)),4);assert_eq!(memory_cap(Some(8192)),8);assert_eq!(mbps_to_bytes(12.5),1_562_500);assert_eq!(mbps_to_bytes(0.),0);assert_eq!(mbps_to_bytes(f64::NAN),0);}}
