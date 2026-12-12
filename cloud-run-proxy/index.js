import express from "express";
import { request as httpsRequest } from "node:https";
import { resolve4, resolve6 } from "node:dns/promises";
import { Readable } from "node:stream";
import { createHash, timingSafeEqual } from "node:crypto";
import { fetchHandball360TeamSchedule, validateTeamScheduleRequest } from "./schedule.js";
import { validateNuLigaUrl, fetchNuLigaHtml } from "./nuliga-fetch.js";
import { fetchClientToken, ClientTokenError } from "./client-token.js";

const BASE_URL = "https://www.handball.net";
const TIMEOUT_MS = 30_000;
const PORT = Number(process.env.PORT || 8080);

class ApiError extends Error {
  constructor(status, code, message, details = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function jsonResponse(res, data, status = 200, extraHeaders = {}) {
  res.status(status);
  res.set({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...extraHeaders,
  });
  return res.send(JSON.stringify(data));
}

function configuredOrigins() {
  const configuration = process.env.ALLOWED_ORIGINS || "";
  const origins = configuration.split(",").map((value) => value.trim()).filter(Boolean);

  for (const allowedOrigin of origins) {
    let url;
    try {
      url = new URL(allowedOrigin);
    } catch {
      throw new ApiError(
        500,
        "CONFIGURATION_ERROR",
        "ALLOWED_ORIGINS enthaelt eine ungueltige Origin.",
      );
    }

    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.origin !== allowedOrigin
    ) {
      throw new ApiError(
        500,
        "CONFIGURATION_ERROR",
        "ALLOWED_ORIGINS darf nur exakte HTTP(S)-Origins ohne Pfad enthalten; * und null sind nicht erlaubt.",
      );
    }
  }

  return origins;
}

function corsHeaders(req) {
  const headers = {
    Vary: req.method === "OPTIONS"
      ? "Origin, Access-Control-Request-Method, Access-Control-Request-Headers"
      : "Origin",
  };

  const origin = req.get("Origin");
  if (!origin) return headers;

  if (!configuredOrigins().includes(origin)) {
    throw new ApiError(
      403,
      "CORS_ORIGIN_DENIED",
      "Die Frontend-Origin ist nicht in ALLOWED_ORIGINS freigegeben.",
    );
  }

  return { ...headers, "Access-Control-Allow-Origin": origin };
}

function normalizeMatchId(value) {
  const candidate = String(value ?? "").trim();
  if (!/^[0-9]+$/.test(candidate)) {
    throw new ApiError(
      400,
      "INVALID_MATCH_REFERENCE",
      "Erwartet wird ausschliesslich eine numerische Match-ID.",
    );
  }
  return candidate;
}

function getMatchId(req) {
  if (req.path === "/") {
    const values = Array.isArray(req.query.match) ? req.query.match : [req.query.match];
    const references = values.filter((value) => value !== undefined);
    if (references.length !== 1 || !String(references[0]).trim()) {
      throw new ApiError(
        400,
        "INVALID_MATCH_REFERENCE",
        "Genau einen Parameter match mit einer numerischen Match-ID angeben.",
      );
    }
    return normalizeMatchId(references[0]);
  }

  const route = /^\/match\/([^/]+)\/?$/.exec(req.path);
  if (!route) {
    throw new ApiError(
      404,
      "NOT_FOUND",
      "Verfuegbar sind /match/<ID> und /?match=<ID> mit numerischer Match-ID.",
    );
  }

  let reference;
  try {
    reference = decodeURIComponent(route[1]);
  } catch {
    throw new ApiError(400, "INVALID_MATCH_REFERENCE", "Ungueltige URL-Kodierung.");
  }
  return normalizeMatchId(reference);
}

function normalizeLogoUrl(value) {
  let url;
  try { url = new URL(String(value ?? "")); } catch { throw new ApiError(400, "INVALID_LOGO_URL", "Ungueltige Logo-URL."); }
  if(url.protocol !== "https:" || url.hostname !== "handball360.isquad.de" || url.port || url.username || url.password || url.search || url.hash ||
     !/^\/images\/afiliacion_clubs\/[0-9]+\/square_[a-z0-9_-]+\.(jpg|jpeg|png|webp)$/i.test(url.pathname)) {
    throw new ApiError(400, "INVALID_LOGO_URL", "Nur offizielle Handball360-Vereinslogos sind erlaubt.");
  }
  return url.href;
}
// Keep the original HTTPS hostname for SNI and certificate validation.
function fetchLogoIPv4(url,headers,signal){
  return new Promise((resolve,reject)=>{
    const req=httpsRequest(url,{method:"GET",headers,family:4,autoSelectFamily:false,signal,agent:false},response=>{
      const body=Readable.toWeb(response);
      resolve({status:response.statusCode,ok:response.statusCode>=200&&response.statusCode<300,
        headers:{get:name=>{const value=response.headers[name.toLowerCase()];return Array.isArray(value)?value.join(", "):value??null;}},body});
    });
    req.on("error",reject);
    req.end();
  });
}
async function logoDnsSummary(host,signal){
  const check=async resolver=>{
    try{const addresses=await resolver(host);return {count:addresses.length};}
    catch(error){return {count:0,error:String(error?.code||error?.name||"UNKNOWN").slice(0,80)};}
  };
  let timer;
  try{return await Promise.race([
    Promise.all([check(resolve4),check(resolve6)]).then(([ipv4,ipv6])=>({ipv4,ipv6})),
    new Promise(resolve=>{timer=setTimeout(()=>resolve({timeout:true}),1500);})
  ]);}finally{clearTimeout(timer);}
}
async function sendLogo(req,res) {
  requireAuthorization(req);
  const url=normalizeLogoUrl(req.query.url);
  const controller=new AbortController();
  const timeout=setTimeout(()=>controller.abort(),TIMEOUT_MS);
  let phase="connect",attempts=0,redirectCount=0,upstreamStatus=null;
  const trace=[];
  let dns=null;
  const describe=error=>{
    const clean=value=>String(value||"").replace(/https?:\/\/\S+/g,"[URL]").replace(/Bearer\s+\S+/gi,"[redacted]").slice(0,240);
    const cause=error?.cause;
    return {name:clean(error?.name),message:clean(error?.message),causeCode:clean(cause?.code||error?.code),causeMessage:clean(cause?.message),causes:Array.isArray(cause?.errors)?cause.errors.slice(0,5).map(e=>({code:clean(e?.code),message:clean(e?.message)})):[]};
  };
  try {
    let upstream,current=url;
    const headers={Accept:"image/jpeg,image/png,image/webp",Referer:"https://handball360.isquad.de/","User-Agent":"Spielanalyse/2.0"};
    for(let attempt=0,redirects=0;;){
      attempts++;phase="connect";
      const transport=attempt===0?"default":"ipv4";
      if(transport==="ipv4"&&!dns)dns=await logoDnsSummary(new URL(current).hostname,controller.signal);
      try{
        upstream=transport==="ipv4"
          ?await fetchLogoIPv4(current,headers,AbortSignal.any([controller.signal,AbortSignal.timeout(10000)]))
          :await fetch(current,{signal:controller.signal,redirect:"manual",headers});
      }
      catch(error){trace.push({attempt:attempts,transport,phase,...describe(error)});if(controller.signal.aborted||attempt++>=1)throw error;continue;}
      upstreamStatus=upstream.status;trace.push({attempt:attempts,transport,status:upstream.status});
      if([301,302,303,307,308].includes(upstream.status)){
        phase="redirect";redirectCount++;
        const location=upstream.headers.get("location");
        await upstream.body?.cancel();
        if(!location||redirects++>=3)throw new ApiError(502,"LOGO_REDIRECT_FAILED","Logo-Weiterleitung ungueltig.");
        try{current=normalizeLogoUrl(new URL(location,current).href);}catch{throw new ApiError(502,"LOGO_REDIRECT_FAILED","Logo-Weiterleitung nicht erlaubt.");}
        continue;
      }
      if([429,500,502,503,504].includes(upstream.status)&&attempt++<1){await upstream.body?.cancel();continue;}
      break;
    }
    phase="validate-response";
    if(!upstream.ok)throw new ApiError(502,"LOGO_UPSTREAM_ERROR","Logo-Server: HTTP "+upstream.status);
    const type=(upstream.headers.get("content-type")||"").split(";")[0].trim().toLowerCase();
    if(!["image/jpeg","image/png","image/webp"].includes(type))throw new ApiError(502,"INVALID_LOGO_RESPONSE","Kein unterstuetztes Bildformat.");
    const length=Number(upstream.headers.get("content-length")||0);
    if(length>1048576)throw new ApiError(413,"LOGO_TOO_LARGE","Logo groesser als 1 MB.");
    phase="read-body";
    const chunks=[];let size=0;
    for await(const chunk of upstream.body){size+=chunk.length;if(size>1048576)throw new ApiError(413,"LOGO_TOO_LARGE","Logo groesser als 1 MB.");chunks.push(chunk);}
    phase="send-response";
    res.set({"Content-Type":type,"Cache-Control":"public, max-age=3600","X-Content-Type-Options":"nosniff"});
    return res.send(Buffer.concat(chunks));
  }catch(error){
    const diagnostic={version:"proxy-logo-debug-3",phase,attempts,redirectCount,upstreamStatus,aborted:controller.signal.aborted,dns,trace};
    if(error instanceof ApiError){error.details={...error.details,diagnostic};throw error;}
    diagnostic.exception=describe(error);
    throw new ApiError(controller.signal.aborted?504:502,"LOGO_FETCH_FAILED","Logo konnte nicht abgerufen werden.",{diagnostic});
  }finally{clearTimeout(timeout);controller.abort();}
}

function tokensMatch(provided, expected) {
  const left = createHash("sha256").update(provided).digest();
  const right = createHash("sha256").update(expected).digest();
  return timingSafeEqual(left, right);
}

function requireAuthorization(req) {
  const expected = process.env.API_TOKEN;
  if (typeof expected !== "string" || !expected.trim()) {
    throw new ApiError(
      500,
      "CONFIGURATION_ERROR",
      "API_TOKEN ist nicht konfiguriert.",
    );
  }

  const authorization = req.get("Authorization") || "";
  const bearer = /^Bearer +(\S+)$/i.exec(authorization);
  if (!bearer || !tokensMatch(bearer[1], expected)) {
    throw new ApiError(
      401,
      "UNAUTHORIZED",
      "Gueltiger Bearer-Token erforderlich.",
    );
  }
}

async function siteClientToken(pageUrl, signal) {
  try {
    return await fetchClientToken(pageUrl, { signal });
  } catch (error) {
    if (signal.aborted) {
      throw new ApiError(504, "UPSTREAM_TIMEOUT", "Die handball.net-Seite hat das Zeitlimit ueberschritten.");
    }
    if (error instanceof ClientTokenError) {
      throw new ApiError(502, error.code, error.message,
        error.upstreamStatus === null ? {} : { upstream_status: error.upstreamStatus });
    }
    throw new ApiError(502, "CLIENT_TOKEN_FETCH_FAILED", "Die handball.net-Seite konnte nicht abgerufen werden.");
  }
}

async function getJson(path, headers, signal, optional = false) {
  const details = { endpoint: path };

  try {
    const response = await fetch(`${BASE_URL}${path}`, {
      headers,
      signal,
      redirect: "manual",
    });

    if (optional && response.status === 404) {
      await response.body?.cancel();
      return { data: [] };
    }

    if (!response.ok) {
      await response.body?.cancel();
      throw new ApiError(
        502,
        "UPSTREAM_HTTP_ERROR",
        `handball.net meldet HTTP ${response.status}.`,
        { ...details, upstream_status: response.status },
      );
    }

    let document;
    try {
      document = await response.json();
    } catch (error) {
      if (signal.aborted) throw error;
      if (!(error instanceof SyntaxError)) throw error;
      throw new ApiError(
        502,
        "UPSTREAM_INVALID_JSON",
        "Die Antwort von handball.net ist kein gueltiges JSON.",
        details,
      );
    }

    if (document === null || typeof document !== "object" || Array.isArray(document)) {
      throw new ApiError(
        502,
        "UPSTREAM_INVALID_JSON",
        "Die Antwort von handball.net ist kein JSON-Objekt.",
        details,
      );
    }

    return document;
  } catch (error) {
    if (error instanceof ApiError) throw error;

    if (signal.aborted) {
      throw new ApiError(
        504,
        "UPSTREAM_TIMEOUT",
        "Der Abruf von handball.net hat das Zeitlimit von 30 Sekunden ueberschritten.",
        details,
      );
    }

    console.error({
      message: "Handball360 Proxy: Upstream-Abruf fehlgeschlagen.",
      endpoint: path,
      error_name: error instanceof Error ? error.name : typeof error,
      error_message: error instanceof Error ? error.message : String(error),
      error_stack: error instanceof Error ? error.stack : undefined,
    });

    throw new ApiError(
      502,
      "UPSTREAM_NETWORK_ERROR",
      "Die Verbindung zu handball.net ist fehlgeschlagen.",
      details,
    );
  }
}

async function fetchMatchDocuments(matchId) {
  const matchUrl = `${BASE_URL}/match/${matchId}`;
  const headers = {
    Accept: "application/json",
    Referer: matchUrl,
    "User-Agent": "AutoNaming/2.0",
  };

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    headers["x-client-token"] = await siteClientToken(matchUrl, controller.signal);
    const [match, events, lineups, additionalInfo] = await Promise.all([
      getJson(`/api/new/matches?match_id=${matchId}`, headers, controller.signal),
      getJson(`/api/new/matches/${matchId}/events`, headers, controller.signal),
      getJson(`/api/new/matches/${matchId}/lineups`, headers, controller.signal),
      getJson(
        `/api/new/matches/${matchId}/additional-info`,
        headers,
        controller.signal,
        true,
      ),
    ]);

    return {
      match_id: matchId,
      match_url: matchUrl,
      match,
      events,
      lineups,
      additional_info: additionalInfo,
    };
  } finally {
    clearTimeout(timeout);
    controller.abort();
  }
}

