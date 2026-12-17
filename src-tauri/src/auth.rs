use crate::{vault::{self,Account,Profile,Vault},API};
use base64::{Engine,engine::general_purpose::URL_SAFE_NO_PAD};
use rand::{rngs::OsRng,RngCore};
use reqwest::{Client,RequestBuilder,Url};
use serde::Serialize;
use serde_json::{Value,json};
use sha2::{Digest,Sha256};
use std::{sync::atomic::{AtomicBool,Ordering},time::Duration};
use tokio::{sync::Mutex,net::TcpListener,io::{AsyncReadExt,AsyncWriteExt},time::{Instant,timeout}};

const CLIENT_ID:&str="816bdece-6741-4e5e-aefb-c1153e8df64c";
const SCOPE:&str="XboxLive.signin offline_access";
const AUTH:&str="https://login.microsoftonline.com/consumers/oauth2/v2.0";
pub struct AuthState { pub session:Mutex<Option<Session>>, pub(crate) operation:Mutex<()>, cancel:AtomicBool }
impl Default for AuthState {fn default()->Self{Self{session:Mutex::new(None),operation:Mutex::new(()),cancel:AtomicBool::new(false)}}}
#[derive(Clone)]
pub struct Session {pub profile:Profile,pub backend_token:String,pub permissions:Vec<String>,pub mc_token:String,pub xuid:String,pub mc_expires_at:Instant}
#[derive(Serialize)]
#[serde(rename_all="camelCase")]
pub struct AccountStatus {prepared:bool,active_id:Option<String>,accounts:Vec<Profile>,signed_in:bool,permissions:Vec<String>}
// A single pool per process. Client::clone shares the connection/DNS machinery;
 // credentials stay on individual requests, redirects remain disabled.
 pub fn http()->Result<Client,String>{
  static HTTP:std::sync::OnceLock<Result<Client,String>>=std::sync::OnceLock::new();
  HTTP.get_or_init(||Client::builder().https_only(true).redirect(reqwest::redirect::Policy::none())
   .connect_timeout(Duration::from_secs(8)).timeout(Duration::from_secs(25))
   .pool_idle_timeout(Duration::from_secs(60)).pool_max_idle_per_host(4)
   .user_agent(concat!("SG-Client/",env!("CARGO_PKG_VERSION"))).build()
   .map_err(|_|"No se pudo inicializar HTTPS.".into())).clone()
 }
