//! Local diagnostics: never upload log contents or modify mods automatically.
use std::{collections::{HashMap,HashSet},io::{Read,Cursor},path::Path};
use serde_json::Value;
#[derive(Default)]
pub struct Mods{ids:HashMap<String,String>,provided:HashSet<String>,required:Vec<(String,String)>,conflicts:Vec<(String,String)>,warnings:Vec<String>}
fn safe_id(s:&str)->bool{!s.is_empty()&&s.len()<=80&&s.bytes().all(|b|b.is_ascii_alphanumeric()||b"_.-".contains(&b))}
fn read_entry<R:Read+std::io::Seek>(z:&mut zip::ZipArchive<R>,name:&str,max:u64)->Option<Vec<u8>>{
 let f=z.by_name(name).ok()?;if f.size()>max{return None;}let mut b=Vec::new();f.take(max+1).read_to_end(&mut b).ok()?;if b.len() as u64>max{return None;}Some(b)
}
impl Mods{
 fn warn(&mut self,s:String){if self.warnings.len()<30&&!self.warnings.contains(&s){self.warnings.push(s);}}
 fn add(&mut self,id:&str,version:&str,nested:bool){
  if !safe_id(id){return;}
  self.provided.insert(id.to_owned());
  if !nested&&self.ids.insert(id.to_owned(),version.chars().take(80).collect()).is_some(){self.warn(format!("Duplicate mod ID: {id}"));}
 }
 fn require(&mut self,owner:&str,id:&str){if safe_id(owner)&&safe_id(id)&&self.required.len()<20000{self.required.push((owner.into(),id.into()));}}
 pub fn inspect(&mut self,bytes:&[u8],loader:&str){let mut budget=32*1024*1024u64;self.inspect_inner(bytes,loader,0,&mut budget);}
 fn inspect_inner(&mut self,bytes:&[u8],loader:&str,depth:usize,budget:&mut u64){
  let Ok(mut z)=zip::ZipArchive::new(Cursor::new(bytes))else{self.warn("Invalid or damaged mod JAR.".into());return;};
  if let Some(raw)=read_entry(&mut z,"fabric.mod.json",262144){
   if let Ok(v)=serde_json::from_slice::<Value>(&raw){
    let id=v["id"].as_str().unwrap_or("");if v["environment"]=="server"{return;}
    if loader!="fabric"&&depth==0{self.warn(format!("Possible incompatible Fabric mod: {}",if safe_id(id){id}else{"unknown"}));}
    self.add(id,v["version"].as_str().unwrap_or(""),depth>0);
    if let Some(rows)=v["provides"].as_array(){for a in rows.iter().filter_map(Value::as_str).filter(|s|safe_id(s)){self.provided.insert(a.into());}}
    if let Some(rows)=v["depends"].as_object(){for key in rows.keys(){self.require(id,key);}}
    if let Some(rows)=v["breaks"].as_object(){for (key,range) in rows{if range=="*"&&safe_id(key)&&safe_id(id){self.conflicts.push((id.into(),key.into()));}}}
    if depth<2{if let Some(rows)=v["jars"].as_array(){for n in rows.iter().take(32).filter_map(|j|j["file"].as_str()){
     let max=(*budget).min(16*1024*1024);if max==0{break;}if let Some(nested)=read_entry(&mut z,n,max){*budget-=nested.len() as u64;self.inspect_inner(&nested,loader,depth+1,budget);}
    }}}
   }
  }
  for (name,kind) in [("META-INF/mods.toml","forge"),("META-INF/neoforge.mods.toml","neoforge")]{
   let Some(raw)=read_entry(&mut z,name,262144)else{continue;};let Ok(raw)=std::str::from_utf8(&raw)else{continue;};let Ok(v)=toml::from_str::<toml::Value>(raw)else{continue;};
   if loader=="fabric"&&depth==0{self.warn(format!("Possible incompatible {kind} mod."));}
   if let Some(rows)=v.get("mods").and_then(toml::Value::as_array){for m in rows{if let Some(id)=m.get("modId").and_then(toml::Value::as_str){self.add(id,m.get("version").and_then(toml::Value::as_str).unwrap_or(""),depth>0);}}}
   if let Some(rows)=v.get("dependencies").and_then(toml::Value::as_table){for (owner,items) in rows{if let Some(items)=items.as_array(){for d in items{
    let req=d.get("mandatory").and_then(toml::Value::as_bool)==Some(true)||d.get("type").and_then(toml::Value::as_str)==Some("required");
    if req&&d.get("side").and_then(toml::Value::as_str)!=Some("SERVER"){if let Some(id)=d.get("modId").and_then(toml::Value::as_str){self.require(owner,id);}}
   }}}}
  }
  // Forge/NeoForge nested Jar-in-Jar metadata.
  if depth<2{if let Some(raw)=read_entry(&mut z,"META-INF/jarjar/metadata.json",262144){if let Ok(v)=serde_json::from_slice::<Value>(&raw){if let Some(rows)=v["jars"].as_array(){for n in rows.iter().take(32).filter_map(|j|j["path"].as_str()){let max=(*budget).min(16*1024*1024);if max==0{break;}if let Some(b)=read_entry(&mut z,n,max){*budget-=b.len() as u64;self.inspect_inner(&b,loader,depth+1,budget);}}}}}}
 }
 pub fn finish(mut self)->Vec<String>{
  let builtins=["minecraft","java","fabricloader","forge","neoforge","fml","lowcodefml","mclanguage","javafml"];
  for (owner,id) in std::mem::take(&mut self.required){if !builtins.contains(&id.as_str())&&!self.provided.contains(&id){self.warn(format!("{owner}: possible missing dependency {id}"));}}
  for (owner,id) in std::mem::take(&mut self.conflicts){if self.provided.contains(&id){self.warn(format!("{owner}: declared conflict with {id}"));}}
  self.warnings
 }
}
pub fn classify(s:&str)->Option<&'static str>{
 let s=s.to_ascii_lowercase();
 if ["outofmemoryerror","could not reserve enough space","java heap space","gc overhead limit exceeded"].iter().any(|x|s.contains(*x)){Some("Java ran out of memory. Review the instance RAM allocation.")}
 else if ["unsupportedclassversionerror","unsupported class file major version","requires java","java version is not supported"].iter().any(|x|s.contains(*x)){Some("The Java version may be incompatible. Use automatic Java selection.")}
 else if ["incompatible mod set","mod resolution encountered","missing mandatory dependencies","requires version","missing dependency","mod loading has failed"].iter().any(|x|s.contains(*x)){Some("Possible missing or incompatible mod dependencies. Review the loader error and mod list.")}
 else if ["mixinapplyerror","mixintransformererror","invalidmixinexception","injectionerror","critical injection failure"].iter().any(|x|s.contains(*x)){Some("A Mixin failed. Review the crash log for the responsible mod and its compatible version.")}
 else if ["glfw error","failed to create window","opengl context","pixel format not accelerated"].iter().any(|x|s.contains(*x)){Some("Possible graphics driver or OpenGL problem. Check graphics compatibility.")}
 else if ["zipexception","invalid or corrupt jarfile","invalid loc header"].iter().any(|x|s.contains(*x)){Some("A JAR may be damaged. Run Repair instance.")}
 else if s.contains("api.minecraftservices.com")&&(s.contains("connect timed out")||s.contains("sockettimeoutexception")){Some("Minecraft could not reach its official authentication or certificate service. Check the connection and try again; this does not necessarily mean the session expired.")}
 else{None}
}
pub fn fresh_log(root:&Path,started:std::time::SystemTime)->Option<&'static str>{
 use std::io::{Seek,SeekFrom};
 let p=root.join("logs/latest.log");let m=std::fs::symlink_metadata(&p).ok()?;
 if !m.file_type().is_file()||m.modified().ok()?<started{return None;}
 let mut f=std::fs::File::open(p).ok()?;f.seek(SeekFrom::Start(m.len().saturating_sub(256*1024))).ok()?;
 let mut b=Vec::new();f.take(256*1024).read_to_end(&mut b).ok()?;classify(&String::from_utf8_lossy(&b))
}
pub async fn stderr_tail(mut pipe:tokio::process::ChildStderr)->Vec<u8>{
 use tokio::io::AsyncReadExt;
 let mut tail=Vec::new();let mut buf=[0u8;8192];
 while let Ok(n)=pipe.read(&mut buf).await{if n==0{break;}tail.extend_from_slice(&buf[..n]);if tail.len()>65536{let excess=tail.len()-65536;tail.drain(..excess);}}
 tail
}
pub async fn crash_reason(root:&Path,started:std::time::SystemTime,task:&mut tokio::task::JoinHandle<Vec<u8>>)->Option<&'static str>{
 let stderr=match tokio::time::timeout(std::time::Duration::from_secs(2),&mut *task).await{Ok(Ok(b))=>classify(&String::from_utf8_lossy(&b)),_=>{task.abort();None}};
 stderr.or_else(||fresh_log(root,started))
}
#[cfg(test)]mod tests{use super::*;#[test]fn diagnoses_known_errors_without_echoing_tokens(){assert!(classify("OutOfMemoryError: secret").unwrap().contains("memory"));assert!(classify("MixinApplyError").is_some());assert!(classify("random error").is_none());assert!(classify("Failed to POST https://api.minecraftservices.com/player/certificates: Connect timed out").unwrap().contains("certificate service"));assert!(classify("Connect timed out").is_none());}
#[test]fn dependency_checks_are_advisory(){let mut m=Mods::default();m.add("example","1",false);m.require("example","geckolib");m.require("example","minecraft");assert_eq!(m.finish(),vec!["example: possible missing dependency geckolib"]);}}