const app = express();
app.disable("x-powered-by");

app.use((req, res, next) => {
  try {
    const headers = corsHeaders(req);
    res.set(headers);

    if (req.method !== "OPTIONS") return next();

    if (!req.get("Origin") || !req.get("Access-Control-Request-Method")) {
      throw new ApiError(
        400,
        "INVALID_PREFLIGHT",
        "Ein Preflight benoetigt Origin und Access-Control-Request-Method.",
      );
    }

    if (req.get("Access-Control-Request-Method") !== "GET") {
      return jsonResponse(
        res,
        { error: { code: "METHOD_NOT_ALLOWED", message: "Nur GET wird unterstuetzt." } },
        405,
        { Allow: "GET, OPTIONS" },
      );
    }

    const requestedHeaders = req.get("Access-Control-Request-Headers");
    if (
      requestedHeaders &&
      requestedHeaders.split(",").some(
        (header) => header.trim().toLowerCase() !== "authorization",
      )
    ) {
      throw new ApiError(
        403,
        "CORS_HEADERS_DENIED",
        "Als zusaetzlicher Request-Header ist nur Authorization erlaubt.",
      );
    }

    if(req.path==="/nuliga/html") validateNuLigaUrl(req.query.url);
    else if(req.path==="/logo") normalizeLogoUrl(req.query.url);
    else if (req.path.match(/^\/team\/[^/]+\/matches\/?$/)) {
      const id = req.path.split("/")[2];
      try { validateTeamScheduleRequest(id, req.query.from, req.query.to); }
      catch (error) { throw new ApiError(400, "INVALID_TEAM_SCHEDULE", error.message); }
    }
    else getMatchId(req);

    return res
      .status(204)
      .set({
        "Access-Control-Allow-Methods": "GET, OPTIONS",
        "Access-Control-Allow-Headers": "Authorization",
        "Access-Control-Max-Age": "86400",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      })
      .end();
  } catch (error) {
    return handleError(req, res, error);
  }
});

