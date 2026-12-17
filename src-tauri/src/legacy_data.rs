//! Stable-only copy of user data from Electron. Never move/delete old worlds.
use std::{fs,io,path::{Path,PathBuf}};
fn safe(m:&fs::Metadata)->bool{
 #[cfg(windows)]{use std::os::windows::fs::MetadataExt;if m.file_attributes()&0x400!=0{return false;}}
 !m.file_type().is_symlink()&&(m.is_file()||m.is_dir())
}
fn exists(p:&Path)->io::Result<bool>{match fs::symlink_metadata(p){Ok(m)if safe(&m)=>Ok(true),Ok(_)=>Err(io::Error::new(io::ErrorKind::InvalidData,"unsafe path")),Err(e)if e.kind()==io::ErrorKind::NotFound=>Ok(false),Err(e)=>Err(e)}}
fn hash_file(path:&Path)->io::Result<[u8;32]>{
 use sha2::{Digest,Sha256};use std::io::Read;
 let mut f=fs::File::open(path)?;let mut b=[0u8;65536];let mut h=Sha256::new();
 loop{let n=f.read(&mut b)?;if n==0{break;}h.update(&b[..n]);}
 Ok(h.finalize().into())
}
fn copy(src:&Path,dst:&Path)->io::Result<()>{
 let m=fs::symlink_metadata(src)?;
 if !safe(&m){return Err(io::Error::new(io::ErrorKind::InvalidData,"unsafe source"));}
 if m.is_dir(){fs::create_dir(dst)?;for entry in fs::read_dir(src)?{let entry=entry?;if entry.file_name()=="session.lock"{continue;}copy(&entry.path(),&dst.join(entry.file_name()))?;}}
 else{let expected=hash_file(src)?;let n=fs::copy(src,dst)?;let after=fs::symlink_metadata(src)?;if !safe(&after)||n!=m.len()||after.len()!=m.len()||after.modified()?!=m.modified()?||hash_file(dst)?!=expected{return Err(io::Error::new(io::ErrorKind::InvalidData,"source changed or copy verification failed"));}}
 Ok(())
}
#[cfg(unix)]
fn lock_world_unix(path:&Path)->io::Result<fs::File>{
 use std::os::{fd::AsRawFd,unix::fs::OpenOptionsExt};
 let f=fs::OpenOptions::new().read(true).write(true).custom_flags(libc::O_NOFOLLOW).open(path)?;
 if !f.metadata()?.is_file(){return Err(io::Error::new(io::ErrorKind::InvalidData,"unsafe session lock"));}
 // Java FileChannel uses POSIX record locks. flock alone would not exclude it.
 let mut lock:libc::flock=unsafe{std::mem::zeroed()};
 lock.l_type=libc::F_WRLCK as _;lock.l_whence=libc::SEEK_SET as _;lock.l_start=0;lock.l_len=0;
 if unsafe{libc::fcntl(f.as_raw_fd(),libc::F_SETLK,&lock)}==-1{return Err(io::Error::last_os_error());}
 Ok(f)
}
fn migrate(src:&Path,dst:&Path)->io::Result<()>{
 if !exists(src)?{return Ok(());}
 if exists(dst)?{
  if dst.join(".legacy-copy-complete").is_file(){return Ok(());}
  if fs::read_dir(dst)?.next().is_some(){return Err(io::Error::new(io::ErrorKind::AlreadyExists,"native instance already contains data"));}
 }
 let parent=dst.parent().ok_or_else(||io::Error::new(io::ErrorKind::InvalidInput,"destination"))?;
 fs::create_dir_all(parent)?;
 let stage=parent.join(format!(".migration-{:016x}",rand::random::<u64>()));fs::create_dir(&stage)?;
 let result=(||{
  // Keep open exclusive locks while copying; if a legacy world is running, abort.
  let mut locks:Vec<fs::File>=Vec::new();
  let saves=src.join("saves");
  if exists(&saves)?{
   for world in fs::read_dir(&saves)?{let world=world?;if !safe(&fs::symlink_metadata(world.path())?){return Err(io::Error::new(io::ErrorKind::InvalidData,"unsafe world"));}let lock=world.path().join("session.lock");
    #[cfg(windows)] if exists(&lock)?{use std::os::windows::fs::OpenOptionsExt;locks.push(fs::OpenOptions::new().read(true).share_mode(0).open(lock)?);}
    #[cfg(unix)] if exists(&lock)?{locks.push(lock_world_unix(&lock)?);}
   }
  }
  for name in ["saves","config","screenshots","options.txt","optionsof.txt","servers.dat","servers.dat_old","journeymap","XaeroWorldMap","XaeroWaypoints","defaultconfigs","kubejs","local","patchouli_books"]{let p=src.join(name);if exists(&p)?{copy(&p,&stage.join(name))?;}}
  fs::write(stage.join(".legacy-copy-complete"),b"1")?;
  if dst.exists(){fs::remove_dir(dst)?;}
  fs::rename(&stage,dst)?;
  Ok(())
 })();
 if result.is_err(){let _=fs::remove_dir_all(&stage);}
 result
}
pub(crate) fn legacy_data_root()->Result<PathBuf,String>{
 let old=crate::layout::electron_root()?;
 let file=old.join("location.json");
 let data:PathBuf=match fs::read(&file){Ok(b)if b.len()<=16384=>{let l:serde_json::Value=serde_json::from_slice(&b).map_err(|_|"Ubicación anterior inválida.")?;match l["dataDir"].as_str(){Some(p)if Path::new(p).is_absolute()=>{
 let configured=PathBuf::from(p);
 let original=dirs::config_dir().map(|base|base.join("SG-Client"));
 if original.as_ref().is_some_and(|original|(configured.as_path()==original.as_path()||(cfg!(windows)&&configured.to_string_lossy().eq_ignore_ascii_case(&original.to_string_lossy())))&&!original.exists())&&old!=configured{old.clone()}else{configured}
 },_=>return Err("Ubicación anterior inválida.".into())}},Err(e)if e.kind()==io::ErrorKind::NotFound=>old,_=>return Err("No se pudo leer la ubicación anterior.".into())};
 Ok(data)
}
pub(crate) fn legacy_game_root()->Option<PathBuf>{
 if cfg!(debug_assertions)||env!("CARGO_PKG_VERSION").contains('-'){return None;}
 let root=legacy_data_root().ok()?.join("game");
 let m=fs::symlink_metadata(&root).ok()?;if !safe(&m)||!m.is_dir(){return None;}Some(root)
}
pub fn migrate_instance(id:&str,dst:&Path)->Result<(),String>{
 if cfg!(debug_assertions)||env!("CARGO_PKG_VERSION").contains('-'){return Ok(());}
 let data=legacy_data_root()?;
 if !crate::instances::valid_id(id){return Err("Instancia inválida.".into());}
 migrate(&data.join("instances").join(id),dst).map_err(|_|"No se pudieron copiar los mundos y ajustes anteriores de forma segura. Cierra Minecraft y conserva la instalación antigua.".into())
}
#[cfg(test)]
mod tests{use super::*;#[test]fn preserves_source_and_refuses_overwrite(){let root=std::env::temp_dir().join(format!("sg-copy-{:016x}",rand::random::<u64>()));let src=root.join("old");let dst=root.join("native");fs::create_dir_all(src.join("saves/world")).unwrap();fs::write(src.join("saves/world/level.dat"),b"old").unwrap();migrate(&src,&dst).unwrap();assert_eq!(fs::read(dst.join("saves/world/level.dat")).unwrap(),b"old");fs::write(dst.join("saves/world/level.dat"),b"new").unwrap();migrate(&src,&dst).unwrap();assert_eq!(fs::read(src.join("saves/world/level.dat")).unwrap(),b"old");assert_eq!(fs::read(dst.join("saves/world/level.dat")).unwrap(),b"new");fs::remove_dir_all(root).unwrap();}}