#[cfg(test)]mod metadata_tests{
 use super::*;use std::io::Write;
 fn jar(name:&str,body:&str)->Vec<u8>{let mut z=zip::ZipWriter::new(Cursor::new(Vec::new()));z.start_file(name,zip::write::SimpleFileOptions::default()).unwrap();z.write_all(body.as_bytes()).unwrap();z.finish().unwrap().into_inner()}
 #[test]fn fabric_and_forge_declared_requirements(){
  let mut mods=Mods::default();
  mods.inspect(&jar("fabric.mod.json",r#"{"id":"example","version":"1","depends":{"fabricloader":"*","geckolib":"*"},"breaks":{"other":"*"}}"#),"fabric");
  mods.inspect(&jar("fabric.mod.json",r#"{"id":"other","version":"1"}"#),"fabric");
  let warnings=mods.finish();assert!(warnings.iter().any(|x|x.contains("geckolib")));assert!(warnings.iter().any(|x|x.contains("declared conflict")));
  let mut mods=Mods::default();
  mods.inspect(&jar("META-INF/neoforge.mods.toml","[[mods]]\nmodId='example'\nversion='1'\n[[dependencies.example]]\nmodId='architectury'\ntype='required'\nside='BOTH'\n"),"neoforge");
  assert!(mods.finish().iter().any(|x|x.contains("architectury")));
 }
}