app.get("/team/:id/matches", async (req, res) => {
  try {
    requireAuthorization(req);
    let params;
    try { params = validateTeamScheduleRequest(req.params.id, req.query.from, req.query.to); }
    catch (error) { throw new ApiError(400, "INVALID_TEAM_SCHEDULE", error.message); }
    const headers = {
      Accept: "application/json",
      Referer: BASE_URL + "/team/" + params.teamId,
      "User-Agent": "Spielanalyse/1.0"
    };
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      headers["x-client-token"] = await siteClientToken(BASE_URL + "/team/" + params.teamId, controller.signal);
      const schedule = await fetchHandball360TeamSchedule(
        params.teamId, params.from, params.to,
        path => getJson(path, headers, controller.signal)
      );
      return jsonResponse(res, schedule);
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(controller.signal.aborted ? 504 : 502,
        "TEAM_SCHEDULE_FAILED", error.message || "Spielplan konnte nicht geladen werden.");
    } finally {
      clearTimeout(timeout);
      controller.abort();
    }
  } catch (error) {
    return handleError(req, res, error);
  }
});

app.get("/logo",async(req,res)=>{try{return await sendLogo(req,res);}catch(error){return handleError(req,res,error);}});
app.get("/nuliga/html",async(req,res)=>{
  try{
    requireAuthorization(req);
    let result;
    try{result=await fetchNuLigaHtml(req.query.url);}
    catch(error){
      if(/Ungültig|erlaubt|zu lang|Parameter/i.test(error.message))
        throw new ApiError(400,"NULIGA_INVALID_URL",error.message);
      throw new ApiError(502,"NULIGA_FETCH_FAILED",
        "Die öffentliche nuLiga-Seite konnte nicht abgerufen werden: "+error.message);
    }
    return jsonResponse(res,{source:"nuliga",url:result.url,html:result.html});
  }catch(error){return handleError(req,res,error)}
});

