//! Measure payload bytes actually received, never count cache hits as network traffic.
use std::{sync::{Arc,atomic::{AtomicU64,Ordering}},time::Instant};
use serde::Serialize;
#[derive(Clone,Default)]
pub struct Counter(Arc<AtomicU64>);
impl Counter{
 pub fn add(&self,n:usize){self.0.fetch_add(n as u64,Ordering::Relaxed);}
 pub fn bytes(&self)->u64{self.0.load(Ordering::Relaxed)}
}
#[derive(Clone,Default,Serialize)]
#[serde(rename_all="camelCase")]
pub struct Transfer{pub received_bytes:u64,pub bytes_per_second:u64,pub total_bytes:Option<u64>,pub reused_bytes:u64,pub verified_bytes:u64,pub eta_seconds:Option<u64>}
pub struct Meter{pub counter:Counter,last:Instant,last_bytes:u64,speed:f64}
impl Meter{
 pub fn new()->Self{Self{counter:Counter::default(),last:Instant::now(),last_bytes:0,speed:0.0}}
 pub fn sample(&mut self,total:Option<u64>,reused:u64,verified:u64,finished:bool)->Transfer{
  let received=self.counter.bytes();let dt=self.last.elapsed().as_secs_f64();
  if dt>=0.45{let instant=received.saturating_sub(self.last_bytes) as f64/dt;self.speed=if instant==0.0{0.0}else if self.speed==0.0{instant}else{self.speed*0.55+instant*0.45};self.last=Instant::now();self.last_bytes=received;}
  let speed=if finished{0}else{self.speed.round() as u64};
  // Estimate conservatively using verified bytes. In-flight and retried files
  // can make ETA imprecise; never represent this as exact network remaining.
  let eta=total.filter(|_|speed>0&&!finished).map(|n|n.saturating_sub(verified).div_ceil(speed)).filter(|n|*n>0);
  Transfer{received_bytes:received,bytes_per_second:speed,total_bytes:total,reused_bytes:reused,verified_bytes:verified,eta_seconds:eta}
 }
}
#[cfg(test)]
mod tests{use super::*;#[test]fn cache_is_not_network(){let mut m=Meter::new();m.counter.add(128);let s=m.sample(Some(1024),896,1024,true);assert_eq!(s.received_bytes,128);assert_eq!(s.reused_bytes,896);assert_eq!(s.bytes_per_second,0);assert_eq!(s.eta_seconds,None);}}
