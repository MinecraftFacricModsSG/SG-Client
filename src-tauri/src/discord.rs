//! Optional local Discord RPC. No network service, account token or username.
use serde_json::{Value,json};
#[derive(Clone)]
pub struct Activity{pub name:String,pub started:u64}
#[cfg(windows)]
mod imp{
 use super::*;
 use tokio::{io::{AsyncReadExt,AsyncWriteExt},net::windows::named_pipe::{ClientOptions,NamedPipeClient},sync::Mutex,time::{timeout,Duration}};
 static PIPE:Mutex<Option<NamedPipeClient>>=Mutex::const_new(None);
 async fn write(p:&mut NamedPipeClient,op:u32,v:&Value)->std::io::Result<()>{
  let b=serde_json::to_vec(v)?;p.write_all(&op.to_le_bytes()).await?;p.write_all(&(b.len() as u32).to_le_bytes()).await?;p.write_all(&b).await
 }
 async fn read(p:&mut NamedPipeClient)->std::io::Result<(u32,Value)>{
  let op=p.read_u32_le().await?;let n=p.read_u32_le().await? as usize;
  if n>65536{return Err(std::io::Error::new(std::io::ErrorKind::InvalidData,"RPC frame too large"));}
  let mut b=vec![0;n];p.read_exact(&mut b).await?;Ok((op,serde_json::from_slice(&b)?))
 }
 async fn connect()->Option<NamedPipeClient>{
  for i in 0..10{
   let Ok(mut p)=ClientOptions::new().open(format!(r"\\.\pipe\discord-ipc-{i}"))else{continue;};
   let handshake=async{write(&mut p,0,&json!({"v":1,"client_id":"1567351015202885692"})).await?;let (op,v)=read(&mut p).await?;Ok::<bool,std::io::Error>(op==1&&v["evt"]=="READY")};
   if matches!(timeout(Duration::from_secs(2),handshake).await,Ok(Ok(true))){return Some(p);}
  }None
 }
 pub async fn refresh(games:&crate::game_launch::GameState){
  let mut guard=PIPE.lock().await;
  let a=games.discord_activity();
  if a.is_none()&&guard.is_none(){return;}
  if guard.is_none(){*guard=connect().await;}
  let Some(p)=guard.as_mut()else{return;};
  let activity=a.as_ref().map(|v|json!({"details":format!("Playing {}",v.name.chars().take(100).collect::<String>()),"state":"Minecraft","timestamps":{"start":v.started/1000},"assets":{"large_image":"logo","large_text":"SG-Client"}}));
  let payload=json!({"cmd":"SET_ACTIVITY","args":{"pid":std::process::id(),"activity":activity},"nonce":format!("{:016x}",rand::random::<u64>())});
  let request=async{write(p,1,&payload).await?;for _ in 0..8{let (op,v)=read(p).await?;if op==2{return Ok::<bool,std::io::Error>(false);}if v["nonce"]==payload["nonce"]{return Ok(v["evt"]!="ERROR");}}Ok(false)};
  if !matches!(timeout(Duration::from_secs(2),request).await,Ok(Ok(true)))||a.is_none(){*guard=None;}
 }
}
#[cfg(windows)]
pub use imp::refresh;
#[cfg(not(windows))]
pub async fn refresh(_games:&crate::game_launch::GameState){}
