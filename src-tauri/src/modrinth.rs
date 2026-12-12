use crate::{auth::{self,AuthState},instances,uploads};
use serde_json::{Value,json};
use sha2::{Digest,Sha512};
use sha1::Sha1;
use std::{collections::{HashSet,VecDeque},time::Duration};
const API:&str="https://api.modrinth.com/v2";
fn valid(v:&str)->bool{!v.is_empty()&&v.len()<=80&&v.bytes().all(|b|b.is_ascii_alphanumeric()||b"._-+".contains(&b))&&!v.contains("..")}
fn project(v:&str)->Result<&str,String>{if valid(v){Ok(v)}else{Err("Proyecto inválido.".into())}}
fn loader_list(category:&str,loader:&str)->Vec<&'static str>{match category{"resourcepack"=>vec!["minecraft"],"shaderpack"=>vec!["iris","optifine"],"mod"=>match loader{"fabric"=>vec!["fabric"],"forge"=>vec!["forge"],"neoforge"=>vec!["neoforge"],_=>vec![]},_=>vec![]}}
async fn get(c:&reqwest::Client,path:&str,query:&[(&str,String)])->Result<Value,String>{auth::json_response(c.get(format!("{API}{path}")).query(query),"Modrinth").await}
async fn scope(c:&reqwest::Client,t:&str,p:&Value)->Result<(Option<String>,Option<String>,String),String>{
 let scope=p["scope"].as_str().map(str::to_owned);let fallback=p["mcVersion"].as_str().filter(|s|valid(s)).map(str::to_owned);
 if let Some(id)=scope.as_deref(){if !instances::valid_id(id){return Err("Instancia inválida.".into());}let i=auth::json_response(auth::backend(c,&format!("/api/instances/{id}"),Some(t)),"Instancia").await?;
 let loader=i["loader"].as_str().unwrap_or(if i["fabricVersion"].as_str().is_some_and(|s|!s.is_empty()){"fabric"}else{"vanilla"}).to_owned();
 Ok((scope,i["mcVersion"].as_str().filter(|s|valid(s)).map(str::to_owned).or(fallback),loader))
 }else{Ok((None,fallback,"fabric".into()))}
}
#[tauri::command]
pub async fn modrinth_search(state:tauri::State<'_,AuthState>,params:Value)->Result<Value,String>{
 let c=auth::http()?;let t=auth::token(&state).await?;let (_,mc,loader)=scope(&c,&t,&params).await?;
 let cat=params["category"].as_str().unwrap_or("mod");let ty=match cat{"mod"=>"mod","resourcepack"=>"resourcepack","shaderpack"=>"shader",_=>return Err("Categoría inválida.".into())};
 let loaders=loader_list(cat,&loader);if loaders.is_empty(){return Ok(json!({"total":0,"hits":[],"mcVersion":mc}));}
 let mut facets=vec![vec![format!("project_type:{ty}")]];if let Some(mc)=&mc{facets.push(vec![format!("versions:{mc}")]);}
 if cat=="mod"||cat=="shaderpack"{facets.push(loaders.iter().map(|l|format!("categories:{l}")).collect());}
 let sort=params["sort"].as_str().filter(|v|["relevance","downloads","follows","newest","updated"].contains(v)).unwrap_or("relevance");
 let q=params["query"].as_str().unwrap_or("").chars().take(100).collect::<String>();
 let result=get(&c,"/search",&[("query",q),("facets",json!(facets).to_string()),("limit","20".into()),("offset",params["offset"].as_u64().unwrap_or(0).min(10000).to_string()),("index",sort.into())]).await?;
 let hits=result["hits"].as_array().ok_or("Resultados inválidos.")?.iter().map(|v|json!({"projectId":v["project_id"],"slug":v["slug"],"title":v["title"],"description":v["description"],"author":v["author"],"downloads":v["downloads"],"follows":v["follows"],"icon":v["icon_url"],"categories":v["display_categories"].as_array().or_else(||v["categories"].as_array()).cloned().unwrap_or_default(),"updatedAt":v["date_modified"]})).collect::<Vec<_>>();
 Ok(json!({"total":result["total_hits"],"hits":hits,"mcVersion":mc}))
}
async fn choose(c:&reqwest::Client,id:&str,version_id:Option<&str>,mc:Option<&str>,loader:&str,cat:&str)->Result<Value,String>{
 let id=project(id)?;let loaders=loader_list(cat,loader);if loaders.is_empty(){return Err("Loader incompatible.".into());}
 let result=if let Some(v)=version_id{let p=get(c,&format!("/version/{}",project(v)?),&[]).await?;vec![p]}else{let mut q=vec![("loaders",json!(loaders).to_string())];if let Some(mc)=mc{q.push(("game_versions",json!([mc]).to_string()));}get(c,&format!("/project/{id}/version"),&q).await?.as_array().cloned().ok_or("Versiones inválidas.")?};
 let allowed=|v:&&Value|v["project_id"]==id&&v["loaders"].as_array().is_some_and(|a|a.iter().any(|x|x.as_str().is_some_and(|s|loaders.contains(&s))))&&mc.is_none_or(|m|v["game_versions"].as_array().is_some_and(|a|a.iter().any(|x|x==m)));
 result.iter().filter(allowed).find(|v|v["version_type"]=="release").or_else(||result.iter().find(allowed)).cloned().ok_or("No hay versión compatible.".into())
}
async fn file(c:&reqwest::Client,v:&Value)->Result<(Vec<u8>,String,String),String>{
 let f=v["files"].as_array().and_then(|a|a.iter().find(|f|f["primary"]==true).or_else(||a.first())).ok_or("Archivo no disponible.")?;
 let u=reqwest::Url::parse(f["url"].as_str().ok_or("URL inválida.")?).map_err(|_|"URL inválida.")?;
 if u.scheme()!="https"||u.host_str()!=Some("cdn.modrinth.com")||u.port_or_known_default()!=Some(443)||!u.username().is_empty()||u.password().is_some(){return Err("Origen de descarga inválido.".into());}
 let filename=f["filename"].as_str().filter(|s|!s.is_empty()&&s.len()<=240&&!s.chars().any(|c|c.is_control()||"\\/:*?\"<>|".contains(c))).ok_or("Nombre inválido.")?.to_owned();
 let sha=f["hashes"]["sha512"].as_str().filter(|s|s.len()==128&&s.bytes().all(|b|b.is_ascii_hexdigit())).ok_or("Hash SHA-512 ausente.")?;
 let size=f["size"].as_u64().ok_or("Tamaño ausente.")?;if size>128*1024*1024{return Err("Archivo demasiado grande.".into());}
 let mut r=c.get(u).timeout(Duration::from_secs(240)).send().await.map_err(|_|"Descarga fallida.")?;if !r.status().is_success(){return Err("Descarga rechazada.".into());}
 let mut b=Vec::new();while let Some(chunk)=r.chunk().await.map_err(|_|"Descarga incompleta.")?{if b.len() as u64+chunk.len() as u64>size{return Err("Tamaño inválido.".into());}b.extend_from_slice(&chunk);}
 if b.len() as u64!=size||!hex::encode(Sha512::digest(&b)).eq_ignore_ascii_case(sha){return Err("Archivo Modrinth alterado.".into());}
 let sha1=hex::encode(Sha1::digest(&b));Ok((b,filename,sha1))
}
#[tauri::command]
pub async fn modrinth_install(state:tauri::State<'_,AuthState>,params:Value)->Result<Value,String>{
 let _g=state.operation.try_lock().map_err(|_|"Otra operación en curso.")?;let c=auth::http()?;let token=auth::token(&state).await?;
 let (scope,mc,loader)=scope(&c,&token,&params).await?;let path=uploads::library_path(scope.as_deref(),None)?;
 let cat=params["category"].as_str().unwrap_or("mod");let root=project(params["projectId"].as_str().unwrap_or(""))?.to_owned();
 let existing=auth::json_response(auth::backend(&c,&path,Some(&token)),"Librerías").await?;
 let mut hashes:HashSet<String>=existing.as_array().ok_or("Librerías inválidas.")?.iter().filter_map(|v|v["sha1"].as_str().map(str::to_owned)).collect();
 // Resolve the dependency graph before the first mutation. Exact version dependencies are respected.
 let mut queue=VecDeque::from([(root.clone(),None::<String>,cat.to_owned(),0usize)]);let mut seen=std::collections::HashMap::<String,String>::new();let mut plan=Vec::new();
 while let Some((id,version,cat,depth))=queue.pop_front(){
  if depth>8||seen.len()>=64{return Err("Demasiadas dependencias.".into());}
  let v=choose(&c,&id,version.as_deref(),mc.as_deref(),&loader,&cat).await?;
  let ver=v["id"].as_str().ok_or("Versión inválida.")?.to_owned();
  if let Some(old)=seen.get(&id){if old!=&ver{return Err("Dependencias incompatibles.".into());}continue;}seen.insert(id.clone(),ver);
  if params["withDependencies"].as_bool()!=Some(false){if let Some(deps)=v["dependencies"].as_array(){for dep in deps.iter().filter(|d|d["dependency_type"]=="required"){
   let exact=dep["version_id"].as_str().map(str::to_owned);
   let project=if let Some(p)=dep["project_id"].as_str(){p.to_owned()}else if let Some(vid)=&exact{get(&c,&format!("/version/{}",project(vid)?),&[]).await?["project_id"].as_str().ok_or("Dependencia inválida.")?.to_owned()}else{return Err("Dependencia requerida sin proyecto.".into());};
   queue.push_back((project,exact,"mod".into(),depth+1));
  }}}
  plan.push((id,cat,v,depth));
 }
 let mut installed=Vec::new();let mut skipped=Vec::new();
 // Each request is independently authorized by the existing backend. Do not retry uncertain mutations.
 for (id,cat,v,depth) in plan.into_iter().rev(){
  let result=async{
   let (bytes,n,sha)=file(&c,&v).await?;
   if hashes.contains(&sha){skipped.push(id.clone());return Ok::<(),String>(());}
   let meta=get(&c,&format!("/project/{}",project(&id)?),&[]).await?;
   let title=meta["title"].as_str().unwrap_or(&n);let ver=v["version_number"].as_str().unwrap_or("");
   let payload=json!({"name":title,"version":ver,"tags":if depth>0{vec!["dependency"]}else{vec![]},"category":cat,"active":false,"isFolder":false});
   let form=uploads::library_form(&payload,Some((bytes,n.clone())),true)?;
   uploads::send(&c,&token,&path,reqwest::Method::POST,form).await?;
   hashes.insert(sha);installed.push(json!({"name":title,"version":ver,"dependency":depth>0}));Ok(())
  }.await;
  if let Err(e)=result{return Err(format!("{e} · {} archivos ya subidos; revisa las librerías antes de reintentar.",installed.len()));}
 }
 Ok(json!({"installed":installed,"skipped":skipped,"mcVersion":mc}))
}

