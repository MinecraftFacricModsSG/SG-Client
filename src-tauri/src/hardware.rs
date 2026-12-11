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
#[cfg(not(all(windows,target_arch="x86_64")))]
pub fn candidate()->Result<String,String>{Err("La identidad nativa se está validando en Windows x64.".into())}
#[tauri::command]
pub fn hardware_compatibility()->Result<serde_json::Value,String>{
 let v=crate::vault::load()?;let actual=candidate()?;
 // Return only equality, never a fingerprint, host name, MAC or credentials.
 Ok(serde_json::json!({"matches":actual==v.hwid,"algorithm":"electron-compatible-windows-x64"}))
}
#[cfg(test)]
mod tests{
 use super::*;
 #[test]fn fingerprint_is_deterministic(){assert_eq!(fingerprint("PC","CPU","00:11:22:33:44:55"),hex::encode(Sha256::digest(b"PC|win32|x64|CPU|00:11:22:33:44:55")));}
}
