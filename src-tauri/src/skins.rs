use crate::{auth::{self,AuthState},vault,instances};
use serde_json::{Value,json};
use base64::{Engine,engine::general_purpose::STANDARD};
use std::{fs,path::PathBuf,sync::Mutex};
use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;
const MC:&str="https://api.minecraftservices.com";
const MAX:usize=256*1024;
static LOCK:Mutex<()>=Mutex::new(());
fn png(b:&[u8],skin:bool)->Result<(u32,u32),String>{
 if b.len()<33||b.len()>MAX||&b[..8]!=b"\x89PNG\r\n\x1a\n"||&b[12..16]!=b"IHDR"{return Err("PNG inválido.".into());}
 let w=u32::from_be_bytes(b[16..20].try_into().unwrap());let h=u32::from_be_bytes(b[20..24].try_into().unwrap());
 if w==0||h==0||w>1024||h>1024||skin&&(w!=64||![32,64].contains(&h)){return Err("La skin debe ser de 64×64 o 64×32.".into());}Ok((w,h))
}
fn data(b:&[u8])->String{format!("data:image/png;base64,{}",STANDARD.encode(b))}
fn decode(s:&str)->Result<Vec<u8>,String>{if s.len()>MAX*2{return Err("PNG demasiado grande.".into());}let b=STANDARD.decode(s.strip_prefix("data:image/png;base64,").ok_or("PNG inválido.")?).map_err(|_|"PNG inválido.")?;png(&b,true)?;Ok(b)}
async fn texture(c:&reqwest::Client,raw:&str,skin:bool)->Result<String,String>{
 let mut u=reqwest::Url::parse(raw).map_err(|_|"URL de textura inválida.")?;
 if u.host_str()!=Some("textures.minecraft.net")||!u.username().is_empty()||u.password().is_some()||!["http","https"].contains(&u.scheme())||u.port().is_some(){return Err("Origen de textura inválido.".into());}
 u.set_scheme("https").map_err(|_|"URL inválida.")?;
 let mut r=c.get(u).send().await.map_err(|_|"No se pudo descargar textura.")?;
 if !r.status().is_success(){return Err("Textura no disponible.".into());}
 let mut b=Vec::new();while let Some(chunk)=r.chunk().await.map_err(|_|"Textura incompleta.")?{if b.len()+chunk.len()>MAX{return Err("Textura demasiado grande.".into());}b.extend_from_slice(&chunk);}
 png(&b,skin)?;Ok(data(&b))
}
async fn token(state:&AuthState)->Result<String,String>{let s=state.session.lock().await;Ok(s.as_ref().ok_or("Inicia sesión primero.")?.mc_token.clone())}
fn variant(s:&str)->&str{if s=="slim"{"slim"}else{"classic"}}
async fn action(r:reqwest::RequestBuilder)->Result<(),String>{let r=r.send().await.map_err(|_|"No se pudo conectar a Minecraft.")?;if !r.status().is_success(){return Err(format!("Minecraft rechazó la operación (HTTP {}).",r.status().as_u16()));}Ok(())}
#[tauri::command]
pub async fn skin_profile(state:tauri::State<'_,AuthState>)->Result<Value,String>{
 let c=auth::http()?;let t=token(&state).await?;
 let p=auth::json_response(c.get(format!("{MC}/minecraft/profile")).bearer_auth(t),"Perfil Minecraft").await?;
 let mut skin=Value::Null;
 if let Some(s)=p["skins"].as_array().and_then(|a|a.iter().find(|s|s["state"]=="ACTIVE").or_else(||a.first())){
  if let Some(u)=s["url"].as_str(){if let Ok(d)=texture(&c,u,true).await{skin=json!({"dataUrl":d,"variant":variant(&s["variant"].as_str().unwrap_or("").to_ascii_lowercase())});}}
 }
 let mut capes=Vec::new();if let Some(a)=p["capes"].as_array(){for s in a.iter().take(16){let d=if let Some(u)=s["url"].as_str(){texture(&c,u,false).await.ok()}else{None};capes.push(json!({"id":s["id"],"alias":s["alias"],"active":s["state"]=="ACTIVE","dataUrl":d}));}}
 Ok(json!({"name":p["name"],"skin":skin,"capes":capes}))
}
#[tauri::command]
pub async fn skin_change(state:tauri::State<'_,AuthState>,data_url:String,model:String)->Result<(),String>{
 let b=decode(&data_url)?;let _g=state.operation.try_lock().map_err(|_|"Operación en curso.")?;let t=token(&state).await?;let c=auth::http()?;
 let part=reqwest::multipart::Part::bytes(b).file_name("skin.png").mime_str("image/png").map_err(|_|"PNG inválido.")?;
 let form=reqwest::multipart::Form::new().text("variant",variant(&model).to_owned()).part("file",part);
 action(c.post(format!("{MC}/minecraft/profile/skins")).bearer_auth(t).multipart(form)).await
}
#[tauri::command]
pub async fn skin_reset(state:tauri::State<'_,AuthState>)->Result<(),String>{
 let _g=state.operation.try_lock().map_err(|_|"Operación en curso.")?;let t=token(&state).await?;action(auth::http()?.delete(format!("{MC}/minecraft/profile/skins/active")).bearer_auth(t)).await
}
#[tauri::command]
pub async fn skin_cape(state:tauri::State<'_,AuthState>,id:Option<String>)->Result<(),String>{
 let _g=state.operation.try_lock().map_err(|_|"Operación en curso.")?;let t=token(&state).await?;let c=auth::http()?;let url=format!("{MC}/minecraft/profile/capes/active");
 if let Some(id)=id{if !instances::valid_id(&id){return Err("Capa inválida.".into());}action(c.put(url).bearer_auth(t).json(&json!({"capeId":id}))).await}else{action(c.delete(url).bearer_auth(t)).await}
}
fn wardrobe()->Result<PathBuf,String>{Ok(vault::root()?.join("wardrobe.json"))}
fn load()->Result<Vec<Value>,String>{let p=wardrobe()?;match fs::read(&p){Ok(b)if b.len()<32*1024*1024=>serde_json::from_slice(&b).map_err(|_|"Guardarropa inválido.".into()),Err(e)if e.kind()==std::io::ErrorKind::NotFound=>Ok(vec![]),_=>Err("Guardarropa no disponible.".into())}}
fn save(rows:&[Value])->Result<(),String>{let p=wardrobe()?;fs::create_dir_all(vault::root()?).map_err(|_|"No se pudo crear guardarropa.")?;let tmp=p.with_extension("part");fs::write(&tmp,serde_json::to_vec(rows).map_err(|_|"Guardarropa inválido.")?).map_err(|_|"No se pudo guardar.")?;fs::rename(tmp,p).map_err(|_|"No se pudo guardar.".into())}
fn clean(s:&str)->String{let v:String=s.trim().chars().filter(|c|!c.is_control()).take(32).collect();if v.is_empty(){"Skin".into()}else{v}}
fn add(d:String,name:&str,model:&str,source:&str)->Result<Value,String>{
 decode(&d)?;let _g=LOCK.lock().map_err(|_|"Guardarropa no disponible.")?;let mut rows=load()?;if rows.len()>=80{return Err("Guardarropa lleno.".into());}
 let item=json!({"id":format!("{:032x}",rand::random::<u128>()),"name":clean(name),"variant":variant(model),"source":source,"dataUrl":d});rows.insert(0,item.clone());save(&rows)?;Ok(item)
}
#[tauri::command]
pub fn wardrobe_list()->Result<Vec<Value>,String>{let _g=LOCK.lock().map_err(|_|"Guardarropa no disponible.")?;load()}
#[tauri::command]
pub fn wardrobe_edit(op:String,id:Option<String>,payload:Option<Value>)->Result<Value,String>{
 let p=payload.unwrap_or(Value::Null);
 if op=="save"{return add(p["dataUrl"].as_str().ok_or("PNG inválido.")?.to_owned(),p["name"].as_str().unwrap_or("Skin"),p["variant"].as_str().unwrap_or("classic"),"file");}
 let id=id.filter(|s|instances::valid_id(s)).ok_or("Skin inválida.")?;
 let _g=LOCK.lock().map_err(|_|"Guardarropa no disponible.")?;let mut rows=load()?;let i=rows.iter().position(|r|r["id"]==id).ok_or("Skin no encontrada.")?;
 match op.as_str(){"remove"=>{rows.remove(i);},"rename"=>rows[i]["name"]=json!(clean(p["name"].as_str().unwrap_or("Skin"))),"variant"=>rows[i]["variant"]=json!(variant(p["variant"].as_str().unwrap_or("classic"))),_=>return Err("Operación inválida.".into())};save(&rows)?;Ok(json!({}))
}
#[tauri::command]
pub async fn skin_pick(app:AppHandle)->Result<Value,String>{
 tokio::task::spawn_blocking(move||{
 let Some(p)=app.dialog().file().add_filter("Minecraft skin",&["png"]).blocking_pick_file()else{return Ok(Value::Null)};
 let p=p.into_path().map_err(|_|"Ruta inválida.")?;let m=fs::metadata(&p).map_err(|_|"PNG no disponible.")?;if !m.is_file()||m.len()>MAX as u64{return Err("PNG demasiado grande.".into());}
 let b=fs::read(&p).map_err(|_|"PNG no disponible.")?;let(w,h)=png(&b,true)?;
 Ok(json!({"dataUrl":data(&b),"fileName":p.file_name().and_then(|v|v.to_str()).unwrap_or("skin.png"),"width":w,"height":h}))
 }).await.map_err(|_|"Selección interrumpida.")?
}
#[tauri::command]
pub async fn skin_export(app:AppHandle,data_url:String,name:String)->Result<Value,String>{
 let b=decode(&data_url)?;tokio::task::spawn_blocking(move||{
 let name=clean(&name).chars().map(|c|if "\\/:*?\"<>|".contains(c){'_'}else{c}).collect::<String>();
 let Some(p)=app.dialog().file().add_filter("PNG",&["png"]).set_file_name(format!("{name}.png")).blocking_save_file()else{return Ok(json!({"canceled":true}))};
 fs::write(p.into_path().map_err(|_|"Ruta inválida.")?,b).map_err(|_|"No se pudo guardar PNG.")?;Ok(json!({"canceled":false}))
 }).await.map_err(|_|"Exportación interrumpida.")?
}
#[tauri::command]
pub async fn skin_import_player(username:String)->Result<Value,String>{
 let name=username.trim();if name.is_empty()||name.len()>16||!name.bytes().all(|c|c.is_ascii_alphanumeric()||c==b'_'){return Err("Nombre de jugador inválido.".into());}
 let c=auth::http()?;let p=auth::json_response(c.get(format!("https://api.mojang.com/users/profiles/minecraft/{name}")),"Jugador").await?;
 let id=p["id"].as_str().filter(|s|vault::valid_id(s)).ok_or("Jugador inválido.")?;
 let p=auth::json_response(c.get(format!("https://sessionserver.mojang.com/session/minecraft/profile/{id}")),"Texturas").await?;
 let raw=p["properties"].as_array().and_then(|a|a.iter().find(|v|v["name"]=="textures")).and_then(|v|v["value"].as_str()).ok_or("No hay textura.")?;
 if raw.len()>65536{return Err("Textura inválida.".into());}let bytes=STANDARD.decode(raw).map_err(|_|"Textura inválida.")?;let t:Value=serde_json::from_slice(&bytes).map_err(|_|"Textura inválida.")?;
 let skin=&t["textures"]["SKIN"];let d=texture(&c,skin["url"].as_str().ok_or("El jugador no tiene skin personalizada.")?,true).await?;
 add(d,p["name"].as_str().unwrap_or(name),skin["metadata"]["model"].as_str().unwrap_or("classic"),"player")
}

#[tauri::command]
pub async fn wardrobe_apply(state:tauri::State<'_,AuthState>,id:String,model:Option<String>)->Result<(),String>{
 let (data,variant)={
  let _g=LOCK.lock().map_err(|_|"Guardarropa no disponible.")?;
  let rows=load()?;let item=rows.iter().find(|r|r["id"]==id).ok_or("Skin no encontrada.")?;
  (item["dataUrl"].as_str().ok_or("PNG inválido.")?.to_owned(),model.unwrap_or_else(||item["variant"].as_str().unwrap_or("classic").to_owned()))
 };
 skin_change(state,data,variant).await
}
