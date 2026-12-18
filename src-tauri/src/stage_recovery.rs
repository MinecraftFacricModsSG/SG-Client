//! Recover abandoned launcher staging directories without loading unknown files.
//! Verified cache duplicates can be removed; everything else is preserved in a
//! same-volume, non-loading recovery directory. Never touch worlds/config/logs.
use std::{fs,io::{Read,BufReader},path::{Path,PathBuf},time::Duration};
use sha1::{Digest,Sha1};
pub const DIRECTORIES:[&str;5]=["mods",".active-mods","resourcepacks","shaderpacks","natives"];
const MAX_FILE:u64=128*1024*1024;

pub struct Report{pub recovered:usize,pub duplicates:u64,pub preserved:bool}

fn nonempty(path:&Path)->Result<bool,String>{
 match crate::layout::metadata(path)?{
  None=>Ok(false),
  Some(m)if m.is_dir()=>Ok(fs::read_dir(path).map_err(|_|"No se pudo revisar la carpeta temporal.")?.next().transpose().map_err(|_|"No se pudo revisar la carpeta temporal.")?.is_some()),
  _=>Err("Carpeta temporal de instancia insegura.".into())
 }
}
pub fn pending(root:&Path)->Result<Vec<&'static str>,String>{
 crate::layout::plain_dir(root)?;
 let mut names=Vec::new();
 for name in DIRECTORIES{if nonempty(&root.join(name))?{names.push(name);}}
 Ok(names)
}

fn java_name(name:&str)->bool{
 let name=name.trim().trim_matches('"');
 let name=name.rsplit(['/', '\\']).next().unwrap_or(name);
 ["java","javaw","java.exe","javaw.exe"].iter().any(|s|name.eq_ignore_ascii_case(s))
}

fn parse_processes(text:&str,windows:bool)->Option<bool>{
 let mut found_rows=false;
 for line in text.lines().map(str::trim).filter(|l|!l.is_empty()){
  let name=if windows{
   // tasklist /FO CSV /NH: process name is the first quoted field. Do not
   // interpret a localized informational/error message as a valid inventory.
   let rest=line.strip_prefix('"')?;
   let (name,after)=rest.split_once('"')?;
   if !after.starts_with(','){return None;}
   name
  }else{line};
  found_rows=true;
  if java_name(name){return Some(true);}
 }
 found_rows.then_some(false)
}

// A launcher crash can leave Java alive after the Rust job map is lost.
// Conservative check: if ANY Java process is visible, don't relocate anything.
// No process arguments, tokens, PIDs or command lines are recorded.
pub async fn any_java_running()->Result<bool,String>{
 let mut command={
  #[cfg(windows)]{
   let root=PathBuf::from(std::env::var_os("SystemRoot").ok_or("No se pudo verificar si Java sigue abierto.")?);
   if !root.is_absolute(){return Err("No se pudo verificar si Java sigue abierto.".into());}
   let mut c=tokio::process::Command::new(root.join("System32/tasklist.exe"));c.args(["/FO","CSV","/NH"]).creation_flags(0x08000000);c
  }
  #[cfg(not(windows))]{
   let path=if Path::new("/bin/ps").is_file(){"/bin/ps"}else{"/usr/bin/ps"};
   let mut c=tokio::process::Command::new(path);c.args(["-A","-o","comm="]);c
  }
 };
 command.stdin(std::process::Stdio::null()).kill_on_drop(true);
 let out=tokio::time::timeout(Duration::from_secs(8),command.output()).await.map_err(|_|"No se pudo comprobar si Java sigue abierto.")?.map_err(|_|"No se pudo comprobar si Java sigue abierto.")?;
 if !out.status.success()||out.stdout.len()>4*1024*1024{return Err("No se pudo comprobar si Java sigue abierto.".into());}
 parse_processes(&String::from_utf8_lossy(&out.stdout),cfg!(windows)).ok_or_else(||"No se pudo comprobar si Java sigue abierto.".into())
}