app.get(["/", "/match/:id"], async (req, res) => {
  try {
    requireAuthorization(req);
    const matchId = req.params.id
      ? normalizeMatchId(req.params.id)
      : getMatchId(req);

    return jsonResponse(res, await fetchMatchDocuments(matchId));
  } catch (error) {
    return handleError(req, res, error);
  }
});

app.use((req, res) => {
  try {
    const headers = corsHeaders(req);
    return jsonResponse(
      res,
      { error: { code: "METHOD_NOT_ALLOWED", message: "Nur GET wird unterstuetzt." } },
      405,
      { ...headers, Allow: "GET, OPTIONS" },
    );
  } catch (error) {
    return handleError(req, res, error);
  }
});

function handleError(req, res, error) {
  let headers = {};
  try {
    headers = corsHeaders(req);
  } catch {
    headers = { Vary: "Origin" };
  }

  if (error instanceof ApiError) {
    const body = {
      error: {
        code: error.code,
        message: error.message,
        ...error.details,
      },
    };

    if (error.status >= 500) {
      console.error("Handball360 Proxy:", body.error);
    }

    if (error.status === 401) {
      headers["WWW-Authenticate"] = "Bearer";
    }

    return jsonResponse(res, body, error.status, headers);
  }

  console.error("Handball360 Proxy: Unerwarteter interner Fehler.", error);
  return jsonResponse(
    res,
    { error: { code: "INTERNAL_ERROR", message: "Interner Proxy-Fehler." } },
    500,
    headers,
  );
}

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Handball360 Cloud Run proxy listening on port ${PORT}`);
});
