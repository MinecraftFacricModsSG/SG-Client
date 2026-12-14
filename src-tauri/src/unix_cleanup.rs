//! Retire only the user-owned Electron application observed by the signed bridge.
//! The first ordinary authenticated native launch replaces its path with a
//! redirect and retains a rollback copy. A later authenticated process purges it.
use std::{fs, io::{Read,Write}, path::{Path,PathBuf}, os::unix::{fs::{MetadataExt,OpenOptionsExt,PermissionsExt,symlink}}, sync::atomic::{AtomicBool,Ordering}};
use serde::{Deserialize,Serialize};
use sha2::{Digest,Sha256};
type R<T> = Result<T,String>;
static ONCE:AtomicBool=AtomicBool::new(false);
#[derive(Deserialize,Serialize)]
#[serde(rename_all="camelCase")]
struct Plan { platform:String,source:PathBuf,device:String,inode:String,sha256:String,legacy_version:String,version:String,pid:u32 }
#[derive(Deserialize,Serialize)]
struct Retired { pid:u32, device:String,inode:String }
fn error(s:&str)->String{s.into()}
fn io<T>(r:std::io::Result<T>)->R<T>{r.map_err(|e|e.to_string())}
fn uid()->u32{unsafe{libc::geteuid()}}
fn version(s:&str,major:&str)->bool{let mut x=s.split('.');x.next()==Some(major)&&x.next().is_some_and(|p|!p.is_empty()&&p.bytes().all(|b|b.is_ascii_digit()))&&x.next().is_some_and(|p|!p.is_empty()&&p.bytes().all(|b|b.is_ascii_digit()))&&x.next().is_none()}
fn eligible(p:&Path,home:&Path,mac:bool)->bool{
 let Some(parent)=p.parent() else{return false};let Some(name)=p.file_name().and_then(|s|s.to_str())else{return false};
 if !p.is_absolute()||p.to_string_lossy().chars().any(|c|matches!(c,'\r'|'\n'|'\0'))||p.components().any(|c|matches!(c,std::path::Component::ParentDir|std::path::Component::CurDir)){return false;}
 let allowed=["Applications","Downloads","Desktop"].iter().any(|d|parent==home.join(d))||(!mac&&(parent==home||parent==home.join(".local/bin")));
 allowed&&if mac{name=="SG-Client.app"}else{name=="SG-Client.AppImage"||name.strip_prefix("SG-Client-").and_then(|s|s.strip_suffix(".AppImage")).is_some_and(|s|version(s,"1"))}
}
fn exists(p:&Path)->R<bool>{match fs::symlink_metadata(p){Ok(_)=>Ok(true),Err(e) if e.kind()==std::io::ErrorKind::NotFound=>Ok(false),Err(e)=>Err(e.to_string())}}
fn plain(p:&Path,home:&Path)->R<fs::Metadata>{
 if !p.starts_with(home)||io(fs::canonicalize(p))?!=p{return Err(error("path alias or outside home"));}
 let meta=io(fs::symlink_metadata(p))?;let mut cur=p;
 loop{let m=io(fs::symlink_metadata(cur))?;if m.file_type().is_symlink()||m.uid()!=uid()||m.mode()&0o022!=0{return Err(error("non-private or foreign-owned path"));}if cur==home{break;}cur=cur.parent().ok_or("invalid parent")?;}
 Ok(meta)
}
fn read_json<T:serde::de::DeserializeOwned>(p:&Path,home:&Path)->R<T>{let m=plain(p,home)?;if !m.is_file()||m.len()>16384{return Err(error("invalid cleanup record"));}serde_json::from_slice(&io(fs::read(p))?).map_err(|e|e.to_string())}
fn write_new<T:Serialize>(p:&Path,value:&T)->R<()> {
 let bytes=serde_json::to_vec(value).map_err(|e|e.to_string())?;let tmp=p.with_extension(format!("part-{:032x}",rand::random::<u128>()));
 let result=(||{let mut f=io(fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&tmp))?;io(f.write_all(&bytes))?;io(f.sync_all())?;io(fs::hard_link(&tmp,p))?;Ok(())})();let _=fs::remove_file(tmp);result
}
fn digest(p:&Path,home:&Path)->R<String>{let m=plain(p,home)?;if !m.is_file()||m.len()>512*1024*1024{return Err(error("invalid legacy binary"));}let mut f=io(fs::File::open(p))?;let mut h=Sha256::new();let mut buf=[0u8;65536];loop{let n=io(f.read(&mut buf))?;if n==0{break;}h.update(&buf[..n]);}Ok(hex::encode(h.finalize()))}
fn old_identity(p:&Path,plan:&Plan,home:&Path,mac:bool)->R<()> {
 let m=plain(p,home)?;if m.dev().to_string()!=plan.device||m.ino().to_string()!=plan.inode||(if mac{!m.is_dir()}else{!m.is_file()}){return Err(error("legacy installation changed"));}
 let binary=if mac{
  let plist=p.join("Contents/Info.plist");plain(&plist,home)?;let out=io(std::process::Command::new("/usr/libexec/PlistBuddy").args(["-c","Print :CFBundleIdentifier"]).arg(&plist).output())?;
  if !out.status.success()||String::from_utf8_lossy(&out.stdout).trim()!="com.carlitossg.sgclient"||!plain(&p.join("Contents/Resources/app.asar"),home)?.is_file(){return Err(error("not the original Electron bundle"));}p.join("Contents/MacOS/SG-Client")
 }else{let mut f=io(fs::File::open(p))?;let mut b=[0u8;11];io(f.read_exact(&mut b))?;if b[..4]!=[0x7f,0x45,0x4c,0x46]||b[8..]!=[0x41,0x49,0x02]{return Err(error("not an AppImage"));}p.to_path_buf()};
 if digest(&binary,home)?!=plan.sha256{return Err(error("legacy executable checksum changed"));}Ok(())
}
fn pid_alive(pid:u32)->bool{if pid==0||pid>i32::MAX as u32{return true;}let r=unsafe{libc::kill(pid as i32,0)};r==0||std::io::Error::last_os_error().raw_os_error()!=Some(libc::ESRCH)}
fn no_legacy_process(plan:&Plan,backup:&Path,root:&Path,mac:bool)->R<()> {
 if pid_alive(plan.pid)||exists(&root.join("unix-bridge.lock"))?{return Err(error("Electron bridge still active"));}
 let ps=if mac{"/bin/ps"}else{"/usr/bin/ps"};let out=io(std::process::Command::new(ps).args(["-axo","pid=,command="]).output())?;
 if !out.status.success(){return Err(error("cannot inspect running processes"));}
 let src=plan.source.to_string_lossy();let old=backup.to_string_lossy();
 for line in String::from_utf8_lossy(&out.stdout).lines(){let line=line.trim_start();let Some((pid,cmd))=line.split_once(char::is_whitespace)else{continue;};if pid.parse::<u32>().ok()==Some(std::process::id()){continue;}let low=cmd.to_ascii_lowercase();let native_mount=std::env::var("APPDIR").ok().is_some_and(|p|!p.is_empty()&&cmd.contains(p.as_str()));if cmd.contains(src.as_ref())||cmd.contains(old.as_ref())||(mac&&low.contains("sg-client helper"))||(!mac&&!native_mount&&low.contains("/.mount_")&&(low.contains("sg-client")||low.contains("sg-cli"))){return Err(error("legacy process may be running"));}}
 Ok(())
}
fn shell_quote(p:&Path)->R<String>{let s=p.to_str().ok_or("invalid launcher path")?;if s.contains('\n')||s.contains('\r'){return Err(error("invalid launcher path"));}Ok(format!("'{}'",s.replace('\'',"'\"'\"'")))}
fn wrapper(native:&Path)->R<String>{Ok(format!("#!/bin/sh\n# SG-Client native migration redirect\nexec {}\n",shell_quote(native)?))}
fn redirect_matches(source:&Path,native:&Path,mac:bool)->R<bool>{
 if !exists(source)?{return Ok(false);}let m=io(fs::symlink_metadata(source))?;
 if m.uid()!=uid(){return Ok(false);}if mac{Ok(m.file_type().is_symlink()&&io(fs::read_link(source))?==native)}else{Ok(m.is_file()&&!m.file_type().is_symlink()&&m.len()<8192&&m.mode()&0o100!=0&&io(fs::read(source))?==wrapper(native)?.as_bytes())}
}
fn install_redirect(source:&Path,native:&Path,mac:bool)->R<()> {
 if mac{return io(symlink(native,source));}
 let temp=source.with_extension(format!("redirect-{:032x}",rand::random::<u128>()));
 let result=(||{let mut f=io(fs::OpenOptions::new().write(true).create_new(true).mode(0o700).open(&temp))?;io(f.write_all(wrapper(native)?.as_bytes()))?;io(f.sync_all())?;io(fs::hard_link(&temp,source))?;Ok(())})();let _=fs::remove_file(temp);result
}
fn retire_with<F:FnOnce()->R<()>>(source:&Path,backup:&Path,redirect:F)->R<()> {
 io(fs::rename(source,backup))?;
 if let Err(e)=redirect(){if !exists(source)?{io(fs::rename(backup,source))?;}return Err(e);}Ok(())
}
fn safe_tree(p:&Path,device:u64,allow_links:bool)->R<()> {
 let m=io(fs::symlink_metadata(p))?;if m.uid()!=uid()||m.dev()!=device{return Err(error("foreign-owned or mounted item"));}
 if m.file_type().is_symlink(){return if allow_links{Ok(())}else{Err(error("cache link refused"))};}
 if m.is_dir(){for x in io(fs::read_dir(p))?{safe_tree(&io(x)?.path(),device,allow_links)?;}}else if !m.is_file(){return Err(error("special file refused"));}Ok(())
}
fn remove_cache(p:&Path,home:&Path)->R<()> {if !exists(p)?{return Ok(());}let m=plain(p,home)?;if !m.is_dir(){return Err(error("unexpected cache type"));}safe_tree(p,m.dev(),false)?;io(fs::remove_dir_all(p))}
fn note(root:&Path,s:&str){if let Ok(mut f)=fs::OpenOptions::new().create(true).append(true).mode(0o600).custom_flags(libc::O_NOFOLLOW).open(root.join("electron-cleanup.log")){let _=writeln!(f,"Unix cleanup: {}",s);}}
fn native_path(home:&Path,mac:bool)->R<PathBuf>{
 let native=if mac{home.join("Applications/SG-Client Native/SG-Client.app")}else{home.join(".local/share/SG-Client Native/SG-Client.AppImage")};
 let expected=if mac{native.join("Contents/MacOS/sg-client")}else{native.clone()};plain(&expected,home)?;
 let actual=if mac{io(std::env::current_exe())?}else{std::env::var_os("APPIMAGE").map(PathBuf::from).ok_or("not an AppImage installation")?};
 if io(fs::canonicalize(actual))?!=expected{return Err(error("unexpected native launcher location"));}Ok(native)
}
fn run(root:&Path)->R<bool>{
 let home=dirs::home_dir().ok_or("home unavailable")?;if uid()==0{return Err(error("root cleanup refused"));}plain(root,&home)?;
 let complete=root.join("electron-cleanup-complete.json");if exists(&complete)?{note(root,"already completed");return Ok(false);}
 let plan_path=root.join("unix-electron-cleanup.json");if !exists(&plan_path)?{note(root,"no eligible legacy application; preserved");return Ok(false);}
 let plan:Plan=read_json(&plan_path,&home)?;let mac=cfg!(target_os="macos");
 if plan.platform!=(if mac{"darwin"}else{"linux"})||!version(&plan.version,"2")||!version(&plan.legacy_version,"1")||plan.inode.parse::<u64>().is_err()||plan.device.parse::<u64>().is_err()||plan.sha256.len()!=64||!plan.sha256.bytes().all(|b|b.is_ascii_hexdigit())||!eligible(&plan.source,&home,mac){return Err(error("invalid legacy provenance"));}
 let migration:serde_json::Value=read_json(&root.join("bridge-complete.json"),&home)?;if migration["version"].as_str()!=Some(plan.version.as_str())||migration["completedAt"].as_u64().unwrap_or(0)==0{return Err(error("migration confirmation missing"));}
 let native=native_path(&home,mac)?;let parent=plan.source.parent().ok_or("invalid source")?;plain(parent,&home)?;
 let holding=parent.join(format!(".sg-client-electron-retired-{}",plan.inode));let backup=holding.join(plan.source.file_name().ok_or("invalid source name")?);let phase=root.join("unix-electron-retired.json");
 no_legacy_process(&plan,&backup,root,mac)?;
 if exists(&phase)?{
  let state:Retired=read_json(&phase,&home)?;if state.device!=plan.device||state.inode!=plan.inode||!redirect_matches(&plan.source,&native,mac)?{return Err(error("retired installation record changed"));}
  if state.pid==std::process::id(){return Ok(false);}
  if exists(&backup)?{old_identity(&backup,&plan,&home,mac)?;let m=plain(&backup,&home)?;safe_tree(&backup,m.dev(),mac)?;if mac{io(fs::remove_dir_all(&backup))?;}else{io(fs::remove_file(&backup))?;}}
  if exists(&holding)?{plain(&holding,&home)?;io(fs::remove_dir(&holding))?;}
  if let Some(cache)=dirs::cache_dir(){remove_cache(&cache.join("sg-client-updater"),&home)?;if mac{remove_cache(&cache.join("com.carlitossg.sgclient.ShipIt"),&home)?;}}
  if let Some(config)=dirs::config_dir(){for name in ["Cache","Code Cache","GPUCache"]{remove_cache(&config.join("SG-Client").join(name),&home)?;}}
  write_new(&complete,&serde_json::json!({"version":env!("CARGO_PKG_VERSION"),"completed":true,"platform":plan.platform}))?;note(root,"Electron and eligible caches removed; account and game files preserved");return Ok(true);
 }
 if !exists(&holding)?{let mut b=fs::DirBuilder::new();use std::os::unix::fs::DirBuilderExt;b.mode(0o700);io(b.create(&holding))?;}plain(&holding,&home)?;
 if exists(&backup)?{old_identity(&backup,&plan,&home,mac)?;if !redirect_matches(&plan.source,&native,mac)?{if exists(&plan.source)?{return Err(error("original path occupied"));}install_redirect(&plan.source,&native,mac)?;}}
 else{
  old_identity(&plan.source,&plan,&home,mac)?;no_legacy_process(&plan,&backup,root,mac)?;retire_with(&plan.source,&backup,||install_redirect(&plan.source,&native,mac))?;
 }
 if !redirect_matches(&plan.source,&native,mac)?{return Err(error("redirect validation failed"));}
 write_new(&phase,&Retired{pid:std::process::id(),device:plan.device,inode:plan.inode})?;note(root,"legacy application retired; redirect installed; rollback retained until next authenticated native start");Ok(false)
}
#[cfg(target_os="macos")]
fn shared_bundle_identity(source:&Path)->R<(u64,u64,String)>{
 // This is the only global path eligible for recovery. Never follow aliases.
 if source!=Path::new("/Applications/SG-Client.app")||io(fs::canonicalize(source))?!=source{return Err(error("unexpected shared legacy location"));}
 let m=io(fs::symlink_metadata(source))?;
 if !m.is_dir()||m.file_type().is_symlink()||m.uid()!=uid(){return Err(error("shared Electron bundle is not owned by current user"));}
 let check=|relative:&str|->R<PathBuf>{
  let p=source.join(relative);
  if io(fs::canonicalize(&p))?!=p{return Err(error("legacy bundle path alias"));}
  let st=io(fs::symlink_metadata(&p))?;
  if !st.is_file()||st.uid()!=uid(){return Err(error("unexpected legacy bundle file"));}
  Ok(p)
 };
 let plist=check("Contents/Info.plist")?;
 let field=|key:&str|->R<String>{
  let out=io(std::process::Command::new("/usr/libexec/PlistBuddy").args(["-c",key]).arg(&plist).output())?;
  if !out.status.success(){return Err(error("invalid legacy bundle metadata"));}
  Ok(String::from_utf8_lossy(&out.stdout).trim().to_owned())
 };
 if field("Print :CFBundleIdentifier")?!="com.carlitossg.sgclient"{return Err(error("not the Electron launcher"));}
 let v=field("Print :CFBundleShortVersionString")?;
 if !version(&v,"1"){return Err(error("not a legacy launcher version"));}
 check("Contents/Resources/app.asar")?;check("Contents/MacOS/SG-Client")?;
 Ok((m.dev(),m.ino(),v))
}
#[cfg(target_os="macos")]
fn shared_legacy_idle(root:&Path,source:&Path)->R<()>{
 if exists(&root.join("unix-bridge.lock"))?{return Err(error("Electron bridge still active"));}
 let out=io(std::process::Command::new("/bin/ps").args(["-axo","pid=,command="]).output())?;
 if !out.status.success(){return Err(error("cannot inspect running processes"));}
 for line in String::from_utf8_lossy(&out.stdout).lines(){
  let Some((pid,cmd))=line.trim_start().split_once(char::is_whitespace)else{continue;};
  if pid.parse::<u32>().ok()==Some(std::process::id()){continue;}
  if cmd.contains(source.to_string_lossy().as_ref())||cmd.to_ascii_lowercase().contains("sg-client helper"){return Err(error("legacy process may be running"));}
 }
 Ok(())
}
#[cfg(target_os="macos")]
pub fn recover_shared_mac(root:&Path,app:&tauri::AppHandle)->R<Option<bool>>{
 use tauri_plugin_dialog::{DialogExt,MessageDialogButtons};
 let source=Path::new("/Applications/SG-Client.app");
 // Existing provenance follows the original cleanup protocol; do not override it.
 if exists(&root.join("unix-electron-cleanup.json"))?||exists(&root.join("electron-cleanup-complete.json"))?||!exists(source)?{return Ok(None);}
 let home=dirs::home_dir().ok_or("home unavailable")?;
 if uid()==0{return Err(error("root cleanup refused"));}
 plain(root,&home)?;
 let migration:serde_json::Value=read_json(&root.join("bridge-complete.json"),&home)?;
 if !migration["version"].as_str().is_some_and(|v|version(v,"2"))||migration["completedAt"].as_u64().unwrap_or(0)==0{return Err(error("migration confirmation missing"));}
 native_path(&home,true)?;
 let id=match shared_bundle_identity(source){Ok(v)=>v,Err(e)=>{note(root,&format!("shared legacy preserved: {}",e));return Ok(Some(false));}};
 if let Err(e)=shared_legacy_idle(root,source){note(root,&format!("shared legacy deferred: {}",e));return Ok(Some(false));}
 let yes=app.dialog().message("Your new SG-Client is authenticated and the previous Electron launcher is still installed in /Applications. Move only the old application to the Trash? This may affect other Mac users who use that app. Your Minecraft worlds, accounts and settings will be preserved.").title("SG-Client — finish migration").buttons(MessageDialogButtons::OkCancelCustom("Move to Trash".into(),"Keep old app".into())).blocking_show();
 if !yes{note(root,"shared legacy cleanup declined");return Ok(Some(false));}
 // Revalidate after the confirmation. Move reversibly; never recursively delete a shared bundle or request elevation.
 if shared_bundle_identity(source)?!=id{return Err(error("shared legacy bundle changed"));}
 shared_legacy_idle(root,source)?;
 let trash=home.join(".Trash");let meta=plain(&trash,&home)?;
 if !meta.is_dir()||meta.dev()!=id.0{return Err(error("Trash unavailable on the same volume; old application preserved"));}
 let destination=trash.join(format!("SG-Client Electron {}-{:032x}.app",id.2,rand::random::<u128>()));
 if exists(&destination)?{return Err(error("Trash destination occupied"));}
 if let Err(e)=fs::rename(source,&destination){
  note(root,&format!("shared legacy move deferred: {}",e));
  app.dialog().message("macOS did not allow the old application to be moved automatically. You can move /Applications/SG-Client.app to the Trash in Finder. Keep the new launcher in your personal Applications folder.").title("SG-Client — migration").blocking_show();
  return Ok(Some(false));
 }
 note(root,"shared Electron application moved to Trash; account and game files preserved");
 Ok(Some(true))
}
pub fn cleanup(root:&Path)->R<bool>{if ONCE.swap(true,Ordering::AcqRel){return Ok(false);}match run(root){Ok(v)=>Ok(v),Err(e)=>{note(root,&format!("deferred: {}",e));Err(e)}}}
#[cfg(test)]mod tests{
 use super::*;
 #[test]fn only_known_user_installations(){let h=Path::new("/home/player");assert!(eligible(&h.join("Downloads/SG-Client.AppImage"),h,false));assert!(eligible(&h.join("Applications/SG-Client.app"),h,true));assert!(!eligible(Path::new("/Applications/SG-Client.app"),h,true));assert!(!eligible(&h.join(".local/share/SG-Client Native/SG-Client.AppImage"),h,false));assert!(!eligible(&h.join("Downloads/other.AppImage"),h,false));}
 fn fixture()->PathBuf{let p=std::env::temp_dir().join(format!("sg-cleanup-test-{:032x}",rand::random::<u128>()));fs::create_dir(&p).unwrap();p}
 #[test]fn failed_redirect_restores_original(){let p=fixture();let old=p.join("old");let backup=p.join("backup");fs::write(&old,b"legacy").unwrap();assert!(retire_with(&old,&backup,||Err("simulated failure".into())).is_err());assert_eq!(fs::read(&old).unwrap(),b"legacy");assert!(!backup.exists());fs::remove_dir_all(p).unwrap();}
 #[test]fn redirect_never_overwrites_existing_file(){let p=fixture();let old=p.join("old");let native=p.join("native");fs::write(&old,b"keep").unwrap();assert!(install_redirect(&old,&native,false).is_err());assert_eq!(fs::read(&old).unwrap(),b"keep");fs::remove_file(&old).unwrap();install_redirect(&old,&native,false).unwrap();assert!(redirect_matches(&old,&native,false).unwrap());fs::remove_dir_all(p).unwrap();}
 #[test]fn cache_symlink_refused_and_bundle_symlink_not_followed(){let p=fixture();let tree=p.join("cache");fs::create_dir(&tree).unwrap();let other=p.join("keep");fs::write(&other,b"keep").unwrap();symlink(&other,tree.join("link")).unwrap();let dev=fs::symlink_metadata(&tree).unwrap().dev();assert!(safe_tree(&tree,dev,false).is_err());assert!(safe_tree(&tree,dev,true).is_ok());fs::remove_dir_all(&tree).unwrap();assert_eq!(fs::read(&other).unwrap(),b"keep");fs::remove_dir_all(p).unwrap();}
 #[test]fn redirect_escapes_shell_metacharacters(){assert_eq!(wrapper(Path::new("/home/a'b/SG-Client.AppImage")).unwrap(),"#!/bin/sh\n# SG-Client native migration redirect\nexec '/home/a'\"'\"'b/SG-Client.AppImage'\n");}
}
