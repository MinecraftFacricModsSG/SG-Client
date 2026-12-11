// Wire-compatible encrypted cache primitives; no plaintext files are created.
use aes_gcm::{Aes256Gcm,KeyInit,aead::{AeadInPlace,OsRng,rand_core::RngCore},Nonce,Tag};
use sha1::{Digest,Sha1};
pub fn hash_matches(data:&[u8],expected:&str)->bool{expected.len()==40&&hex::encode(Sha1::digest(data)).eq_ignore_ascii_case(expected)}
pub fn encrypt(data:&[u8],key:&[u8])->Result<Vec<u8>,String>{
 let cipher=Aes256Gcm::new_from_slice(key).map_err(|_|"Clave inválida.")?;
 let mut nonce=[0u8;12];OsRng.fill_bytes(&mut nonce);let mut body=data.to_vec();
 let tag=cipher.encrypt_in_place_detached(Nonce::from_slice(&nonce),b"",&mut body).map_err(|_|"Error al cifrar.")?;
 let mut out=Vec::with_capacity(28+body.len());out.extend_from_slice(&nonce);out.extend_from_slice(&tag);out.extend_from_slice(&body);Ok(out)
}
pub fn decrypt(blob:&[u8],key:&[u8])->Result<Vec<u8>,String>{
 if blob.len()<28{return Err("Archivo cifrado incompleto.".into());}
 let cipher=Aes256Gcm::new_from_slice(key).map_err(|_|"Clave inválida.")?;let mut body=blob[28..].to_vec();
 cipher.decrypt_in_place_detached(Nonce::from_slice(&blob[..12]),b"",&mut body,Tag::from_slice(&blob[12..28])).map_err(|_|"Archivo cifrado inválido.")?;Ok(body)
}
#[cfg(test)]
mod tests{use super::*;#[test]fn cache_roundtrip_and_tampering(){let k=[7u8;32];let mut b=encrypt(b"test",&k).unwrap();assert_eq!(b.len(),32);assert_eq!(decrypt(&b,&k).unwrap(),b"test");b[30]^=1;assert!(decrypt(&b,&k).is_err());assert!(hash_matches(b"test","a94a8fe5ccb19ba61c4c0873d391e987982fbbd3"));}}