// Root relocation must also avoid another launcher process. The inventory
// contains only executable names and PIDs; never inspect command lines.
fn migration_processes(text:&str,windows:bool,own:u32)->Option<bool>{
 let mut seen_self=false;
 let mut busy=false;
 for line in text.lines().map(str::trim).filter(|l|!l.is_empty()){
  let (pid,name)=if windows{
   let (name,tail)=line.strip_prefix('"')?.split_once('"')?;
   let (pid,_)=tail.strip_prefix(",\"")?.split_once('"')?;
   (pid.parse::<u32>().ok()?,name)
  }else{
   let (pid,name)=line.split_once(char::is_whitespace)?;
   (pid.parse::<u32>().ok()?,name.trim())
  };
  if pid==own{seen_self=true;continue;}
  if migration_name_busy(name){busy=true;}
 }
 seen_self.then_some(busy)
}
fn migration_name_busy(name:&str)->bool{
 let name=name.rsplit(['/', '\\']).next().unwrap_or(name).to_ascii_lowercase();
 java_name(&name)||["sg-client","sg-client.exe","sg-client-native","sg-client-native.exe","sg-client.appimage"].contains(&name.as_str())||name.starts_with("sg-client-")&&name.ends_with(".appimage")
}
// Native Windows process inventory avoids locale-dependent tasklist output,
// startup-time subprocess/runtime reentrancy and an unnecessary console child.
#[cfg(windows)]
pub fn migration_busy()->Result<bool,String>{
 use windows_sys::Win32::{Foundation::{CloseHandle,GetLastError,INVALID_HANDLE_VALUE,ERROR_NO_MORE_FILES},System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot,Process32FirstW,Process32NextW,PROCESSENTRY32W,TH32CS_SNAPPROCESS}};
 let snapshot=unsafe{CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS,0)};
 if snapshot==INVALID_HANDLE_VALUE{return Err("Process inventory unavailable.".into());}
 let result=(||{
  let mut entry:PROCESSENTRY32W=unsafe{std::mem::zeroed()};entry.dwSize=std::mem::size_of::<PROCESSENTRY32W>() as u32;
  let mut seen_self=false;let mut busy=false;
  if unsafe{Process32FirstW(snapshot,&mut entry)}==0{return Err("Process inventory unavailable.".into());}
  loop{
   if entry.th32ProcessID==std::process::id(){seen_self=true;}
   else{let end=entry.szExeFile.iter().position(|&ch|ch==0).unwrap_or(entry.szExeFile.len());let name=String::from_utf16_lossy(&entry.szExeFile[..end]);busy|=migration_name_busy(&name);}
   if unsafe{Process32NextW(snapshot,&mut entry)}==0{
    if unsafe{GetLastError()}!=ERROR_NO_MORE_FILES{return Err("Process inventory unavailable.".into());}break;
   }
  }
  if seen_self{Ok(busy)}else{Err("Process inventory unavailable.".into())}
 })();
 unsafe{CloseHandle(snapshot)};result
}
// The setup callback can run inside an async runtime. Isolate subprocess
// polling in its own runtime/OS thread so startup never nests block_on.
#[cfg(not(windows))]
pub fn migration_busy()->Result<bool,String>{
 std::thread::spawn(||{
  let runtime=tokio::runtime::Builder::new_current_thread().enable_all().build().map_err(|_|"Process inventory unavailable.")?;
  runtime.block_on(async{
   let mut c=tokio::process::Command::new(if Path::new("/bin/ps").is_file(){"/bin/ps"}else{"/usr/bin/ps"});c.args(["-A","-o","pid=","-o","comm="]).stdin(std::process::Stdio::null()).kill_on_drop(true);
   let out=tokio::time::timeout(Duration::from_secs(8),c.output()).await.map_err(|_|"Process inventory timed out.")?.map_err(|_|"Process inventory unavailable.")?;
   if !out.status.success()||out.stdout.len()>4*1024*1024{return Err("Process inventory unavailable.".into());}
   migration_processes(&String::from_utf8_lossy(&out.stdout),false,std::process::id()).ok_or_else(||"Process inventory unavailable.".into())
  })
 }).join().map_err(|_|"Process inventory unavailable.")?
}
fn content_hash(path:&Path,size:u64)->Option<String>{
 let mut file=BufReader::new(fs::File::open(path).ok()?);
 let mut sha=Sha1::new();let mut buf=[0u8;65536];let mut n=0u64;
 loop{let count=file.read(&mut buf).ok()?;if count==0{break;}n=n.checked_add(count as u64)?;if n>size{return None;}sha.update(&buf[..count]);}
 (n==size).then(||hex::encode(sha.finalize()))
}
fn same_bytes(path:&Path,expected:&[u8])->bool{
 let Ok(mut file)=fs::File::open(path)else{return false;};
 let mut buf=[0u8;65536];let mut n=0usize;
 loop{
  let Ok(count)=file.read(&mut buf)else{return false;};
  if count==0{return n==expected.len();}
  let Some(end)=n.checked_add(count)else{return false;};
  if expected.get(n..end)!=Some(&buf[..count]){return false;}n=end;
 }
}

