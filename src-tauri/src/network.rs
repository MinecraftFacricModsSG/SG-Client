//! Timings for opt-in diagnostics. Direct DNS/TCP probes are independent of HTTPS
//! (which may use a proxy or pooled connection); never subtract them from HTTP.
use std::time::{Duration,Instant};
use serde_json::{Value,json};
use reqwest::{Client,Url};
use tokio::{net::{lookup_host,TcpStream},time::timeout,task::JoinSet};

async fn direct(url:&Url)->(Option<u64>,Option<u64>){
 let (Some(host),Some(port))=(url.host_str(),url.port_or_known_default())else{return (None,None);};
 let started=Instant::now();
 let addresses=match timeout(Duration::from_secs(3),lookup_host((host,port))).await{
  Ok(Ok(a))=>a.take(8).collect::<Vec<_>>(),_=>return (None,None)
 };
 if addresses.is_empty(){return (None,None);}
 let dns=Some(started.elapsed().as_millis() as u64);
 let start=Instant::now();let mut jobs=JoinSet::new();
 for addr in addresses{jobs.spawn(async move{timeout(Duration::from_secs(3),TcpStream::connect(addr)).await.is_ok_and(|x|x.is_ok())});}
 while let Some(result)=jobs.join_next().await{
  if matches!(result,Ok(true)){jobs.abort_all();return (dns,Some(start.elapsed().as_millis() as u64));}
 }
 (dns,None)
}
pub fn status_ok(status:u16)->bool{(200..300).contains(&status)||[400,401,403,404,405].contains(&status)}
pub async fn probe(client:&Client,name:&str,url:&str)->Value{
 let Ok(url)=Url::parse(url)else{return json!({"name":name,"ok":false,"status":0});};
 let direct_probe=direct(&url);
 let http=async{
  let start=Instant::now();
  match client.get(url.clone()).timeout(Duration::from_secs(8)).send().await{
   Ok(r)=>{
    let status=r.status().as_u16();
    let ms=start.elapsed().as_millis() as u64;
    let protocol=format!("{:?}",r.version());
    // Consume small bodies (e.g. error documents) to make pooled HTTP useful.
    // Do not download large metadata during a connection check.
    if r.content_length().is_some_and(|n|n<=65536){let mut r=r;let mut received=0usize;while let Ok(Some(c))=r.chunk().await{received=received.saturating_add(c.len());if received>65536{break;}}}
    (status,ms,Some(protocol))
   }
   Err(_)=>(0,start.elapsed().as_millis() as u64,None)
  }
 };
 let ((dns,tcp),(status,ms,protocol))=tokio::join!(direct_probe,http);
 json!({"name":name,"ok":status_ok(status),"status":status,"ms":ms,"dnsMs":dns,"tcpMs":tcp,"protocol":protocol,"httpTiming":"headers"})
}
pub async fn api_probe(url:&str)->Value{
 let Ok(url)=Url::parse(url)else{return json!({"name":"SG-Client API","ok":false,"status":0});};
 let ((dns,tcp),r)=tokio::join!(direct(&url),crate::api_health());
 json!({"name":"SG-Client API","ok":r.ok,"status":r.status.unwrap_or(0),"ms":r.ms,"dnsMs":dns,"tcpMs":tcp,"protocol":r.protocol,"httpTiming":"validatedBody"})
}
#[cfg(test)]
mod tests{
 use super::*;
 #[test]fn connectivity_is_not_account_authentication(){for s in [200,204,401,403,404,405]{assert!(status_ok(s));}for s in [0,429,500,503]{assert!(!status_ok(s));}}
 #[tokio::test]async fn reports_local_timing_without_a_public_service(){
  use tokio::io::{AsyncReadExt,AsyncWriteExt};
  let listener=tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
  let addr=listener.local_addr().unwrap();
  let worker=tokio::spawn(async move{for _ in 0..2{
   let(mut stream,_)=listener.accept().await.unwrap();
   tokio::spawn(async move{let mut b=[0u8;4096];if stream.read(&mut b).await.unwrap_or(0)>0{let _=stream.write_all(b"HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await;}});
  }});
  let row=probe(&Client::builder().no_proxy().build().unwrap(),"test",&format!("http://{addr}")).await;
  assert_eq!(row["status"],401);assert_eq!(row["ok"],true);assert!(row["dnsMs"].is_number());assert!(row["tcpMs"].is_number());
  worker.await.unwrap();
 }
}