fn sha1_value(v:&Value)->Option<String>{v["sha1"].as_str().filter(|h|h.len()==40&&h.bytes().all(|b|b.is_ascii_hexdigit())).map(str::to_ascii_lowercase)}
async fn by_hash(c:&reqwest::Client,hashes:&[String])->Result<Value,String>{
 auth::json_response(c.post(format!("{API}/version_files")).json(&json!({"hashes":hashes,"algorithm":"sha1"})),"Modrinth").await
}
fn compatible(v:&Value,cat:&str,loader:&str,mc:Option<&str>)->bool{
 let loaders=loader_list(cat,loader);
 v["loaders"].as_array().is_some_and(|a|a.iter().any(|x|x.as_str().is_some_and(|s|loaders.contains(&s))))&&mc.is_none_or(|m|v["game_versions"].as_array().is_some_and(|a|a.iter().any(|x|x==m)))
}
fn is_newer(old:&Value,new:&Value)->bool{
 old["project_id"].as_str().is_some_and(|p|new["project_id"]==p)&&old["id"].is_string()&&new["id"].is_string()&&old["id"]!=new["id"]&&
 old["date_published"].as_str().zip(new["date_published"].as_str()).is_some_and(|(a,b)|b>a)
}
#[tauri::command]
pub async fn modrinth_check_updates(state:tauri::State<'_,AuthState>,params:Value)->Result<Value,String>{
 let c=auth::http()?;let t=auth::token(&state).await?;
 let (scope,mc,loader)=scope(&c,&t,&params).await?;
 let path=uploads::library_path(scope.as_deref(),None)?;
 let libs=auth::json_response(auth::backend(&c,&path,Some(&t)),"Librerías").await?;
 let rows=libs.as_array().ok_or("Librerías inválidas.")?;
 if rows.len()>10000{return Err("Demasiadas librerías para comprobar.".into());}
 let mut updates=Vec::new();
 for cat in ["mod","resourcepack","shaderpack"]{
  let loaders=loader_list(cat,&loader);if loaders.is_empty(){continue;}
  let group:Vec<_>=rows.iter().filter(|v|v["category"].as_str().unwrap_or("mod")==cat&&v["isFolder"]!=true).filter_map(|v|sha1_value(v).map(|h|(v,h))).collect();
  for chunk in group.chunks(100){
   let hashes:Vec<_>=chunk.iter().map(|(_,h)|h.clone()).collect();
   let current=by_hash(&c,&hashes).await?;
   let mut query=json!({"hashes":hashes,"algorithm":"sha1","loaders":loaders});
   if let Some(m)=&mc{query["game_versions"]=json!([m]);}
   let latest=auth::json_response(c.post(format!("{API}/version_files/update")).json(&query),"Modrinth").await?;
   for (lib,h) in chunk{
    let old=&current[h.as_str()];let new=&latest[h.as_str()];
    if !is_newer(old,new)||!compatible(new,cat,&loader,mc.as_deref()){continue;}
    let Some(id)=lib["id"].as_str().filter(|s|instances::valid_id(s))else{continue;};
    updates.push(json!({"libraryId":id,"name":lib["name"],"category":cat,"projectId":old["project_id"],"from":old["version_number"],"to":new["version_number"],"versionId":new["id"],"changelog":new["changelog"].as_str().unwrap_or("").chars().take(2000).collect::<String>()}));
   }
  }
 }
 Ok(json!({"updates":updates,"mcVersion":mc,"checked":rows.len()}))
}
#[tauri::command]
pub async fn modrinth_apply_update(state:tauri::State<'_,AuthState>,params:Value)->Result<Value,String>{
 let _g=state.operation.try_lock().map_err(|_|"Otra operación en curso.")?;
 let c=auth::http()?;let t=auth::token(&state).await?;
 let (scope,mc,loader)=scope(&c,&t,&params).await?;
 let path=uploads::library_path(scope.as_deref(),None)?;
 let id=params["libraryId"].as_str().filter(|s|instances::valid_id(s)).ok_or("Archivo inválido.")?;
 let version=project(params["versionId"].as_str().unwrap_or(""))?;
 let libs=auth::json_response(auth::backend(&c,&path,Some(&t)),"Librerías").await?;
 let rows=libs.as_array().ok_or("Librerías inválidas.")?;
 if rows.len()>10000{return Err("Demasiadas librerías.".into());}
 let lib=rows.iter().find(|v|v["id"]==id&&v["isFolder"]!=true).ok_or("Archivo no encontrado.")?;
 let hash=sha1_value(lib).ok_or("Archivo sin hash verificable.")?;
 let cat=lib["category"].as_str().unwrap_or("mod");
 let current=by_hash(&c,&[hash.clone()]).await?;
 let next=get(&c,&format!("/version/{version}"),&[]).await?;
 if !is_newer(&current[hash.as_str()],&next)||!compatible(&next,cat,&loader,mc.as_deref()){return Err("La actualización no pertenece al mismo proyecto o no es compatible.".into());}
 // Never silently replace a file with a release requiring a dependency that
 // isn't already installed. Explicit dependency installation remains separate.
 if let Some(deps)=next["dependencies"].as_array().filter(|a|a.iter().any(|d|d["dependency_type"]=="required")){
  let hashes:Vec<_>=rows.iter().filter(|v|v["id"]!=id&&v["isFolder"]!=true).filter_map(sha1_value).collect();
  let mut installed=Vec::new();
  for chunk in hashes.chunks(100){let v=by_hash(&c,chunk).await?;if let Some(o)=v.as_object(){installed.extend(o.values().cloned());}}
  for dep in deps.iter().filter(|d|d["dependency_type"]=="required"){
   let found=installed.iter().any(|v|compatible(v,"mod",&loader,mc.as_deref())&&if let Some(exact)=dep["version_id"].as_str(){v["id"]==exact}else if let Some(p)=dep["project_id"].as_str(){v["project_id"]==p}else{false});
   if !found{return Err("La actualización requiere una dependencia nueva o diferente. Instálala primero desde Modrinth.".into());}
  }
 }
 let (bytes,name,_)=file(&c,&next).await?;
 let payload=json!({"version":next["version_number"]});
 let form=uploads::library_form(&payload,Some((bytes,name)),false)?;
 uploads::send(&c,&t,&uploads::library_path(scope.as_deref(),Some(id))?,reqwest::Method::PUT,form).await?;
 Ok(json!({"version":next["version_number"]}))
}
#[cfg(test)]
mod update_tests{use super::*;#[test]fn requires_newer_same_project(){let old=json!({"id":"old","project_id":"p","date_published":"2025-01-01"});assert!(is_newer(&old,&json!({"id":"new","project_id":"p","date_published":"2025-02-01"})));assert!(!is_newer(&old,&json!({"id":"new","project_id":"q","date_published":"2025-02-01"})));}}

#[tauri::command]
pub async fn modrinth_credits(state:tauri::State<'_,AuthState>,hashes:Vec<String>)->Result<Value,String>{
 let _=auth::token(&state).await?;
 if hashes.len()>25||hashes.iter().any(|h|h.len()!=40||!h.bytes().all(|b|b.is_ascii_hexdigit())){return Err("Hashes inválidos.".into());}
 if hashes.is_empty(){return Ok(json!({"credits":{}}));}
 let c=auth::http()?;let versions=by_hash(&c,&hashes).await?;
 let mut projects=std::collections::HashMap::<String,Value>::new();let mut result=serde_json::Map::new();
 for hash in hashes{
  let v=&versions[hash.as_str()];let Some(id)=v["project_id"].as_str().filter(|s|valid(s))else{continue;};
  if !projects.contains_key(id){
   let Ok(meta)=get(&c,&format!("/project/{id}"),&[]).await else{continue;};
   let members=get(&c,&format!("/project/{id}/members"),&[]).await.unwrap_or(Value::Null);
   let authors=members.as_array().map(|a|a.iter().filter(|m|m["role"].as_str().is_some_and(|r|r.eq_ignore_ascii_case("owner"))||m["is_owner"]==true).filter_map(|m|m["user"]["username"].as_str()).take(10).collect::<Vec<_>>()).unwrap_or_default();
   projects.insert(id.to_owned(),json!({"projectId":id,"title":meta["title"],"authors":authors,"icon":meta["icon_url"],"description":meta["description"]}));
  }
  if let Some(meta)=projects.get(id){let mut row=meta.clone();row["version"]=v["version_number"].clone();result.insert(hash,row);}
 }
 Ok(json!({"credits":result}))
}