// Only remove a regular file when an authenticated encrypted copy has exactly
// the same bytes. A filename or SHA-1 alone does not establish ownership.
fn duplicate(path:&Path,cache:&Path,key:&[u8])->bool{
 if key.len()!=32||crate::layout::plain_dir(cache).is_err(){return false;}
 let Ok(Some(meta))=crate::layout::metadata(path)else{return false;};
 if !meta.is_file()||meta.len()>MAX_FILE{return false;}
 let Some(hash)=content_hash(path,meta.len())else{return false;};
 let source=cache.join(&hash);
 let Ok(Some(enc))=crate::layout::metadata(&source)else{return false;};
 if !enc.is_file()||enc.len()!=meta.len()+28{return false;}
 let Ok(blob)=fs::read(&source)else{return false;};
 let Ok(plain)=crate::cache_crypto::decrypt(&blob,key)else{return false;};
 if !same_bytes(path,&plain){return false;}
 // Avoid deleting if an external process changed the file during verification.
 let Ok(Some(after))=crate::layout::metadata(path)else{return false;};
 after.is_file()&&after.len()==meta.len()&&after.modified().ok().zip(meta.modified().ok()).is_some_and(|(a,b)|a==b)
}

pub fn recover(root:&Path,cache:&Path,key:&[u8],java_running:bool)->Result<Report,String>{
 let names=pending(root)?;
 if names.is_empty(){return Ok(Report{recovered:0,duplicates:0,preserved:false});}
 if java_running{return Err("Hay un proceso Java abierto. Cierra todos los Minecraft y vuelve a intentar para recuperar los archivos temporales sin perder datos.".into());}
 let holding=root.join(".sg-recovery");
 crate::layout::ensure_dir(&holding)?;
 let dest=holding.join(format!("stage-{:032x}",rand::random::<u128>()));
 fs::create_dir(&dest).map_err(|_|"No se pudo crear la carpeta de recuperación.")?;
 let mut duplicates=0u64;
 for name in &names{
  let from=root.join(name);let to=dest.join(name);
  // Same-volume rename, no traversal of directory contents, no overwrite. If
  // Windows still holds a file open, leave the original in place and retry.
  if !nonempty(&from)?{continue;}
  fs::rename(&from,&to).map_err(|_|"No se pudieron mover los archivos temporales. Cierra Minecraft y cualquier programa que los esté usando; los datos se conservan.")?;
  // Only top-level regular cache duplicates are reclaimed. Extracted packs,
  // unknown files, links and changed content remain in the recovery directory.
  if let Ok(rows)=fs::read_dir(&to){
   for entry in rows.flatten(){
    let p=entry.path();
    if duplicate(&p,cache,key){
     // This is a redundant copy, not the only copy. Never touch encrypted cache.
     if let Ok(Some(m))=crate::layout::metadata(&p){if fs::remove_file(&p).is_ok(){duplicates=duplicates.saturating_add(m.len());}}
    }
   }
  }
  let _=fs::remove_dir(&to); // succeeds only if empty
 }
 let _=fs::remove_dir(&dest);
 let preserved=dest.exists();
 if !preserved{let _=fs::remove_dir(&holding);}
 Ok(Report{recovered:names.len(),duplicates,preserved})
}

