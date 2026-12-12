// Optional Firebase email/password login for the Team Space trainer registry.
// No Firebase password or Firebase ID token is written into season/game exports.
import {seasonCloudEndpoint,validSeasonCloudId} from "./season-sync-client.js";

const AUTH_API="https://identitytoolkit.googleapis.com/v1/accounts:";
const REFRESH_API="https://securetoken.googleapis.com/v1/token";
const SESSION_KEY="handballSpielanalyse.trainerAuthRefresh";
const ERRORS={
  EMAIL_EXISTS:"Diese E-Mail-Adresse ist bereits registriert.",
  EMAIL_NOT_FOUND:"E-Mail-Adresse oder Passwort ist nicht korrekt.",
  INVALID_PASSWORD:"E-Mail-Adresse oder Passwort ist nicht korrekt.",
  INVALID_LOGIN_CREDENTIALS:"E-Mail-Adresse oder Passwort ist nicht korrekt.",
  INVALID_EMAIL:"Bitte eine gültige E-Mail-Adresse eingeben.",
  WEAK_PASSWORD:"Das Passwort ist zu schwach. Mindestens sechs Zeichen verwenden.",
  TOO_MANY_ATTEMPTS_TRY_LATER:"Zu viele Anmeldeversuche. Bitte später erneut versuchen.",
  USER_DISABLED:"Dieses Konto wurde deaktiviert.",
  EMAIL_NOT_VERIFIED:"Bitte die E-Mail-Bestätigung öffnen und anschließend erneut prüfen.",
  INVALID_REFRESH_TOKEN:"Die Anmeldung ist abgelaufen. Bitte erneut anmelden."
};
export function trainerAuthError(code){
  const key=String(code||"").split(" : ")[0].trim();
  return ERRORS[key]||"Anmeldung fehlgeschlagen: "+key;
}
export function createTrainerAuthClient(api,{
  fetcher=fetch,session=sessionStorage,
  persistent=typeof localStorage==="undefined"?null:localStorage
}={}){
  const endpoint=seasonCloudEndpoint(api),sessionKey=SESSION_KEY+":"+endpoint;
  const persistentKey=sessionKey+":remember-device";
  // Persistent sign-in is explicit and local to this PWA installation.
  // Never persist a password or ID token. Firebase still validates/revokes
  // the refresh token and every sensitive request checks server-side rights.
  let savedRefreshToken="";
  try{savedRefreshToken=persistent?.getItem(persistentKey)||""}
  catch{/* Storage can be blocked; session-only sign-in still works. */}
  let rememberDevice=Boolean(savedRefreshToken);
  let config=null,idToken="",
    refreshToken=session.getItem(sessionKey)||savedRefreshToken,expiry=0;
  function setRememberDevice(enabled){
    const next=Boolean(enabled);
    if(next){
      if(!persistent)throw Error("Dauerhafte Anmeldung ist in diesem Browser nicht verfügbar.");
      try{
        if(refreshToken)persistent.setItem(persistentKey,refreshToken);
      }catch{
        throw Error("Die Anmeldung kann auf diesem Gerät nicht dauerhaft gespeichert werden.");
      }
    }else{
      try{persistent?.removeItem(persistentKey)}
      catch{throw Error("Der lokal gespeicherte Anmeldeschlüssel konnte nicht gelöscht werden. Bitte lokale Websitedaten prüfen.")}
    }
    rememberDevice=next;
    return rememberDevice;
  }
  async function jsonFetch(url,body,{bearer}={}){
    const result=await fetcher(url,{method:"POST",cache:"no-store",redirect:"error",
      headers:{"Content-Type":"application/json",Accept:"application/json",
        ...(bearer?{Authorization:"Bearer "+bearer}:{})},
      body:JSON.stringify(body)});
    const data=await result.json().catch(()=>({}));
    if(!result.ok){
      const code=data.error?.message||data.error?.code||"HTTP "+result.status;
      const error=new Error(url.startsWith(AUTH_API)||url.startsWith(REFRESH_API)
        ?trainerAuthError(code):(data.error?.message||"HTTP "+result.status));
      error.code=data.error?.code||code;error.status=result.status;
      throw error;
    }
    return data;
  }
  async function getConfig(){
    if(config)return config;
    const result=await fetcher(endpoint+"/trainer-auth/config",{
      method:"GET",cache:"no-store",redirect:"error"});
    if(!result.ok)throw Error("Der Cloud-Dienst unterstützt die Trainerregistrierung noch nicht.");
    const data=await result.json();
    if(!data?.enabled){config={enabled:false};return config;}
    if(!/^[A-Za-z0-9_-]{10,200}$/.test(String(data.apiKey||""))||
      !/^[a-z0-9-]{4,100}$/.test(String(data.projectId||"")))
      throw Error("Die Firebase-Konfiguration des Dienstes ist ungültig.");
    config={enabled:true,apiKey:data.apiKey,projectId:data.projectId};
    return config;
  }
  async function requireConfig(){
    const c=await getConfig();
    if(!c.enabled)throw Error("Die Traineranmeldung ist noch nicht konfiguriert.");
    return c;
  }
  async function firebaseAction(operation,data){
    const c=await requireConfig();
    return jsonFetch(AUTH_API+operation+"?key="+encodeURIComponent(c.apiKey),data);
  }
  function storeSession(data){
    if(!data.idToken||!data.refreshToken)throw Error("Firebase-Anmeldung unvollständig.");
    idToken=data.idToken;refreshToken=data.refreshToken;
    expiry=Date.now()+Math.max(30,Number(data.expiresIn||3600))*1000;
    session.setItem(sessionKey,refreshToken);
    if(rememberDevice)setRememberDevice(true);
  }
  async function refresh(force=false){
    const c=await requireConfig();
    if(!force&&idToken&&Date.now()<expiry-60000)return idToken;
    if(!refreshToken)throw Error("Bitte anmelden.");
    const result=await fetcher(REFRESH_API+"?key="+encodeURIComponent(c.apiKey),{
      method:"POST",cache:"no-store",redirect:"error",
      headers:{"Content-Type":"application/x-www-form-urlencoded"},
      body:new URLSearchParams({grant_type:"refresh_token",refresh_token:refreshToken}).toString()});
    const data=await result.json().catch(()=>({}));
    if(!result.ok){
      idToken="";refreshToken="";expiry=0;session.removeItem(sessionKey);
      try{persistent?.removeItem(persistentKey)}catch{}
      rememberDevice=false;
      throw Error(trainerAuthError(data?.error?.message||"INVALID_REFRESH_TOKEN"));
    }
    storeSession({idToken:data.id_token,refreshToken:data.refresh_token,
      expiresIn:data.expires_in});
    return idToken;
  }
  async function signup(email,password){
    const data=await firebaseAction("signUp",{email,password,returnSecureToken:true});
    storeSession(data);
    await requestVerification();
    return data;
  }
  async function login(email,password){
    const data=await firebaseAction("signInWithPassword",{email,password,returnSecureToken:true});
    storeSession(data);
    return data;
  }
  function logout(){
    idToken="";refreshToken="";expiry=0;session.removeItem(sessionKey);
    try{persistent?.removeItem(persistentKey)}catch{}
    rememberDevice=false;
  }
  async function requestVerification(){
    return firebaseAction("sendOobCode",{requestType:"VERIFY_EMAIL",idToken:await refresh()});
  }
  async function resetPassword(email){
    return firebaseAction("sendOobCode",{requestType:"PASSWORD_RESET",email});
  }
  async function call(path,{method="GET",data,retry=true,teamSpace=false,raw=false}={}){
    const jwt=await refresh();
    const response=await fetcher(endpoint+(teamSpace?"":"/trainer-auth")+path,{
      method,cache:"no-store",redirect:"error",
      headers:{Authorization:"Bearer "+jwt,Accept:"application/json",
        ...(data!==undefined?{"Content-Type":"application/json"}:{})},
      ...(data!==undefined?{body:JSON.stringify(data)}:{})});
    if(response.status===401&&retry){
      await refresh(true);
      return call(path,{method,data,retry:false,teamSpace,raw});
    }
    if(raw&&response.ok)return response;
    const json=await response.json().catch(()=>({}));
    if(!response.ok){
      const error=new Error(json.error?.message||"Trainer-API HTTP "+response.status);
      error.status=response.status;error.code=json.error?.code;throw error;
    }
    return json;
  }
  async function me(){return call("/me")}
  async function register(){return call("/register",{method:"POST",data:{}})}
  async function claimFirstAdmin(registrationToken){
    if(!/^[A-Za-z0-9_-]{32,256}$/.test(String(registrationToken||"")))
      throw Error("Bitte den zentralen Registrierungsschlüssel eingeben.");
    return call("/admin/bootstrap",{method:"POST",data:{registrationToken}});
  }
  async function listSpaces(){return call("/spaces")}
  async function createSpace(name){return call("/spaces",{method:"POST",data:{name}})}
  async function createSeason(spaceId,name,expectedRevision){
    if(!validSeasonCloudId(spaceId))throw Error("Team-Space-ID ungültig.");
    return call("/spaces/"+spaceId+"/seasons",{
      method:"POST",data:{name,expectedRevision}});
  }
  async function catalog(spaceId){
    if(!validSeasonCloudId(spaceId))throw Error("Team-Space-ID ungültig.");
    return call("/spaces/"+spaceId+"/catalog");
  }
  // Writes use the current verified Firebase session. No separate publisher key
  // is exposed to the browser or stored with the game or season.
  async function publishSeason(spaceId,archive,expectedRevision,seasonId=null){
    if(!validSeasonCloudId(spaceId)||seasonId&&!validSeasonCloudId(seasonId))
      throw Error("Team-Space- oder Saison-ID ungültig.");
    return call("/spaces/"+spaceId+"/publish-season",{
      teamSpace:true,method:"POST",data:{expectedRevision,archive,
        ...(seasonId?{seasonId}:{})}
    });
  }
  async function publishGame(spaceId,game,expectedRevision,{gameId,seasonId,fileName}={}){
    if(!validSeasonCloudId(spaceId)||seasonId&&!validSeasonCloudId(seasonId))
      throw Error("Team-Space- oder Saison-ID ungültig.");
    if(gameId&&!/^sg-[a-z0-9_-]{1,80}$/i.test(gameId))
      throw Error("Spielkennung ungültig.");
    return call("/spaces/"+spaceId+"/publish-game",{
      teamSpace:true,method:"POST",data:{expectedRevision,game,
        ...(gameId?{gameId}:{}),...(seasonId?{seasonId}:{}),
        ...(fileName?{fileName}:{})}
    });
  }
  async function publishLogos(spaceId,logos,expectedRevision){
    if(!validSeasonCloudId(spaceId))throw Error("Team-Space-ID ungültig.");
    return call("/spaces/"+spaceId+"/publish-logos",{teamSpace:true,method:"POST",data:{expectedRevision,logos}});
  }
  async function publishTemplates(spaceId,templates,expectedRevision){
    if(!validSeasonCloudId(spaceId))throw Error("Team-Space-ID ungültig.");
    return call("/spaces/"+spaceId+"/publish-templates",{
      teamSpace:true,method:"POST",data:{expectedRevision,templates}
    });
  }
  // This is an authenticated resource request (not a player invite). Raw
  // responses keep the download checksum and revision headers intact.
  async function fetchTeamSpaceResource(spaceId,suffix){
    if(!validSeasonCloudId(spaceId)||
      !(suffix==="/catalog"||suffix==="/templates"||suffix==="/logos"||
        /^\/seasons\/[0-9a-f-]{36}\/download$/i.test(suffix)||
        /^\/games\/sg-[a-z0-9_-]{1,80}\/download$/i.test(suffix)))
      throw Error("Team-Space-Ressource ungültig.");
    return call("/spaces/"+spaceId+suffix,{teamSpace:true,raw:true});
  }
  async function linkSpace(spaceId,trainerToken){
    if(!validSeasonCloudId(spaceId))throw Error("Team-Space-ID ungültig.");
    if(!/^trainer_[A-Za-z0-9_-]{32,256}$/.test(String(trainerToken||"")))
      throw Error("Bitte den individuellen Trainer-Schlüssel angeben.");
    return call("/spaces/"+spaceId+"/link",{
      method:"POST",data:{trainerToken}
    });
  }
  async function issuePublisherKey(spaceId){
    if(!validSeasonCloudId(spaceId))throw Error("Team-Space-ID ungültig.");
    return call("/admin/spaces/"+spaceId+"/publisher-key",{method:"POST",data:{}});
  }
  async function listUsers(){return call("/admin/users")}
  async function setApproval(uid,status){
    if(!/^[A-Za-z0-9_-]{1,128}$/.test(String(uid||"")))
      throw Error("Ungültige Benutzerkennung.");
    if(!["approved","suspended"].includes(status))
      throw Error("Ungültiger Freigabestatus.");
    return call("/admin/users/"+uid,{method:"POST",data:{status}});
  }
  return {getConfig,signup,login,logout,requestVerification,resetPassword,
    refresh,me,register,claimFirstAdmin,listSpaces,createSpace,createSeason,catalog,
    listUsers,setApproval,issuePublisherKey,publishSeason,publishGame,publishTemplates,publishLogos,
    fetchTeamSpaceResource,linkSpace,
    hasSession:()=>Boolean(refreshToken),
    rememberDevice:()=>rememberDevice,setRememberDevice,api:endpoint};
}
