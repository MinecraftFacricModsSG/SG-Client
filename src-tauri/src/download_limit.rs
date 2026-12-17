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
pub fn workers(max:usize,rate:u64)->usize{
 let cpus=std::thread::available_parallelism().map(|n|n.get()).unwrap_or(2);
 let network=if rate==0{max}else if rate<500_000{1}else if rate<2_000_000{2}else if rate<5_000_000{4}else{max};
 max.min(network).min(cpus.max(2)).max(1)
}

pub fn observed_workers(cap:usize,speed:u64,has_traffic:bool)->usize{
 if !has_traffic||speed==0{return cap.min(2).max(1);}
 let measured=if speed<256_000{1}else if speed<1_000_000{2}else if speed<4_000_000{4}else{cap};
 cap.min(measured).max(1)
}
#[cfg(test)]
mod adaptive_tests{use super::*;#[test]fn bounded(){assert_eq!(observed_workers(8,100_000,true),1);assert_eq!(observed_workers(8,2_000_000,true),4);assert_eq!(observed_workers(2,9_000_000,true),2);assert_eq!(observed_workers(8,0,false),2);assert_eq!(workers(8,100_000),1);assert_eq!(mbps_to_bytes(12.5),1_562_500);assert_eq!(mbps_to_bytes(0.),0);assert_eq!(mbps_to_bytes(f64::NAN),0);}}