#[cfg(test)]mod tests{
 use super::*;
 fn fixture()->PathBuf{
  let p=std::env::temp_dir().canonicalize().unwrap().join(format!("sg-stage-recovery-{:032x}",rand::random::<u128>()));
  fs::create_dir(&p).unwrap();p
 }
 #[test]fn process_inventory_fails_closed(){
  assert_eq!(parse_processes("\"javaw.exe\",\"22\"\n",true),Some(true));
  assert_eq!(parse_processes("\"Explorer.EXE\",\"2\"\n",true),Some(false));
  assert_eq!(parse_processes("ERROR\n",true),None);
  assert_eq!(parse_processes("/opt/java/bin/java\n",false),Some(true));
  assert_eq!(parse_processes("systemd\nFirefox\n",false),Some(false));
  assert_eq!(parse_processes("",false),None);
 }
 #[test]fn root_migration_process_check(){
  assert_eq!(migration_processes("10 sg-client\n20 java\n",false,10),Some(true));
  assert_eq!(migration_processes("10 sg-client\n20 firefox\n",false,10),Some(false));
  assert_eq!(migration_processes("20 firefox\n",false,10),None);
  assert_eq!(migration_processes("\"sg-client.exe\",\"10\"\n\"SG-Client.exe\",\"11\"\n",true,10),Some(true));
 }
 #[test]fn recovery_preserves_unknown_and_worlds_and_reclaims_only_verified_duplicate(){
  let p=fixture();let cache=p.join("cache");fs::create_dir(&cache).unwrap();let key=[8u8;32];
  fs::create_dir(p.join("mods")).unwrap();fs::create_dir(p.join("saves")).unwrap();
  fs::write(p.join("saves/world.dat"),b"world").unwrap();
  let data=b"managed mod";let hash=hex::encode(Sha1::digest(data));
  fs::write(cache.join(&hash),crate::cache_crypto::encrypt(data,&key).unwrap()).unwrap();
  fs::write(p.join("mods").join(format!("{hash}.jar")),data).unwrap();
  fs::write(p.join("mods/user.jar"),b"user data").unwrap();
  assert!(recover(&p,&cache,&key,true).is_err());assert!(p.join("mods/user.jar").exists());
  let r=recover(&p,&cache,&key,false).unwrap();
  assert_eq!(r.recovered,1);assert_eq!(r.duplicates,data.len() as u64);assert!(r.preserved);
  assert!(!p.join("mods").exists());assert_eq!(fs::read(p.join("saves/world.dat")).unwrap(),b"world");
  assert!(cache.join(hash).is_file());
  let dest=fs::read_dir(p.join(".sg-recovery")).unwrap().next().unwrap().unwrap().path();
  assert_eq!(fs::read(dest.join("mods/user.jar")).unwrap(),b"user data");
  assert_eq!(fs::read_dir(dest.join("mods")).unwrap().count(),1);
  fs::remove_dir_all(p).unwrap();
 }
 #[test]fn corrupted_or_wrong_key_copy_is_preserved(){
  let p=fixture();let cache=p.join("cache");fs::create_dir(&cache).unwrap();fs::create_dir(p.join("mods")).unwrap();
  let data=b"old artifact";let hash=hex::encode(Sha1::digest(data));
  fs::write(cache.join(hash),crate::cache_crypto::encrypt(data,&[9u8;32]).unwrap()).unwrap();
  fs::write(p.join("mods/old.jar"),data).unwrap();
  let r=recover(&p,&cache,&[8u8;32],false).unwrap();assert_eq!(r.duplicates,0);assert!(r.preserved);
  fs::remove_dir_all(p).unwrap();
 }
 #[cfg(unix)]#[test]fn refusing_linked_staging_directory_never_touches_target(){
  let p=fixture();let outside=fixture();fs::write(outside.join("original.jar"),b"keep").unwrap();
  std::os::unix::fs::symlink(&outside,p.join("mods")).unwrap();
  assert!(recover(&p,&p.join("cache"),&[],false).is_err());
  assert_eq!(fs::read(outside.join("original.jar")).unwrap(),b"keep");
  fs::remove_dir_all(p).unwrap();fs::remove_dir_all(outside).unwrap();
 }
}
