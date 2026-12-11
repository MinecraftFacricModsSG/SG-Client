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
