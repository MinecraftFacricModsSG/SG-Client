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
    dirs::config_dir().map(|p|p.join(if cfg!(debug_assertions)||env!("CARGO_PKG_VERSION").contains('-'){"SG-Client-Native-Preview"}else{"SG-Client-Native"})).ok_or("No se encontró AppData.".into())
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

// Missing credentials are not the same as inaccessible or corrupted credentials.
pub fn load_optional()->Result<Option<Vault>,String>{
    let path=file()?;
    let meta=match fs::symlink_metadata(&path){
        Ok(m)=>m,
        Err(e) if e.kind()==std::io::ErrorKind::NotFound=>return Ok(None),
        Err(_)=>return Err("No se pudo acceder al almacén protegido.".into()),
    };
    if !meta.file_type().is_file()||meta.len()>2*1024*1024{return Err("Almacén protegido inválido.".into());}
    #[cfg(windows)]{use std::os::windows::fs::MetadataExt;if meta.file_attributes()&0x400!=0{return Err("Almacén protegido inválido.".into());}}
    let bytes=fs::read(path).map_err(|_|"No se pudo leer el almacén protegido.")?;
    let decoded=crypt(&bytes,false)?;
    let v:Vault=serde_json::from_slice(&decoded).map_err(|_|"No se pudo leer el almacén protegido.".to_string())?;
    validate(&v)?;Ok(Some(v))
}
pub fn load()->Result<Vault,String>{
    load_optional()?.ok_or("No hay una sesión nativa guardada.".into())
}
fn absent(p:&std::path::Path)->Result<bool,String>{
    match fs::symlink_metadata(p){
        Ok(_)=>Ok(false),
        Err(e) if e.kind()==std::io::ErrorKind::NotFound=>Ok(true),
        Err(_)=>Err("No se pudo comprobar la instalación anterior.".into()),
    }
}
fn check_clean_install(config:&std::path::Path,active_root:&std::path::Path)->Result<(),String>{
    // Do not mint a replacement identity for an existing installation. The
    // Electron handoff remains the only way to import legacy credentials.
    if !absent(&config.join("SG-Client"))?{
        return Err("Se encontró SG-Client anterior. Migra las cuentas antes de iniciar sesión; no borres los datos anteriores.".into());
    }
    for name in ["SG-Client-Native","SG-Client-Native-Preview"]{
        let dir=config.join(name);
        if dir!=active_root&&!absent(&dir)?{
            return Err("Se encontró otra instalación nativa. Conserva sus datos y usa la migración correspondiente.".into());
        }
    }
    Ok(())
}
pub fn for_login()->Result<Vault,String>{
    if let Some(v)=load_optional()?{return Ok(v);}
    let config=dirs::config_dir().ok_or("No se encontró AppData.")?;
    check_clean_install(&config,&root()?)?;
    // This identity is derived with the compatible Windows algorithm, not a
    // random ID. Persist it only after the normal backend login authorizes it.
    let v=Vault{version:1,hwid:crate::hardware::candidate()?,active_id:None,accounts:vec![]};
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
 #[test] fn clean_install_refuses_existing_installation(){
  let root=std::env::temp_dir().join(format!("sg-fresh-{:032x}",rand::random::<u128>()));
  fs::create_dir_all(&root).unwrap();let active=root.join("SG-Client-Native-Preview");
  assert!(check_clean_install(&root,&active).is_ok());
  fs::create_dir(root.join("SG-Client")).unwrap();assert!(check_clean_install(&root,&active).is_err());
  fs::remove_dir(root.join("SG-Client")).unwrap();
  fs::create_dir(root.join("SG-Client-Native")).unwrap();assert!(check_clean_install(&root,&active).is_err());
  fs::remove_dir_all(root).unwrap();
 }
 #[test] fn identity_validation(){assert!(valid_id("1234567890abcdef1234567890abcdef"));assert!(!valid_id("../session"));assert!(!valid_hwid("fake"));}
 #[cfg(windows)]
 #[test] fn dpapi_roundtrip(){let secret=b"sg-test-not-a-real-token";let encrypted=crypt(secret,true).unwrap();assert_ne!(encrypted,secret);assert_eq!(crypt(&encrypted,false).unwrap(),secret);}
}
