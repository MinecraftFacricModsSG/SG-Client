use crate::auth::{self,AuthState};
use serde::Serialize;
use serde_json::Value;
#[derive(Serialize)]
#[serde(rename_all="camelCase")]
pub struct Instance {id:String,name:String,description:String,mc_version:String,loader:String,loader_version:String,can_play:bool,archived:bool,thumbnail:Option<String>}
pub fn valid_id(id:&str)->bool{!id.is_empty()&&id.len()<=80&&id.bytes().all(|b|b.is_ascii_alphanumeric()||b==b'_'||b==b'-')}
fn text(v:&Value,k:&str)->String{v[k].as_str().unwrap_or("").to_owned()}
fn image(v:&Value)->Option<String>{
 let raw=v["thumbnail"].as_str().or_else(||v["icon"].as_str())?;
 if raw.starts_with('/')&&!raw.starts_with("//"){return Some(format!("{}{raw}",crate::API));}
 let u=reqwest::Url::parse(raw).ok()?;
 if u.scheme()=="https"&&u.host_str()==Some("api-sgclient.carlitossg.com")&&u.username().is_empty()&&u.password().is_none(){Some(u.to_string())}else{None}
}
#[tauri::command]
pub async fn list_instances(state:tauri::State<'_,AuthState>)->Result<Vec<Instance>,String>{
 let _op=state.operation.try_lock().map_err(|_|"Operación de cuenta o descarga en curso.")?;
 let token=auth::token(&state).await?;let c=auth::http()?;
 let data=auth::json_response(auth::backend(&c,"/api/instances",Some(&token)),"Instancias").await?;
 let rows=data.as_array().ok_or("Formato de instancias inválido.")?;
 Ok(rows.iter().filter_map(|v|{
  let id=text(v,"id");if !valid_id(&id){return None;}
  let loader=v["loader"].as_str().unwrap_or(if v["fabricVersion"].as_str().is_some_and(|s|!s.is_empty()){"fabric"}else{"vanilla"}).to_owned();
  let loader_version=v["loaderVersion"].as_str().or_else(||v["fabricVersion"].as_str()).unwrap_or("").to_owned();
  Some(Instance{id,name:text(v,"displayName"),description:text(v,"description"),mc_version:text(v,"mcVersion"),loader,loader_version,can_play:v["canPlay"].as_bool()==Some(true),archived:v["archived"].as_bool()==Some(true),thumbnail:image(v)})
 }).collect())
}
#[derive(Serialize)]
#[serde(rename_all="camelCase")]
pub struct ManifestSummary {files:usize,bytes:u64}
#[tauri::command]
pub async fn manifest_summary(state:tauri::State<'_,AuthState>,id:String)->Result<ManifestSummary,String>{
 if !valid_id(&id){return Err("Instancia inválida.".into());}
 let token=auth::token(&state).await?;let c=auth::http()?;
 let v=auth::json_response(auth::backend(&c,&format!("/api/instances/{id}"),Some(&token)),"Instancia").await?;
 if v["canPlay"].as_bool()!=Some(true){return Err("Esta cuenta no tiene permiso para jugar.".into());}
 let data=auth::json_response(auth::backend(&c,&format!("/api/instances/{id}/manifest"),Some(&token)),"Manifiesto").await?;
 let files=data["files"].as_array().ok_or("Manifiesto inválido.")?;
 let bytes=files.iter().fold(0u64,|sum,f|sum.saturating_add(f["size"].as_u64().unwrap_or(0)));
 Ok(ManifestSummary{files:files.len(),bytes})
}
#[cfg(test)]
mod tests{use super::*;#[test]fn rejects_path_traversal(){assert!(!valid_id("../x"));assert!(!valid_id("a/b"));assert!(valid_id("a-b_1"));}}
