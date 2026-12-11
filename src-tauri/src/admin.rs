//! Fixed administrative routes matching the Electron backend contract.
use crate::{auth::{self,AuthState},instances,API};
use reqwest::Method;
use serde_json::{Value,json};
fn id(v:Option<&str>)->Result<&str,String>{v.filter(|s|instances::valid_id(s)).ok_or("Identificador inválido.".into())}
fn library_root(v:Option<&str>)->Result<String,String>{Ok(match v{None=>"/api/libraries".into(),Some(v)=>format!("/api/instances/{}/libraries",id(Some(v))?)})}
fn route(op:&str,a:Option<&str>,b:Option<&str>)->Result<(Method,String,bool),String>{
 use Method as M;
 Ok(match op{
 "instance-create"=>(M::POST,"/api/instances".into(),true),
 "instance-update"=>(M::PUT,format!("/api/instances/{}",id(a)?),true),
 "instance-delete"=>(M::DELETE,format!("/api/instances/{}",id(a)?),false),
 "instance-clone"=>(M::POST,format!("/api/instances/{}/clone",id(a)?),false),
 "copy-libraries"=>(M::POST,format!("/api/instances/{}/libraries/copy-from/{}",id(a)?,id(b)?),false),
 "permission-create"=>(M::POST,"/api/permissions".into(),true),
 "permission-delete"=>(M::DELETE,format!("/api/permissions/{}",id(a)?),false),
 "ban-create"=>(M::POST,"/api/bans".into(),true),
 "ban-delete"=>(M::DELETE,format!("/api/bans/{}",id(a)?),false),
 "instance-permission-create"=>(M::POST,format!("/api/instances/{}/permissions",id(a)?),true),
 "instance-permission-delete"=>(M::DELETE,format!("/api/instances/{}/permissions/{}",id(a)?,id(b)?),false),
 "whitelist-add"=>(M::POST,format!("/api/instances/{}/whitelist",id(a)?),true),
 "whitelist-bulk"=>(M::POST,format!("/api/instances/{}/whitelist/bulk",id(a)?),true),
 "whitelist-delete"=>(M::DELETE,format!("/api/instances/{}/whitelist/{}",id(a)?,id(b)?),false),
 "library-delete"=>(M::DELETE,format!("{}/{}",library_root(a)?,id(b)?),false),
 "library-bulk"=>(M::POST,format!("{}/bulk-delete",library_root(a)?),true),
 "config-update"=>(M::PUT,format!("/api/instances/{}/config-files/{}/content",id(a)?,id(b)?),true),
 "config-delete"=>(M::DELETE,format!("/api/instances/{}/config-files/{}",id(a)?,id(b)?),false),
 "config-folder-delete"=>(M::DELETE,format!("/api/instances/{}/config-files/by-folder",id(a)?),true),
 "gallery-delete"=>(M::DELETE,format!("/api/gallery/{}",id(a)?),false),
 _=>return Err("Operación administrativa no permitida.".into())
 })
}
fn bounded_body(op:&str,body:&Value)->Result<(),String>{
 if !body.is_object(){return Err("Solicitud inválida.".into());}
 if serde_json::to_vec(body).map_err(|_|"Solicitud inválida.")?.len()>4*1024*1024{return Err("Solicitud demasiado grande.".into());}
 if op=="library-bulk"{
  let rows=body["ids"].as_array().ok_or("Selección inválida.")?;
  if rows.len()>1000||rows.iter().any(|v|!v.as_str().is_some_and(instances::valid_id)){return Err("Selección inválida.".into());}
 }
 if op=="config-update"&&body["content"].as_str().is_none(){return Err("Contenido inválido.".into());}
 Ok(())
}
#[tauri::command]
pub async fn renderer_mutate(state:tauri::State<'_,AuthState>,games:tauri::State<'_,crate::game_launch::GameState>,op:String,first:Option<String>,second:Option<String>,body:Option<Value>)->Result<Value,String>{
 let (method,path,needs_body)=route(&op,first.as_deref(),second.as_deref())?;
 if op=="instance-delete"&&first.as_deref().is_some_and(|id|games.instance_in_use(id)){return Err("Cierra la instancia antes de eliminarla.".into());}
 let body=body.unwrap_or_else(||json!({}));if needs_body{bounded_body(&op,&body)?;}
 let _guard=state.operation.try_lock().map_err(|_|"Otra operación está en curso.")?;
 let token=auth::token(&state).await?;let c=auth::http()?;
 // Permission enforcement is always performed by the existing server.
 let mut request=c.request(method,format!("{API}{path}")).header("X-SG-Multi-Loader","1").bearer_auth(token);
 if needs_body{request=request.json(&body);}
 let mut r=request.send().await.map_err(|_|"No se pudo confirmar la operación; actualiza la vista antes de reintentar.")?;
 let status=r.status();let mut bytes=Vec::new();
 while let Some(chunk)=r.chunk().await.map_err(|_|"Respuesta incompleta; actualiza la vista.")?{if bytes.len()+chunk.len()>16*1024*1024{return Err("Respuesta demasiado grande.".into());}bytes.extend_from_slice(&chunk);}
 if !status.is_success(){return Err(format!("El servidor rechazó la operación (HTTP {}).",status.as_u16()));}
 if bytes.is_empty(){return Ok(json!({}));}
 let result:Value=serde_json::from_slice(&bytes).map_err(|_|"Respuesta inesperada; actualiza la vista.")?;
 if result["ok"]==false||result["code"]=="BANNED"{return Err("El servidor rechazó la operación.".into());}
 Ok(result)
}
#[cfg(test)]
mod tests{
 use super::*;
 #[test]fn fixed_methods(){let(m,p,b)=route("instance-update",Some("abc"),None).unwrap();assert_eq!(m,Method::PUT);assert_eq!(p,"/api/instances/abc");assert!(b);assert!(route("auth",None,None).is_err());assert!(route("instance-delete",Some("../auth"),None).is_err());}
 #[test]fn library_scope(){assert_eq!(route("library-delete",None,Some("abc")).unwrap().1,"/api/libraries/abc");assert_eq!(route("library-delete",Some("x"),Some("y")).unwrap().1,"/api/instances/x/libraries/y");assert!(bounded_body("library-bulk",&json!({"ids":["../x"]})).is_err());}
}
