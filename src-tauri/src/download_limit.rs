//! Shared bandwidth budget across native managed files and official game downloads.
use std::time::Duration;
use tokio::{sync::Mutex,time::{Instant,sleep_until}};
static NEXT:Mutex<Option<Instant>>=Mutex::const_new(None);
pub fn rate()->u64{crate::settings::native_settings_get().ok().and_then(|s|s["downloadLimitMbps"].as_u64()).unwrap_or(0).min(1000)*125000}
pub fn timeout(rate:u64,default:u64,max:u64)->Duration{Duration::from_secs(if rate==0{default}else{default+max.saturating_mul(8).div_ceil(rate)})}
pub async fn pace(rate:u64,n:usize){
 if rate==0||n==0{return;}
 let target={let mut next=NEXT.lock().await;let now=Instant::now();let start=next.unwrap_or(now).max(now);let end=start+Duration::from_secs_f64(n as f64/rate as f64);*next=Some(end);end};
 sleep_until(target).await;
}
#[cfg(test)]
mod tests{use super::*;#[test]fn slow_connection_gets_time(){assert!(timeout(125000,240,512*1024*1024)>Duration::from_secs(240));}}
