use serde::{Deserialize,Serialize};
use std::{fs, path::PathBuf};

#[derive(Clone,Serialize,Deserialize)]
pub struct Profile { pub id:String, pub name:String }
#[derive(Clone,Serialize,Deserialize)]
#[serde(rename_all="camelCase")]
pub struct Account { pub profile:Profile, pub refresh_token:String }
#[derive(Clone,Serialize,Deserialize)]
#[serde(rename_all="camelCase")]
pub struct Vault { pub version:u32, pub hwid:String, pub active_id:Option<String>, pub accounts:Vec<Account> }

pub fn root()->Result<PathBuf,String>{
    dirs::config_dir().map(|p|p.join(if env!("CARGO_PKG_VERSION").contains('-'){"SG-Client-Native-Preview"}else{"SG-Client-Native"})).ok_or("No se encontró AppData.".into())
}
fn file()->Result<PathBuf,String>{Ok(root()?.join("native-vault.bin"))}
pub fn valid_id(id:&str)->bool{id.len()==32 && id.bytes().all(|b|b.is_ascii_hexdigit())}
pub fn valid_hwid(id:&str)->bool{id.len()==64 && id.bytes().all(|b|b.is_ascii_hexdigit())}
pub fn validate(v:&Vault)->Result<(),String>{
    if v.version!=1 || !valid_hwid(&v.hwid) || v.accounts.len()>32 || v.accounts.iter().any(|a|!valid_id(&a.profile.id)||a.profile.name.is_empty()||a.refresh_token.is_empty()) {
        return Err("Datos de migración inválidos.".into());
    }
    if v.active_id.as_ref().is_some_and(|id|!v.accounts.iter().any(|a|&a.profile.id==id)){return Err("Cuenta activa inválida.".into());}
    let mut ids=std::collections::HashSet::new();
    if v.accounts.iter().any(|a|!ids.insert(&a.profile.id)){return Err("Cuentas duplicadas.".into());}
    Ok(())
}

#[cfg(windows)]
fn crypt(bytes:&[u8],protect:bool)->Result<Vec<u8>,String>{
    use windows_sys::Win32::{Foundation::LocalFree,Security::Cryptography::{CRYPT_INTEGER_BLOB,CRYPTPROTECT_UI_FORBIDDEN,CryptProtectData,CryptUnprotectData}};
    use std::ptr::{null,null_mut};
    if bytes.is_empty()||bytes.len()>2*1024*1024{return Err("Tamaño de credencial inválido.".into());}
    let input=CRYPT_INTEGER_BLOB{cbData:bytes.len() as u32,pbData:bytes.as_ptr().cast_mut()};
    let mut out=CRYPT_INTEGER_BLOB{cbData:0,pbData:null_mut()};
    // DPAPI current user; no interactive prompts or machine-wide scope.
    let ok=unsafe{if protect{CryptProtectData(&input,null(),null(),null_mut(),null(),CRYPTPROTECT_UI_FORBIDDEN,&mut out)}
        else{CryptUnprotectData(&input,null_mut(),null(),null_mut(),null(),CRYPTPROTECT_UI_FORBIDDEN,&mut out)}};
    if ok==0||out.pbData.is_null(){return Err("Windows no pudo proteger o recuperar la sesión.".into());}
    let result=unsafe{let s=std::slice::from_raw_parts(out.pbData,out.cbData as usize).to_vec();std::ptr::write_bytes(out.pbData,0,out.cbData as usize);LocalFree(out.pbData.cast());s};
    Ok(result)
}
#[cfg(not(windows))]
fn crypt(_bytes:&[u8],_protect:bool)->Result<Vec<u8>,String>{Err("La migración de credenciales de esta alpha es solo para Windows.".into())}

pub fn load()->Result<Vault,String>{
    let bytes=fs::read(file()?).map_err(|_|"Prepara primero la migración desde Electron (scripts/native-migration-export.js).".to_string())?;
    let decoded=crypt(&bytes,false)?;
    let v:Vault=serde_json::from_slice(&decoded).map_err(|_|"No se pudo leer el almacén protegido.".to_string())?;
    validate(&v)?;Ok(v)
}
pub fn save(v:&Vault)->Result<(),String>{
    validate(v)?;
    let bytes=serde_json::to_vec(v).map_err(|_|"No se pudo guardar la sesión.")?;
    let encrypted=crypt(&bytes,true)?;
    let path=file()?;let tmp=path.with_extension("tmp");
    fs::create_dir_all(root()?).map_err(|_|"No se pudo crear el directorio de cuentas.")?;
    fs::write(&tmp,encrypted).map_err(|_|"No se pudo escribir la sesión protegida.")?;
    if fs::rename(&tmp,&path).is_err(){let _=fs::remove_file(&tmp);return Err("No se pudo reemplazar el almacén protegido.".into());}
    Ok(())
}

#[cfg(test)]
mod tests{
 use super::*;
 #[test] fn identity_validation(){assert!(valid_id("1234567890abcdef1234567890abcdef"));assert!(!valid_id("../session"));assert!(!valid_hwid("fake"));}
 #[cfg(windows)]
 #[test] fn dpapi_roundtrip(){let secret=b"sg-test-not-a-real-token";let encrypted=crypt(secret,true).unwrap();assert_ne!(encrypted,secret);assert_eq!(crypt(&encrypted,false).unwrap(),secret);}
}
