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
    crate::layout::config_root()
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
// Unix: the per-user OS credential store holds only a random AES key. No
// plaintext token or key is written to disk or passed in process arguments.
#[cfg(any(target_os="macos",target_os="linux"))]
fn crypt(bytes:&[u8],protect:bool)->Result<Vec<u8>,String>{
    use rand::RngCore;
    let namespace=if cfg!(debug_assertions)||env!("CARGO_PKG_VERSION").contains('-'){"preview"}else{"stable"};
    let entry=keyring::Entry::new("com.carlitossg.sgclient.native",namespace).map_err(|_|"Almacén de credenciales no disponible.")?;
    #[cfg(target_os="macos")]
    static SESSION_KEY:std::sync::Mutex<Option<Vec<u8>>>=std::sync::Mutex::new(None);
    #[cfg(target_os="macos")]
    let mut session_key=SESSION_KEY.lock().map_err(|_|"Almacén de credenciales ocupado.")?;
    #[cfg(target_os="macos")]
    if let Some(key)=session_key.as_ref(){return if protect{crate::cache_crypto::encrypt(bytes,key)}else{crate::cache_crypto::decrypt(bytes,key)};}
    let key=match entry.get_secret(){
        Ok(key) if key.len()==32=>key,
        Ok(_)=>return Err("Clave de credenciales inválida.".into()),
        Err(keyring::Error::NoEntry) if protect && !file()?.exists()=>{
            let mut key=vec![0u8;32];rand::rngs::OsRng.fill_bytes(&mut key);
            entry.set_secret(&key).map_err(|_|"No se pudo guardar la clave en el almacén del sistema.")?;
            let stored=entry.get_secret().map_err(|_|"No se pudo comprobar la clave guardada.")?;
            if stored!=key{return Err("La clave guardada no coincide.".into());}key
        },
        Err(_)=>return Err("Desbloquea el almacén de credenciales del sistema; no se han cambiado tus cuentas.".into()),
    };
    #[cfg(target_os="macos")]
    { *session_key=Some(key.clone()); }
    if protect{crate::cache_crypto::encrypt(bytes,&key)}else{crate::cache_crypto::decrypt(bytes,&key)}
}
#[cfg(not(any(windows,target_os="macos",target_os="linux")))]
fn crypt(_bytes:&[u8],_protect:bool)->Result<Vec<u8>,String>{Err("Almacén de credenciales no compatible.".into())}