pub async fn json_response(request:RequestBuilder,stage:&str)->Result<Value,String>{
    let r=request.send().await.map_err(|_|{crate::app_log::error("network","API connection failed");format!("{stage}: no se pudo conectar.")})?;
    decode_json(r,stage).await
}
async fn decode_json(mut r:reqwest::Response,stage:&str)->Result<Value,String>{
    let status=r.status();
    let label=match stage{"XSTS"=>"Xbox XSTS HTTP status","Xbox"=>"Xbox HTTP status","Microsoft"=>"Microsoft HTTP status","Minecraft"=>"Minecraft HTTP status",_=>"API HTTP status"};
    crate::app_log::count("network",label,status.as_u16() as u64);
    let mut data=Vec::new();
    while let Some(chunk)=r.chunk().await.map_err(|_|format!("{stage}: respuesta incompleta."))?{
        if data.len()+chunk.len()>16*1024*1024{return Err(format!("{stage}: respuesta demasiado grande."));}
        data.extend_from_slice(&chunk);
    }
    let v:Value=serde_json::from_slice(&data).map_err(|_|format!("{stage}: respuesta JSON inválida (HTTP {}).",status.as_u16()))?;
    if !status.is_success()||v["code"]=="BANNED"{
        if v["code"]=="BANNED"{return Err("La cuenta o el equipo están bloqueados por SG-Client.".into());}
        if stage=="XSTS" && v["XErr"]==2148916233u64{return Err("La cuenta necesita un perfil de Xbox.".into());}
        if stage=="XSTS" && v["XErr"]==2148916238u64{return Err("La cuenta necesita pertenecer a un grupo familiar de Microsoft.".into());}
        return Err(format!("{stage}: HTTP {}.",status.as_u16()));
    }
    Ok(v)
}
fn field<'a>(v:&'a Value,key:&str,stage:&str)->Result<&'a str,String>{v[key].as_str().filter(|s|!s.is_empty()).ok_or_else(||format!("{stage}: respuesta inválida."))}
pub fn backend(client:&Client,path:&str,token:Option<&str>)->RequestBuilder{
    let r=client.get(format!("{API}{path}")).header("X-SG-Multi-Loader","1");
    if let Some(t)=token{r.bearer_auth(t)}else{r}
}
fn random()->String{let mut b=[0u8;32];OsRng.fill_bytes(&mut b);URL_SAFE_NO_PAD.encode(b)}
async fn browser_code(state:&AuthState)->Result<(String,String,String),String>{
    let verifier=random();let challenge=URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));let nonce=random();
    let listener=TcpListener::bind("127.0.0.1:0").await.map_err(|_|"No se pudo iniciar el callback local.")?;
    let redirect=format!("http://127.0.0.1:{}/callback",listener.local_addr().map_err(|_|"Callback inválido.")?.port());
    let mut url=Url::parse(&format!("{AUTH}/authorize")).map_err(|_|"URL de autenticación inválida.")?;
    url.query_pairs_mut().extend_pairs([("client_id",CLIENT_ID),("response_type","code"),("redirect_uri",redirect.as_str()),("response_mode","query"),("scope",SCOPE),("code_challenge",challenge.as_str()),("code_challenge_method","S256"),("state",nonce.as_str()),("prompt","select_account")]);
    tauri_plugin_opener::open_url(url.as_str(),None::<&str>).map_err(|_|"No se pudo abrir Microsoft en el navegador.")?;
    let deadline=Instant::now()+Duration::from_secs(300);
    loop{
        if state.cancel.load(Ordering::Acquire){return Err("Inicio de sesión cancelado.".into());}
        if Instant::now()>=deadline{return Err("El inicio de sesión expiró.".into());}
        let Ok(accepted)=timeout(Duration::from_millis(250),listener.accept()).await else{continue};
        let (mut stream,_)=accepted.map_err(|_|"Error de callback local.")?;
        let parsed=timeout(Duration::from_secs(2),async{
            let mut bytes=Vec::new();let mut chunk=[0u8;1024];
            while bytes.len()<8192{
                let n=stream.read(&mut chunk).await.ok()?;if n==0{return None;}
                bytes.extend_from_slice(&chunk[..n]);
                if bytes.windows(4).any(|w|w==b"\r\n\r\n"){break;}
            }
            let line=std::str::from_utf8(&bytes).ok()?.lines().next()?;
            let mut parts=line.split_whitespace();if parts.next()? != "GET"{return None;}
            let path=parts.next()?;if !path.starts_with("/callback?"){return None;}
            let u=Url::parse(&format!("http://127.0.0.1{path}")).ok()?;
            let q:std::collections::HashMap<_,_>=u.query_pairs().into_owned().collect();
            if q.get("state")!=Some(&nonce){return None;}
            Some(q.get("code").filter(|s|!s.is_empty()).cloned())
        }).await.ok().flatten();
        let response=if matches!(&parsed,Some(Some(_))){"HTTP/1.1 200 OK\r\nContent-Type: text/plain; charset=utf-8\r\nCache-Control: no-store\r\nConnection: close\r\n\r\nSG-Client: vuelve al launcher. Puedes cerrar esta pestana."}else{"HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\nInvalid or cancelled callback."};
        let _=timeout(Duration::from_secs(2),stream.write_all(response.as_bytes())).await;
        match parsed{Some(Some(code))=>return Ok((code,verifier,redirect)),Some(None)=>return Err("Microsoft canceló el inicio de sesión.".into()),None=>continue}
    }
}
async fn exchange(client:&Client,form:&[(&str,&str)])->Result<Value,String>{json_response(client.post(format!("{AUTH}/token")).form(form),"Microsoft").await}
// A process-wide cooldown prevents repeated Play clicks from hammering Microsoft.
static MC_COOLDOWN:Mutex<Option<Instant>>=Mutex::const_new(None);
fn retry_delay(value:Option<&str>)->Duration{
    let seconds=value.and_then(|v|v.trim().parse::<u64>().ok().or_else(||httpdate::parse_http_date(v).ok().map(|d|d.duration_since(std::time::SystemTime::now()).unwrap_or_default().as_secs().saturating_add(1)))).unwrap_or(60);
    Duration::from_secs(seconds.max(1))
}
async fn minecraft_login(client:&Client,identity:&str)->Result<Value,String>{
    let mut cooldown=MC_COOLDOWN.lock().await;
    if let Some(until)=*cooldown{if let Some(remaining)=until.checked_duration_since(Instant::now()){return Err(format!("Minecraft: límite temporal de autenticación (HTTP 429). Reintenta en {} s.",remaining.as_secs().saturating_add(1)));}}
    for attempt in 0..2{
        let r=client.post("https://api.minecraftservices.com/authentication/login_with_xbox").json(&json!({"identityToken":identity})).send().await.map_err(|_|"Minecraft: no se pudo conectar.")?;
        if r.status().as_u16()!=429{*cooldown=None;return decode_json(r,"Minecraft").await;}
        let delay=retry_delay(r.headers().get(reqwest::header::RETRY_AFTER).and_then(|v|v.to_str().ok()));
        drop(r);
        // Keep long Retry-After periods intact rather than retrying too early.
        *cooldown=Instant::now().checked_add(delay);
        if attempt==0&&delay<=Duration::from_secs(15){tokio::time::sleep(delay).await;continue;}
        return Err(format!("Minecraft: límite temporal de autenticación (HTTP 429). Reintenta en {} s.",delay.as_secs()));
    }
    Err("Minecraft: límite temporal de autenticación.".into())
}
// Reuse only the selected account's unexpired Minecraft session, never another
// account's credentials. Ask the backend to validate the token on each launch.
// An expired/invalid backend token may be renewed; explicit denial is not.
pub async fn launch_session(state:&AuthState,id:&str)->Result<Session,String>{
    let cached=state.session.lock().await.clone();
    if let Some(s)=cached.filter(|s|s.profile.id==id&&s.mc_expires_at>Instant::now()+Duration::from_secs(120)){
        let c=http()?;
        let r=backend(&c,"/api/auth/verify",Some(&s.backend_token)).send().await.map_err(|_|"SG-Client: no se pudo verificar la sesión.")?;
        let status=r.status().as_u16();
        if status==401{
            let v:Value=r.json().await.unwrap_or(Value::Null);
            if v["code"]=="BANNED"{return Err("La cuenta o el equipo están bloqueados por SG-Client.".into());}
        }else{
            let v=decode_json(r,"Verificación de sesión").await?;
            if v["ok"]==false||v["valid"]==false{return Err("La sesión del juego dejó de ser válida.".into());}
            return Ok(s);
        }
    }
    fresh_for(state,id,false).await
}
async fn complete(client:&Client,ms:Value,old_refresh:Option<&str>,hwid:&str)->Result<(Account,Session),String>{
    let access=field(&ms,"access_token","Microsoft")?;
    let refresh=ms["refresh_token"].as_str().filter(|s|!s.is_empty()).or(old_refresh).ok_or("Microsoft no devolvió una sesión renovable.")?;
    let xbl=json_response(client.post("https://user.auth.xboxlive.com/user/authenticate").json(&json!({"Properties":{"AuthMethod":"RPS","SiteName":"user.auth.xboxlive.com","RpsTicket":format!("d={access}")},"RelyingParty":"http://auth.xboxlive.com","TokenType":"JWT"})),"Xbox Live").await?;
    let xbl_token=field(&xbl,"Token","Xbox Live")?;
    let xsts=json_response(client.post("https://xsts.auth.xboxlive.com/xsts/authorize").json(&json!({"Properties":{"SandboxId":"RETAIL","UserTokens":[xbl_token]},"RelyingParty":"rp://api.minecraftservices.com/","TokenType":"JWT"})),"XSTS").await?;
    let uhs=xsts.pointer("/DisplayClaims/xui/0/uhs").and_then(Value::as_str).ok_or("XSTS: perfil inválido.")?;
    let xt=field(&xsts,"Token","XSTS")?;
    let mc=minecraft_login(client,&format!("XBL3.0 x={uhs};{xt}")).await?;
    let mc_expires_at=Instant::now()+Duration::from_secs(mc["expires_in"].as_u64().unwrap_or(300).min(86400));
    let mt=field(&mc,"access_token","Minecraft")?;
    let p=json_response(client.get("https://api.minecraftservices.com/minecraft/profile").bearer_auth(mt),"Perfil de Minecraft").await?;
    let id=field(&p,"id","Minecraft")?.to_ascii_lowercase();
    let name=field(&p,"name","Minecraft")?.to_string();
    if !vault::valid_id(&id)||name.len()>16{return Err("Perfil de Minecraft inválido.".into());}
    let profile=Profile{id,name};
    let remote=json_response(client.post(format!("{API}/api/auth/session")).header("X-SG-Multi-Loader","1").json(&json!({"mcAccessToken":mt,"hwid":hwid})),"SG-Client").await?;
    let backend_token=field(&remote,"token","SG-Client")?.to_string();
    let permissions=remote["permissions"].as_array().map(|a|a.iter().filter_map(Value::as_str).map(str::to_owned).collect()).unwrap_or_default();
    Ok((Account{profile:profile.clone(),refresh_token:refresh.to_string()},Session{profile,backend_token,permissions,mc_token:mt.to_string(),xuid:xsts.pointer("/DisplayClaims/xui/0/xid").and_then(Value::as_str).unwrap_or("").to_owned(),mc_expires_at}))
}
async fn snapshot(state:&AuthState,v:Option<Vault>)->AccountStatus{
    let s=state.session.lock().await;let active=s.as_ref().map(|s|s.profile.id.clone());
    AccountStatus{prepared:v.is_some(),active_id:active.or_else(||v.as_ref().and_then(|v|v.active_id.clone())),accounts:v.map(|v|v.accounts.into_iter().map(|a|a.profile).collect()).unwrap_or_default(),signed_in:s.is_some(),permissions:s.as_ref().map(|s|s.permissions.clone()).unwrap_or_default()}
}
#[tauri::command]
pub async fn account_status(state:tauri::State<'_,AuthState>)->Result<AccountStatus,String>{let _op=timeout(Duration::from_secs(30),state.operation.lock()).await.map_err(|_|"Otra operación está tardando demasiado. Reintenta.")?;Ok(snapshot(&state,vault::load_optional()?).await)}
#[tauri::command]
pub async fn account_restore(state:tauri::State<'_,AuthState>)->Result<AccountStatus,String>{
 let _op=timeout(Duration::from_secs(30),state.operation.lock()).await.map_err(|_|"Otra operación está tardando demasiado. Reintenta.")?;
 let v=vault::load_optional()?;
 if let Some(id)=v.as_ref().and_then(|v|v.active_id.as_ref()){
  crate::app_log::info("auth","Restoring saved account");
  fresh_for(&state,id,true).await.map_err(|e|{crate::app_log::error("auth","Saved account restore failed");e})?;
  crate::app_log::info("auth","Saved account restored");
  return Ok(snapshot(&state,Some(vault::load()?)).await);
 }
 Ok(snapshot(&state,v).await)
}
#[tauri::command]
pub async fn account_login(state:tauri::State<'_,AuthState>)->Result<AccountStatus,String>{
    crate::app_log::info("auth","Interactive login requested");
    state.cancel.store(false,Ordering::Release);
    let _op=timeout(Duration::from_secs(30),state.operation.lock()).await.map_err(|_|"Otra operación está tardando demasiado. Reintenta.")?;
    if state.cancel.load(Ordering::Acquire){return Err("Inicio de sesión cancelado.".into());}
    let mut v=vault::for_login()?;
    let client=http()?;let (code,verifier,redirect)=browser_code(&state).await.map_err(|e|{crate::app_log::error("auth","Interactive login incomplete");e})?;
    let ms=exchange(&client,&[("client_id",CLIENT_ID),("grant_type","authorization_code"),("code",&code),("redirect_uri",&redirect),("code_verifier",&verifier),("scope",SCOPE)]).await?;
    let (a,s)=complete(&client,ms,None,&v.hwid).await?;
    v.accounts.retain(|old|old.profile.id!=a.profile.id);v.active_id=Some(a.profile.id.clone());v.accounts.push(a);vault::save(&v)?;
    *state.session.lock().await=Some(s);crate::app_log::info("auth","Interactive login completed");Ok(snapshot(&state,Some(v)).await)
}
#[tauri::command]
pub fn account_cancel(state:tauri::State<'_,AuthState>){state.cancel.store(true,Ordering::Release);}
// Call with the operation lock held; refresh of a launch account does not change active selection.
pub async fn fresh_for(state:&AuthState,id:&str,activate:bool)->Result<Session,String>{
    let mut v=vault::load()?;
    let old=v.accounts.iter().find(|a|a.profile.id==id).cloned().ok_or("Cuenta no encontrada.")?;
    let client=http()?;
    let ms=exchange(&client,&[("client_id",CLIENT_ID),("grant_type","refresh_token"),("refresh_token",&old.refresh_token),("scope",SCOPE)]).await?;
    if let Some(r)=ms["refresh_token"].as_str().filter(|s|!s.is_empty()){
        if let Some(a)=v.accounts.iter_mut().find(|a|a.profile.id==id){a.refresh_token=r.to_string();}
        vault::save(&v)?;
    }
    let (a,s)=complete(&client,ms,Some(&old.refresh_token),&v.hwid).await?;
    if a.profile.id!=id{return Err("Microsoft devolvió una cuenta diferente.".into());}
    v.accounts.retain(|old|old.profile.id!=id);if activate{v.active_id=Some(id.to_owned());}v.accounts.push(a);vault::save(&v)?;
    if v.active_id.as_deref()==Some(id){*state.session.lock().await=Some(s.clone());}
    Ok(s)
}
#[tauri::command]
pub async fn account_switch(state:tauri::State<'_,AuthState>,id:Option<String>)->Result<AccountStatus,String>{
    let _op=timeout(Duration::from_secs(30),state.operation.lock()).await.map_err(|_|"Otra operación está tardando demasiado. Reintenta.")?;
    let id=id.or(vault::load()?.active_id).ok_or("No hay cuenta guardada.")?;
    fresh_for(&state,&id,true).await?;Ok(snapshot(&state,Some(vault::load()?)).await)
}
#[tauri::command]
pub async fn account_remove(state:tauri::State<'_,AuthState>,games:tauri::State<'_,crate::game_launch::GameState>,id:String)->Result<AccountStatus,String>{
    let _op=state.operation.try_lock().map_err(|_|"Operación de cuenta en curso.")?;
    if games.account_in_use(&id){return Err("Cierra los juegos que usan esta cuenta antes de eliminarla.".into());}
    let mut v=vault::load()?;if !v.accounts.iter().any(|a|a.profile.id==id){return Err("Cuenta no encontrada.".into());}
    v.accounts.retain(|a|a.profile.id!=id);if v.active_id.as_deref()==Some(id.as_str()){v.active_id=None;}vault::save(&v)?;
    let mut s=state.session.lock().await;if s.as_ref().is_some_and(|s|s.profile.id==id){*s=None;}drop(s);
    Ok(snapshot(&state,Some(v)).await)
}
pub async fn token(state:&AuthState)->Result<String,String>{state.session.lock().await.as_ref().map(|s|s.backend_token.clone()).ok_or("Inicia sesión primero.".into())}

#[cfg(test)]
mod rate_tests{use super::*;#[test]fn retry_after_respected(){assert_eq!(retry_delay(Some("120")),Duration::from_secs(120));assert_eq!(retry_delay(None),Duration::from_secs(60));assert_eq!(retry_delay(Some("0")),Duration::from_secs(1));}}
