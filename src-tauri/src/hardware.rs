//! Native compatibility candidate for the original Electron hardware hash.
//! Existing installations always keep their migrated identity. This candidate
//! is used for first login only on a clean installation. Existing vaults are never replaced.
use sha2::{Digest,Sha256};
fn fingerprint(host:&str,cpu:&str,mac:&str)->String{
 hex::encode(Sha256::digest(format!("{host}|win32|x64|{cpu}|{mac}").as_bytes()))
}
#[cfg(all(windows,target_arch="x86_64"))]
pub fn candidate()->Result<String,String>{
 use windows_sys::Win32::{
  Networking::WinSock::{WSAStartup,WSACleanup,WSADATA,GetHostNameW,AF_UNSPEC},
  NetworkManagement::IpHelper::{GetAdaptersAddresses,IP_ADAPTER_ADDRESSES_LH,GAA_FLAG_SKIP_ANYCAST,GAA_FLAG_SKIP_MULTICAST,GAA_FLAG_SKIP_DNS_SERVER},
  System::Registry::{RegGetValueW,HKEY_LOCAL_MACHINE,RRF_RT_REG_SZ},
 };
 use std::ptr::{null,null_mut};
 fn wide(s:&str)->Vec<u16>{s.encode_utf16().chain(Some(0)).collect()}
 fn string(b:&[u16])->Result<String,String>{String::from_utf16(&b[..b.iter().position(|v|*v==0).unwrap_or(b.len())]).map_err(|_|"Identidad de equipo no disponible.".into())}
 let host=unsafe{
  let mut data:WSADATA=std::mem::zeroed();
  if WSAStartup(0x202,&mut data)!=0{return Err("No se pudo identificar el equipo.".into());}
  let mut buf=[0u16;256];let status=GetHostNameW(buf.as_mut_ptr(),buf.len() as i32);WSACleanup();
  if status!=0{return Err("No se pudo identificar el equipo.".into());}string(&buf)?
 };
 let cpu=unsafe{
  let mut buf=[0u16;512];let mut size=(buf.len()*2) as u32;
  let key=wide(r"HARDWARE\DESCRIPTION\System\CentralProcessor\0");let value=wide("ProcessorNameString");
  let status=RegGetValueW(HKEY_LOCAL_MACHINE,key.as_ptr(),value.as_ptr(),RRF_RT_REG_SZ,null_mut(),buf.as_mut_ptr().cast(),&mut size);
  if status!=0{return Err("No se pudo identificar el procesador.".into());}string(&buf)?
 };
 let mac=unsafe{
  let mut size=15*1024u32;let mut result=None;
  for _ in 0..4{
   if size==0||size>1024*1024{return Err("Lista de adaptadores inválida.".into());}
   // Use aligned storage for the linked records returned by the Windows API.
   let mut buf=vec![0u64;(size as usize).div_ceil(8)];
   let first=buf.as_mut_ptr().cast::<IP_ADAPTER_ADDRESSES_LH>();
   let status=GetAdaptersAddresses(AF_UNSPEC as u32,GAA_FLAG_SKIP_ANYCAST|GAA_FLAG_SKIP_MULTICAST|GAA_FLAG_SKIP_DNS_SERVER,null(),first,&mut size);
   if status==111{continue;}
   if status==232{result=Some(String::new());break;}
   if status!=0{return Err("No se pudo identificar la red.".into());}
   let mut p=first;
   let mut selected=String::new();
   while !p.is_null(){
    let a=&*p;
    // Same selection as the legacy libuv/Node path: active, non-loopback,
    // unicast address present, six-byte nonzero MAC, in adapter order.
    if a.OperStatus==1&&a.IfType!=24&&!a.FirstUnicastAddress.is_null()&&a.PhysicalAddressLength==6&&a.PhysicalAddress[..6].iter().any(|b|*b!=0){
     selected=a.PhysicalAddress[..6].iter().map(|b|format!("{b:02x}")).collect::<Vec<_>>().join(":");break;
    }
    p=a.Next;
   }
   result=Some(selected);break;
  }
  result.ok_or("No se pudo identificar la red.")?
 };
 if host.is_empty()||cpu.is_empty(){return Err("Identidad de equipo incompleta.".into());}
 Ok(fingerprint(&host,&cpu,&mac))
}
// Match the legacy Node ordering: first non-loopback IPv4/IPv6 interface
// with a nonzero six-byte MAC. The migration itself imports the existing hash.
#[cfg(any(target_os="linux",target_os="macos"))]
pub fn candidate()->Result<String,String>{
 use std::{ffi::CStr,collections::HashMap};
 if crate::platform::Platform::current().is_none(){return Err("Arquitectura no admitida.".into());}
 let host=unsafe{
  let mut b=[0 as libc::c_char;256];
  if libc::gethostname(b.as_mut_ptr(),b.len())!=0||b[255]!=0{return Err("No se pudo identificar el equipo.".into());}
  CStr::from_ptr(b.as_ptr()).to_str().map_err(|_|"Nombre del equipo inválido.")?.to_owned()
 };
 #[cfg(target_os="linux")]
 let cpu=std::fs::read_to_string("/proc/cpuinfo").map_err(|_|"No se pudo identificar el procesador.")?.lines().find_map(|l|{let(k,v)=l.split_once(':')?;(k.trim()=="model name").then(||v.trim().to_owned())}).ok_or("Modelo de procesador no disponible.")?;
 #[cfg(target_os="macos")]
 let cpu={let output=std::process::Command::new("/usr/sbin/sysctl").args(["-n","machdep.cpu.brand_string"]).output().map_err(|_|"No se pudo identificar el procesador.")?;
  if !output.status.success(){return Err("Modelo de procesador no disponible.".into());}String::from_utf8(output.stdout).map_err(|_|"Modelo de procesador inválido.")?.trim().to_owned()};
 if host.is_empty()||cpu.is_empty(){return Err("Identidad de equipo incompleta.".into());}
 let mac=unsafe{
  struct Interfaces(*mut libc::ifaddrs);impl Drop for Interfaces{fn drop(&mut self){unsafe{libc::freeifaddrs(self.0)}}}
  let mut ptr=std::ptr::null_mut();if libc::getifaddrs(&mut ptr)!=0{return Err("Adaptadores de red no disponibles.".into());}let _guard=Interfaces(ptr);
  let mut order=Vec::<Vec<u8>>::new();let mut addresses=HashMap::<Vec<u8>,[u8;6]>::new();
  while !ptr.is_null(){let a=&*ptr;ptr=a.ifa_next;
   if a.ifa_name.is_null()||a.ifa_addr.is_null(){continue;}let flags=a.ifa_flags;
   if flags&(libc::IFF_UP as u32)==0||flags&(libc::IFF_RUNNING as u32)==0||flags&(libc::IFF_LOOPBACK as u32)!=0{continue;}
   let name=CStr::from_ptr(a.ifa_name).to_bytes().to_vec();let family=(*a.ifa_addr).sa_family as i32;
   if family==libc::AF_INET||family==libc::AF_INET6{if !order.contains(&name){order.push(name.clone());}}
   #[cfg(target_os="linux")]
   if family==libc::AF_PACKET{let link=&*a.ifa_addr.cast::<libc::sockaddr_ll>();if link.sll_halen==6{let mut mac=[0;6];mac.copy_from_slice(&link.sll_addr[..6]);addresses.insert(name,mac);}}
   #[cfg(target_os="macos")]
   if family==libc::AF_LINK{let link=&*a.ifa_addr.cast::<libc::sockaddr_dl>();let start=link.sdl_nlen as usize;if link.sdl_alen==6&&start+6<=link.sdl_data.len(){let mut mac=[0;6];for (i,b) in mac.iter_mut().enumerate(){*b=link.sdl_data[start+i] as u8;}addresses.insert(name,mac);}}
  }
  order.iter().find_map(|n|addresses.get(n).filter(|a|a.iter().any(|b|*b!=0))).map(|a|a.iter().map(|b|format!("{b:02x}")).collect::<Vec<_>>().join(":")).unwrap_or_default()
 };
 let os=if cfg!(target_os="macos"){"darwin"}else{"linux"};let arch=if cfg!(target_arch="aarch64"){"arm64"}else{"x64"};
 Ok(hex::encode(Sha256::digest(format!("{host}|{os}|{arch}|{cpu}|{mac}").as_bytes())))
}
#[cfg(not(any(all(windows,target_arch="x86_64"),target_os="macos",target_os="linux")))]
pub fn candidate()->Result<String,String>{Err("Identidad nativa no disponible.".into())}
#[tauri::command]
pub fn hardware_compatibility()->Result<serde_json::Value,String>{
 let v=crate::vault::load()?;let actual=candidate()?;
 // Return only equality, never a fingerprint, host name, MAC or credentials.
 Ok(serde_json::json!({"matches":actual==v.hwid,"algorithm":"electron-compatible-candidate"}))
}
#[cfg(test)]
mod tests{
 use super::*;
 #[cfg(any(target_os="macos",target_os="linux"))]
 #[test]fn matches_legacy_node_when_requested(){if let Ok(expected)=std::env::var("SG_EXPECTED_HWID"){assert!(candidate().is_ok_and(|h|h==expected),"Native hardware ID differs from legacy Node; do not distribute");}}
 #[test]fn fingerprint_is_deterministic(){assert_eq!(fingerprint("PC","CPU","00:11:22:33:44:55"),hex::encode(Sha256::digest(b"PC|win32|x64|CPU|00:11:22:33:44:55")));}
}