// Called by an authenticated installer bridge before starting the UI. Input is
// bounded and read exclusively from stdin; an existing vault is never replaced.
#[cfg(any(target_os="macos",target_os="linux"))]
pub fn import_from_stdin()->Result<(),String>{
    use std::io::Read;
    if crate::native_update::signing_key().is_none(){return Err("Se requiere una compilación firmada.".into());}
    let mut raw=Vec::new();std::io::stdin().take(2*1024*1024+1).read_to_end(&mut raw).map_err(|_|"Importación incompleta.")?;
    if raw.len()>2*1024*1024{return Err("Importación demasiado grande.".into());}
    let v:Vault=serde_json::from_slice(&raw).map_err(|_|"Importación inválida.")?;
    validate(&v)?;
    if let Some(existing)=load_optional()?{
        if existing.hwid!=v.hwid||existing.active_id!=v.active_id||existing.accounts.iter().map(|a|&a.profile.id).collect::<std::collections::HashSet<_>>()!=v.accounts.iter().map(|a|&a.profile.id).collect::<std::collections::HashSet<_>>(){return Err("La instalación nativa ya contiene otras cuentas; no se ha cambiado nada.".into());}
        return Ok(());
    }
    save_inner(&v,true)?;
    let stored=load()?;
    if stored.hwid!=v.hwid||stored.active_id!=v.active_id||stored.accounts.len()!=v.accounts.len(){return Err("No se pudo comprobar la importación.".into());}
    Ok(())
}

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
    if !absent(&crate::layout::electron_root_at(config)?)?{
        return Err("Se encontró SG-Client anterior. Migra las cuentas antes de iniciar sesión; no borres los datos anteriores.".into());
    }
    for name in ["SG-Client-Native","SG-Client-Native-Preview"]{
        let dir=config.join(name);
        if dir!=active_root&&!absent(&dir)?{
            return Err("Se encontró otra instalación nativa. Conserva sus datos y usa la migración correspondiente.".into());
        }
    }
    for name in ["SG-Client","SG-Client-Preview"] {
        for dir in [config.join(name).join("config"),config.join("CarlitosSG").join(name).join("config")]{
            if dir!=active_root&&!absent(&dir.join("native-vault.bin"))?{return Err("Se encontró otra instalación nativa. Conserva sus cuentas.".into());}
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
pub fn save(v:&Vault)->Result<(),String>{save_inner(v,false)}
fn save_inner(v:&Vault,only_new:bool)->Result<(),String>{
    validate(v)?;
    let path=file()?;
    let root=root()?;
    fs::create_dir_all(&root).map_err(|_|"No se pudo crear el directorio de cuentas.")?;
    #[cfg(unix)]
    let _lock={
        use std::os::{fd::AsRawFd,unix::fs::OpenOptionsExt};
        if !fs::symlink_metadata(&root).map_err(|_|"Directorio de cuentas no disponible.")?.file_type().is_dir(){return Err("Directorio de cuentas no seguro.".into());}
        let f=fs::OpenOptions::new().read(true).write(true).create(true).mode(0o600).custom_flags(libc::O_NOFOLLOW).open(root.join(".vault.lock")).map_err(|_|"No se pudo bloquear el almacén de cuentas.")?;
        if unsafe{libc::flock(f.as_raw_fd(),libc::LOCK_EX|libc::LOCK_NB)}!=0{return Err("Otra operación de cuentas está en curso.".into());}f
    };
    if only_new&&!absent(&path)?{return Err("La cuenta nativa ya existe; no se ha reemplazado.".into());}
    let bytes=serde_json::to_vec(v).map_err(|_|"No se pudo guardar la sesión.")?;
    let encrypted=crypt(&bytes,true)?;
    let tmp=path.with_extension(format!("{:016x}.tmp",rand::random::<u64>()));
    #[cfg(unix)] {
        use std::{io::Write,os::unix::fs::OpenOptionsExt};
        let mut f=fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&tmp).map_err(|_|"No se pudo crear el archivo temporal protegido.")?;
        if f.write_all(&encrypted).and_then(|_|f.sync_all()).is_err(){let _=fs::remove_file(&tmp);return Err("No se pudo escribir la sesión protegida.".into());}
    }
    #[cfg(not(unix))] fs::write(&tmp,encrypted).map_err(|_|"No se pudo escribir la sesión protegida.")?;
    let result=if only_new{let result=fs::hard_link(&tmp,&path);let _=fs::remove_file(&tmp);result}else{fs::rename(&tmp,&path)};
    if result.is_err(){let _=fs::remove_file(&tmp);return Err("No se pudo reemplazar el almacén protegido.".into());}
    Ok(())
}

#[cfg(test)]
mod tests{
 use super::*;
 #[test] fn clean_install_refuses_existing_installation(){
  let root=std::env::temp_dir().canonicalize().unwrap().join(format!("sg-fresh-{:032x}",rand::random::<u128>()));
  fs::create_dir_all(&root).unwrap();let active=root.join("SG-Client-Native-Preview");
  assert!(check_clean_install(&root,&active).is_ok());
  fs::create_dir(root.join("SG-Client")).unwrap();assert!(check_clean_install(&root,&active).is_err());
  fs::remove_dir(root.join("SG-Client")).unwrap();
  fs::create_dir(root.join("SG-Client-Native")).unwrap();assert!(check_clean_install(&root,&active).is_err());
  fs::remove_dir(root.join("SG-Client-Native")).unwrap();
  let direct=root.join("SG-Client/config");fs::create_dir_all(&direct).unwrap();fs::write(direct.join("layout-v2"),b"").unwrap();
  assert!(check_clean_install(&root,&direct).is_ok());
  let previous=direct.join("recovery/previous-electron");fs::create_dir_all(&previous).unwrap();
  assert!(check_clean_install(&root,&direct).is_err());
  fs::remove_dir_all(root).unwrap();
 }
 #[test] fn identity_validation(){assert!(valid_id("1234567890abcdef1234567890abcdef"));assert!(!valid_id("../session"));assert!(!valid_hwid("fake"));}
 #[cfg(windows)]
 #[test] fn dpapi_roundtrip(){let secret=b"sg-test-not-a-real-token";let encrypted=crypt(secret,true).unwrap();assert_ne!(encrypted,secret);assert_eq!(crypt(&encrypted,false).unwrap(),secret);}
}
