// Team Space browser API. All player requests are read-only. Credentials
// travel in Authorization headers, never in request URLs or exported games.
import {seasonCloudCall,seasonCloudEndpoint,validSeasonCloudId,
  validSeasonCloudToken} from "./season-sync-client.js";
const gameId=/^sg-[a-z0-9_-]{1,80}$/i;
export const teamSpaceGameId=value=>gameId.test(String(value||""));
// The Team Space list uses the same oldest-first chronology as local seasons.
// Published catalog data is not mutated; games without a date come last.
export function chronologicalTeamSpaceGames(games=[]){
  return [...games].sort((left,right)=>{
    const a=String(left?.date||""),b=String(right?.date||"");
    if(!a)return b?1:0;
    if(!b)return -1;
    return a.localeCompare(b);
  });
}
function requireConnection(connection){
  if(!validSeasonCloudId(connection?.spaceId)||!validSeasonCloudToken(connection?.readToken))
    throw Error("Team-Space-Zugang fehlt oder ist ungültig.");
  return {api:seasonCloudEndpoint(connection.api),...connection};
}
export function parseTeamSpaceInvite(fragment){
  const params=new URLSearchParams(String(fragment||"").replace(/^#/,""));
  if(!params.has("teamspace"))return null;
  const spaceId=params.get("teamspace"),readToken=params.get("key");
  if(!validSeasonCloudId(spaceId)||!validSeasonCloudToken(readToken))
    throw Error("Team-Space-Einladung enthält ungültige Zugangsdaten.");
  return {spaceId,api:seasonCloudEndpoint(params.get("api")),readToken,
    role:"reader"};
}
export function makeTeamSpaceInvite(appUrl,connection){
  const link=new URL(appUrl);
  const config=requireConnection(connection);
  link.hash=new URLSearchParams({teamspace:config.spaceId,
    key:config.readToken,api:config.api}).toString();
  return link.href;
}
async function request(connection,suffix,{fetcher=fetch,method="GET",data,adminToken,accountClient}={}){
  if(accountClient&&connection?.role==="account"&&!adminToken&&method==="GET"){
    return accountClient.fetchTeamSpaceResource(connection.spaceId,suffix);
  }
  const config=adminToken?{api:seasonCloudEndpoint(connection.api)}:requireConnection(connection);
  return seasonCloudCall(config,"/spaces/"+connection.spaceId+suffix,{
    method,data,authToken:adminToken,fetcher
  });
}
// This token is the Cloud Run registration credential, never the per-space trainer token.
export async function createTeamSpace(api,teamName,registrationToken,{fetcher=fetch}={}){
  const root=seasonCloudEndpoint(api);
  if(!String(teamName||"").trim())throw Error("Teamname fehlt.");
  let res;
  try{
    res=await seasonCloudCall({api:root},"/spaces/v2",{
      fetcher,method:"POST",authToken:registrationToken,
      data:{name:String(teamName).trim(),authVersion:2}
    });
  }catch(error){
    if(error.status===404)
      throw Error("Der Cloud-Run-Dienst unterstützt neue Team-Space-Schlüssel noch nicht. Bitte zuerst das Backend aktualisieren.");
    throw error;
  }
  const data=await res.json();
  if(!validSeasonCloudId(data.spaceId)||!validSeasonCloudToken(data.readToken)||
    !validSeasonCloudToken(data.trainerToken))
    throw Error("Der Dienst hat ungültige Team-Space-Schlüssel zurückgegeben.");
  return {api:root,spaceId:data.spaceId,readToken:data.readToken,
    trainerToken:data.trainerToken,name:data.name,role:"trainer",revision:data.revision||0};
}
export async function teamSpaceCatalog(connection,{fetcher=fetch,accountClient}={}){
  const response=await request(connection,"/catalog",{fetcher,accountClient});
  const catalog=await response.json();
  if(catalog.spaceId!==connection.spaceId||
     !Number.isInteger(catalog.revision)||catalog.revision<0||
     !Array.isArray(catalog.seasons)||!Array.isArray(catalog.games))
    throw Error("Der Team-Space-Katalog ist unvollständig.");
  for(const season of catalog.seasons){
    if(!validSeasonCloudId(season.id)||!Number.isInteger(season.revision))
      throw Error("Ungültiger Saisoneintrag im Team Space.");
  }
  for(const game of catalog.games){
    if(!teamSpaceGameId(game.id)||!Number.isInteger(game.revision)||
      !/^[a-f0-9]{64}$/i.test(game.sha256||""))
      throw Error("Ungültiger Spieleintrag im Team Space.");
  }
  return catalog;
}
async function verifiedDownload(connection,suffix,{fetcher=fetch,accountClient}={}){
  const response=await request(connection,suffix,{fetcher,accountClient});
  const text=await response.text(),expected=response.headers.get("x-content-sha256");
  if(!/^[a-f0-9]{64}$/i.test(expected||""))throw Error("Prüfsumme des Team-Space-Downloads fehlt.");
  const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(text));
  const actual=[...new Uint8Array(digest)].map(v=>v.toString(16).padStart(2,"0")).join("");
  if(actual!==expected.toLowerCase())throw Error("Der Team-Space-Download ist beschädigt.");
  const revision=Number(response.headers.get("x-item-revision"));
  if(!Number.isInteger(revision)||revision<1)throw Error("Ungültige Veröffentlichungsversion.");
  let data;
  try{data=JSON.parse(text)}catch{throw Error("Ungültige JSON-Datei im Team Space.")}
  return {data,revision,sha256:actual};
}
export function downloadTeamSpaceSeason(connection,seasonId,options){
  if(!validSeasonCloudId(seasonId))throw Error("Saisonkennung ungültig.");
  return verifiedDownload(connection,"/seasons/"+seasonId+"/download",options);
}
export function downloadTeamSpaceGame(connection,gameId,options){
  if(!teamSpaceGameId(gameId))throw Error("Spielkennung ungültig.");
  return verifiedDownload(connection,"/games/"+gameId+"/download",options);
}
export function downloadTeamSpaceLogos(connection,options){
  return verifiedDownload(connection,"/logos",options);
}
export async function publishTeamSpaceLogos(connection,logos,adminToken,expectedRevision){
  const response=await request(connection,"/publish-logos",{method:"POST",adminToken,data:{expectedRevision,logos}});
  return response.json();
}
export function downloadTeamSpaceTemplates(connection,options){
  return verifiedDownload(connection,"/templates",options);
}
export async function publishTeamSpaceTemplates(connection,templates,adminToken,expectedRevision){
  const response=await request(connection,"/publish-templates",{
    method:"POST",adminToken,data:{expectedRevision,templates}
  });
  return response.json();
}
export async function publishTeamSpaceSeason(connection,archive,adminToken,
    expectedRevision,seasonId=null,{fetcher=fetch}={}){
  if(!Number.isInteger(expectedRevision)||expectedRevision<0)
    throw Error("Katalogversion ungültig.");
  const data={expectedRevision,archive};
  if(seasonId){
    if(!validSeasonCloudId(seasonId))throw Error("Saisonkennung ungültig.");
    data.seasonId=seasonId;
  }
  const response=await request(connection,"/publish-season",{
    method:"POST",data,adminToken,fetcher
  });
  return response.json();
}
export async function publishTeamSpaceGame(connection,game,adminToken,
    expectedRevision,{gameId,seasonId,fileName}={}, {fetcher=fetch}={}){
  if(!Number.isInteger(expectedRevision)||expectedRevision<0)
    throw Error("Katalogversion ungültig.");
  if(gameId&&!teamSpaceGameId(gameId))throw Error("Spielkennung ungültig.");
  if(seasonId&&!validSeasonCloudId(seasonId))throw Error("Saisonkennung ungültig.");
  const response=await request(connection,"/publish-game",{
    method:"POST",adminToken,fetcher,
    data:{expectedRevision,game,...(gameId?{gameId}:{}),
      ...(seasonId?{seasonId}:{}),...(fileName?{fileName}:{})}
  });
  return response.json();
}
// A migrated space can be claimed exactly once with the registration credential.
export async function claimTeamSpaceTrainerToken(connection,registrationToken,{fetcher=fetch}={}){
  const response=await request(connection,"/claim-trainer",{
    fetcher,method:"POST",adminToken:registrationToken
  });
  const data=await response.json();
  if(data.spaceId!==connection.spaceId||!validSeasonCloudToken(data.trainerToken))
    throw Error("Ungültiger neuer Team-Space-Trainer-Schlüssel.");
  return data.trainerToken;
}
export async function verifyTeamSpaceTrainerToken(connection,trainerToken,{fetcher=fetch}={}){
  const response=await request(connection,"/verify-trainer",{
    fetcher,method:"POST",adminToken:trainerToken
  });
  const data=await response.json();
  if(data.spaceId!==connection.spaceId||!["individual","legacy"].includes(data.trainerAccess))
    throw Error("Trainerzugang konnte nicht überprüft werden.");
  return data;
}
export async function rotateTeamSpaceTrainerToken(connection,trainerToken,{fetcher=fetch}={}){
  const response=await request(connection,"/rotate-trainer",{
    fetcher,method:"POST",adminToken:trainerToken
  });
  const data=await response.json();
  if(data.spaceId!==connection.spaceId||!validSeasonCloudToken(data.trainerToken))
    throw Error("Ungültiger neuer Team-Space-Trainer-Schlüssel.");
  return data.trainerToken;
}
export async function rotateTeamSpaceReadToken(connection,adminToken,{fetcher=fetch}={}){
  const response=await request(connection,"/rotate-reader",{
    fetcher,method:"POST",adminToken
  });
  const data=await response.json();
  if(!validSeasonCloudToken(data.readToken))
    throw Error("Neuer Team-Space-Leseschlüssel ungültig.");
  return {...connection,readToken:data.readToken};
}
